import { createHmac } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { Context } from '@tnega/core'
import { DESK_EFFECTS, type DeskService } from '@virga/desk'
import { sourceGithub } from '@virga/source-github'
import { sourceSlack } from '@virga/source-slack'
import { sources } from '@virga/sources'
import { deskStorePg } from '@virga/desk-store-pg'
import { effectsPg } from '@tnega/effects-pg'
import { deskEngine } from '../src/index.js'
import { commentWebhook, mockGithub } from './mock-github.js'

/**
 * Long use: many Works at once, days of history, the server restarting in the middle of
 * work, and GitHub and Slack sending an event twice or days late. Stand-ins answer for the
 * model and the threads; the store, the effects queue and the Sources are the real ones.
 */

const REPO = 'acme/widgets'
const DAY = 24 * 60 * 60_000
const ISSUES = 24

let db: PGlite
let clock = Date.UTC(2026, 11, 1, 9, 0)
/** Which thread runs which Work: the executor's record, which outlives a restart. */
const threadOf = new Map<string, string>()
const slackPosts: unknown[] = []

beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
})
afterAll(async () => {
  await db.close()
})

/** One server process: its own Context over the same database. */
async function boot(apiBase: string) {
  const slackFetch: typeof fetch = async (_url, init) => {
    slackPosts.push(JSON.parse(String(init?.body)))
    return new Response(JSON.stringify({ ok: true, ts: `1764842${slackPosts.length}00.000100` }), { headers: { 'content-type': 'application/json' } })
  }
  const ctx = new Context()
  const fibers = [
    await ctx.plugin(effectsPg, { sql: db, intervalMs: 0, now: () => clock }),
    await ctx.plugin(deskStorePg, { sql: db }),
    await ctx.plugin(sources),
    await ctx.plugin(sourceGithub, { token: async () => 'test-token', apiBase }),
    await ctx.plugin(sourceSlack, { token: async () => 'xoxb-test', fetch: slackFetch, now: () => clock }),
    await ctx.plugin(deskEngine, { passMs: 0, now: () => clock }),
  ]
  const engine: DeskService = ctx.get('desk')
  const effects = ctx.get('effects')
  for (const kind of [DESK_EFFECTS.candidate, DESK_EFFECTS.launch, DESK_EFFECTS.deliver, DESK_EFFECTS.halt, DESK_EFFECTS.notify, DESK_EFFECTS.resume]) {
    effects.handle(kind, async effect => {
      const { deskId, workId, assignmentId, assessmentId } = effect.payload
      if (typeof deskId !== 'string') return
      if (kind === DESK_EFFECTS.candidate && typeof assessmentId === 'string') await engine.candidateDelivered(deskId, assessmentId)
      if (kind === DESK_EFFECTS.launch && typeof assignmentId === 'string' && typeof workId === 'string') {
        const thread = `thread-${assignmentId}`
        threadOf.set(workId, thread)
        await engine.assignmentStarted(deskId, assignmentId, thread)
      }
      if ((kind === DESK_EFFECTS.launch || kind === DESK_EFFECTS.deliver) && typeof workId === 'string') {
        const view = await engine.work(deskId, workId)
        await engine.inputsDelivered(deskId, workId, view?.work.inputs.filter(input => !input.deliveredAt).map(input => input.id) ?? [])
      }
    })
  }
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i += 1) {
      await engine.due()
      if ((await effects.pending()).every(effect => effect.dueAt > clock)) return
    }
  }
  return { engine, effects, settle, stop: async () => { for (const fiber of fibers.reverse()) await fiber.dispose() } }
}

function slackRequest(secret: string, payload: unknown): { headers: Record<string, string>; body: Uint8Array } {
  const body = JSON.stringify(payload)
  const stamp = String(Math.floor(clock / 1000))
  const signature = `v0=${createHmac('sha256', secret).update(`v0:${stamp}:${body}`).digest('hex')}`
  return { headers: { 'x-slack-request-timestamp': stamp, 'x-slack-signature': signature }, body: Buffer.from(body) }
}

