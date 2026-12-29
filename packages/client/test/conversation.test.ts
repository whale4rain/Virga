import { describe, expect, it } from 'vitest'
import { conversationFromSnapshot, conversationItems, parseFrame, reduceConversation, withKnownSteps } from '../src/conversation.js'

const COORD = 'coord-1'
const envelope = (id: string, kind: string, from: 'user' | 'agent', text: string, at: number, extra: Record<string, unknown> = {}) => ({
  messageId: id, projectId: 'p', kind, text, refs: [], createdAt: at,
  sender: from === 'user' ? { kind: 'user', id: 'user' } : { kind: 'agent', id: COORD },
  recipients: [from === 'user' ? { kind: 'agent', id: COORD } : { kind: 'user', id: 'user' }],
  placement: { kind: 'main' }, ...extra,
})

const snapshot = {
  coordinatorId: COORD, cursor: 2, running: { [COORD]: false },
  threads: [{ id: 'th-1', label: 'Upgrade Postgres', state: 'working', updatedAt: 5, checklist: [{ title: 'Test on a copy', status: 'active' }, { title: 'bad', status: 'nope' }] }],
  messages: [envelope('m2', 'agent-reply', 'agent', 'On it.', 20), envelope('m1', 'user-message', 'user', 'upgrade it', 10)],
  decisions: [{ id: 'd1', question: 'Upgrade now?', options: [{ label: 'Now', consequence: 'It runs now.' }, { label: 'Saturday', consequence: 'It waits.' }], recommended: 1, state: 'open', createdAt: 30 },
    { id: 'd2', question: 'Old', options: [{ label: 'A', consequence: '' }], recommended: 0, state: 'answered', createdAt: 1 }],
}

