import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import type { BoxService } from '@tnega/box'
import { Context } from '@tnega/core'
import { effectsPg } from '@tnega/effects-pg'
import type { SessionEvent } from '@tnega/session'
import { DESK_EFFECTS, type DeskService, type Work } from '@virga/desk'
import { deskEngine } from '@virga/desk-engine'
import { deskStorePg } from '@virga/desk-store-pg'
import { sources } from '@virga/sources'
import { DESK_METER, DESK_METER_MS, deskThreads, stalledRun, usedSince, type DeskProjectHost } from '../src/index.js'

const TABLES = ['desk', 'desk_source', 'desk_signal', 'desk_topic', 'desk_signal_topic', 'desk_disposition', 'desk_policy', 'desk_decision', 'desk_work', 'desk_follow', 'desk_assignment', 'desk_effect', 'desk_outbox', 'desk_memory', 'desk_usage', 'desk_usage_read', 'desk_source_heard', 'desk_usage_work', 'desk_push_device', 'desk_digest', 'desk_push_keys', 'desk_revision', 'desk_schema', 'effect', 'schedule']
const START = Date.UTC(2026, 11, 9, 9, 0)

let db: PGlite
let clock = START
const cleanups: Array<() => Promise<void>> = []

beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
})
afterAll(async () => {
  await db.close()
})
beforeEach(async () => {
  clock = START
  await db.exec(TABLES.map(table => `drop table if exists ${table} cascade;`).join('\n'))
})
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

let seq = 0
function turn(at: number, endAt?: number, tokens?: { prompt: number; completion: number; cached?: number }): SessionEvent[] {
  const events: SessionEvent[] = [{ id: `e${seq}`, seq: seq++, ts: at, type: 'turn/start', payload: { turn: seq } }]
  if (tokens) events.push({ id: `e${seq}`, seq: seq++, ts: at + 1, type: 'assistant/message', payload: { content: 'ok', usage: { promptTokens: tokens.prompt, completionTokens: tokens.completion, ...(tokens.cached !== undefined ? { cachedTokens: tokens.cached } : {}) } } })
  if (endAt !== undefined) events.push({ id: `e${seq}`, seq: seq++, ts: endAt, type: 'turn/end', payload: { turn: seq } })
  return events
}

it('counts tokens and turn minutes since a time, a running turn up to now', () => {
  const events = [
    ...turn(START - 600_000, START - 300_000, { prompt: 9_000, completion: 1_000 }),
    ...turn(START, START + 120_000, { prompt: 3_000, completion: 500 }),
    ...turn(START + 300_000, undefined, { prompt: 1_000, completion: 0 }),
  ]
  expect(usedSince(events, START, START + 360_000)).toEqual({ tokens: 4_500, minutes: 3 })
  // The first turn starts as the brief lands, just before the run is marked started: it counts from then.
  expect(usedSince(turn(START - 2_000, undefined, { prompt: 100, completion: 0 }), START, START + 600_000)).toEqual({ tokens: 0, minutes: 10 })
})

it('counts prompt tokens read from the cache at a tenth, as providers bill them', () => {
  // A long thread re-reads its 100k context every step, 90% from the cache.
  const events = [...turn(START, START + 60_000, { prompt: 100_000, completion: 2_000, cached: 90_000 })]
  expect(usedSince(events, START, START + 60_000)).toEqual({ tokens: 10_000 + 2_000 + 9_000, minutes: 1 })
})

it("adds what each response cost at the model's own price, when the server knows it", () => {
  const events = [...turn(START, START + 60_000, { prompt: 100_000, completion: 2_000, cached: 90_000 })]
  const price = { currency: 'USD', cacheHit: 0.003, cacheMiss: 0.15, output: 0.6 }
  const used = usedSince(events, START, START + 60_000, price)
  expect(used.cost).toBeCloseTo((10_000 * 0.15 + 90_000 * 0.003 + 2_000 * 0.6) / 1_000_000, 9)
  expect(usedSince(events, START, START + 60_000)).not.toHaveProperty('cost')
})

