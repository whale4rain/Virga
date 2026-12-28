import type { SignalInput, SourceRecord } from '@virga/desk'
import type { SignalSink } from '@virga/sources'

/** How often a polling Source asks GitHub; three conditional requests each time, well inside the hourly limit. */
export const GITHUB_POLL_MS = 30_000
/** When a polling connection starts, it reads back this far (and never before the Source was added). */
export const GITHUB_CATCH_UP_MS = 60 * 60_000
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
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
  })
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
}

/**
 * Hears a repository by asking GitHub's REST API instead of waiting for
 * webhooks, for a server GitHub cannot reach (no public URL). Each round
 * reads, since the last one, issue and pull request comments, review
 * comments, and issues and pull requests that were opened or closed; each
 * item becomes the webhook event GitHub would have sent, read by the same
 * code, so a Signal is the same either way and is stored once by its id.
 * Requests are conditional (ETag): an unchanged list costs no rate limit.
 * Reviews without a comment and check runs are heard only by webhook.
 */
export class GithubPoller {
  private readonly etags = new Map<string, string>()
  private readonly titles = new Map<number, { title: string; pull: boolean; url: string }>()

  constructor(private readonly source: SourceRecord, private readonly deps: GithubPollDeps) {}

  private async get(path: string, params: Record<string, string>): Promise<unknown[] | undefined> {
    const url = `${this.deps.apiBase}/repos/${this.deps.repo}${path}?${new URLSearchParams(params).toString()}`
    const token = await this.deps.token()
    if (!token) throw new Error('no GitHub token is saved for this Desk (GITHUB_TOKEN): polling needs one')
    const etag = this.etags.get(url)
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
    if (!response.ok) throw new Error(`GitHub answered ${response.status} when polling ${this.deps.repo}${path}`)
    const tag = response.headers.get('etag')
    if (tag) this.etags.set(url, tag)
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

  /** An issue's or pull request's title, read once. */
  private async issue(number: number): Promise<{ title: string; pull: boolean; url: string } | undefined> {
    const known = this.titles.get(number)
    if (known) return known
    const token = await this.deps.token()
    const response = await this.deps.fetch(`${this.deps.apiBase}/repos/${this.deps.repo}/issues/${number}`, {
      headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      redirect: 'error',
    })
    if (!response.ok) return undefined
    const body = obj(await response.json())
    const found = { title: str(body, 'title') ?? `#${number}`, pull: body?.pull_request !== undefined, url: str(body, 'html_url') ?? '' }
    this.titles.set(number, found)
    return found
  }

  /** One round since `since` (ISO); answers the Signals and the newest time seen. */
  async round(since: string, from: number): Promise<{ signals: SignalInput[]; newest: string }> {
    const repository = { full_name: this.deps.repo }
    const signals: SignalInput[] = []
    let newest = since
    const seen = (at: string | undefined) => { if (at && at > newest) newest = at }

    for (const item of await this.list('/issues', since, { state: 'all' })) {
      seen(str(item, 'updated_at'))
      const number = num(item, 'number')
      if (number === undefined) continue
      const pull = obj(item.pull_request)
      this.titles.set(number, { title: str(item, 'title') ?? `#${number}`, pull: pull !== undefined, url: str(item, 'html_url') ?? '' })
      const event = pull ? 'pull_request' : 'issues'
      const payloadItem = pull ? { ...item, html_url: str(pull, 'html_url') ?? str(item, 'html_url') } : item
      const key = pull ? 'pull_request' : 'issue'
      if (Date.parse(str(item, 'created_at') ?? '') >= from) signals.push(...this.deps.signals(event, { action: 'opened', repository, [key]: payloadItem }))
      const closedAt = str(item, 'closed_at')
      if (str(item, 'state') === 'closed' && closedAt && Date.parse(closedAt) >= from) {
        const mergedAt = str(pull, 'merged_at')
        const closed = pull ? { ...payloadItem, merged: mergedAt !== undefined, ...(mergedAt ? { merged_at: mergedAt } : {}) } : payloadItem
        const sender = obj(item.closed_by) ?? { login: 'github', type: 'Bot' }
        signals.push(...this.deps.signals(event, { action: 'closed', repository, sender, [key]: closed }))
      }
    }

    for (const comment of await this.list('/issues/comments', since)) {
      seen(str(comment, 'updated_at'))
      if (Date.parse(str(comment, 'created_at') ?? '') < from) continue
      const number = Number(/\/issues\/(\d+)$/u.exec(str(comment, 'issue_url') ?? '')?.[1])
      if (!Number.isSafeInteger(number)) continue
      const issue = await this.issue(number)
      const url = issue?.url || str(comment, 'html_url')?.replace(/#.*$/u, '')
      signals.push(...this.deps.signals('issue_comment', {
        action: 'created', repository, comment,
        issue: { number, title: issue?.title ?? `#${number}`, ...(url ? { html_url: url } : {}), ...(issue?.pull ? { pull_request: {} } : {}) },
      }))
    }

    for (const comment of await this.list('/pulls/comments', since)) {
      seen(str(comment, 'updated_at'))
      if (Date.parse(str(comment, 'created_at') ?? '') < from) continue
      const number = Number(/\/pulls\/(\d+)$/u.exec(str(comment, 'pull_request_url') ?? '')?.[1])
      if (!Number.isSafeInteger(number)) continue
      const issue = await this.issue(number)
      signals.push(...this.deps.signals('pull_request_review_comment', {
        action: 'created', repository, comment,
        pull_request: { number, title: issue?.title ?? `#${number}`, html_url: issue?.url || `https://github.com/${this.deps.repo}/pull/${number}` },
      }))
    }
    return { signals, newest }
  }

  /** Polls until `signal` aborts; throws when GitHub refuses (a bad token), so the listener backs off and says why. */
  async run(sink: SignalSink, signal: AbortSignal): Promise<void> {
    const from = Math.max(this.source.createdAt, this.deps.now() - GITHUB_CATCH_UP_MS)
    let since = new Date(from).toISOString()
    while (!signal.aborted) {
      const { signals, newest } = await this.round(since, from)
      if (signals.length) await sink(signals)
      // GitHub's `since` is inclusive and to the second: the same items come again and are stored once.
      since = newest
      await sleep(this.deps.pollMs ?? GITHUB_POLL_MS, signal)
    }
  }
}