describe('the Desk conversation', () => {
  it('reads a snapshot in order, keeping only open decisions and well-formed steps', () => {
    const state = conversationFromSnapshot(snapshot)
    expect(state?.messages.map(message => message.messageId)).toEqual(['m1', 'm2'])
    expect(state?.decisions.map(decision => decision.id)).toEqual(['d1'])
    expect(state?.threads['th-1']?.checklist).toEqual([{ title: 'Test on a copy', status: 'active' }])
    expect(conversationFromSnapshot({ messages: [] })).toBeUndefined()
  })

  it('streams tnega\'s answer, then replaces it with the published reply', () => {
    let state = conversationFromSnapshot(snapshot)!
    state = reduceConversation(state, { type: 'agent-status', agentId: COORD, status: 'running' })
    state = reduceConversation(state, { type: 'chunk', agentId: COORD, text: 'Work' })
    state = reduceConversation(state, { type: 'chunk', agentId: 'other', text: 'ignored' })
    state = reduceConversation(state, { type: 'chunk', agentId: COORD, text: 'ing' })
    expect(state).toMatchObject({ thinking: true, live: 'Working' })
    state = reduceConversation(state, { type: 'message', seq: 9, envelope: envelope('m3', 'agent-reply', 'agent', 'Working on it.', 40) })
    expect(state.live).toBe('')
    expect(state.cursor).toBe(9)
    state = reduceConversation(state, { type: 'message', seq: 10, envelope: envelope('m3', 'agent-reply', 'agent', 'Working on it.', 40) })
    expect(state.messages).toHaveLength(3)
    state = reduceConversation(state, { type: 'agent-status', agentId: COORD, status: 'idle' })
    expect(state.thinking).toBe(false)
  })

  it('follows decision cards and thread checklists from commits', () => {
    let state = conversationFromSnapshot(snapshot)!
    state = reduceConversation(state, { type: 'commit', kind: 'decision', id: 'd1', seq: 1, deleted: false, data: { ...snapshot.decisions[0], state: 'answered' } })
    expect(state.decisions).toEqual([])
    state = reduceConversation(state, { type: 'commit', kind: 'agent', id: 'th-1', seq: 2, deleted: false, data: { checklist: [{ title: 'Test on a copy', status: 'done' }] } })
    expect(state.threads['th-1']).toMatchObject({ label: 'Upgrade Postgres', checklist: [{ title: 'Test on a copy', status: 'done' }] })
    expect(reduceConversation(state, 'nonsense')).toBe(state)
  })

  it('places a Work chip where each Work started, grouping close ones', () => {
    const state = conversationFromSnapshot(snapshot)!
    const items = conversationItems(state, [{ id: 'w1', createdAt: 15 }, { id: 'w2', createdAt: 16 }, { id: 'w3', createdAt: 25 }])
    expect(items.map(item => item.kind === 'works' ? item.workIds.join('+') : item.kind)).toEqual(['you', 'w1+w2', 'tnega', 'w3'])
  })

  it('parses SSE frames, naming the type from event:', () => {
    expect(parseFrame('event: heartbeat\ndata: {"at":1}')).toEqual({ at: 1, type: 'heartbeat' })
    expect(parseFrame(': comment')).toBeUndefined()
    expect(parseFrame('data: [1,2]')).toBeUndefined()
  })
  it('shows only words addressed to you, never the coordinator\'s dispatch to a thread', () => {
    const state = conversationFromSnapshot({ ...snapshot, messages: [
      envelope('m1', 'user-message', 'user', 'upgrade it', 10),
      envelope('m2', 'dispatch', 'agent', '[Desk work w1] brief for the thread', 20, { recipients: [{ kind: 'agent', id: 'thread-agent' }] }),
      envelope('m3', 'agent-reply', 'agent', 'Started.', 30),
    ] })
    expect(state && conversationItems(state, []).map(item => item.id)).toEqual(['m1', 'm3'])
  })
  it('shows the Desk\'s notice about a Work as a notice linked to that Work', () => {
    const state = conversationFromSnapshot({ ...snapshot, messages: [
      envelope('m1', 'agent-reply', 'agent', 'A Work is stuck. Open it to see what it needs from you.', 10, { sender: { kind: 'agent', id: 'desk' }, threadId: 'th-9' }),
    ] })
    expect(state && conversationItems(state, [], [{ id: 'w9', threadId: 'th-9' }])).toEqual([
      { kind: 'notice', id: 'm1', text: 'A Work is stuck. Open it to see what it needs from you.', at: 10, workId: 'w9' },
    ])
  })

  it('follows what each Work\'s thread is doing while it runs, and forgets it when it stops', () => {
    let state = conversationFromSnapshot({ ...snapshot, running: { [COORD]: false, 'th-1': true } })
    if (!state) throw new Error('no state')
    expect(state.running).toEqual({ 'th-1': '' })
    state = reduceConversation(state, { type: 'activity', agentId: 'th-1', text: 'Running pnpm test' })
    expect(state.running).toEqual({ 'th-1': 'Running pnpm test' })
    // The coordinator starting keeps the threads' lines.
    state = reduceConversation(state, { type: 'agent-status', agentId: COORD, status: 'running' })
    expect(state.running?.['th-1']).toBe('Running pnpm test')
    state = reduceConversation(state, { type: 'agent-status', agentId: 'th-1', status: 'idle' })
    expect(state.running).toEqual({})
  })

  it('keeps the steps it knows for threads still running when the conversation is read again', () => {
    const before = conversationFromSnapshot({ ...snapshot, running: { 'th-1': true, 'th-2': true } })
    const fresh = conversationFromSnapshot({ ...snapshot, running: { 'th-1': true, 'th-2': false } })
    if (!before || !fresh) throw new Error('no state')
    let current = reduceConversation(before, { type: 'activity', agentId: 'th-1', text: 'Running pnpm test' })
    current = reduceConversation(current, { type: 'activity', agentId: 'th-2', text: 'Reading README.md' })
    expect(withKnownSteps(fresh, current).running).toEqual({ 'th-1': 'Running pnpm test' })
    expect(withKnownSteps(fresh, undefined).running).toEqual({ 'th-1': '' })
  })
})