/** The Desk on PGlite with a stand-in Project host: what the Box was sent, and a thread's Session. */
async function setup() {
  const sent: Array<Parameters<BoxService['send']>[0]> = []
  const events: SessionEvent[] = []
  const stopped: string[] = []
  const record = { id: 'desk-1', name: 'Desk', coordinatorId: 'coord', kind: 'desk', createdAt: START, updatedAt: START }
  const host: DeskProjectHost = {
    get: async id => id === record.id ? record : undefined,
    mount: async () => ({
      record,
      box: {
        send: async input => { sent.push(input); return { ...input, messageId: input.messageId ?? 'm', projectId: record.id, refs: [], createdAt: clock } },
        delivery: async () => undefined,
      },
      threads: { list: async () => [], spawn: async () => { throw new Error('not in this test') } },
    }),
    stopThread: async (_projectId, threadId) => { stopped.push(threadId); return true },
    thread: async () => ({ events }),
  }
  const ctx = new Context()
  const fibers = [
    await ctx.plugin(effectsPg, { sql: db, intervalMs: 0, now: () => clock }),
    await ctx.plugin(deskStorePg, { sql: db }),
    await ctx.plugin(sources),
    await ctx.plugin(deskEngine, { passMs: 0, now: () => clock }),
    await ctx.plugin(deskThreads, { host: async () => host, now: () => clock }),
  ]
  cleanups.push(async () => { for (const fiber of fibers.reverse()) await fiber.dispose() })
  const desk: DeskService = ctx.get('desk')
  const effects = ctx.get('effects')
  await desk.ensureDesk({ id: 'desk-1', workspace: '/srv/alice', owner: 'acct-alice' })
  await desk.savePolicy('desk-1', { acceptMode: 'observe', rules: [], sources: {}, limits: { budget: { tokens: 10_000, minutes: 5 } } }, { by: 'acct-alice' })
  return { ctx, desk, effects, sent, events, stopped }
}

/** A running Work on `thread-1`, put straight into the store. */
async function running(ctx: Context): Promise<{ workId: string; assignmentId: string }> {
  const work: Work = {
    id: 'work-1', deskId: 'desk-1', title: 'Big job',
    mandate: { askedBy: { sourceId: 'src', actor: { id: 'alice', bot: false } }, topicId: 'topic', strength: 'explicit', scope: 'Do it.', rules: [], policyVersion: 2, budget: { tokens: 10_000, minutes: 5 } },
    origin: { signalId: 'sig', signalIds: ['sig'], topicId: 'topic' }, replyPaths: [], inputs: [], createdAt: START,
  }
  await ctx.get('deskStore').atomic('desk-1', async tx => {
    await tx.putWork(work)
    await tx.putAssignment({ id: 'asg-1', deskId: 'desk-1', workId: work.id, threadId: 'thread-1', status: 'running', createdAt: START, startedAt: START })
  })
  return { workId: work.id, assignmentId: 'asg-1' }
}

it('meters a running Assignment every minute and stops it past its budget', async () => {
  const { ctx, desk, effects, events, stopped } = await setup()
  const { workId, assignmentId } = await running(ctx)
  await effects.schedule({ kind: DESK_METER, key: assignmentId, spec: { deskId: 'desk-1', workId, assignmentId }, nextRunAt: START + DESK_METER_MS })
  events.push(...turn(START + 1_000, START + 61_000, { prompt: 3_000, completion: 1_000 }))
  clock = START + DESK_METER_MS
  await effects.tick()
  expect((await desk.work('desk-1', workId))?.work.spent).toEqual({ tokens: 4_000, minutes: 1, at: clock })
  expect((await effects.schedules(DESK_METER)).map(entry => entry.key)).toEqual([assignmentId])

  events.push(...turn(START + 70_000, undefined, { prompt: 8_000, completion: 0 }))
  clock = START + 2 * DESK_METER_MS
  await effects.tick()
  await desk.due()
  await effects.tick()
  const view = await desk.work('desk-1', workId)
  expect(view?.work.latestReport).toMatchObject({ kind: 'blocked', text: expect.stringMatching(/12,000 tokens of its 10,000/) })
  expect(view?.assignment?.status).toBe('ended')
  expect(stopped).toEqual(['thread-1'])
  // Its schedule ended with it.
  expect(await effects.schedules(DESK_METER)).toEqual([])
})

