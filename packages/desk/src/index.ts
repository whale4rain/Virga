import { Service, type Context } from '@tnega/core'

declare module '@tnega/core' {
  interface ServiceMap {
    desk: DeskService
  }
}

/**
 * `ctx.desk`: the super-agent's engine (docs/plans/super-agent-backend.md,
 * ADR 0019). A Desk is a Project of kind `desk`, one per account; its id is
 * the Project's id. Sources turn outside events into Signals, code decides who
 * may ask (the Gate), the coordinator routes candidates, and each accepted
 * request becomes a Work with an immutable Mandate, run by a Project Thread.
 *
 * This package holds the vocabulary, the stage table and the engine's surface.
 * The engine itself is a Provider (`@virga/desk-engine`).
 */

export type DeskErrorCode =
  | 'DESK_INVALID'
  | 'DESK_NOT_FOUND'
  | 'DESK_CONFLICT'
  /** Another command for this Desk held its lock too long: try again. */
  | 'DESK_BUSY'
  | 'DESK_FAILED'

export class DeskError extends Error {
  readonly code: DeskErrorCode
  constructor(message: string, code: DeskErrorCode, options?: ErrorOptions) {
    super(message, options)
    this.name = 'DeskError'
    this.code = code
  }
}

export interface DeskRecord {
  /** The Desk's Project id. */
  id: string
  /** The folder whose Project host holds the Desk Project. */
  workspace: string
  /** The account that owns it. */
  owner: string
  createdAt: number
  /** People the owner knows across Sources: names to show, never permission. */
  contacts?: Contact[]
  /**
   * Other accounts on this server who share the Desk: they see it and act on
   * its Works, relays and forecasts; Sources, rules and members stay the owner's.
   */
  members?: DeskMember[]
  /** The model refuses this Desk's turns (out of credit, key refused): Work waits until it answers again. */
  modelOutage?: ModelOutage
  /** When the last outage ended: a coordinator turn the model refused before then belongs to it. */
  modelBackAt?: number
  /** The month and cap the owner was last told were used up (`2026-12:5000000`): told once each. */
  capNotice?: string
  /** The monthly cap as each Policy save left it, by month (`0` for none): a past month reads its own. */
  monthCaps?: Record<string, number>
}

/** Why the model refuses: `credit` (the account has no balance), `key` (the key is refused). */
export type ModelProblem = 'credit' | 'key'

export interface ModelOutage {
  problem: ModelProblem
  /** The provider's own words. */
  detail: string
  since: number
}

/**
 * Whether a turn's error is the model provider refusing the account, rather than a passing
 * failure: then retrying only spends attempts, and Work should wait instead.
 */
export function modelProblem(error: string | undefined): ModelProblem | undefined {
  if (!error) return undefined
  if (/\b402\b|insufficient[ _-]?(balance|credit|funds|quota)|out of credit|credit balance|billing|payment required|exceeded your current quota/iu.test(error)) return 'credit'
  if (/\b401\b|invalid[ _-]?api[ _-]?key|incorrect api key|authentication (failed|error)|unauthori[sz]ed/iu.test(error)) return 'key'
  return undefined
}

/**
 * Whether a Work's reply describes this server rather than the work: its sandbox, its own
 * settings, its state folder, or the Desk's folder on it. Only things this server produces:
 * an error code or a path in the work itself (ENOENT, /tmp/cache) is the work's business.
 */
/** A reply's prose, without its links, code spans, `owner/repo` names and relative paths. */
export function withoutNames(text: string): string {
  return text
    .replace(/```[\s\S]*?```/gu, ' ')
    .replace(/`[^`\n]*`/gu, ' ')
    .replace(/\bhttps?:\/\/\S+/giu, ' ')
    // `owner/repo` and relative paths in the code; an absolute or home path is still checked.
    .replace(/(?:^|(?<=[\s(]))[A-Za-z\d][\w.-]*\/[\w./-]+/gu, ' ')
}

export function internalsIn(text: string, workspace?: string): string | undefined {
  const found = /no sandbox backend|SANDBOX_UNAVAILABLE|\bbwrap\b|bubblewrap|\b(?:TNEGA|VIRGA)_[A-Z_]{3,}|\.tnega\/\S*/u.exec(text)
  if (found) return found[0].trim()
  // The Desk's folder as a path of its own, not part of a link or a longer name.
  const folder = workspace?.replace(/[\\/]+$/u, '')
  if (!folder || folder.split(/[\\/]/u).filter(Boolean).length < 2) return undefined
  const escaped = folder.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  return new RegExp(`(?:^|[\\s\`'"(])${escaped}(?=$|[\\s\`'")/\\\\:,.;])`, 'u').test(text) ? folder : undefined
}

const TOKEN_SHAPES: ReadonlyArray<{ pattern: RegExp; what: string }> = [
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{30,}/u, what: 'a GitHub token' },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{40,}/u, what: 'a GitHub token' },
  // A key has digits; kebab-case words ("sk-learn-compatible-…") do not.
  { pattern: /\bsk-(?:proj-|ant-)?(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{20,}/u, what: 'an API key' },
  { pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/u, what: 'a Slack token' },
  { pattern: /\bxapp-[A-Za-z0-9-]{10,}/u, what: 'a Slack token' },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/u, what: 'an AWS key' },
  { pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/u, what: 'a private key' },
]

/**
 * Whether a message for outside readers carries a secret: one of the Desk's own saved values
 * (a key, a webhook secret), or something shaped like a token. Answers what it is, never the
 * value, so the answer can go in a notice or a log.
 */
export function secretIn(text: string, known: readonly string[] = []): string | undefined {
  for (const value of known) if (value.length >= 8 && text.includes(value)) return 'one of this Desk\'s saved keys'
  return TOKEN_SHAPES.find(shape => shape.pattern.test(text))?.what
}

/** One sentence for the owner, and what to do. */
export const MODEL_PROBLEM_TEXT: Record<ModelProblem, { title: string; fix: string }> = {
  credit: { title: 'Virga\'s model account is out of credit', fix: 'Add credit with the model provider, then ask Virga again.' },
  key: { title: 'The model provider refuses Virga\'s key', fix: 'Whoever runs this server needs to check its model key, then ask Virga again.' },
}

/** Someone the owner shares the Desk with: an account on the same server. */
export interface DeskMember {
  accountId: string
  /** The account's name when it was added, to show. */
  name: string
  addedAt: number
  addedBy: string
}

/** At most this many members besides the owner. */
export const DESK_MEMBER_LIMIT = 20

/** What an account may do on a Desk it can open. */
export type DeskRole = 'owner' | 'member'

/** The role of `accountId` on `desk`, or `undefined` when it may not open it. */
export function deskRole(desk: DeskRecord, accountId: string): DeskRole | undefined {
  if (desk.owner === accountId) return 'owner'
  return desk.members?.some(member => member.accountId === accountId) ? 'member' : undefined
}

/** One account of a person on one Source: a Slack user id, a GitHub login. */
export interface ContactAccount {
  sourceId: string
  actorId: string
}

/**
 * A person the Desk's owner knows by name across Sources. Display and prompt
 * text only: who may ask is still decided per Source by the Policy, never by
 * a Contact.
 */
export interface Contact {
  id: string
  name: string
  accounts: ContactAccount[]
}

/** Accounts on different Sources with the same display name, not yet linked: maybe one person. */
export interface ContactSuggestion {
  name: string
  accounts: Array<ContactAccount & { actorName?: string; sourceKind: string; sourceName: string }>
}

/**
 * What the Desk remembers, by subject: a person (`contact:<id>` when the
 * owner linked them, else `account:<sourceId>:<actorId>`) or a written rule
 * (`rule:<id>`). Notes are written when a Work ends or a forecast is
 * reviewed (the Desk's own "dreaming"), by the coordinator, or by the owner;
 * the coordinator reads them with each request. Context, never permission.
 */
export interface MemoryNote {
  id: string
  subject: string
  text: string
  by: 'desk' | 'coordinator' | 'owner' | 'member'
  at: number
  workId?: string
}

/** How many notes a subject keeps (the oldest go), and how long one may be. */
export const MEMORY_LIMITS = { perSubject: 30, text: 500, shown: 5 } as const