it('keeps many Works straight over days, through restarts and repeated or late events', { timeout: 120_000 }, async () => {
  const github = await mockGithub()
  let server = await boot(github.apiBase)
  const restart = async (): Promise<void> => {
    await server.stop()
    server = await boot(github.apiBase)
  }
  await server.engine.ensureDesk({ id: 'desk-1', workspace: '/srv/alice', owner: 'acct-alice' })
  const gh = await server.engine.addSource('desk-1', { kind: 'github', config: { repo: REPO, account: 'tnega-bot' } })
  const sl = await server.engine.addSource('desk-1', { kind: 'slack', config: { teamId: 'T0001', botUserId: 'U0BOT', label: 'acme' }, secret: 'signing-secret' })
  await server.engine.savePolicy('desk-1', {
    acceptMode: 'observe', rules: [],
    sources: { [gh.id]: { allowed: ['alice'], bots: [] }, [sl.id]: { allowed: ['U0DANA'], bots: [] } },
    limits: { slots: 4, dailyWorks: 10 },
  }, { by: 'acct-alice' })
  const hook = (number: number, id: number, body: string) => server.engine.receiveWebhook(gh.hookId ?? '', commentWebhook(gh.hookSecret ?? '', { repo: REPO, number, login: 'alice', body, id }))
  const said = (ts: string, eventId: string) => ({ type: 'event_callback', team_id: 'T0001', event_id: eventId, event: { type: 'app_mention', channel: 'C0OPS', user: 'U0DANA', text: '<@U0BOT> renew the staging cert', ts } })

  // Day 1: many mentions at once, each delivered twice (GitHub retries a slow answer).
  for (let number = 1; number <= ISSUES; number += 1) {
    await hook(number, 1_000 + number, `@tnega-bot fix issue ${number}`)
    await hook(number, 1_000 + number, `@tnega-bot fix issue ${number}`)
  }
  await server.engine.receiveWebhook(sl.hookId ?? '', slackRequest('signing-secret', said('1764842400.000100', 'Ev1')))
  await server.engine.receiveWebhook(sl.hookId ?? '', slackRequest('signing-secret', said('1764842400.000100', 'Ev1')))
  await server.settle()
  const candidates = await server.engine.candidates('desk-1')
  const signals = candidates.flatMap(candidate => candidate.signals)
  // One Signal for each mention, however often it came.
  expect(signals).toHaveLength(ISSUES + 1)

  // The coordinator accepts them all, in batches of up to 20 as its tool takes them, with an ack each.
  for (let at = 0; at < signals.length; at += 20) {
    const routed = await server.engine.route('desk-1', signals.slice(at, at + 20).map(signal => ({ signalId: signal.signalId, outcome: 'accept' as const, title: `Work for ${signal.signalId}`, scope: 'Do it.', ack: 'On it.' })))
    expect(routed.every(result => result.ok)).toBe(true)
  }
  await server.settle()
  const works = (await server.engine.works('desk-1')).filter(view => !view.work.ended)
  expect(works).toHaveLength(ISSUES + 1)
  const running = async (): Promise<string[]> => {
    const ids: string[] = []
    for (const { work } of (await server.engine.works('desk-1')).filter(entry => !entry.work.ended)) {
      const view = await server.engine.work('desk-1', work.id)
      if (view?.assignment?.status === 'running') ids.push(work.id)
    }
    return ids
  }
  // No more run at once than the Policy's slots, and the one kept for people's asks.
  expect((await running()).length).toBe(5)

  // Over the next days, Works finish one by one; the server restarts every few of them,
  // sometimes between a Work's report and its reply going out.
  let finished = 0
  for (let day = 0; finished < ISSUES + 1 && day < 30; day += 1) {
    for (const workId of await running()) {
      const thread = threadOf.get(workId) ?? ''
      await server.engine.ack('desk-1', thread, 'Looking now.')
      if (finished % 5 === 2) {
        // Killed mid-turn: the turn runs again after the restart and says the same thing.
        await restart()
        await server.engine.ack('desk-1', thread, 'Looking now.')
      }
      await server.engine.report('desk-1', thread, { kind: 'ready', text: 'done', reply: `Done with ${workId}.` })
      finished += 1
      if (finished % 7 === 0) await restart()
      await server.settle()
    }
    clock += DAY / 2
    await server.settle()
  }
  expect(finished).toBe(ISSUES + 1)
  expect((await server.engine.works('desk-1')).filter(view => !view.work.ended)).toEqual([])

  // Each issue got its replies once each, in order: the ack, the Work's ack, the result.
  for (let number = 1; number <= ISSUES; number += 1) {
    const texts = github.comments.filter(comment => comment.number === number).map(comment => comment.body)
    expect(texts).toHaveLength(3)
    expect(texts[0]).toBe('On it.')
    expect(texts[1]).toBe('Looking now.')
    expect(texts[2]).toMatch(/^Done with /)
  }
  expect(slackPosts).toHaveLength(3)

  // Days later, the same events again (a redelivery from the platform's log): nothing new.
  clock += 3 * DAY
  await restart()
  for (let number = 1; number <= ISSUES; number += 3) await hook(number, 1_000 + number, `@tnega-bot fix issue ${number}`)
  await server.engine.receiveWebhook(sl.hookId ?? '', slackRequest('signing-secret', said('1764842400.000100', 'Ev1')))
  await server.settle()
  expect(await server.engine.candidates('desk-1')).toEqual([])
  expect(github.comments).toHaveLength(ISSUES * 3)

  // A new message on an old issue from a person the Policy allows takes up its Work again.
  const five = signals.find(signal => signal.text === '@tnega-bot fix issue 5')?.signalId
  const before = (await server.engine.works('desk-1')).filter(view => view.work.origin.signalId === five)
  expect(before).toHaveLength(1)
  await hook(5, 5_005, '@tnega-bot one more thing on this')
  await server.settle()
  const resumed = await server.engine.work('desk-1', before[0]?.work.id ?? '')
  expect(resumed?.work.ended).toBeUndefined()
  expect(resumed?.work.inputs.at(-1)).toMatchObject({ kind: 'signal', text: expect.stringContaining('one more thing') })
  expect(await server.engine.candidates('desk-1')).toEqual([])
  await server.engine.report('desk-1', threadOf.get(resumed?.work.id ?? '') ?? '', { kind: 'ready', text: 'done', reply: 'Done again.' })
  await server.settle()

  // Two server processes on one database: the same event reaches both at once, and both run passes.
  const other = await boot(github.apiBase)
  const comments = github.comments.length
  const twice = (engine: DeskService) => engine.receiveWebhook(gh.hookId ?? '', commentWebhook(gh.hookSecret ?? '', { repo: REPO, number: 99, login: 'alice', body: '@tnega-bot new thing', id: 9_999 }))
  const answers = await Promise.all([twice(server.engine), twice(other.engine)])
  expect(answers.map(answer => answer.text).sort()).toEqual(['stored 0', 'stored 1'])
  await Promise.all([server.settle(), other.settle()])
  const fresh = (await server.engine.candidates('desk-1')).flatMap(candidate => candidate.signals)
  expect(fresh).toHaveLength(1)
  await server.engine.route('desk-1', [{ signalId: fresh[0]?.signalId ?? '', outcome: 'accept', title: 'New thing', scope: 'Do it.', ack: 'On it.' }])
  await Promise.all([server.settle(), other.settle(), server.settle(), other.settle()])
  expect(github.comments.slice(comments).map(comment => [comment.number, comment.body])).toEqual([[99, 'On it.']])
  await other.stop()

  // Nothing piles up in the queue over the days: what is still pending is due later, and little.
  const pending = await server.effects.pending()
  expect(pending.filter(effect => effect.dueAt <= clock)).toEqual([])
  expect(pending.length).toBeLessThan(10)
  // And the tables that carry work along stay small: done effects go away.
  const count = async (table: string): Promise<number> => Number((await db.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]?.n ?? 0)
  expect(await count('desk_effect')).toBe(0)
  expect(await count('effect')).toBeLessThan(10)
  await server.stop()
  await github.close()
})
