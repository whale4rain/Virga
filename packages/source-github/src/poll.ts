import type { SignalInput, SourceRecord } from '@virga/desk'
import type { SignalSink } from '@virga/sources'

/** How often a polling Source asks GitHub; three conditional requests each time, well inside the hourly limit. */
export const GITHUB_POLL_MS = 30_000
/** When a server starts polling, it reads back this far (and never before the Source was added). */
export const GITHUB_CATCH_UP_MS = 24 * 60 * 60_000
/** Items GitHub gives per page; a full page means read on. */
const PAGE = 100
/** Most pages one round reads per list, so a busy repository cannot hold the round forever. */
const MAX_PAGES = 5

type Obj = Record<string, unknown>

function obj(value: unknown): Obj | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function str(o: Obj | undefined, key: string): string | undefined {
  const value = o?.[key]
  return typeof value === 'string' ? value : undefined
}

function num(o: Obj | undefined, key: string): number | undefined {
  const value = o?.[key]
  return typeof value === 'number' ? value : undefined
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>(resolve => {
    if (signal.aborted) return resolve()
    const stop = () => { clearTimeout(timer); resolve() }
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve() }, ms)
    signal.addEventListener('abort', stop, { once: true })
  })
}

/** How far back from the newest item seen the next round starts. */
const POLL_SLACK_MS = 60_000
/** The longest a rate limit holds a Source before it asks again. */
const MAX_RATE_WAIT_MS = 60 * 60_000
/** Who closed an issue when GitHub does not say. */
const GITHUB_ACTOR: Obj = { login: 'github', type: 'Bot' }

/** Where each list goes on from, and the earliest time a new item counts (the Source's first start). */
export interface PollCursors {
  from: number
  issues: string
  comments: string
  reviews: string
}

/** What a Source's polling keeps between connections in this process. */
export interface PollMemory {
  cursors?: PollCursors
  /** Issues and pull requests seen closed: one seen open again was reopened. */
  closed: Set<number>
}

/** GitHub said to slow down: wait this long. */
export class RateLimited extends Error {
  constructor(readonly waitMs: number) {
    super(`GitHub's rate limit: waiting ${Math.round(waitMs / 1000)} s`)
  }
}

/** How long GitHub asks a client to wait, when a 403 or 429 is a rate limit. */
export function rateLimitWait(response: Response, now: number): number | undefined {
  if (response.status !== 403 && response.status !== 429) return undefined
  const after = Number(response.headers.get('retry-after'))
  if (Number.isFinite(after) && after > 0) return after * 1000
  if (response.headers.get('x-ratelimit-remaining') === '0') {
    const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000
    return Number.isFinite(reset) && reset > now ? reset - now : 60_000
  }
  // A secondary limit with no headers: GitHub asks for at least a minute.
  return response.status === 429 ? 60_000 : undefined
}

export interface GithubPollDeps {
  repo: string
  apiBase: string
  fetch: typeof fetch
  token(): Promise<string | undefined>
  /** The webhook reader: a polled item is turned into the event GitHub would have sent. */
  signals(event: string, payload: unknown): SignalInput[]
  now(): number
  pollMs?: number
  /** Kept by the kind per Source, so a connection that drops goes on where it stopped. */
  memory?: PollMemory
}

/**
 * Hears a repository by asking GitHub's REST API instead of waiting for
 * webhooks, for a server GitHub cannot reach (no public URL). Each round
 * reads, since the last one, issue and pull request comments, review
 * comments, and issues and pull requests that were opened or closed; each
 * item becomes the webhook event GitHub would have sent, read by the same
 * code, so a Signal is the same either way and is stored once by its id.
 * Requests are conditional (ETag): an unchanged list costs no rate limit.
 * Reviews without a comment and check runs are heard only by webhook;
 * edits to a comment are not heard either way.
 */
export class GithubPoller {
  private readonly etags = new Map<string, string>()
  private readonly titles = new Map<number, { title: string; pull: boolean; url: string }>()

  private readonly memory: PollMemory

  constructor(private readonly source: SourceRecord, private readonly deps: GithubPollDeps) {
    this.memory = deps.memory ?? { closed: new Set() }
  }

