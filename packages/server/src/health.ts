import { DEFAULT_BALANCE_WARN, formatBalance, type ModelBalance } from './balance.js'
import { BACKUP_EVERY_MS, type BackupStatus } from './backup.js'
import type { Context } from '@tnega/core'
import type { SessionEvent } from '@tnega/session'
import { MODEL_PROBLEM_TEXT, REPLY_FAILURES_NOTICE, modelProblem, type SourceRecord } from '@virga/desk'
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
  /**
   * A fix the screen can offer as a button: `PUT /api/desk/sources/<sourceId>` with `{ config }`
   * (switch a GitHub Source to polling). Absent, the fix is for whoever runs the server.
   */
  action?: { label: string; sourceId: string; config: Record<string, unknown> }
}

/** Whether a Work's thread can run commands (git, tests) on this server, and why not. */
export interface CommandsStatus {
  ok: boolean
  /** How they run (`in boxes`, `in a bwrap sandbox`), or why they cannot. */
  detail: string
}

/** How each kind gets by without webhooks, in the owner's words, and the change that does it. */
const NO_WEBHOOK: Record<string, { fix: string; label?: string; config?: Record<string, unknown> }> = {
  github: { fix: 'Switch this Source to polling: the Desk then reads the repository every 30 seconds itself.', label: 'Switch to polling', config: { connection: 'poll' } },
  slack: { fix: 'Use Socket Mode for this Source (it needs the Slack app\'s App-Level token), so Slack needs no address to send to.' },
  feishu: { fix: 'Use the long connection for this Source, so Feishu needs no address to send to.' },
  lark: { fix: 'Use the long connection for this Source, so Lark needs no address to send to.' },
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
  /** Whether Works can run commands here; absent, nothing is said. */
  commands?(): Promise<CommandsStatus>
  /** The server's automatic backups; absent, nothing is said. */
  backups?(): Promise<BackupStatus>
  /** What is left on the model provider's account, if it says; and below how much to warn. */
  balance?(): Promise<ModelBalance | undefined>
  balanceWarn?: number
  /** How the Desk reaches people away from its screen; absent, nothing is said. */
  away?(deskId: string): Promise<AwayStatus>
  now?(): number
}

/** What reaches a Desk's people away from its screen: what the server can send, and what is turned on. */
export interface AwayStatus {
  /** The server sends pushes. */
  push: boolean
  /** The server sends mail. */
  mail: boolean
  /** Devices on this Desk that take pushes. */
  devices: number
  /** The owner's daily mail, if set: its hour (UTC). */
  digestHour?: number
}

/** The health line for reaching the owner away from the screen: ok only when something is turned on. */
export function awayCheck(away: AwayStatus): DeskCheck {
  const ways: string[] = []
  if (away.push && away.devices > 0) ways.push(`pushes to ${away.devices} ${away.devices === 1 ? 'device' : 'devices'}`)
  if (away.mail && away.digestHour !== undefined) ways.push(`a daily email at ${String(away.digestHour).padStart(2, '0')}:00 UTC`)
  if (ways.length) return { id: 'away', ok: true, title: 'Virga can reach you away from this screen', detail: ways.join('; ') }
  const fixes: string[] = []
  if (away.push) fixes.push('turn on notifications in a browser on your phone or computer')
  fixes.push(away.mail ? 'set a daily email in Rules' : 'ask whoever runs this server to set VIRGA_SMTP_URL and VIRGA_MAIL_FROM for a daily email')
  const fix = fixes.join(', or ')
  return { id: 'away', ok: false, title: 'Nothing reaches you away from this screen', fix: `${fix.charAt(0).toUpperCase()}${fix.slice(1)}.` }
}