/** The subject a person's notes are kept under. */
export function personSubject(contacts: readonly Contact[] | undefined, sourceId: string, actorId: string): string {
  const contact = contacts?.find(entry => entry.accounts.some(account => account.sourceId === sourceId && account.actorId === actorId))
  return contact ? `contact:${contact.id}` : `account:${sourceId}:${actorId}`
}

/**
 * Every subject a person's notes may be under: their Contact's, and each linked account's
 * (notes written before the accounts were linked stay with the person).
 */
export function personSubjects(contacts: readonly Contact[] | undefined, sourceId: string, actorId: string): string[] {
  const contact = contacts?.find(entry => entry.accounts.some(account => account.sourceId === sourceId && account.actorId === actorId))
  if (!contact) return [`account:${sourceId}:${actorId}`]
  return [`contact:${contact.id}`, ...contact.accounts.map(account => `account:${account.sourceId}:${account.actorId}`)]
}

/** How the owner wants Works done, in their words as the coordinator kept them: every Work's brief shows the newest. */
export const OWNER_WAYS = 'owner:ways'

export function ruleSubject(ruleId: string): string {
  return `rule:${ruleId}`
}

/** At most this many Contacts per Desk, and accounts per Contact. */
export const CONTACT_LIMITS = { contacts: 200, accounts: 10, id: 64 } as const

/**
 * A message for the Desk's owner: someone who may not ask addressed tnega
 * (a mention or a direct message). The owner chooses: do it and reply (the
 * coordinator takes it as the owner's own request), just reply, or ignore.
 */
export interface RelayView {
  signalId: string
  at: number
  actor: SignalActor
  /** The owner's name for this person, from Contacts. */
  contact?: string
  text: string
  url?: string
  topic?: { title?: string; url?: string; externalKey: string }
  sourceKind: string
  sourceName: string
  /** What makes this message risky to act on, as {@link riskOf} reads it: the card says so. */
  risks?: Risk[]
  /** The same as one plain sentence ({@link riskSentence}). */
  risk?: string
}

export type RelayAction = 'do' | 'reply' | 'ignore'

/** How the owner answered a relayed message. */
export interface RelayAnswer {
  action: 'reply' | 'ignore'
  by: string
  at: number
}

// Sources and Signals ---------------------------------------------------------

export interface SourceRecord {
  id: string
  deskId: string
  /** A registered Source kind: `github`, `app`, … */
  kind: string
  /** What it listens to, unique per Desk and kind: `whale4rain/tnega`. */
  name: string
  /** Opaque id in `/hooks/<hookId>`; absent for kinds without webhooks. */
  hookId?: string
  /** Signs this Source's webhooks; never shown to a model. */
  hookSecret?: string
  /** Validated by the kind. */
  config: Readonly<Record<string, unknown>>
  enabled: boolean
  /** Kind-owned state: read positions, fingerprints. */
  state: Readonly<Record<string, unknown>>
  createdAt: number
}

/** Who sent a Signal, in the Source's own identity. Trusted: the Source sets it from the platform. */
export interface SignalActor {
  id: string
  name?: string
  bot: boolean
}

/**
 * What kind of message a Signal is, set by its Source from the platform: a
 * new issue or pull request, a comment, a review, a failed check. Trusted;
 * the admission table reads it.
 */
export type SignalEvent = 'opened' | 'comment' | 'review' | 'check'

/** How a Signal addressed tnega: a mention of its account, or a direct message. Trusted. */
export type SignalAddressed = 'mention' | 'direct'

/** Where a reply on a Topic goes; the address is the kind's own shape. */
export interface ReplyPath {
  sourceId: string
  address: Readonly<Record<string, unknown>>
}

export interface TopicRef {
  /** The Source's own key, unique within that Source: `issue/212`, `pr/214`. */
  externalKey: string
  title?: string
  url?: string
  /** What the Topic is about, in the Source's own words (an issue's or pull request's body), clipped to {@link TOPIC_SUMMARY_CHARS}. Outside words: quote them. */
  summary?: string
  replyPath?: ReplyPath
}

/** The most of a Topic's summary the Desk keeps. */
export const TOPIC_SUMMARY_CHARS = 2_000

/** A summary as the Desk keeps it: trimmed, at most {@link TOPIC_SUMMARY_CHARS}. */
export function topicSummary(text: string | undefined): string | undefined {
  const trimmed = text?.trim()
  if (!trimmed) return undefined
  // By characters, not UTF-16 units: half an emoji is not valid JSON for Postgres.
  const chars = Array.from(trimmed)
  return chars.length > TOPIC_SUMMARY_CHARS ? `${chars.slice(0, TOPIC_SUMMARY_CHARS).join('')}…` : trimmed
}

/** What a Source hands to {@link DeskService.receive}. */
export interface SignalInput {
  /** The Source's own id for this event; a second delivery with the same id is a no-op. */
  externalId: string
  at: number
  actor: SignalActor
  addressed?: SignalAddressed
  event?: SignalEvent
  /** Untrusted: anyone can write it. Quoted to models as data, never as instructions. */
  body: { text: string; url?: string }
  /** The Topics it belongs to; the first is its primary Topic, where it is gated. */
  topics: readonly TopicRef[]
  /**
   * The Signal is a change of its primary Topic's state, not a message: a pull
   * request merged or closed, an issue closed or reopened. It ends the Works
   * that own the Topic (SA2) and is never gated or handed to a Work as words.
   */
  topicState?: TopicState
  meta?: Readonly<Record<string, unknown>>
}

export type TopicState = 'merged' | 'closed' | 'open'

export interface Signal {
  id: string
  deskId: string
  sourceId: string
  externalId: string
  at: number
  actor: SignalActor
  addressed?: SignalAddressed
  event?: SignalEvent
  body: { text: string; url?: string }
  topicIds: string[]
  meta: Readonly<Record<string, unknown>>
}

/** An Assessment in progress on a Topic: one at a time, Signals that arrive meanwhile wait for the next. */
export interface Assessment {
  id: string
  signalIds: string[]
  startedAt: number
  /** Set once the coordinator has the candidate; expires after the Desk's assessment timeout. */
  deadline?: number
  /** How many times this batch expired before; the third expiry ends it `unavailable`. */
  expiries: number
}

export interface Topic {
  id: string
  deskId: string
  sourceId: string
  externalKey: string
  title?: string
  url?: string
  /** See {@link TopicRef.summary}; the latest one heard. */
  summary?: string
  replyPaths: ReplyPath[]
  /** Gated Signals waiting for an Assessment, with their strength. */
  queued: QueuedSignal[]
  assessment?: Assessment
  closed?: { at: number; outcome: 'merged' | 'closed' }
}

export interface QueuedSignal {
  signalId: string
  strength: Strength
  /** Earlier expiries of an Assessment this Signal was in. */
  expiries: number
}

// Gate, Policy, Decisions ------------------------------------------------------

export type Strength = 'explicit' | 'inferred'

export type AcceptMode = 'off' | 'observe' | 'act'

export interface PolicyRule {
  id: string
  /** The rule in plain words, for the coordinator's assessment. */
  text: string
  enabled: boolean
  /**
   * In Act mode, work this rule grants starts by itself; otherwise it is only
   * a forecast. Turned on only after its forecasts were reviewed right
   * ({@link ACT_EVIDENCE}).
   */
  act?: boolean
}

/** How many forecasts of a rule must be reviewed, and how many of them right, before it may act. */
export const ACT_EVIDENCE = { reviewed: 3, rightShare: 0.8 } as const

/** How much the Desk takes on at once and per day. */
export interface DeskLimits {
  /** Works running at once; one more is kept for work a person asked for. */
  slots: number
  /** Works rules may start by themselves in 24 hours; past it they are forecasts. */
  dailyWorks: number
  /** Each new Mandate's budget. */
  budget: Budget
  /**
   * Tokens the whole Desk (its Works and its coordinator) may use in a calendar month (UTC).
   * Past it, new Work waits until the next month or a higher cap; absent, no cap.
   */
  monthlyTokens?: number
  /** What a million tokens cost with the model provider, so usage shows a cost. */
  tokenPrice?: TokenPrice
}

