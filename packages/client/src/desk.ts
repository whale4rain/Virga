/**
 * The Desk as the app sees it (docs/plans/super-agent-backend.md §7 "Client
 * API"): wire types for `/api/desk*` and the dock's view model. The server's
 * own types live in `@virga/desk`; these are the JSON shapes the routes send,
 * kept here so the Web and TUI clients need no server package.
 */

export type DeskWorkStage =
  | 'you.delivery'
  | 'you.answer'
  | 'you.review'
  | 'you.blocked'
  | 'you.failed'
  | 'tnega.queued'
  | 'tnega.working'
  | 'others'
  | 'ended'

/** Whose turn it is: the dock's groups, in the order they are shown. */
export type DeskStageGroup = 'you' | 'tnega' | 'others' | 'done'

export const DESK_GROUPS: readonly DeskStageGroup[] = ['you', 'tnega', 'others', 'done']

export interface DeskActor {
  id: string
  name?: string
  bot: boolean
}

export interface DeskInput {
  id: string
  kind: 'signal' | 'note' | 'notice'
  signalId?: string
  text: string
  at: number
  deliveredAt?: number
  readAt?: number
  /** For a notice the Desk wrote to the agent: the plain line to show the owner instead of `text`. */
  shown?: string
}

/** What a Desk change touched (`GET /api/desk/stream`): `signals` covers relays, `decisions` the forecast, `desk` members and people. */
export const DESK_AREAS = ['desk', 'sources', 'policy', 'signals', 'decisions', 'works', 'memory', 'usage'] as const
export type DeskArea = typeof DESK_AREAS[number]

/** One frame of `GET /api/desk/stream`. */
export interface DeskChange {
  /** The Desk's revision: it only grows. */
  revision: number
  /** What to fetch again; absent: everything shown. */
  areas?: DeskArea[]
}

export interface DeskReport {
  kind: 'progress' | 'waiting' | 'ready' | 'blocked' | 'failed' | 'dropped'
  text: string
  question?: string
  /** Answers the person can pick for the question (2 to 4). */
  options?: string[]
  /** A result's handoff: what changed (one line per file), what was checked and how it went, what is left or risky. */
  changes?: string[]
  verified?: string[]
  risks?: string[]
  at: number
}

export interface DeskWork {
  id: string
  title: string
  mandate: {
    askedBy: { sourceId: string; actor: DeskActor }
    topicId: string
    strength: 'explicit' | 'inferred'
    scope: string
    /** The written rules an inferred Work was taken on under. */
    rules: string[]
    policyVersion: number
    /** The Desk's owner had it taken up after it was set aside. */
    grantedBy?: string
    budget?: { tokens: number; minutes: number }
  }
  origin: { signalId: string; topicId: string }
  inputs: DeskInput[]
  /** Its open question; `options` are the few answers it offered, when the answers are a short closed set. */
  ask?: { question: string; at: number; options?: string[] }
  latestReport?: DeskReport
  /** Every report, oldest first (the newest 50); absent on Works from before history was kept. */
  reports?: DeskReport[]
  delivery?: { error: string; at: number }
  ended?: { at: number; by: string; outcome: 'completed' | 'merged' | 'closed' | 'dropped' | 'stopped'; reason?: string }
  /** A reply it tried to post was held back because it carried a key; nothing left the server. */
  heldReply?: { at: number; what: string }
  /** What its current run used, against the Mandate's budget. */
  spent?: { tokens: number; minutes: number; at: number }
  createdAt: number
}

export interface DeskFollow {
  topicId: string
  workId: string
  own: boolean
  context: boolean
  closed?: { at: number; outcome: 'merged' | 'closed' }
}

export interface DeskAssignment {
  id: string
  threadId?: string
  /** `waiting`: accepted, not started yet (`waitingFor` says why). */
  status: 'pending' | 'waiting' | 'running' | 'ended'
  /** Why a `waiting` Assignment waits: every slot is taken, or the month's token cap is used up. */
  waitingFor?: 'slot' | 'cap'
}

