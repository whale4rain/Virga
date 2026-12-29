/**
 * The Desk's conversation as the Desk screen sees it: the Desk is a tnega
 * Project, so its conversation is that Project's main timeline
 * (`GET /api/projects/:id`, `GET /api/projects/:id/stream`). Only the fields
 * the screen reads are typed here, read defensively from the wire, and folded
 * by a pure reducer so the screen and its tests share one model.
 */

export type ConversationAddress = { kind: 'user'; id: 'user' } | { kind: 'agent'; id: string }

export interface ConversationMessage {
  messageId: string
  sender: ConversationAddress
  recipients: ConversationAddress[]
  placement: 'main' | 'thread'
  kind: string
  text: string
  threadId?: string
  createdAt: number
}

export interface ConversationThread {
  id: string
  label: string
  state: string
  checklist?: Array<{ title: string; status: 'pending' | 'active' | 'done' }>
  updatedAt: number
}

/** A choice only the owner can make, posted by tnega as a card. */
export interface ConversationDecision {
  id: string
  question: string
  options: Array<{ label: string; consequence: string }>
  recommended: number
  reason?: string
  threadId?: string
  createdAt: number
}

export interface ConversationState {
  coordinatorId: string
  cursor: number
  messages: ConversationMessage[]
  threads: Record<string, ConversationThread>
  decisions: ConversationDecision[]
  /** tnega is answering now. */
  thinking: boolean
  /** What tnega has written of its answer so far. */
  live: string
  /** What it is doing now, in a few words. */
  activity?: string
  /** The other agents (each Work's thread) running now, by id, with what each is doing in a few words ('' before its first step). */
  running?: Record<string, string>
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function address(value: unknown): ConversationAddress | undefined {
  const entry = record(value)
  if (!entry) return undefined
  if (entry.kind === 'user') return { kind: 'user', id: 'user' }
  const id = text(entry.id)
  return entry.kind === 'agent' && id ? { kind: 'agent', id } : undefined
}

export function messageFrom(value: unknown): ConversationMessage | undefined {
  const entry = record(value)
  if (!entry) return undefined
  const messageId = text(entry.messageId)
  const sender = address(entry.sender)
  const kind = text(entry.kind)
  const createdAt = number(entry.createdAt)
  if (!messageId || !sender || !kind || createdAt === undefined) return undefined
  const placement = record(entry.placement)?.kind === 'thread' ? 'thread' : 'main'
  const threadId = text(entry.threadId) ?? text(record(entry.placement)?.threadId)
  return {
    messageId,
    sender,
    recipients: list(entry.recipients).map(address).filter(to => to !== undefined),
    placement,
    kind,
    text: text(entry.text) ?? '',
    ...(threadId ? { threadId } : {}),
    createdAt,
  }
}

function threadFrom(value: unknown, id?: string): ConversationThread | undefined {
  const entry = record(value)
  const key = id ?? text(entry?.id)
  if (!entry || !key) return undefined
  const checklist = list(entry.checklist).flatMap((item): NonNullable<ConversationThread['checklist']> => {
    const step = record(item)
    const title = text(step?.title)
    const status = step?.status
    return title && (status === 'pending' || status === 'active' || status === 'done') ? [{ title, status }] : []
  })
  return {
    id: key,
    label: text(entry.label) ?? '',
    state: text(entry.state) ?? 'idle',
    ...(checklist.length ? { checklist } : {}),
    updatedAt: number(entry.updatedAt) ?? Date.now(),
  }
}

function decisionFrom(value: unknown, id?: string): ConversationDecision | undefined {
  const entry = record(value)
  const key = id ?? text(entry?.id)
  const question = text(entry?.question)
  if (!entry || !key || !question || entry.state !== 'open') return undefined
  const options = list(entry.options).flatMap(item => {
    const option = record(item)
    const label = text(option?.label)
    return label ? [{ label, consequence: text(option?.consequence) ?? '' }] : []
  })
  if (options.length === 0) return undefined
  const reason = text(entry.reason)
  const threadId = text(entry.threadId)
  return {
    id: key,
    question,
    options,
    recommended: number(entry.recommended) ?? 0,
    ...(reason ? { reason } : {}),
    ...(threadId ? { threadId } : {}),
    createdAt: number(entry.createdAt) ?? Date.now(),
  }
}

/** `GET /api/projects/:id` read into the conversation's state. */
export function conversationFromSnapshot(value: unknown): ConversationState | undefined {
  const snapshot = record(value)
  const coordinatorId = text(snapshot?.coordinatorId)
  if (!snapshot || !coordinatorId) return undefined
  const running = record(snapshot.running) ?? {}
  const threads: Record<string, ConversationThread> = {}
  for (const item of list(snapshot.threads)) {
    const thread = threadFrom(item)
    if (thread) threads[thread.id] = thread
  }
  return {
    coordinatorId,
    cursor: number(snapshot.cursor) ?? 0,
    messages: list(snapshot.messages).map(messageFrom).filter(message => message !== undefined).sort((a, b) => a.createdAt - b.createdAt),
    threads,
    decisions: list(snapshot.decisions).map(item => decisionFrom(item)).filter(decision => decision !== undefined),
    thinking: running[coordinatorId] === true,
    live: '',
    running: Object.fromEntries(Object.entries(running).filter(([id, on]) => id !== coordinatorId && on === true).map(([id]) => [id, ''])),
  }
}

/**
 * A fresh read of the conversation, keeping the steps already known for
 * threads that still run: the snapshot says only who runs, and the stream may
 * have told this page their steps before the read came back.
 */
export function withKnownSteps(fresh: ConversationState, current: ConversationState | undefined): ConversationState {
  const known = current?.running
  if (!known || !fresh.running) return fresh
  const running = Object.fromEntries(Object.entries(fresh.running).map(([id, step]) => [id, step || known[id] || '']))
  return { ...fresh, running }
}

/** Folds one frame of the Project's stream into the conversation. Frames it does not know leave it as it is. */
export function reduceConversation(state: ConversationState, value: unknown): ConversationState {
  const event = record(value)
  if (!event) return state
  switch (event.type) {
    case 'snapshot': return conversationFromSnapshot(event.snapshot) ?? state
    case 'message': {
      const message = messageFrom(event.envelope)
      if (!message) return state
      const cursor = Math.max(state.cursor, number(event.seq) ?? 0)
      let next: ConversationState = { ...state, cursor }
      if (message.placement === 'main' && !state.messages.some(entry => entry.messageId === message.messageId)) {
        next = { ...next, messages: [...state.messages, message].sort((a, b) => a.createdAt - b.createdAt) }
      }
      // A published answer replaces the words that were streaming for it.
      if (message.kind === 'agent-reply' && message.sender.kind === 'agent' && message.sender.id === state.coordinatorId) next = { ...next, live: '' }
      return next
    }
    case 'chunk':
      return event.agentId === state.coordinatorId ? { ...state, live: state.live + (text(event.text) ?? '') } : state
    case 'agent-status': {
      const agentId = text(event.agentId)
      if (agentId && agentId !== state.coordinatorId) {
        // A Work's thread started or stopped: what it is doing lives only while it runs.
        const { [agentId]: previous, ...others } = state.running ?? {}
        return { ...state, running: event.status === 'running' ? { ...others, [agentId]: previous ?? '' } : others }
      }
      if (event.agentId !== state.coordinatorId) return state
      const thinking = event.status === 'running'
      const rest: ConversationState = { coordinatorId: state.coordinatorId, cursor: state.cursor, messages: state.messages, threads: state.threads, decisions: state.decisions, thinking, live: thinking ? '' : state.live, ...(state.running ? { running: state.running } : {}) }
      return rest
    }
    case 'activity': {
      if (event.agentId === state.coordinatorId) return { ...state, activity: text(event.text) ?? '' }
      const agentId = text(event.agentId)
      // A step of a Work's thread means it runs, even if its start came before this page did.
      return agentId ? { ...state, running: { ...(state.running ?? {}), [agentId]: text(event.text) ?? '' } } : state
    }
    case 'commit': {
      const id = text(event.id)
      if (!id) return state
      if (event.kind === 'agent') {
        const previous = state.threads[id]
        const thread = threadFrom({ ...previous, ...record(event.data) }, id)
        return thread ? { ...state, threads: { ...state.threads, [id]: thread } } : state
      }
      if (event.kind === 'decision') {
        const rest = state.decisions.filter(decision => decision.id !== id)
        const decision = event.deleted === true ? undefined : decisionFrom(event.data, id)
        return { ...state, decisions: decision ? [...rest, decision].sort((a, b) => a.createdAt - b.createdAt) : rest }
      }
      return state
    }
    default:
      return state
  }
}

/** One SSE frame's JSON (`data:` lines, with `event:` as its type), or undefined. */
export function parseFrame(frame: string): unknown {
  let type: string | undefined
  let data = ''
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith('event:')) type = line.slice(6).trim()
    else if (line.startsWith('data:')) data += line.slice(5).trimStart()
  }
  if (!data) return undefined
  try {
    const parsed = record(JSON.parse(data))
    if (!parsed) return undefined
    return type ? { ...parsed, type } : parsed
  } catch {
    return undefined
  }
}