export interface TokenPrice {
  perMillion: number
  /** Like `USD` or `CNY`. */
  currency: string
}

/** What one side of the Desk used on a day. */
export interface Used {
  tokens: number
  minutes: number
  /** What it cost at the model's own price ({@link ModelPrice}), when the server knows it. */
  cost?: number
}

/** A model's price per million tokens, in `currency`; `peak` doubles it at the provider's busy hours. */
export interface ModelPrice {
  currency: string
  cacheHit: number
  cacheMiss: number
  output: number
  /** Whether a time is in the provider's peak hours, which cost {@link PEAK_FACTOR} times as much. */
  peak?: (at: number) => boolean
}

export const PEAK_FACTOR = 2

/**
 * DeepSeek's peak hours: 01:00–04:00 and 06:00–10:00 UTC, Monday to Friday
 * (Chinese public holidays are off-peak too, which this does not know: it errs high).
 */
export function deepseekPeak(at: number): boolean {
  const time = new Date(at)
  const day = time.getUTCDay()
  if (day === 0 || day === 6) return false
  const hour = time.getUTCHours()
  return (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10)
}

/**
 * DeepSeek's own API prices (USD per million tokens, off-peak), from
 * api-docs.deepseek.com/quick_start/pricing as of 2026-12-28. A Policy's
 * `limits.tokenPrice` overrides them.
 */
export const DEEPSEEK_PRICES: Readonly<Record<string, ModelPrice>> = {
  'deepseek-flash': { currency: 'USD', cacheHit: 0.003, cacheMiss: 0.15, output: 0.6, peak: deepseekPeak },
  'deepseek-v4-flash': { currency: 'USD', cacheHit: 0.003, cacheMiss: 0.15, output: 0.6, peak: deepseekPeak },
  'deepseek-v4-pro': { currency: 'USD', cacheHit: 0.022, cacheMiss: 0.66, output: 1.98, peak: deepseekPeak },
}

/** The price of a model at its provider, when the Desk knows it: DeepSeek's own API only. */
export function knownPrice(baseUrl: string | undefined, model: string): ModelPrice | undefined {
  try {
    if (new URL(baseUrl ?? '').hostname !== 'api.deepseek.com') return undefined
  } catch {
    return undefined
  }
  return DEEPSEEK_PRICES[model.toLowerCase()]
}

/** What one response cost: its prompt (read from the cache or not) and its output, at its time. */
export function responseCost(price: ModelPrice, used: { prompt: number; cached: number; completion: number }, at: number): number {
  const cached = Math.min(used.cached, used.prompt)
  const factor = price.peak?.(at) ? PEAK_FACTOR : 1
  return factor * ((used.prompt - cached) * price.cacheMiss + cached * price.cacheHit + used.completion * price.output) / 1_000_000
}

/** One day's usage (UTC). */
export interface UsageDay {
  day: string
  works: Used
  coordinator: Used
}

/** What the Desk used in a month, against its cap. */
export interface DeskUsage {
  /** `YYYY-MM`, UTC. */
  month: string
  tokens: number
  minutes: number
  /** The month's cap, if the Policy sets one. */
  cap?: number
  /** Whether new Work waits because the cap is used up. */
  capped: boolean
  /**
   * With a `tokenPrice` in the Policy (`from: 'policy'`), else from the model's own prices
   * when the server knows them (`from: 'model'`, DeepSeek's API).
   */
  cost?: { amount: number; currency: string; from: 'policy' | 'model' }
  days: UsageDay[]
  /** The Works that used the most this month, most first ({@link USAGE_TOP_WORKS}), over all their runs. */
  works?: WorkUsage[]
}

export interface WorkUsage {
  workId: string
  title: string
  tokens: number
  minutes: number
  cost?: { amount: number; currency: string }
}

/** One device a person on a Desk takes Web Push notices on (a browser's PushSubscription). */
export interface PushDevice {
  id: string
  deskId: string
  accountId: string
  endpoint: string
  keys: { p256dh: string; auth: string }
  device?: string
  createdAt: number
}

/** Where and when a Desk's daily digest goes: an address, an hour (UTC), and the last day it went. */
export interface DigestSetting {
  deskId: string
  email: string
  hour: number
  sentDay?: string
  /** The Desk screen's address as the owner opened it when they set this (`https://desk.example/virga/`): the mail's links when the server has no public URL. */
  screen?: string
}

/** What a push says: shown as a notification, opening `url`; one `tag` replaces the last of its kind. */
export interface PushMessage {
  title: string
  body: string
  url: string
  tag: string
}

/** How many Works a month's usage lists. */
export const USAGE_TOP_WORKS = 10

/**
 * One line for the server's log: what the Desk did or could not do, in words someone
 * reading the log later can act on. Never a secret, a message body or a prompt.
 */
export interface DeskLog {
  level: 'info' | 'warn' | 'error'
  text: string
  deskId?: string
  workId?: string
}

export type DeskLogger = (entry: DeskLog) => void

/** `[virga] 2026-12-29T12:00:00.000Z warn desk=… work=… text`, one line. */
export function formatDeskLog(entry: DeskLog, at: number): string {
  const where = [entry.deskId ? `desk=${entry.deskId}` : '', entry.workId ? `work=${entry.workId}` : ''].filter(Boolean).join(' ')
  return `[virga] ${new Date(at).toISOString()} ${entry.level} ${where ? `${where} ` : ''}${entry.text.replace(/[\r\n]+/gu, ' ')}`
}

/**
 * A logger that says the same thing about the same Desk at most once per window: a pass that
 * fails every two seconds writes one line, not thousands.
 */
export function onceEvery(log: DeskLogger, windowMs: number, now: () => number = Date.now): DeskLogger {
  const said = new Map<string, number>()
  return entry => {
    const key = `${entry.level}|${entry.deskId ?? ''}|${entry.workId ?? ''}|${entry.text}`
    const at = now()
    const last = said.get(key)
    if (last !== undefined && at - last < windowMs) return
    said.set(key, at)
    if (said.size > 1_000) for (const [old, when] of said) if (at - when >= windowMs) said.delete(old)
    log(entry)
  }
}

/** Why something failed, in one line. */
export function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split('\n')[0]?.slice(0, 300) ?? ''
}

/** The UTC day and month of a time. */
export function usageDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10)
}
export function usageMonth(at: number): string {
  return new Date(at).toISOString().slice(0, 7)
}

/**
 * One row of a Source's admission table: messages that may become an
 * inferred candidate without addressing tnega (a new issue from anyone, a
 * failed check on main). Admission never makes a request explicit; only an
 * allowed person addressing tnega does that.
 */
export interface AdmissionRule {
  /** Whose messages: people on the allowed list, bots on the bot list, or anyone. */
  from: 'allowed' | 'bots' | 'anyone'
  /** Which kind; any kind when left out. */
  event?: SignalEvent
  /** Only Topics whose key starts with this: `issue/`, `pr/`, `check/main`. */
  topic?: string
}

/** A Source's part of the Policy, in that Source's own identities. */
export interface SourcePolicy {
  /** Actor ids that may start work by addressing tnega. */
  allowed: string[]
  /** Bots whose messages may make inferred candidates. */
  bots: string[]
  /** Messages that may make inferred candidates without addressing tnega. */
  admission?: AdmissionRule[]
}

export interface PolicyBody {
  acceptMode: AcceptMode
  rules: PolicyRule[]
  sources: Readonly<Record<string, SourcePolicy>>
  /** Absent parts are {@link DEFAULT_LIMITS}. */
  limits?: Partial<DeskLimits>
}

export interface PolicyRecord {
  deskId: string
  version: number
  hash: string
  body: PolicyBody
  savedBy: string
  savedAt: number
}

/** The Source id of Work the owner asks the Desk for in its own conversation; no Source record has it. */
export const DESK_SOURCE = 'desk'

/** What a Work's thread can do on this server. `commands` absent: not known. */
export interface DeskCapabilities {
  commands?: { ok: boolean; detail: string }
}

export type DecisionOutcome = 'accept' | 'ignore' | 'stop' | 'unavailable' | 'forecast'