export interface DeskWorkView {
  work: DeskWork
  stage: DeskWorkStage
  group: DeskStageGroup
  assignment?: DeskAssignment
  follows: DeskFollow[]
  /** The Topics it follows, named: where it was asked, and its pull requests. */
  topics?: DeskTopicView[]
}

export interface DeskTopicView {
  id: string
  sourceId: string
  externalKey: string
  title?: string
  url?: string
  closed?: { at: number; outcome: 'merged' | 'closed' }
  /** When the last message on it arrived, if any. */
  lastSignalAt?: number
  /** An open pull request's checks on its latest commit, read live (a Work's page only). */
  checks?: { state: 'passing' | 'failing' | 'pending'; failing?: string[] }
}

/** `GET /api/desk/works/:id`: a Work with what it came from and what it follows. */
export interface DeskWorkDetail extends DeskWorkView {
  origin?: { actor: DeskActor; text: string; url?: string; at: number }
  topics: DeskTopicView[]
  /** The Work's replies, oldest first; absent from servers before this field. */
  replies?: DeskReply[]
}

/** A reply and whether it reached the platform: `failing` is still tried but failed 3 times or more; `dropped` was given up. */
export interface DeskReply {
  id: string
  topicId: string
  purpose: 'ack' | 'answer' | 'result' | 'ask'
  text: string
  state: 'sent' | 'pending' | 'failing' | 'dropped'
  tries: number
  error?: string
  queuedAt: number
}

/** One line of `GET /api/desk/health`: what keeps the Desk from working, and what to do. */
export interface DeskCheck {
  id: string
  ok: boolean
  title: string
  detail?: string
  fix?: string
  sourceId?: string
  /** A one-press fix: lay `config` over the Source's config (such as "Switch to polling"). */
  action?: { label: string; sourceId: string; config: Record<string, unknown> }
}

/** A key a Source writes or listens with (`GET /api/desk/keys`): whether it is saved, never its value. */
export interface DeskKey {
  name: string
  title: string
  kinds: string[]
  saved: boolean
}

export interface DeskSource {
  id: string
  kind: string
  name: string
  config: Readonly<Record<string, unknown>>
  enabled: boolean
  createdAt: number
  hookPath?: string
  /** The whole webhook address, when the server knows its public URL. */
  hookUrl?: string
  /** When its last message arrived; absent while it has heard nothing. */
  lastSignalAt?: number
}

export interface DeskPolicy {
  version: number
  hash: string
  body: {
    acceptMode: 'off' | 'observe' | 'act'
    /** `act`: in Act mode, work the rule grants starts by itself (needs reviewed forecasts first). */
    rules: Array<{ id: string; text: string; enabled: boolean; act?: boolean }>
    sources: Readonly<Record<string, { allowed: string[]; bots: string[]; admission?: DeskAdmissionRule[] }>>
    /** Older servers leave it out; the defaults are {@link DESK_DEFAULT_LIMITS}. */
    limits?: Partial<DeskLimits>
  }
  savedBy: string
  savedAt: number
}

/** How much the Desk takes on at once, per day, and per Work. */
export interface DeskLimits {
  /** Works running at once; one more is kept for work a person asked for. */
  slots: number
  /** Works rules may start by themselves in 24 hours. */
  dailyWorks: number
  budget: { tokens: number; minutes: number }
  /** Tokens the whole Desk may use in a calendar month (UTC); absent, no cap. Past it, new Work waits. */
  monthlyTokens?: number
  /** What a million tokens cost with the model provider, so usage shows a cost. */
  tokenPrice?: { perMillion: number; currency: string }
}

/** One side of the Desk's use on a day. */
export interface DeskUsed { tokens: number; minutes: number }