it('ends the meter of an Assignment that is no longer running', async () => {
  const { ctx, desk, effects } = await setup()
  const { workId, assignmentId } = await running(ctx)
  await effects.schedule({ kind: DESK_METER, key: assignmentId, spec: { deskId: 'desk-1', workId, assignmentId }, nextRunAt: START })
  await desk.stop('desk-1', workId, 'acct-alice')
  await effects.tick()
  expect(await effects.schedules(DESK_METER)).toEqual([])
})

it('tells the owner in the Desk conversation as the Desk, once per effect, naming the Work\'s thread', async () => {
  const { ctx, effects, sent } = await setup()
  await effects.enqueue({ kind: DESK_EFFECTS.notify, key: 'desk-1:notify:work-9', payload: { deskId: 'desk-1', text: 'Started by itself: "Fix CI".' } })
  await effects.tick()
  expect(sent).toEqual([expect.objectContaining({ sender: { kind: 'agent', id: 'desk' }, recipients: [{ kind: 'user', id: 'user' }], placement: { kind: 'main' }, kind: 'agent-reply', text: 'Started by itself: "Fix CI".' })])
  expect(sent[0]).not.toHaveProperty('threadId')
  const { workId } = await running(ctx)
  await effects.enqueue({ kind: DESK_EFFECTS.notify, key: 'desk-1:notify:reply', payload: { deskId: 'desk-1', workId, text: 'A reply has failed 3 times.' } })
  await effects.tick()
  expect(sent.at(-1)).toMatchObject({ sender: { kind: 'agent', id: 'desk' }, kind: 'agent-reply', threadId: 'thread-1' })
})

it('gives a run that stopped on an error one more go, then records it once and tells the person', async () => {
  const { ctx, desk, effects, events, sent } = await setup()
  const { workId, assignmentId } = await running(ctx)
  await effects.schedule({ kind: DESK_METER, key: assignmentId, spec: { deskId: 'desk-1', workId, assignmentId }, nextRunAt: START + DESK_METER_MS })
  const failed = turn(START + 1_000, START + 20_000, { prompt: 1_000, completion: 100 })
  const end = failed.at(-1)
  if (end?.type === 'turn/end') end.payload.reason = { kind: 'error', error: { message: 'model unavailable' } }
  events.push(...failed)
  // Ended less than a minute ago: it may still go on.
  clock = START + 70_000
  await effects.tick()
  expect((await desk.work('desk-1', workId))?.work.latestReport).toBeUndefined()

  // The first time, the Desk tells the same thread to carry on, and nobody hears of it.
  clock = START + 3 * DESK_METER_MS
  await effects.tick()
  await desk.due()
  await effects.tick()
  const nudged = await desk.work('desk-1', workId)
  expect(nudged?.work.latestReport).toBeUndefined()
  expect(nudged?.work.inputs.at(-1)).toMatchObject({ kind: 'notice', text: expect.stringContaining('model unavailable') })
  expect(sent.filter(message => message.kind === 'agent-reply')).toEqual([])

  // It stops on the error again: now the Desk records it and tells the person.
  const again = turn(START + 4 * DESK_METER_MS, START + 4 * DESK_METER_MS + 5_000)
  const second = again.at(-1)
  if (second?.type === 'turn/end') second.payload.reason = { kind: 'error', error: { message: 'model unavailable' } }
  events.push(...again)
  clock = START + 6 * DESK_METER_MS
  await effects.tick()
  await desk.due()
  await effects.tick()
  const view = await desk.work('desk-1', workId)
  expect(view?.work.latestReport).toMatchObject({ kind: 'failed', text: expect.stringContaining('model unavailable') })
  expect(view?.stage).toBe('you.answer')
  const notices = sent.filter(message => message.kind === 'agent-reply')
  expect(notices.map(message => message.text)).toEqual(['A Work failed. Open it to see what it needs from you.'])

  // The next reading finds the report already there.
  clock = START + 8 * DESK_METER_MS
  await effects.tick()
  expect((await desk.work('desk-1', workId))?.work.reports).toHaveLength(1)
})