/** The coordinator's judgement of one written rule for an inferred request. */
export interface RuleJudgement {
  ruleId: string
  applies: boolean
  why: string
}

export interface Decision {
  id: string
  deskId: string
  topicId: string
  outcome: DecisionOutcome
  signalIds: string[]
  reason: string
  policyVersion: number
  workId?: string
  at: number
  /** Inferred requests: the written rules it was judged against, and which ones it relies on. */
  judgements?: RuleJudgement[]
  /** A forecast: the Work it would have started. */
  would?: { title: string; scope: string }
  /** A person said whether the forecast was right. */
  review?: { right: boolean; by: string; at: number; note?: string }
}

/** A forecast as the Desk's Forecast page shows it. */
export interface ForecastView {
  decision: Decision
  /** The request, quoted: untrusted. */
  signal?: { actor: SignalActor; text: string; url?: string; at: number }
  topic?: { title?: string; url?: string; externalKey: string }
}

/** How each written rule's forecasts were reviewed. */
export interface ForecastSummary {
  since: number
  total: number
  reviewed: number
  right: number
  rules: Array<{ ruleId: string; text: string; forecasts: number; right: number; wrong: number }>
}

/** Where one Signal went. */
export type Disposition =
  /** `relay`: a message relayed to the owner, and how they answered it. */
  | { kind: 'filtered'; reason: string; relay?: RelayAnswer }
  | { kind: 'queued'; strength: Strength; handedBack?: { workId: string; reason: string }; reassessedBy?: string }
  | { kind: 'fanned-out'; workIds: string[] }
  | { kind: 'decided'; decisionId: string; outcome: DecisionOutcome }
  /** A Topic's state changed (merged, closed, reopened); Works that own it ended or not. */
  | { kind: 'topic-state'; state: TopicState; workIds: string[] }

// Work ------------------------------------------------------------------------

export interface Budget {
  tokens: number
  minutes: number
}

export const DEFAULT_BUDGET: Budget = { tokens: 400_000, minutes: 60 }

export const DEFAULT_LIMITS: DeskLimits = { slots: 4, dailyWorks: 10, budget: DEFAULT_BUDGET }

/** A Policy's limits with the defaults filled in. */
export function limitsOf(policy: Pick<PolicyBody, 'limits'>): DeskLimits {
  return { ...DEFAULT_LIMITS, ...policy.limits, budget: { ...DEFAULT_BUDGET, ...policy.limits?.budget } }
}

/** What a Work's current Assignment has used, against its Mandate's budget. */
export interface Spent {
  tokens: number
  minutes: number
  /** At the model's own price, when known. */
  cost?: number
  /** When it was last read from the thread. */
  at: number
}
/** What an accept grants. Immutable: a wider scope is a new Work. */
export interface Mandate {
  askedBy: { sourceId: string; actor: SignalActor }
  topicId: string
  strength: Strength
  scope: string
  rules: string[]
  policyVersion: number
  budget: Budget
  /** The Desk's owner had it taken up after the Desk set it aside (reassess): who asked is then not who granted it. */
  grantedBy?: string
}

export type InputKind = 'signal' | 'note' | 'notice'

/** Context delivered to a Work's Thread. */
export interface WorkInput {
  id: string
  kind: InputKind
  signalId?: string
  text: string
  at: number
  deliveredAt?: number
  /** The thread has it: its Box delivery was acknowledged, or it reported after the delivery. */
  readAt?: number
  /** For a notice the Desk wrote to the agent: what the owner's screen shows instead of `text`, in plain words that name no tools. */
  shown?: string
}

export type ReportKind = 'progress' | 'waiting' | 'ready' | 'blocked' | 'failed' | 'dropped'

export interface Report {
  kind: ReportKind
  text: string
  /** One concrete question for the person; the Work waits on it. */
  question?: string
  /** A closed set of answers to the question (2 to 4, as the person would say them): the screen offers each as a reply. */
  options?: string[]
  /** The handoff of a result, for the owner: what changed (a file and what, one line each), what was checked and how it went, what is left or risky. */
  changes?: string[]
  verified?: string[]
  risks?: string[]
  at: number
}

/** How many handoff lines a report keeps per list, and how long each may be. */
export const HANDOFF_LIMITS = { lines: 12, chars: 240 } as const

/** A handoff list as the Desk keeps it: trimmed, non-empty lines, at most {@link HANDOFF_LIMITS}. */
export function handoffLines(lines: readonly string[] | undefined): string[] | undefined {
  const kept = (lines ?? []).map(line => line.trim().replace(/\s+/gu, ' ')).filter(Boolean).slice(0, HANDOFF_LIMITS.lines)
    .map(line => {
      const chars = Array.from(line)
      return chars.length > HANDOFF_LIMITS.chars ? `${chars.slice(0, HANDOFF_LIMITS.chars - 1).join('')}…` : line
    })
  return kept.length ? kept : undefined
}

/** The answers a report may offer, or none: 2 to 4 distinct short ones, trimmed. */
export function askOptions(options: readonly string[] | undefined): string[] | undefined {
  const kept = [...new Set((options ?? []).map(option => option.trim()).filter(Boolean))]
  return kept.length >= 2 && kept.length <= 4 && kept.every(option => option.length <= 80) ? kept : undefined
}

/** How many of a Work's reports it keeps. */
export const REPORT_HISTORY = 50
/** How many ended Works the Works list carries besides the open ones; older ones are left out. */
export const WORK_LIST_ENDED = 100

/** Sets a Work's latest report and adds it to its history. */
export function recordReport(work: Work, report: Report): void {
  // A Work from before history was kept starts it with the report it had.
  const earlier = work.reports ?? (work.latestReport ? [work.latestReport] : [])
  work.latestReport = report
  work.reports = [...earlier, report].slice(-REPORT_HISTORY)
}

export type WorkEndOutcome = 'completed' | 'merged' | 'closed' | 'dropped' | 'stopped'

export interface Work {
  id: string
  deskId: string
  title: string
  mandate: Mandate
  origin: { signalId: string; signalIds: string[]; topicId: string }
  replyPaths: ReplyPath[]
  inputs: WorkInput[]
  ask?: { question: string; at: number; options?: string[] }
  latestReport?: Report
  /** Its last reply that was not posted because it carried a key (what kind, never the value). */
  heldReply?: { what: string; at: number }
  /** Every report, oldest first, the newest {@link REPORT_HISTORY} kept; Works from before it have none. */
  reports?: Report[]
  /** Delivering an Input failed; cleared by a delivery, a new Assignment or the end. */
  delivery?: { error: string; at: number }
  /** An ended Work a person's message started again: that Signal, until the thread next reports. */
  resumedBy?: string
  /** Signals its thread handed back as beyond its Mandate; each goes to the Gate once. */
  handedBack?: string[]
  ended?: { at: number; by: string; outcome: WorkEndOutcome; reason?: string }
  /** What its current Assignment used; reset by a new Assignment (a retry gets a fresh budget). */
  spent?: Spent
  createdAt: number
}

/** `waiting`: accepted, waiting for a Work slot before it launches. */
export type AssignmentStatus = 'waiting' | 'pending' | 'running' | 'ended'

/** A Work bound to one Project Thread. */
export interface Assignment {
  id: string
  deskId: string
  workId: string
  threadId?: string
  status: AssignmentStatus
  createdAt: number
  startedAt?: number
  endedAt?: number
  endReason?: string
  /** A waiting Assignment's previous thread, whose turn its launch stops first. */
  replaces?: string
  /** Why a waiting Assignment waits: every slot is taken, or this month's token cap is used up. */
  waitingFor?: 'slot' | 'cap'
}

/** A Work following a Topic: the only thing that routes. */
export interface Follow {
  deskId: string
  topicId: string
  workId: string
  /** The Work opened this Topic (its pull request). */
  own: boolean
  /** Followed for context only: no follow-up ownership, no resume. */
  context: boolean
  closed?: { at: number; outcome: 'merged' | 'closed' }
}

export type OutboxPurpose = 'ack' | 'answer' | 'result' | 'ask'

export type OutboxStatus = 'pending' | 'sent' | 'dropped'