/** The health line for the model provider's balance: warned while there is still some left. */
export function balanceCheck(balance: ModelBalance, warn: number): DeskCheck {
  const left = `${formatBalance(balance)} left on the model account`
  if (!balance.available || balance.amount <= 0) {
    return { id: 'balance', ok: false, title: 'The model account has run out', detail: left, fix: 'Whoever pays for the model: top up the account. Work waits and goes on by itself once it can.' }
  }
  if (balance.amount < warn) {
    return { id: 'balance', ok: false, title: 'The model account is running low', detail: left, fix: 'Whoever pays for the model: top up the account before it runs out; then Work stops until it is.' }
  }
  return { id: 'balance', ok: true, title: left, detail: left }
}

/** The health line for the server's backups, when they are not being made. */
export function backupCheck(backups: BackupStatus, now: number): DeskCheck | undefined {
  if (backups.failed) {
    return { id: 'backup', ok: false, title: 'The server\'s backup failed', detail: backups.failed.error, fix: 'Whoever runs this server: run pnpm virga backup to see why (pg_dump must be installed and match the database\'s version).' }
  }
  if (backups.newest && now - backups.newest.at > 2 * BACKUP_EVERY_MS) {
    return { id: 'backup', ok: false, title: 'The server has made no backup for two days', detail: `The newest is ${backups.newest.file}.`, fix: 'Whoever runs this server: run pnpm virga backup, and check the server\'s log for "backup failed".' }
  }
  return undefined
}

/** Replies older than this no longer count against the Desk's health. */
const TROUBLE_WINDOW_MS = 7 * 24 * 60 * 60_000

/** The coordinator's last ended turn failed: its error, else nothing. */
export function lastTurnError(events: readonly SessionEvent[]): string | undefined {
  return lastTurnFailure(events)?.error
}