  private async get(path: string, params: Record<string, string>): Promise<unknown[] | undefined> {
    const url = `${this.deps.apiBase}/repos/${this.deps.repo}${path}?${new URLSearchParams(params).toString()}`
    const token = await this.deps.token()
    if (!token) throw new Error('no GitHub token is saved for this Desk (GITHUB_TOKEN): polling needs one')
    // By list and page, not `since`: the map stays one entry per page.
    const tagKey = `${path}#${params.page ?? '1'}`
    const etag = this.etags.get(tagKey)
    const response = await this.deps.fetch(url, {
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        authorization: `Bearer ${token}`,
        ...(etag ? { 'if-none-match': etag } : {}),
      },
      redirect: 'error',
    })
    if (response.status === 304) return undefined
    const wait = rateLimitWait(response, this.deps.now())
    if (wait !== undefined) throw new RateLimited(wait)
    if (!response.ok) throw new Error(`GitHub answered ${response.status} when polling ${this.deps.repo}${path}`)
    const tag = response.headers.get('etag')
    if (tag) this.etags.set(tagKey, tag)
    const body: unknown = await response.json()
    return Array.isArray(body) ? body : []
  }

  /** Every item updated since `since`, oldest first, a few pages at most. */
  private async list(path: string, since: string, extra: Record<string, string> = {}): Promise<Obj[]> {
    const out: Obj[] = []
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const items = await this.get(path, { since, sort: 'updated', direction: 'asc', per_page: String(PAGE), page: String(page), ...extra })
      if (!items) break
      for (const item of items) {
        const o = obj(item)
        if (o) out.push(o)
      }
      if (items.length < PAGE) break
    }
    return out
  }

  /** One issue or pull request as GitHub's single-item API gives it (`/issues/<n>`, `/pulls/<n>`). */
  private async one(path: string): Promise<Obj | undefined> {
    const token = await this.deps.token()
    const response = await this.deps.fetch(`${this.deps.apiBase}/repos/${this.deps.repo}${path}`, {
      headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      redirect: 'error',
    })
    if (!response.ok) return undefined
    return obj(await response.json())
  }

  /** An issue's or pull request's title, read once. */
  private async issue(number: number): Promise<{ title: string; pull: boolean; url: string } | undefined> {
    const known = this.titles.get(number)
    if (known) return known
    const body = await this.one(`/issues/${number}`)
    if (!body) return undefined
    const found = { title: str(body, 'title') ?? `#${number}`, pull: body.pull_request !== undefined, url: str(body, 'html_url') ?? '' }
    this.titles.set(number, found)
    return found
  }

  /** Issues and pull requests opened, closed, merged or reopened since the cursor. */
  private async items(cursors: PollCursors, repository: Obj, signals: SignalInput[]): Promise<string> {
    let newest = cursors.issues
    for (const item of await this.list('/issues', cursors.issues, { state: 'all' })) {
      const updated = str(item, 'updated_at')
      if (updated && updated > newest) newest = updated
      const number = num(item, 'number')
      if (number === undefined) continue
      const isPull = obj(item.pull_request) !== undefined
      this.titles.set(number, { title: str(item, 'title') ?? `#${number}`, pull: isPull, url: str(item, 'html_url') ?? '' })
      const opened = Date.parse(str(item, 'created_at') ?? '') >= cursors.from
      const closedAt = str(item, 'closed_at')
      const closed = str(item, 'state') === 'closed' && closedAt !== undefined && Date.parse(closedAt) >= cursors.from
      const reopened = str(item, 'state') === 'open' && this.memory.closed.has(number)
      if (str(item, 'state') === 'closed') this.memory.closed.add(number)
      else this.memory.closed.delete(number)
      if (!opened && !closed && !reopened) continue
      if (isPull) {
        // The pull request itself, as its webhook carries it: the same id, so a Signal is the same either way.
        const pull = await this.one(`/pulls/${number}`)
        if (!pull) continue
        if (opened) signals.push(...this.deps.signals('pull_request', { action: 'opened', repository, pull_request: pull }))
        if (closed) {
          const sender = obj(pull.merged_by) ?? obj((await this.one(`/issues/${number}`))?.closed_by) ?? GITHUB_ACTOR
          signals.push(...this.deps.signals('pull_request', { action: 'closed', repository, sender, pull_request: pull }))
        }
        if (reopened) signals.push(...this.deps.signals('pull_request', { action: 'reopened', repository, sender: obj(pull.user) ?? GITHUB_ACTOR, pull_request: pull }))
      } else {
        if (opened) signals.push(...this.deps.signals('issues', { action: 'opened', repository, issue: item }))
        // `closed_by` is only on the single issue.
        const full = closed || reopened ? await this.one(`/issues/${number}`) ?? item : item
        if (closed) signals.push(...this.deps.signals('issues', { action: 'closed', repository, sender: obj(full.closed_by) ?? GITHUB_ACTOR, issue: full }))
        if (reopened) signals.push(...this.deps.signals('issues', { action: 'reopened', repository, sender: GITHUB_ACTOR, issue: full }))
      }
    }
    return newest
  }

  /** Comments on issues and pull requests, and review comments, made since their cursors. */
  private async comments(cursors: PollCursors, repository: Obj, signals: SignalInput[]): Promise<{ comments: string; reviews: string }> {
    let comments = cursors.comments
    for (const comment of await this.list('/issues/comments', cursors.comments)) {
      const updated = str(comment, 'updated_at')
      if (updated && updated > comments) comments = updated
      // An edit comes back with the same id and is stored once, as with webhooks (edits are not heard).
      if (Date.parse(str(comment, 'created_at') ?? '') < cursors.from) continue
      const number = Number(/\/issues\/(\d+)$/u.exec(str(comment, 'issue_url') ?? '')?.[1])
      if (!Number.isSafeInteger(number)) continue
      const issue = await this.issue(number)
      const url = issue?.url || str(comment, 'html_url')?.replace(/#.*$/u, '')
      signals.push(...this.deps.signals('issue_comment', {
        action: 'created', repository, comment,
        issue: { number, title: issue?.title ?? `#${number}`, ...(url ? { html_url: url } : {}), ...(issue?.pull ? { pull_request: {} } : {}) },
      }))
    }
    let reviews = cursors.reviews
    for (const comment of await this.list('/pulls/comments', cursors.reviews)) {
      const updated = str(comment, 'updated_at')
      if (updated && updated > reviews) reviews = updated
      if (Date.parse(str(comment, 'created_at') ?? '') < cursors.from) continue
      const number = Number(/\/pulls\/(\d+)$/u.exec(str(comment, 'pull_request_url') ?? '')?.[1])
      if (!Number.isSafeInteger(number)) continue
      const issue = await this.issue(number)
      signals.push(...this.deps.signals('pull_request_review_comment', {
        action: 'created', repository, comment,
        pull_request: { number, title: issue?.title ?? `#${number}`, html_url: issue?.url || `https://github.com/${this.deps.repo}/pull/${number}` },
      }))
    }
    return { comments, reviews }
  }

  /**
   * One round from the cursors; answers the Signals and the cursors to go on
   * from. Each list keeps its own cursor, so one that stopped at its page
   * limit picks up where it stopped. GitHub's `since` is inclusive: the same
   * items come again and are stored once.
   */
  async round(cursors: PollCursors): Promise<{ signals: SignalInput[]; cursors: PollCursors }> {
    const repository = { full_name: this.deps.repo }
    const signals: SignalInput[] = []
    const issues = await this.items(cursors, repository, signals)
    const { comments, reviews } = await this.comments(cursors, repository, signals)
    // A little back from the newest seen: a list can show an item a moment late.
    const back = (at: string, was: string) => {
      const ms = Date.parse(at) - POLL_SLACK_MS
      const stepped = Number.isFinite(ms) ? new Date(ms).toISOString() : at
      return stepped > was ? stepped : was
    }
    return { signals, cursors: { from: cursors.from, issues: back(issues, cursors.issues), comments: back(comments, cursors.comments), reviews: back(reviews, cursors.reviews) } }
  }

  /**
   * Polls until `signal` aborts. Its cursors outlive a dropped connection in
   * this process; a server that starts again reads back
   * {@link GITHUB_CATCH_UP_MS}. A rate limit waits as long as GitHub says;
   * any other refusal (a bad token) throws, so the listener backs off and says why.
   */
  async run(sink: SignalSink, signal: AbortSignal): Promise<void> {
    if (!this.memory.cursors) {
      const from = Math.max(this.source.createdAt, this.deps.now() - GITHUB_CATCH_UP_MS)
      const at = new Date(from).toISOString()
      this.memory.cursors = { from, issues: at, comments: at, reviews: at }
    }
    while (!signal.aborted) {
      try {
        const { signals, cursors } = await this.round(this.memory.cursors)
        if (signals.length) await sink(signals)
        this.memory.cursors = cursors
      } catch (error) {
        if (!(error instanceof RateLimited)) throw error
        await sleep(Math.min(error.waitMs, MAX_RATE_WAIT_MS), signal)
        continue
      }
      await sleep(this.deps.pollMs ?? GITHUB_POLL_MS, signal)
    }
  }
}