/** `GET /api/desk/usage`: what the Desk used in a month (UTC), against its cap. */
export interface DeskUsage {
  /** `YYYY-MM`. */
  month: string
  tokens: number
  minutes: number
  cap?: number
  /** New Work waits because the cap is used up. */
  capped: boolean
  cost?: { amount: number; currency: string }
  days: Array<{ day: string; works: DeskUsed; coordinator: DeskUsed }>
  /** The month's top Works by tokens, across all their runs (counted from schema 6 on). */
  works?: Array<{ workId: string; title: string; tokens: number; minutes: number; cost?: { amount: number; currency: string } }>
}

export const DESK_DEFAULT_LIMITS: DeskLimits = { slots: 4, dailyWorks: 10, budget: { tokens: 400_000, minutes: 60 } }

/** How many forecasts of a rule must be reviewed, and how many right, before it may act. */
export const DESK_ACT_EVIDENCE = { reviewed: 3, rightShare: 0.8 } as const

/** `POST /api/desk/policy/replay`: how a draft Policy's Gate would have answered recorded messages. */
export interface DeskPolicyReplay {
  since: number
  signals: number
  admitted: number
  dropped: number
  restrengthened: number
  changes: Array<{
    signalId: string
    at: number
    actor: DeskActor
    text: string
    topic?: { title?: string; url?: string; externalKey: string }
    before: { admitted: boolean; strength?: 'explicit' | 'inferred'; reason: string }
    after: { admitted: boolean; strength?: 'explicit' | 'inferred'; reason: string }
  }>
  notReady: Array<{ ruleId: string; reason: string }>
}

/** `GET /api/desk/relays`: someone who may not ask addressed tnega; the owner decides. */
export interface DeskRelay {
  signalId: string
  at: number
  actor: DeskActor
  /** The owner's name for this person, from Contacts. */
  contact?: string
  text: string
  url?: string
  topic?: { title?: string; url?: string; externalKey: string }
  sourceKind: string
  sourceName: string
  /** What makes it risky to act on: it asks for a secret, asks to delete or overwrite, or says someone already approved it. */
  risks?: Array<'secret' | 'destructive' | 'claimed-approval'>
  /** The same as one plain sentence for the card. */
  risk?: string
}

/** A note the Desk keeps about a person (`contact:<id>`, `account:<source>:<id>`) or a rule (`rule:<id>`). */
export interface DeskMemoryNote {
  id: string
  subject: string
  text: string
  by: 'desk' | 'coordinator' | 'owner' | 'member'
  at: number
  workId?: string
}

/** A person the owner knows across Sources: a name to show, never permission. */
export interface DeskContact {
  id: string
  name: string
  accounts: Array<{ sourceId: string; actorId: string }>
}

export interface DeskContactSuggestion {
  name: string
  accounts: Array<{ sourceId: string; actorId: string; actorName?: string; sourceKind: string; sourceName: string }>
}

/** Where a Signal went (`POST /api/desk/signals/:id/reassess` answers the new one). */
export type DeskDisposition =
  | { kind: 'filtered'; reason: string; relay?: { action: 'reply' | 'ignore'; by: string; at: number } }
  | { kind: 'queued'; strength: 'explicit' | 'inferred'; handedBack?: { workId: string; reason: string }; reassessedBy?: string }
  | { kind: 'fanned-out'; workIds: string[] }
  | { kind: 'decided'; decisionId: string; outcome: 'accept' | 'ignore' | 'stop' | 'unavailable' | 'forecast' }
  | { kind: 'topic-state'; state: 'merged' | 'closed' | 'open'; workIds: string[] }

/** A row of a Source's admission table: messages that may become inferred requests without a mention. */
export interface DeskAdmissionRule {
  from: 'allowed' | 'bots' | 'anyone'
  event?: 'opened' | 'comment' | 'review' | 'check'
  /** Topic key prefix: `issue/`, `pr/`, `check/main`. */
  topic?: string
}

export interface DeskRuleJudgement {
  ruleId: string
  applies: boolean
  why: string
}