it('keeps a Work that reported progress on its own open pull request as waiting on the review', async () => {
  const { ctx, desk, effects, events } = await setup()
  const { workId, assignmentId } = await running(ctx)
  await ctx.get('deskStore').atomic('desk-1', async tx => {
    await tx.putFollow({ deskId: 'desk-1', topicId: 'pr-topic', workId, own: true, context: false })
  })
  await effects.schedule({ kind: DESK_METER, key: assignmentId, spec: { deskId: 'desk-1', workId, assignmentId }, nextRunAt: START + DESK_METER_MS })
  events.push(...turn(START + 1_000, START + 20_000))
  clock = START + 10_000
  await desk.report('desk-1', 'thread-1', { kind: 'progress', text: 'Pushed the review fix; waiting for another look.' })
  clock = START + 4 * DESK_METER_MS
  await effects.tick()
  await desk.due()
  await effects.tick()
  expect((await desk.work('desk-1', workId))?.work.latestReport).toMatchObject({ kind: 'progress' })

  // A turn that reported progress and then broke is not waiting: it gets the Desk's nudge.
  const broke = turn(START + 5 * DESK_METER_MS, START + 5 * DESK_METER_MS + 5_000)
  clock = START + 5 * DESK_METER_MS + 1_000
  await desk.report('desk-1', 'thread-1', { kind: 'progress', text: 'Fixing CI next.' })
  const end = broke.at(-1)
  if (end?.type === 'turn/end') end.payload.reason = { kind: 'error', error: { message: 'connection reset' } }
  events.push(...broke)
  clock = START + 8 * DESK_METER_MS
  await effects.tick()
  await desk.due()
  await effects.tick()
  expect((await desk.work('desk-1', workId))?.work.inputs.at(-1)).toMatchObject({ kind: 'notice', text: expect.stringContaining('connection reset') })
})

it('waits out a run the model refused for lack of credit: no failure, the Desk records the outage once', async () => {
  const { ctx, desk, effects, events, sent } = await setup()
  const { workId, assignmentId } = await running(ctx)
  await effects.schedule({ kind: DESK_METER, key: assignmentId, spec: { deskId: 'desk-1', workId, assignmentId }, nextRunAt: START + DESK_METER_MS })
  const refused = turn(START + 1_000, START + 20_000, { prompt: 1_000, completion: 100 })
  const end = refused.at(-1)
  if (end?.type === 'turn/end') end.payload.reason = { kind: 'error', error: { message: 'LLM request failed with status 402' } }
  events.push(...refused)
  for (const minutes of [3, 4, 5]) {
    clock = START + minutes * DESK_METER_MS
    await effects.tick()
    await desk.due()
    await effects.tick()
  }
  const view = await desk.work('desk-1', workId)
  expect(view?.work.latestReport).toBeUndefined()
  expect(view?.work.ended).toBeUndefined()
  expect((await desk.desk('desk-1'))?.modelOutage).toMatchObject({ problem: 'credit', since: START + 20_000 })
  const notices = sent.filter(message => message.kind === 'agent-reply').map(message => message.text)
  expect(notices).toHaveLength(1)
  expect(notices[0]).toContain('out of credit')
})