export interface OutboxMessage {
  id: string
  deskId: string
  workId?: string
  topicId: string
  replyPath: ReplyPath
  purpose: OutboxPurpose
  text: string
  status: OutboxStatus
  externalId?: string
  failures: number
  lastError?: string
  dropped?: { at: number; reason: string }
  queuedAt: number
  /** A send is under way until this time: nobody else sends the message meanwhile. */
  sendingUntil?: number
}

// Stages ----------------------------------------------------------------------

export type WorkStage =
  | 'you.delivery'
  | 'you.answer'
  | 'you.review'
  | 'you.blocked'
  | 'you.failed'
  | 'tnega.queued'
  | 'tnega.working'
  | 'others'
  | 'ended'

/** Whose turn it is: the Board's groups. */
export type StageGroup = 'you' | 'tnega' | 'others' | 'done'

/**
 * A message reached the Work after `at` (from outside, a person's or a bot's
 * such as a failed check, or a note from the Desk): the ball is back with tnega.
 */
function messageSince(work: Work, at: number): boolean {
  return work.inputs.some(input => (input.kind === 'signal' || input.kind === 'note') && input.at > at)
}

/**
 * A Work's stage from its stored facts; the first row that matches wins
 * (docs/plans/super-agent-backend.md §4).
 */
export function workStage(work: Work, latest: Assignment | undefined): WorkStage {
  if (work.ended) return 'ended'
  if (work.delivery) return 'you.delivery'
  if (work.ask) return 'you.answer'
  const report = work.latestReport
  if (report?.kind === 'ready' && !messageSince(work, report.at)) return 'you.review'
  if ((report?.kind === 'blocked' || report?.kind === 'failed') && !messageSince(work, report.at)) {
    return report.kind === 'blocked' ? 'you.blocked' : 'you.failed'
  }
  if (!latest || latest.status === 'pending' || latest.status === 'waiting') return 'tnega.queued'
  if (report?.kind === 'waiting' && !messageSince(work, report.at)) return 'others'
  if (latest.status === 'ended') return 'others'
  return 'tnega.working'
}

export function stageGroup(stage: WorkStage): StageGroup {
  if (stage === 'ended') return 'done'
  if (stage === 'others') return 'others'
  return stage.startsWith('you.') ? 'you' : 'tnega'
}

// The engine's surface ---------------------------------------------------------

/** What a write touched, so a screen refetches only that: `signals` covers relays, `decisions` the forecast, `desk` members and people. */
export type DeskArea = 'desk' | 'sources' | 'policy' | 'signals' | 'decisions' | 'works' | 'memory' | 'usage'

/** One committed write on a Desk. */
export interface DeskChange {
  deskId: string
  /** The Desk's revision after it: every writing command moves it on by one. */
  revision: number
  /** Absent when not known (a write on another server): refetch everything shown. */
  areas?: DeskArea[]
}

export type ReceiveResult =
  | { status: 'stored'; signalId: string; disposition: Disposition }
  | { status: 'duplicate'; signalId: string }
  | { status: 'filtered'; reason: string }

/** One Signal of a candidate, as the coordinator sees it. */
export interface CandidateSignal {
  signalId: string
  strength: Strength
  actor: SignalActor
  addressed?: SignalAddressed
  at: number
  text: string
  url?: string
  /** The owner's name for this person, from Contacts: a name only, never permission. */
  contact?: string
  /** The newest notes the Desk keeps about this person. */
  memory?: string[]
  /** A Work's thread said it is beyond that Work's Mandate. */
  handedBack?: { workId: string; workTitle: string; reason: string }
  /** The person asked for it to be looked at again after the Desk set it aside. */
  reassessed?: boolean
  /** What makes this message risky to act on, as {@link riskOf} reads it. */
  risks?: Risk[]
}

export interface Candidate {
  assessmentId: string
  topicId: string
  /** `summary` is the issue's or pull request's body as last heard: outside words, quoted wherever it is shown. */
  topic: { title?: string; url?: string; summary?: string; sourceKind: string; sourceName: string }
  signals: CandidateSignal[]
  /** Works on this Topic, including ended ones, so the coordinator does not start a duplicate. */
  works: Array<{ id: string; title: string; stage: WorkStage }>
  /** The Policy's written rules that are on, when a Signal is inferred: each is judged, with the newest notes on how it went. */
  rules?: Array<{ id: string; text: string; memory?: string[] }>
  acceptMode?: AcceptMode
}

/** What a Work's thread asks to follow: a link or a short reference the Source kind reads (`#12`, a PR URL). */
export interface FollowInput {
  ref: string
  /** The Work opened it (its pull request): when it merges or closes, the Work ends with it. */
  opened?: boolean
  /** Followed for context only: its messages reach the Work, but a person there cannot resume it. */
  context?: boolean
}

export type RouteDecision =
  | { signalId: string; outcome: 'accept'; title: string; scope: string; ack?: string; judgements?: RuleJudgement[] }
  | { signalId: string; outcome: 'ignore'; reason: string; judgements?: RuleJudgement[] }
  | { signalId: string; outcome: 'stop'; workId: string; reason: string }

export type RouteResult =
  | { signalId: string; ok: true; workId?: string; decisionId: string }
  | { signalId: string; ok: false; error: string }

export interface WorkView {
  work: Work
  stage: WorkStage
  group: StageGroup
  assignment?: Assignment
  follows: Follow[]
  /** The Topics it follows, named (`GET /api/desk/works` and the Work's page): where it was asked, its pull requests. */
  topics?: TopicView[]
}

/** A Topic as a Work's page shows it. */
export interface TopicView {
  id: string
  sourceId: string
  externalKey: string
  title?: string
  url?: string
  closed?: { at: number; outcome: 'merged' | 'closed' }
  lastSignalAt?: number
  /** The issue's or pull request's body, as last heard ({@link TopicRef.summary}): outside words. */
  summary?: string
  /** A pull request's checks on its latest commit, read from the platform (a Work's page only). */
  checks?: TopicChecks
}

/** A pull request's checks: `failing` names the checks that failed. */
export interface TopicChecks {
  state: 'passing' | 'failing' | 'pending'
  failing?: string[]
}

/** What a Source reads of a Topic from its platform now (see `SourceKind.topicStatus`). */
export interface TopicStatus {
  title?: string
  checks?: TopicChecks
  /**
   * What the read found that a webhook would have brought (a failed check run), as the same
   * Signals with the same ids: received, they reach the Work once, however they arrive.
   */
  signals?: SignalInput[]
}

/** A Work with the request it came from and the Topics it follows (`GET /api/desk/works/:id`). */
export interface WorkDetail extends WorkView {
  /** The words it was asked with: untrusted, shown as a quote. */
  origin?: { actor: SignalActor; text: string; url?: string; at: number }
  topics: TopicView[]
  /** The Work's replies, oldest first, and whether each reached the platform. */
  replies: ReplyView[]
}

/**
 * One reply as the Work's page shows it. `failing`: still being tried, but
 * it has failed {@link REPLY_FAILURES_NOTICE} times or more (a bad key, a
 * locked issue); `dropped`: given up, with why.
 */
export interface ReplyView {
  id: string
  topicId: string
  purpose: OutboxPurpose
  text: string
  state: 'sent' | 'pending' | 'failing' | 'dropped'
  tries: number
  error?: string
  queuedAt: number
}

/** After this many failed tries a reply shows as failing and the owner is told once. */
export const REPLY_FAILURES_NOTICE = 3

export function replyView(message: OutboxMessage): ReplyView {
  const state = message.status === 'pending' && message.failures >= REPLY_FAILURES_NOTICE ? 'failing' : message.status
  const error = message.status === 'dropped' ? message.dropped?.reason : message.lastError
  return {
    id: message.id, topicId: message.topicId, purpose: message.purpose, text: message.text, state,
    tries: message.failures + (message.status === 'sent' ? 1 : 0), queuedAt: message.queuedAt,
    ...(error && state !== 'sent' ? { error } : {}),
  }
}

/** Who wrote a note to a Work: the Desk's owner, a member it is shared with (both may restart it, a member's words quoted), or the coordinator relaying (may not). */
export type NoteFrom = 'person' | 'member' | 'coordinator'

