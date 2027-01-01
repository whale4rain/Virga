import { expect, it } from 'vitest'
import type { SessionEvent } from '@tnega/session'
import { RECOVERY_NUDGE_NAME } from '@tnega/agent'
import type { BoxEnvelope } from '@tnega/box'
import { resumedTurn, turnBoxIds } from '../src/index.js'

let seq = 0
const event = (type: 'turn/start' | 'user/message' | 'checkpoint', payload: Record<string, unknown>): SessionEvent => {
  seq += 1
  if (type === 'turn/start') return { id: `e${seq}`, seq, ts: seq, type, payload: { turn: seq } }
  if (type === 'user/message') return { id: `e${seq}`, seq, ts: seq, type, payload: { content: 'x', ...payload } }
  return { id: `e${seq}`, seq, ts: seq, type, payload: { messages: [], ...payload } }
}

it('takes the Box messages of the current turn only', () => {
  const events = [
    event('turn/start', {}),
    event('user/message', { name: 'box:old' }),
    event('turn/start', {}),
    event('user/message', { name: 'box:signal' }),
    // Steered in at a step boundary of the same turn.
    event('user/message', { name: 'box:person' }),
    event('user/message', { content: 'no box' }),
  ]
  expect(turnBoxIds(events)).toEqual(['signal', 'person'])
})

it('finds a message the turn took in through a checkpoint, not one an earlier turn had seen', () => {
  const events = [
    event('turn/start', {}),
    event('user/message', { name: 'box:old' }),
    event('turn/start', {}),
    event('checkpoint', { messages: [
      { role: 'user', content: 'earlier', name: 'box:old' },
      { role: 'assistant', content: 'ok', name: 'box:not-user' },
      { role: 'user', content: 'start a Work for me', name: 'box:person' },
    ] }),
  ]
  expect(turnBoxIds(events)).toEqual(['person'])
  expect(turnBoxIds([])).toEqual([])
})

const envelope = (messageId: string, sender: BoxEnvelope['sender'], text: string): BoxEnvelope => ({
  messageId, projectId: 'p', sender, recipients: [], placement: { kind: 'main' }, kind: sender.kind === 'user' ? 'user-message' : 'signal', text, refs: [], createdAt: 0,
})

it('knows a turn that picks up after an outage or an interrupted run', () => {
  const outage = envelope('resume', { kind: 'agent', id: 'desk' }, '[Desk: the model answers again]\nYour last turn failed.')
  const other = envelope('sig', { kind: 'agent', id: 'desk' }, '[Desk: an outside request needs your decision]')
  const turn = [event('turn/start', {}), event('user/message', { name: 'box:resume' })]
  expect(resumedTurn(turn, ['resume'], [outage])).toBe(true)
  expect(resumedTurn(turn, ['sig'], [other])).toBe(false)
  expect(resumedTurn([event('turn/start', {}), event('user/message', { name: RECOVERY_NUDGE_NAME })], [], [])).toBe(true)
  // An outside sender cannot pose as the Desk's notice.
  expect(resumedTurn(turn, ['resume'], [{ ...outage, sender: { kind: 'agent', id: 'thread-1' } }])).toBe(false)
})