it('keeps a run that reported, or still runs, as it is', () => {
  const events = [...turn(START, START + 10_000)]
  expect(stalledRun(events, START, START + 5_000, START + 600_000)).toBeUndefined()
  expect(stalledRun([...events, ...turn(START + 20_000)], START, undefined, START + 600_000)).toBeUndefined()
  expect(stalledRun(events, START, undefined, START + 600_000)).toEqual({ at: START + 10_000 })
  // A turn that handed its message back said what it had to.
  const handedBack: SessionEvent[] = [
    { id: 'h1', seq: 900, ts: START + 30_000, type: 'turn/start', payload: { turn: 9 } },
    { id: 'h2', seq: 901, ts: START + 31_000, type: 'tool/result', payload: { id: 'r', toolCallId: 'c', name: 'signal_hand_back', ok: true } },
    { id: 'h3', seq: 902, ts: START + 32_000, type: 'turn/end', payload: { turn: 9 } },
  ]
  expect(stalledRun([...events, ...handedBack], START, START + 5_000, START + 600_000)).toBeUndefined()
  // Handing back alone, with the Work's own ask never answered, is still a run that stopped.
  expect(stalledRun([...events, ...handedBack], START, undefined, START + 600_000)).toEqual({ at: START + 32_000 })
  // A progress report is not an answer: reportedAt leaves it out, and nothing else exempts it.
  const progressOnly: SessionEvent[] = [
    { id: 'p1', seq: 910, ts: START + 40_000, type: 'turn/start', payload: { turn: 10 } },
    { id: 'p2', seq: 911, ts: START + 41_000, type: 'tool/result', payload: { id: 'r', toolCallId: 'c', name: 'work_report', ok: true } },
    { id: 'p3', seq: 912, ts: START + 42_000, type: 'turn/end', payload: { turn: 10 } },
  ]
  expect(stalledRun([...events, ...progressOnly], START, START + 5_000, START + 600_000)).toEqual({ at: START + 42_000 })
})

it('asks the coordinator and the Works to go on after an outage, only those whose last turn failed', async () => {
  const { ctx, desk, effects, events, sent } = await setup()
  const { workId } = await running(ctx)
  const told = async () => (await desk.work('desk-1', workId))?.work.inputs.filter(input => input.text.includes('answers again')).length
  events.push(...turn(START, START + 1_000))
  await effects.enqueue({ kind: DESK_EFFECTS.resume, key: 'desk-1:resume:1', payload: { deskId: 'desk-1' } })
  await effects.tick()
  expect(sent).toEqual([])
  // Its turn went through: a finished or waiting Work is not told to do its work again.
  expect(await told()).toBe(0)
  events.push({ id: `e${seq}`, seq: seq++, ts: START + 2_000, type: 'turn/start', payload: { turn: seq } })
  events.push({ id: `e${seq}`, seq: seq++, ts: START + 3_000, type: 'turn/end', payload: { turn: seq, error: { message: 'LLM request failed with status 402' } } })
  await effects.enqueue({ kind: DESK_EFFECTS.resume, key: 'desk-1:resume:2', payload: { deskId: 'desk-1' } })
  await effects.tick()
  expect(sent).toEqual([expect.objectContaining({ sender: { kind: 'agent', id: 'desk' }, recipients: [{ kind: 'agent', id: 'coord' }], kind: 'signal', text: expect.stringContaining('answer it now') })])
  expect(await told()).toBe(1)
})