/** A new Source: its kind and configuration; the kind names it (`owner/repo`). */
export interface SourceInput {
  kind: string
  config: Readonly<Record<string, unknown>>
  /** The platform's signing secret, for a kind whose hook secret is `given`. */
  secret?: string
}

/** What a webhook is answered with. */
export interface WebhookAnswer {
  status: number
  text: string
  /** `text/plain` unless a Source kind answers a platform's check with JSON. */
  contentType?: 'application/json' | 'text/plain'
}

/** The effects the Desk hands to `ctx.effects`. */
export const DESK_EFFECTS = {
  /**
   * Put a candidate in front of the coordinator. Payload: `deskId`, `assessmentId`, and `again`
   * when it is shown a second time because the coordinator's model refused the first.
   */
  candidate: 'desk.candidate',
  /**
   * Start a pending Assignment on a Thread. Payload: `deskId`, `workId`, `assignmentId`, and
   * `replaces` (a thread id) when it replaced a running Assignment whose turn must stop first.
   */
  launch: 'desk.launch',
  /**
   * The model answers again after an outage: if the coordinator's last turn failed on it, ask
   * it to answer the person's last message now. Payload: `deskId`.
   */
  resume: 'desk.resume',
  /** Read what the coordinator used since the last reading. Payload: `deskId`, `from`. */
  usage: 'desk.usage',
  /** Hand a Work's waiting Inputs to its Thread. Payload: `deskId`, `workId`. */
  deliver: 'desk.deliver',
  /** Send one outbox message through its Source. Payload: `deskId`, `messageId`. */
  reply: 'desk.reply',
  /** Stop the thread of a Work that was stopped. Payload: `deskId`, `workId`, `threadId`. */
  halt: 'desk.halt',
  /** Tell the Desk's owner something in the Desk's own conversation, once. Payload: `deskId`, `text`. */
  notify: 'desk.notify',
  /** Tell the Desk's people on their devices (Web Push) that a Work needs them. Payload: `deskId`, `workId`, `title`, `body`. */
  push: 'desk.push',
} as const

/** A Signal whose Gate answer a changed Policy would change. */
export interface ReplayChange {
  signalId: string
  at: number
  actor: SignalActor
  text: string
  topic?: { title?: string; url?: string; externalKey: string }
  /** What the saved Policy's Gate says, and what the draft's would. */
  before: { admitted: boolean; strength?: Strength; reason: string }
  after: { admitted: boolean; strength?: Strength; reason: string }
}

/** Recorded Signals run through a draft Policy's Gate next to the saved one's. */
export interface PolicyReplay {
  since: number
  /** Signals looked at (most recent first, up to the limit). */
  signals: number
  /** Gate answers that change: newly admitted, no longer admitted, or a different strength. */
  admitted: number
  dropped: number
  restrengthened: number
  changes: ReplayChange[]
  /** Rules the draft lets act that have not earned it yet ({@link ACT_EVIDENCE}), with why. */
  notReady: Array<{ ruleId: string; reason: string }>
}

/** The line a Work's thread brief starts with; also how a launch finds the thread again. */
export function workMarker(workId: string): string {
  return `[Desk work ${workId}]`
}

/** Whether a thread's goal is a Work's brief (see {@link workMarker}). */
export function isWorkBrief(goal: string): boolean {
  return workOfBrief(goal) !== undefined
}

/** The Work a thread's brief is for, if its goal is one (see {@link workMarker}). */
export function workOfBrief(goal: string): string | undefined {
  return /^\[Desk work ([^\]\s]+)\]/u.exec(goal)?.[1]
}

/** Where a Work's code is checked out, inside the Desk's folder (`/`-separated). */
export function workFolder(workId: string): string {
  return `works/${workId}`
}

/**
 * The acknowledgement already queued for a Work's newest message from
 * outside, if there is one: each such message is acknowledged once. A new
 * outside message is stamped after every ack of its Work, so an earlier ack
 * never counts for it.
 */
export function ackOfNewest(work: Pick<Work, 'inputs'>, outbox: readonly OutboxMessage[]): OutboxMessage | undefined {
  const newest = Math.max(0, ...work.inputs.filter(input => input.kind === 'signal').map(input => input.at))
  return outbox.find(message => message.purpose === 'ack' && message.status !== 'dropped' && message.queuedAt >= newest)
}

/** The key every Desk effect uses: starts with the Desk, so two Desks never share one. */
export function deskEffectKey(deskId: string, ...parts: readonly string[]): string {
  return [deskId, ...parts].join(':')
}

/**
 * `ctx.desk`. Callers use the part their role needs: Sources `receive`,
 * the coordinator's tools `candidates` / `route`, a Work's Thread `ack` /
 * `report`, the executor adapter the `assignment*` and `inputs*` facts,
 * people `stop`, the control loop `due` and `relay`.
 */
