import { expect, it } from 'vitest'
import type { SourceRecord } from '@virga/desk'
import { GithubPoller, githubConfig, signalsFromEvent } from '../src/index.js'

const REPO = 'acme/widgets'
const START = Date.UTC(2026, 11, 28, 12, 0)
const iso = (ms: number) => new Date(ms).toISOString()
const source: SourceRecord = { id: 'src-1', deskId: 'd', kind: 'github', name: REPO, config: { repo: REPO, account: 'tnega-bot', connection: 'poll' }, enabled: true, createdAt: START - 10 * 60_000, state: {} }

/** GitHub's REST API for three lists and single issues, with ETags. */
function github() {
  const lists: Record<string, Array<Record<string, unknown>>> = { '/issues': [], '/issues/comments': [], '/pulls/comments': [] }
  const issues = new Map<number, Record<string, unknown>>()
  const asked: Array<{ path: string; since: string | null; etag: string | null; auth: string | null }> = []
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    const path = url.pathname.replace(`/repos/${REPO}`, '')
    const headers = new Headers(init?.headers)
    asked.push({ path, since: url.searchParams.get('since'), etag: headers.get('if-none-match'), auth: headers.get('authorization') })
    const single = /^\/issues\/(\d+)$/u.exec(path)
    if (single) return Response.json(issues.get(Number(single[1])) ?? {}, { status: issues.has(Number(single[1])) ? 200 : 404 })
    const items = lists[path]
    if (!items) return new Response('{}', { status: 404 })
    const since = url.searchParams.get('since') ?? ''
    const body = items.filter(item => String(item.updated_at) >= since)
    const etag = `"${path}:${body.length}:${since}"`
    if (headers.get('if-none-match') === etag) return new Response(null, { status: 304 })
    return Response.json(body, { headers: { etag } })
  }
  return { lists, issues, asked, fetcher }
}

const poller = (api: ReturnType<typeof github>, token = 'ghp_t') => new GithubPoller(source, {
  repo: REPO, apiBase: 'https://api.github.com', fetch: api.fetcher, token: async () => token || undefined, now: () => START,
  signals: (event, payload) => signalsFromEvent(source, event, payload),
})

it('reads a mention, a new issue and a merged pull request the way their webhooks read', async () => {
  const api = github()
  api.issues.set(7, { number: 7, title: 'Flaky test', html_url: `https://github.com/${REPO}/issues/7` })
  api.lists['/issues/comments']?.push({
    id: 11, body: '@tnega-bot please fix the flaky test', user: { login: 'alice', type: 'User' },
    created_at: iso(START - 60_000), updated_at: iso(START - 60_000), issue_url: `https://api.github.com/repos/${REPO}/issues/7`, html_url: `https://github.com/${REPO}/issues/7#issuecomment-11`,
  })
  // Older than the Source: not a request to it.
  api.lists['/issues/comments']?.push({ id: 10, body: '@tnega-bot old', user: { login: 'alice' }, created_at: iso(START - 3_600_000), updated_at: iso(START - 50_000), issue_url: `https://api.github.com/repos/${REPO}/issues/7` })
  api.lists['/issues']?.push(
    { id: 900, number: 8, title: 'New bug', body: 'It breaks', user: { login: 'bob' }, state: 'open', created_at: iso(START - 30_000), updated_at: iso(START - 30_000), html_url: `https://github.com/${REPO}/issues/8` },
    { id: 901, number: 9, title: 'Fix it', user: { login: 'tnega-bot' }, state: 'closed', closed_at: iso(START - 20_000), created_at: iso(START - 7_200_000), updated_at: iso(START - 20_000), html_url: `https://github.com/${REPO}/pull/9`, pull_request: { merged_at: iso(START - 20_000), html_url: `https://github.com/${REPO}/pull/9` }, closed_by: { login: 'alice' } },
  )
  const { signals, newest } = await poller(api).round(iso(START - 10 * 60_000), START - 10 * 60_000)
  expect(signals.map(signal => [signal.externalId, signal.topics[0]?.externalKey, signal.addressed ?? null, signal.topicState ?? null])).toEqual([
    ['issue:900:opened', 'issue/8', null, null],
    ['pull:901:merged:' + iso(START - 20_000), 'pr/9', null, 'merged'],
    ['comment:11', 'issue/7', 'mention', null],
  ])
  expect(signals[2]?.topics[0]).toMatchObject({ title: 'Flaky test', replyPath: { sourceId: 'src-1', address: { repo: REPO, number: 7 } } })
  expect(newest).toBe(iso(START - 20_000))
  expect(api.asked.every(entry => entry.auth === 'Bearer ghp_t')).toBe(true)
})

it('asks again with the ETag, and says why when it has no token', async () => {
  const api = github()
  const one = poller(api)
  await one.round(iso(START), START)
  await one.round(iso(START), START)
  expect(api.asked.filter(entry => entry.path === '/issues').map(entry => entry.etag)).toEqual([null, `"/issues:0:${iso(START)}"`])
  await expect(poller(api, '').round(iso(START), START)).rejects.toThrow(/GITHUB_TOKEN/)
})

it('takes poll as a connection and nothing else', () => {
  expect(githubConfig({ repo: REPO, account: 'bot', connection: 'poll' })).toEqual({ repo: REPO, account: 'bot', connection: 'poll' })
  expect(githubConfig({ repo: REPO, account: 'bot', connection: 'webhook' })).toEqual({ repo: REPO, account: 'bot' })
  expect(() => githubConfig({ repo: REPO, account: 'bot', connection: 'socket' })).toThrow(/poll/)
})