/** The last turn's error and when that turn ended, if it failed. */
export function lastTurnFailure(events: readonly SessionEvent[]): { error: string; at: number } | undefined {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (event?.type !== 'turn/end') continue
    const error = event.payload.error
    if (!error) return undefined
    return { error: typeof error.message === 'string' ? error.message : 'the turn failed', at: event.ts }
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

/** The error of the Desk coordinator's last turn, if it failed; `undefined` before any turn. */
export async function coordinatorError(ctx: Context, deskId: string, host: (workspace: string) => Promise<DeskHost>): Promise<string | undefined> {
  return (await coordinatorFailure(ctx, deskId, host))?.error
}

/** The coordinator's last turn, if it failed: its error and when it ended. */
export async function coordinatorFailure(ctx: Context, deskId: string, host: (workspace: string) => Promise<DeskHost>): Promise<{ error: string; at: number } | undefined> {
  const record = await ctx.get('desk').desk(deskId)
  if (!record) return undefined
  try {
    const project = await host(record.workspace)
    const found = (await project.list()).find(item => item.id === deskId)
    return found ? lastTurnFailure((await project.thread(deskId, found.coordinatorId)).events) : undefined
  } catch {
    // No turn yet, or the session is unreadable: nothing to say about the model.
    return undefined
  }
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

  // The model: the coordinator's last turn, or the refusal a Work's thread met.
  const modelError = await coordinatorError(ctx, deskId, input.host)
  const problem = modelProblem(modelError) ?? record.modelOutage?.problem
  if (problem) {
    const { title, fix } = MODEL_PROBLEM_TEXT[problem]
    checks.push({ id: 'model', ok: false, title, detail: modelError ?? record.modelOutage?.detail ?? '', fix })
  } else {
    checks.push(modelError
      ? { id: 'model', ok: false, title: 'Virga could not reach its model', detail: modelError, fix: 'This is often brief: ask Virga again. If it keeps failing, whoever runs this server needs to check the model settings.' }
      : { id: 'model', ok: true, title: 'The model answers' })
  }

  const usage = await ctx.get('desk').usage(deskId).catch(() => undefined)
  if (usage?.cap !== undefined) {
    checks.push(usage.capped
      ? { id: 'usage', ok: false, title: 'This month\'s token cap is used up', detail: `${usage.tokens.toLocaleString('en-US')} of ${usage.cap.toLocaleString('en-US')} tokens used in ${usage.month}.`, fix: 'New Work waits until next month. Raise the monthly cap in Rules to go on now.' }
      : { id: 'usage', ok: true, title: `${Math.round(usage.tokens / usage.cap * 100)}% of this month's tokens used` })
  }

  const balance = await input.balance?.().catch(() => undefined)
  if (balance) checks.push(balanceCheck(balance, input.balanceWarn ?? DEFAULT_BALANCE_WARN))

  // Backups are the server's: said only when they are not being made.
  const backups = await input.backups?.().catch(() => undefined)
  const backup = backups ? backupCheck(backups, input.now?.() ?? Date.now()) : undefined
  if (backup) checks.push(backup)
  const away = await input.away?.(deskId).catch(() => undefined)
  if (away) checks.push(awayCheck(away))

  if (input.commands) {
    const commands = await input.commands()
    checks.push(commands.ok
      ? { id: 'commands', ok: true, title: 'Works can run commands', detail: commands.detail }
      : {
        id: 'commands', ok: false, title: 'Works cannot run commands on this server, so they can answer but not change code or open pull requests',
        detail: commands.detail, fix: 'Whoever runs this server can turn on boxes, or a sandbox the machine supports; until then, ask for answers rather than changes.',
      })
  }

  const sources = (await desk.sources(deskId)).filter(source => source.enabled)
  if (sources.length === 0) checks.push({ id: 'sources', ok: false, title: 'No Source yet', fix: 'Add a GitHub repository (or Slack, mail) on the Sources page.' })
  // A Source that delivered something lately is reached, whatever the public URL looks like (a tunnel, a proxy).
  const heard = await desk.sourcesHeard(deskId).catch((): Record<string, number> => ({}))
  const now = input.now?.() ?? Date.now()
  for (const source of sources) {
    const missing: string[] = []
    for (const name of input.keyFor(source)) if (!await input.secret(record.workspace, name)) missing.push(name)
    checks.push(missing.length
      ? { id: `key:${source.id}`, ok: false, sourceId: source.id, title: `${source.name} has no key to reply with`, detail: missing.join(', '), fix: 'Save the key on the Sources page.' }
      : { id: `key:${source.id}`, ok: true, sourceId: source.id, title: `${source.name} can reply` })
    const listens = ctx.get('sources', false)?.kind(source.kind)?.listens?.(source.config) ?? false
    const reached = (heard[source.id] ?? -Infinity) > now - TROUBLE_WINDOW_MS
    if (source.hookId && !listens && !reached && unreachable(input.publicUrl)) {
      const way = NO_WEBHOOK[source.kind]
      checks.push({
        id: `reach:${source.id}`, ok: false, sourceId: source.id, title: `${source.name} cannot send anything to this server`,
        detail: input.publicUrl ? `this server's address, ${input.publicUrl}, is not reachable from the internet` : 'this server has no address on the internet',
        fix: way?.fix ?? 'Whoever runs this server can give it a public address.',
        ...(way?.label && way.config ? { action: { label: way.label, sourceId: source.id, config: way.config } } : {}),
      })
    }
  }

  const since = (input.now?.() ?? Date.now()) - TROUBLE_WINDOW_MS
  const troubled = (await desk.outbox(deskId, undefined, since)).filter(message => message.status === 'dropped' || (message.status === 'pending' && message.failures >= REPLY_FAILURES_NOTICE))
  if (troubled.length) {
    const last = troubled.reduce((a, b) => (a.queuedAt > b.queuedAt ? a : b))
    checks.push({ id: 'replies', ok: false, title: `${troubled.length} repl${troubled.length === 1 ? 'y' : 'ies'} did not get through`, detail: last.dropped?.reason ?? last.lastError ?? 'failed', fix: 'Check the Source\'s key, then open the Work.' })
  } else {
    checks.push({ id: 'replies', ok: true, title: 'Replies get through' })
  }
  return checks
}