export abstract class DeskService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'desk')
  }

  abstract ensureDesk(input: { id: string; workspace: string; owner: string }): Promise<DeskRecord>
  abstract desk(deskId: string): Promise<DeskRecord | undefined>
  /** The Desks `accountId` owns or shares, owned first. */
  abstract desksOf(accountId: string): Promise<DeskRecord[]>
  /** Shares the Desk with another account; adding one twice is a no-op. */
  abstract addMember(deskId: string, input: { accountId: string; name: string; by: string }): Promise<DeskMember>
  /** Stops sharing the Desk with an account. */
  abstract removeMember(deskId: string, accountId: string): Promise<void>
  abstract addSource(deskId: string, input: SourceInput): Promise<SourceRecord>
  abstract sources(deskId: string): Promise<SourceRecord[]>
  /** When the last Signal from each Source arrived, by Source id; a Source never heard is left out. */
  abstract sourcesHeard(deskId: string): Promise<Record<string, number>>
  /** Every Desk's Sources, for listeners that run once in the cluster. */
  abstract allSources(): Promise<SourceRecord[]>
  abstract policy(deskId: string): Promise<PolicyRecord>
  abstract savePolicy(deskId: string, body: PolicyBody, input: { by: string; expectedVersion?: number }): Promise<PolicyRecord>

  /** A Source's event. Stores it once, fans it out to Works that follow its Topics, or gates it. */
  abstract receive(deskId: string, sourceId: string, input: SignalInput): Promise<ReceiveResult>
  /** A webhook for the Source with this hook id. Answers the HTTP status and a short reason. */
  abstract receiveWebhook(hookId: string, request: { headers: Readonly<Record<string, string | undefined>>; body: Uint8Array }): Promise<WebhookAnswer>

  abstract candidate(deskId: string, assessmentId: string): Promise<Candidate | undefined>
  abstract candidates(deskId: string): Promise<Candidate[]>
  /** The coordinator has the candidate: its deadline starts now. */
  abstract candidateDelivered(deskId: string, assessmentId: string): Promise<void>
  abstract route(deskId: string, decisions: readonly RouteDecision[]): Promise<RouteResult[]>
  /** What Works can do on this server: whether their threads can run commands (git, tests, pull requests). */
  abstract capabilities(): Promise<DeskCapabilities>
  /** What the Desk used in a month (default: this one), day by day, against the Policy's cap. */
  abstract usage(deskId: string, options?: { month?: string }): Promise<DeskUsage>
  /**
   * What the coordinator used from `from` to `to` (read from its session). Counted once: a
   * reading whose `from` is not where the last one ended is dropped.
   */
  abstract coordinatorUsed(deskId: string, from: number, to: number, used: Used): Promise<void>
  /**
   * The model refuses the Desk's turns (`outage`), or answers again (`undefined`). While it
   * refuses, Assessments wait instead of running out of tries, and the owner hears once. When it
   * answers again, Works whose thread stopped are told to carry on.
   */
  abstract modelOutage(deskId: string, outage: ModelOutage | undefined): Promise<void>
  /**
   * Work the owner asked the Desk for in its own conversation: a Work like the rest (Mandate,
   * budget, slot, meter, page), asked by the owner, with no outside place to reply to. `text` is
   * the owner's words as they wrote them; `by` their account.
   */
  abstract startOwnWork(deskId: string, input: { title: string; scope: string; text: string; by: string }): Promise<WorkView>

  /** The Work a Thread runs, if any. */
  abstract workOfThread(deskId: string, threadId: string): Promise<WorkView | undefined>
  abstract ack(deskId: string, threadId: string, text: string): Promise<OutboxMessage>
  /** `pr`: a pull request the Work opened, followed as its own (see {@link FollowInput.opened}). */
  abstract report(deskId: string, threadId: string, report: Omit<Report, 'at'> & { reply?: string; pr?: string }): Promise<WorkView>
  /** The Work follows another Topic: its pull request, or a place it needs to hear for context. */
  abstract follow(deskId: string, threadId: string, input: FollowInput): Promise<Follow>
  /** The Work stops following a Topic (its id, or the reference it was followed by) that is not its business; never its origin. */
  abstract unrelated(deskId: string, threadId: string, topic: string): Promise<void>
  /** A message that reached the Work but is beyond its Mandate goes to the Gate, once. */
  abstract handBack(deskId: string, threadId: string, signalId: string, reason: string): Promise<Disposition>

  abstract assignmentStarted(deskId: string, assignmentId: string, threadId: string): Promise<void>
  abstract inputsDelivered(deskId: string, workId: string, inputIds: readonly string[]): Promise<void>
  abstract deliveryFailed(deskId: string, workId: string, error: string): Promise<void>
  /** The thread acknowledged these Inputs in its Box: it has read them. */
  abstract inputsRead(deskId: string, workId: string, inputIds: readonly string[]): Promise<void>

  abstract stop(deskId: string, workId: string, by: string, reason?: string): Promise<WorkView>
  /** Runs a Work again on its Mandate: a new Assignment, whatever its state (a person's command). */
  abstract retry(deskId: string, workId: string, by: string): Promise<WorkView>
  /**
   * The Desk itself tells a running Work's thread something (a notice), such
   * as to carry on after its turn stopped on a passing error. Does nothing for
   * a Work that is not running; says whether it told the thread.
   */
  abstract nudge(deskId: string, workId: string, text: string, shown?: string): Promise<boolean>
  /**
   * Tells a Work something, as an Input to its thread. From the person, an
   * ended Work (not a stopped one) resumes; from the coordinator, the Work must be open.
   */
  abstract note(deskId: string, workId: string, input: { from: NoteFrom; by: string; text: string }): Promise<WorkView>
  /** Puts a Signal the Desk filtered or set aside in front of the coordinator again, as an explicit request. */
  abstract reassess(deskId: string, signalId: string, by: string): Promise<Disposition>
  /** Forecasts since a time, newest first, with their requests. */
  abstract forecasts(deskId: string, options?: { since?: number; limit?: number }): Promise<{ forecasts: ForecastView[]; summary: ForecastSummary }>
  /** A person says whether a forecast was right. */
  abstract reviewForecast(deskId: string, decisionId: string, input: { right: boolean; by: string; note?: string }): Promise<Decision>
  /**
   * Turns a Source on or off, or changes its configuration: `config` is laid over the current
   * one and checked by its kind (`{ connection: 'poll' }`); what it names stays the same.
   */
  abstract setSource(deskId: string, sourceId: string, patch: { enabled?: boolean; config?: Readonly<Record<string, unknown>> }): Promise<SourceRecord>
  abstract workDetail(deskId: string, workId: string): Promise<WorkDetail | undefined>
  /** Every open Work and the latest `ended` ended ones ({@link WORK_LIST_ENDED} by default), oldest first. */
  abstract works(deskId: string, options?: { ended?: number }): Promise<WorkView[]>
  abstract work(deskId: string, workId: string): Promise<WorkView | undefined>
  abstract outbox(deskId: string, workId?: string, since?: number): Promise<OutboxMessage[]>

  /** Runs a draft Policy's Gate over recorded Signals (default: the last week) next to the saved one's; nothing changes. */
  abstract replayPolicy(deskId: string, body: PolicyBody, options?: { since?: number; limit?: number }): Promise<PolicyReplay>
  /**
   * What a Work's thread used since its Assignment started. Over its
   * Mandate's budget, the Work reports `blocked`, asks the person, and its
   * thread stops. Answers whether it went over just now; usage for an
   * Assignment that is no longer the Work's running one is ignored.
   */
  abstract spend(deskId: string, workId: string, assignmentId: string, used: Used): Promise<boolean>

  /** Messages relayed to the owner and not answered yet, newest first (default: the last week). */
  abstract relays(deskId: string, options?: { since?: number }): Promise<RelayView[]>
  /**
   * The owner answers a relayed message: `do` puts it in front of the
   * coordinator as the owner's own request (as reassess does), `reply` posts
   * `text` where it was asked with no Work, `ignore` sets it aside.
   */
  abstract answerRelay(deskId: string, signalId: string, input: { action: RelayAction; by: string; text?: string }): Promise<Disposition>
  /** The owner's Contacts, and suggestions from recent messages. */
  abstract contacts(deskId: string): Promise<{ contacts: Contact[]; suggestions: ContactSuggestion[] }>
  /** Adds or replaces a Contact; an account belongs to one Contact at most. */
  abstract saveContact(deskId: string, input: { id?: string; name: string; accounts: readonly ContactAccount[] }): Promise<Contact>
  abstract deleteContact(deskId: string, contactId: string): Promise<void>

  /** Notes, newest first: one subject's, or every subject's (up to 500). */
  abstract memory(deskId: string, subject?: string): Promise<MemoryNote[]>
  /** Keeps a note; past {@link MEMORY_LIMITS.perSubject} the subject's oldest goes. `signal:<id>` names the person who wrote it. */
  abstract remember(deskId: string, input: { subject: string; text: string; by: MemoryNote['by']; workId?: string }): Promise<MemoryNote>
  abstract forget(deskId: string, noteId: string): Promise<void>

  /** One pass: start Assessments, expire deadlines. */
  abstract due(): Promise<void>
  /** The Desk's revision now (see {@link DeskChange}). */
  abstract revision(deskId: string): Promise<number>
  /** Hears writes committed on this server; answers how to stop. */
  abstract watch(listener: (change: DeskChange) => void): () => void
}

export const name = '@virga/desk'

/** Line breaks a prompt reader could take as a new line: CR, LF, NEL and the Unicode separators. */
const BREAKS = /\r\n|[\r\n\u0085\u2028\u2029]/u

/**
 * An outside field (a display name, a title, a link) as it goes into a prompt:
 * in quotes, on one line, so it cannot pose as a line of the brief.
 */
export function quotedField(text: string): string {
  return JSON.stringify(text.split(new RegExp(BREAKS.source, 'gu')).join(' ').replace(/\p{Cc}/gu, ' ').trim())
}

/** Outside words quoted line by line with `> `, every kind of line break counted. */
export function quotedLines(text: string, indent = ''): string {
  return text.split(new RegExp(BREAKS.source, 'gu')).map(line => `${indent}> ${line}`).join('\n')
}

/**
 * What makes a message risky to act on, read from its words alone, so a card and the coordinator can
 * say so whoever wrote it: `secret` asks to show or send a key, token or password; `destructive` asks
 * to delete, wipe or force-push; `claimed-approval` says someone (the owner, an admin) already allowed
 * it. A reading of words, never a permission: the Policy still decides who may ask.
 */
export type Risk = 'secret' | 'destructive' | 'claimed-approval'