/** The sender id the Desk itself uses for what it posts (signals to the coordinator, notices to you). */
export const DESK_SENDER = 'desk'

/** What the conversation shows, in order: words, and the Works tnega took on between them. */
export type ConversationItem =
  | { kind: 'you'; id: string; text: string; at: number }
  | { kind: 'tnega'; id: string; text: string; at: number }
  | { kind: 'works'; id: string; workIds: string[]; at: number }
  /** The Desk telling you a Work needs you; `workId` when the message names the Work's thread. */
  | { kind: 'notice'; id: string; text: string; at: number; workId?: string }

/**
 * The timeline (docs/design/desk.md, "The conversation"): your words, tnega's
 * words, and a chip for each Work where it started. Works that start within
 * five minutes of each other, with nothing said between, share one row.
 */
export function conversationItems(
  state: ConversationState,
  works: ReadonlyArray<{ id: string; createdAt: number }>,
  /** Every Work's thread, to link the Desk's notices, also for Works older than the chips shown. */
  threads: ReadonlyArray<{ id: string; threadId?: string | undefined }> = [],
): ConversationItem[] {
  const items: ConversationItem[] = []
  const byThread = new Map<string, string>()
  for (const work of threads) if (work.threadId) byThread.set(work.threadId, work.id)
  const words = state.messages.flatMap((message): ConversationItem[] => {
    if (message.kind === 'user-message' && message.sender.kind === 'user') return [{ kind: 'you', id: message.messageId, text: message.text, at: message.createdAt }]
    // The Desk's own notices to you (sender `desk`), linked to the Work whose thread they name.
    if (message.sender.kind === 'agent' && message.sender.id === DESK_SENDER && message.recipients.some(to => to.kind === 'user') && message.text.trim()) {
      const workId = message.threadId ? byThread.get(message.threadId) : undefined
      return [{ kind: 'notice', id: message.messageId, text: message.text, at: message.createdAt, ...(workId ? { workId } : {}) }]
    }
    // Only words addressed to you: the coordinator's dispatches to threads are its own business.
    if ((message.kind === 'agent-reply' || message.kind === 'dispatch') && message.sender.kind === 'agent' && message.sender.id === state.coordinatorId
      && message.recipients.some(to => to.kind === 'user') && message.text.trim()) {
      return [{ kind: 'tnega', id: message.messageId, text: message.text, at: message.createdAt }]
    }
    return []
  })
  const chips: ConversationItem[] = works.map(work => ({ kind: 'works', id: `work-${work.id}`, workIds: [work.id], at: work.createdAt }))
  for (const item of [...words, ...chips].sort((a, b) => a.at - b.at || (a.kind === 'works' ? 1 : 0) - (b.kind === 'works' ? 1 : 0))) {
    const last = items.at(-1)
    if (item.kind === 'works' && last?.kind === 'works' && item.at - last.at < 5 * 60_000) last.workIds.push(...item.workIds)
    else items.push(item.kind === 'works' ? { ...item, workIds: [...item.workIds] } : item)
  }
  return items
}
