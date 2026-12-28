import type { Context } from '@tnega/core'
import type { SessionEvent } from '@tnega/session'
import { REPLY_FAILURES_NOTICE, type SourceRecord } from '@virga/desk'
import type { DeskHost } from './capability.js'

/** One line of the Desk's setup and health list: what is wrong and what to do. */
export interface DeskCheck {
  id: string
  ok: boolean
  title: string
  /** What went wrong, in words (a model's error, a missing key's name). */
  detail?: string
  /** What the owner does about it. */
  fix?: string
  /** The Source it is about. */
  sourceId?: string
}

export interface DeskHealthInput {
  /** The Desk's Project host: the coordinator's last turns. */
  host(workspace: string): Promise<DeskHost>
  /** A remembered secret in the Desk's folder. */
  secret(workspace: string, name: string): Promise<string | undefined>
  /** The server's public URL, if it has one: webhooks need the platform to reach it. */
  publicUrl?: string
  /** The keys each Source kind needs. */
  keyFor(source: SourceRecord): string[]
  now?(): number
}

/** Replies older than this no longer count against the Desk's health. */
const TROUBLE_WINDOW_MS = 7 * 24 * 60 * 60_000

/** The coordinator's last ended turn failed: its error, else nothing. */
export function lastTurnError(events: readonly SessionEvent[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (event?.type !== 'turn/end') continue
    const error = event.payload.error
    if (!error) return undefined
    return typeof error.message === 'string' ? error.message : 'the turn failed'
  }
  return undefined
}

/** Whether a platform on the internet cannot reach this address: loopback, a private network, `.local`. */
export function unreachable(url: string | undefined): boolean {
  if (!url) return true
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return true
  }
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host === '[::1]') return true
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/u.exec(host)
  if (v4) {
    const a = Number(v4[1])
    const b = Number(v4[2])
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) || a === 0
  }
  return host.startsWith('[fc') || host.startsWith('[fd') || host.startsWith('[fe80')
}

/**
 * `GET /api/desk/health`: whether the Desk can work, as a list the screen
 * shows until every line is ok. It reads; it never fixes anything.
 */
export async function deskHealth(ctx: Context, deskId: string, input: DeskHealthInput): Promise<DeskCheck[]> {
  const desk = ctx.get('desk')
  const record = await desk.desk(deskId)
  if (!record) return []
  const checks: DeskCheck[] = []

  // The model: the coordinator's last turn.
  let modelError: string | undefined
  try {
    const host = await input.host(record.workspace)
    const project = (await host.list()).find(item => item.id === deskId)
    if (project) modelError = lastTurnError((await host.thread(deskId, project.coordinatorId)).events)
  } catch {
    // No turn yet, or the session is unreadable: nothing to say about the model.
  }
  checks.push(modelError
    ? { id: 'model', ok: false, title: 'The Desk could not reach its model', detail: modelError, fix: 'Check the server\'s model key and base URL (server.env), then reassess the request.' }
    : { id: 'model', ok: true, title: 'The model answers' })

  const sources = (await desk.sources(deskId)).filter(source => source.enabled)
  if (sources.length === 0) checks.push({ id: 'sources', ok: false, title: 'No Source yet', fix: 'Add a GitHub repository (or Slack, mail) on the Sources page.' })
  for (const source of sources) {
    const missing: string[] = []
    for (const name of input.keyFor(source)) if (!await input.secret(record.workspace, name)) missing.push(name)
    checks.push(missing.length
      ? { id: `key:${source.id}`, ok: false, sourceId: source.id, title: `${source.name} has no key to reply with`, detail: missing.join(', '), fix: 'Save the key on the Sources page.' }
      : { id: `key:${source.id}`, ok: true, sourceId: source.id, title: `${source.name} can reply` })
    const listens = ctx.get('sources', false)?.kind(source.kind)?.listens?.(source.config) ?? false
    if (source.hookId && !listens && unreachable(input.publicUrl)) {
      checks.push({
        id: `reach:${source.id}`, ok: false, sourceId: source.id, title: `${source.name} cannot reach this server`,
        detail: input.publicUrl ? `${input.publicUrl} is not public` : 'the server has no public URL',
        fix: 'Set TNEGA_PUBLIC_URL to an address the platform can reach, or use a connection that needs none (polling, Socket Mode, long connection).',
      })
    }
  }

  const since = (input.now?.() ?? Date.now()) - TROUBLE_WINDOW_MS
  const troubled = (await desk.outbox(deskId)).filter(message => message.queuedAt >= since).filter(message => message.status === 'dropped' || (message.status === 'pending' && message.failures >= REPLY_FAILURES_NOTICE))
  if (troubled.length) {
    const last = troubled.reduce((a, b) => (a.queuedAt > b.queuedAt ? a : b))
    checks.push({ id: 'replies', ok: false, title: `${troubled.length} repl${troubled.length === 1 ? 'y' : 'ies'} did not get through`, detail: last.dropped?.reason ?? last.lastError ?? 'failed', fix: 'Check the Source\'s key, then open the Work.' })
  } else {
    checks.push({ id: 'replies', ok: true, title: 'Replies get through' })
  }
  return checks
}