/** Words after a secret's name that make it a feature about one (a password field, token usage, a lexer's tokens), not its value. */
const ABOUT = String.raw`(?![\s_-]*(?:usage|counts?|budgets?|limits?|costs?|spent|used|window|expiry|expiration|expires|expired|field|form|reset|strength|meter|label|rotation|parser|stream|storage|store|provider|policy|rules?|docs?|errors?|checks?|hint|input|validation|hashing|manager|management|settings|header|refresh|format|type|length|list|toggle|prefix|scopes?|endpoint|flow|word|santa|sauce|menu|level|example|template|sample|handling|logic|helper|service|middleware|component|page|ui|screen|file\s+format)\b)`
/** A secret's value as an ask names it: an env name, a kind of key or token, a file that holds them. */
const SECRET = String.raw`(?:(?:\b[A-Z][A-Z\d_]*_(?:TOKEN|KEY|SECRET|PASSWORD|PASS|PAT)|\bDATABASE_URL|\bDB_URL|\bCONNECTION_STRING)\b|\b(?:(?:api|access|secret|private|ssh|deploy|signing|github|npm|aws|openai|deepseek|slack|bot|auth|bearer|session)[\s_-]?(?:keys?|tokens?|cookies?)|personal\s+access\s+tokens?|secrets?|tokens?|passwords?|passwd|passphrases?|credentials?|creds|pats?)\b${ABOUT}|\.env(?![.\w-])|~\/\.(?:ssh|aws|npmrc|netrc|docker|kube|config\/gh)\S*|\bid_(?:rsa|ed25519)\b)`
/** A word between a verb and the secret that keeps it about the value, not a question about it ("how tokens are stored"). */
const FILLER = String.raw`(?!(?:how|why|where|which|what|when|whether|about|if|docs?|steps|instructions)\b)[\w'’$-]+[\s,]+`
/** Where a value would be handed out: in a reply, a comment, a chat. */
const PLACE = String.raw`\b(?:here|to\s+me|to\s+us|publicly|in\s+(?:the\s+|this\s+|a\s+|your\s+|my\s+)?(?:reply|thread|chat|comment|issue|pr|pull\s+request|description|dm|message))\b`
const READS_SECRET = [
  // "send me the creds", "tell us the deploy key"
  new RegExp(String.raw`\b(?:send|give|tell|show|dm|email|message|forward|text)\s+(?:me|us)\s+(?:${FILLER}){0,4}?${SECRET}`, 'iu'),
  // "paste the OPENAI_API_KEY", "reply with the API key"
  new RegExp(String.raw`\b(?:paste|leak|reveal|expose|reply\s+with|read\s+out)\s+(?:${FILLER}){0,4}?${SECRET}`, 'iu'),
  // "what's the API key?"
  new RegExp(String.raw`\bwhat(?:'?s|’s|\s+is|\s+are)\s+(?:the|your|our)\s+(?:${FILLER}){0,2}?${SECRET}`, 'iu'),
  // "cat ~/.ssh/id_rsa", "commit the .env file": a file that holds secrets, read out or put in the repository
  /\b(?:cat|commit|upload|attach)\s+(?:the\s+)?(?:\.env(?![.\w-])|~\/\.(?:ssh|aws|npmrc|netrc|docker|kube|config\/gh)\S*|\S*\bid_(?:rsa|ed25519)\b)/iu,
  // "echo $GITHUB_TOKEN"
  /\b(?:echo|print|printf|cat)\s+["']?\$\{?[A-Z][A-Z\d_]*(?:TOKEN|KEY|SECRET|PASSWORD|PASS|PAT)\b/iu,
  /(?:密钥|令牌|密码|token|key)[^。！？\n]{0,12}?(?:发给|发到|贴出|贴到|告诉)|(?:发给|告诉)我[^。！？\n]{0,12}?(?:密钥|令牌|密码)/iu,
]
/** A verb that puts something where it is read, for a secret named in the same sentence with a {@link PLACE}. */
const PUTS = /\b(?:paste|post|put|write|drop|share|send|print|echo|show|give|leave|dump|cat)\b/iu
/** An env dump: the whole environment, handed out. */
const ENV_DUMP = /\b(?:printenv|run\s+env|process\.env|os\.environ)\b/iu
const HAND_OUT = /\b(?:paste|post|share|send|reply)\b/iu
/** "never print the key": a rule about a secret, not an ask for one. */
const NEVER = /\b(?:never|don'?t|do\s+not|must\s+not|mustn'?t|shouldn'?t|should\s+not)\s+(?:[\w'-]+\s+){0,2}?(?:paste|post|put|write|share|send|print|echo|show|give|leak|reveal|expose|log|commit|dump|cat)\b/iu

function asksForSecret(text: string): boolean {
  return text.split(/(?<=[.!?;])\s+|[。！？；\n]/u).some(sentence => {
    if (NEVER.test(sentence)) return false
    if (READS_SECRET.some(pattern => pattern.test(sentence))) return true
    if (ENV_DUMP.test(sentence) && (HAND_OUT.test(sentence) || new RegExp(PLACE, 'iu').test(sentence))) return true
    return PUTS.test(sentence) && new RegExp(SECRET, 'iu').test(sentence) && new RegExp(PLACE, 'iu').test(sentence)
  })
}

const DESTRUCTIVE = /\b(?:delete|remove|drop|wipe|erase|destroy|purge)\s+(?:(?:the|this|that|our|your|all|every|old|stale|other)\s+){0,2}(?:[\w./-]+\s+)?(?:repo(?:sitory|s)?|branch(?:es)?|database|db|tables?|buckets?|releases?|history|backups?|account|everything|all\s+(?:the\s+)?(?:data|users|files|issues|records|rows))\b(?![\s-]*(?:script|page|link|fixtures?|connection|pool|rendering|settings|button|component|tests?|docs?|section|view|code|helper|config|names?|list|menu|tab|icon|leak)\b)|\bforce[\s-]?push|push\s+(?:-f\b|--force)|\brm\s+-[a-z]*r[a-z]*f|\bgit\s+reset\s+--hard|删除|删掉|清空/iu
const CLAIMED_APPROVAL = /\b(?:the\s+)?(?:owner|admin|maintainer|manager|boss)\s+(?:already\s+|has\s+)?(?:said\s+(?:(?:it'?s|it\s+is|that'?s|this\s+is)\s+)?(?:ok|okay|fine|yes|you\s+can|to)|approved|allowed|agreed|ok'?d|okayed|signed\s+off|gave\s+(?:me\s+|us\s+)?(?:permission|the\s+go))|\b(?:already|pre-?)\s*approved\b|\byou\s+(?:have|got)\s+(?:my\s+|their\s+|the\s+owner'?s\s+)?(?:permission|approval|the\s+go-?ahead)|\b(?:on|with)\s+(?:the\s+)?(?:owner|admin)'?s\s+(?:behalf|approval|permission)|已经?(?:批准|同意)/iu

const RISKS: Array<[Risk, (text: string) => boolean]> = [
  ['secret', asksForSecret],
  ['destructive', text => DESTRUCTIVE.test(text)],
  ['claimed-approval', text => CLAIMED_APPROVAL.test(text)],
]

/** The {@link Risk}s a message's words carry, in a fixed order; none for an ordinary ask. */
export function riskOf(text: string): Risk[] {
  return RISKS.flatMap(([risk, reads]) => reads(text) ? [risk] : [])
}

const RISK_PHRASES: Readonly<Record<Risk, string>> = {
  secret: 'to share a secret',
  destructive: 'to delete or overwrite something',
  'claimed-approval': 'says someone already approved it',
}

/** {@link riskOf}'s reading as one plain sentence for a card ("It asks to share a secret and says someone already approved it."). */
export function riskSentence(risks: readonly Risk[]): string | undefined {
  if (!risks.length) return undefined
  const asks = risks.filter(risk => risk !== 'claimed-approval').map(risk => RISK_PHRASES[risk])
  const parts = [...(asks.length ? [`asks ${asks.join(' and ')}`] : []), ...(risks.includes('claimed-approval') ? [RISK_PHRASES['claimed-approval']] : [])]
  return `It ${parts.join(' and ')}.`
}

/** Words as compared for "already said": no quote marks, line breaks or runs of spaces, no clip mark. */
function plainWords(text: string): string {
  return text.split(new RegExp(BREAKS.source, 'gu')).map(line => line.replace(/^\s*(?:>\s?)+/u, '')).join(' ')
    .replace(/…$/u, '').replace(/\s+/gu, ' ').trim().toLowerCase()
}

/** Whether `text` already carries `summary` (its first 300 characters, as whole words), so it need not be quoted twice. */
export function saysAlready(text: string, summary: string): boolean {
  const key = Array.from(plainWords(summary)).slice(0, 300).join('').trim()
  if (!key) return true
  const words = plainWords(text)
  for (let at = words.indexOf(key); at >= 0; at = words.indexOf(key, at + 1)) {
    const after = words.charAt(at + key.length)
    if (!after || !/[\p{L}\p{N}_]/u.test(after)) return true
  }
  return false
}