it('reads what the coordinator used every few minutes into the Desk\'s usage, and a Work\'s last reading after it ended', async () => {
  const { ctx, desk, effects, events } = await setup()
  clock = START
  await desk.due()
  events.push(...turn(START + 10_000, START + 70_000, { prompt: 20_000, completion: 2_000 }))
  clock = START + 5 * 60_000
  await desk.due()
  await effects.tick()
  expect((await desk.usage('desk-1')).days.at(-1)?.coordinator).toEqual({ tokens: 22_000, minutes: 1 })
  // The next reading starts where this one ended: the same turn is not counted twice.
  clock = START + 10 * 60_000
  await desk.due()
  await effects.tick()
  expect((await desk.usage('desk-1')).days.at(-1)?.coordinator.tokens).toBe(22_000)

  // A Work's run ends before the meter's next reading: that reading still counts it, once.
  const { workId, assignmentId } = await running(ctx)
  await ctx.get('deskStore').atomic('desk-1', async tx => {
    const assignment = await tx.assignment(assignmentId)
    if (assignment) await tx.putAssignment({ ...assignment, status: 'ended', endedAt: START + 80_000 })
  })
  await effects.schedule({ kind: DESK_METER, key: assignmentId, spec: { deskId: 'desk-1', workId, assignmentId }, nextRunAt: clock })
  await effects.tick()
  expect((await desk.usage('desk-1')).days.at(-1)?.works.tokens).toBe(22_000)
  expect((await effects.schedules(DESK_METER)).map(entry => entry.key)).toEqual([])
})

it('says a Work\'s reply was held back for a key when its run, reminded once, again ends without a report', async () => {
  const { ctx, desk, effects, events } = await setup()
  const { workId, assignmentId } = await running(ctx)
  await effects.schedule({ kind: DESK_METER, key: assignmentId, spec: { deskId: 'desk-1', workId, assignmentId }, nextRunAt: START + DESK_METER_MS })
  events.push(...turn(START + 1_000, START + 20_000))
  clock = START + 10_000
  await expect(desk.report('desk-1', 'thread-1', { kind: 'ready', text: 'Done', reply: `Done, token ghp_${'a1'.repeat(18)}` })).rejects.toThrow(/not posted/)
  clock = START + 3 * DESK_METER_MS
  await effects.tick()
  await desk.due()
  await effects.tick()
  // First it is reminded, as any run that ended without a result.
  expect((await desk.work('desk-1', workId))?.work.latestReport).toBeUndefined()
  events.push(...turn(START + 4 * DESK_METER_MS, START + 4 * DESK_METER_MS + 5_000))
  clock = START + 6 * DESK_METER_MS
  await effects.tick()
  await desk.due()
  await effects.tick()
  const view = await desk.work('desk-1', workId)
  expect(view?.work.latestReport).toMatchObject({ kind: 'blocked', text: 'Its reply was held back: it carried a GitHub token, so nothing was posted.' })
  expect(view?.work.heldReply).toMatchObject({ what: 'a GitHub token' })
  expect(JSON.stringify(view)).not.toContain('a1a1a1a1')
})

it('reminds a run that ended without a result once (a refused reply, say), then asks the owner', async () => {
  const { ctx, desk, effects, events, sent } = await setup()
  const { workId, assignmentId } = await running(ctx)
  await effects.schedule({ kind: DESK_METER, key: assignmentId, spec: { deskId: 'desk-1', workId, assignmentId }, nextRunAt: START + DESK_METER_MS })
  // The turn ends cleanly, but its report was refused: the Work has no result.
  events.push(...turn(START + 1_000, START + 20_000))
  clock = START + 3 * DESK_METER_MS
  await effects.tick()
  await desk.due()
  await effects.tick()
  const nudged = await desk.work('desk-1', workId)
  expect(nudged?.work.latestReport).toBeUndefined()
  expect(nudged?.work.inputs.at(-1)).toMatchObject({ kind: 'notice', text: expect.stringContaining('If a reply was refused, send it again without what was refused'), shown: 'Its run ended without a result; the Desk reminded it to report.' })
  expect(sent.filter(message => message.kind === 'agent-reply')).toEqual([])

  // It ends without a result again: now the owner is asked.
  events.push(...turn(START + 4 * DESK_METER_MS, START + 4 * DESK_METER_MS + 5_000))
  clock = START + 6 * DESK_METER_MS
  await effects.tick()
  await desk.due()
  await effects.tick()
  expect((await desk.work('desk-1', workId))?.work.latestReport).toMatchObject({ kind: 'blocked', text: 'Its run ended without a result.' })
})