export interface DeskDecision {
  id: string
  topicId: string
  outcome: 'accept' | 'ignore' | 'stop' | 'unavailable' | 'forecast'
  signalIds: string[]
  reason: string
  policyVersion: number
  workId?: string
  at: number
  judgements?: DeskRuleJudgement[]
  would?: { title: string; scope: string }
  review?: { right: boolean; by: string; at: number; note?: string }
}

/** `GET /api/desk/forecast`: what the Desk would have taken on, and how each rule did. */
export interface DeskForecast {
  forecasts: Array<{
    decision: DeskDecision
    signal?: { actor: DeskActor; text: string; url?: string; at: number }
    topic?: { title?: string; url?: string; externalKey: string }
  }>
  summary: {
    since: number
    total: number
    reviewed: number
    right: number
    rules: Array<{ ruleId: string; text: string; forecasts: number; right: number; wrong: number }>
  }
}

/** `GET /api/desk`. */
/** A Source kind this server has; `hookSecret: 'given'` means the person pastes the platform's signing secret. */
export interface DeskSourceKind {
  kind: string
  title: string
  hookSecret?: 'generated' | 'given'
}

/** Someone the owner shares the Desk with. */
export interface DeskMember {
  accountId: string
  name: string
  addedAt: number
  addedBy: string
}

/** A Desk the signed-in person can open. */
export interface DeskChoice {
  id: string
  role: 'owner' | 'member'
  /** The owner's name. */
  name: string
}

export interface DeskSnapshot {
  desk: { id: string; workspace: string; owner: string; createdAt: number; members?: DeskMember[] }
  /** The signed-in person's role here; older servers leave it out (the owner). */
  role?: 'owner' | 'member'
  /** The signed-in account's id; older servers leave it out. */
  you?: string
  /** The Desks they can open, their own first; older servers leave it out. */
  desks?: DeskChoice[]
  sources: DeskSource[]
  policy: DeskPolicy
  /** Older servers leave it out: read that as GitHub alone. */
  kinds?: DeskSourceKind[]
}

/** One group of the dock: whose turn, and the Works in it, the newest first. */
export interface DeskDockGroup {
  group: DeskStageGroup
  works: DeskWorkView[]
}

/** When a Work last changed, for ordering: its end, latest report, latest Input or start. */
export function deskWorkTouched(view: DeskWorkView): number {
  const work = view.work
  return Math.max(work.createdAt, work.ended?.at ?? 0, work.latestReport?.at ?? 0, work.ask?.at ?? 0, ...work.inputs.map(input => input.at))
}

/**
 * The dock: Works grouped by whose turn it is (your turn first, done last),
 * newest change first in each group. Empty groups are left out, and only the
 * `doneLimit` most recent finished Works are kept.
 */
export function deskDock(views: readonly DeskWorkView[], options: { doneLimit?: number } = {}): DeskDockGroup[] {
  const doneLimit = options.doneLimit ?? 20
  const groups: DeskDockGroup[] = []
  for (const group of DESK_GROUPS) {
    const works = views.filter(view => view.group === group).sort((a, b) => deskWorkTouched(b) - deskWorkTouched(a))
    const kept = group === 'done' ? works.slice(0, doneLimit) : works
    if (kept.length > 0) groups.push({ group, works: kept })
  }
  return groups
}

/** Works that need the person now: the number on the Desk's badge. */
export function deskYourTurn(views: readonly DeskWorkView[]): number {
  return views.filter(view => view.group === 'you').length
}

/** A browser or phone that gets the Desk's pushes (`GET /api/desk/push/subscriptions`), the signed-in person's own. */
export interface DeskPushDevice {
  id: string
  device?: string
  createdAt: number
}

/** The owner's daily email (`GET /api/desk/digest`): where it goes, at which UTC hour, and whether this server can send mail. */
export interface DeskDigest {
  email: string | null
  hour: number
  available: boolean
}
