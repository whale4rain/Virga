import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { Context } from '@tnega/core'
import { effectsPg } from '@tnega/effects-pg'
import { leasesMemory, MemoryLeaseBoard } from '@tnega/leases-memory'
import type { DeskService, SourceRecord } from '@virga/desk'
import { deskEngine } from '@virga/desk-engine'
import { deskStorePg } from '@virga/desk-store-pg'
import { sources, type SourceKind } from '@virga/sources'
import { sourceListeners } from '../src/index.js'

const TABLES = ['desk', 'desk_source', 'desk_signal', 'desk_topic', 'desk_signal_topic', 'desk_disposition', 'desk_policy', 'desk_decision', 'desk_work', 'desk_follow', 'desk_assignment', 'desk_effect', 'desk_outbox', 'desk_memory', 'desk_usage', 'desk_usage_read', 'desk_source_heard', 'desk_usage_work', 'desk_push_device', 'desk_digest', 'desk_push_keys', 'desk_revision', 'desk_schema', 'effect', 'schedule']

let db: PGlite
const cleanups: Array<() => Promise<void>> = []

beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
})
afterAll(async () => {
  await db.close()
})
beforeEach(async () => {
  await db.exec(TABLES.map(table => `drop table if exists ${table} cascade;`).join('\n'))
})
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** A kind that "connects" by recording who listens, says one thing, then holds until stopped. */
function echoKind(node: string, listening: Set<string>, failFirst = 0): SourceKind {
  let failures = failFirst
  return {
    kind: 'echo', title: 'Echo', webhooks: false,
    validate: config => ({ name: typeof config === 'object' && config && 'name' in config ? String(config.name) : 'echo', listen: typeof config === 'object' && config && 'listen' in config ? config.listen === true : true }),
    name: config => String(config.name),
    listens: config => config.listen === true,
    async listen(source, sink, signal) {
      if (failures-- > 0) throw new Error('cannot reach the platform')
      listening.add(`${node}:${source.id}`)
      await sink([{ externalId: `hello-${node}`, at: Date.now(), actor: { id: 'dana', bot: false }, body: { text: `hello from ${node}` }, topics: [{ externalKey: 'room/1' }] }])
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
      listening.delete(`${node}:${source.id}`)
    },
    send: async () => ({ status: 'sent' }),
  }
}

async function node(name: string, board: MemoryLeaseBoard, listening: Set<string>, options: { failFirst?: number; first?: boolean } = {}) {
  const ctx = new Context()
  const problems: string[] = []
  const fibers = [
    await ctx.plugin(leasesMemory, { board, nodeId: name }),
    await ctx.plugin(effectsPg, { sql: db, intervalMs: 0 }),
    await ctx.plugin(deskStorePg, { sql: db }),
    await ctx.plugin(sources),
  ]
  fibers.push(await ctx.plugin({ name: 'echo-kind', inject: ['sources'], apply: (scope: Context) => { scope.fiber.effect(() => scope.get('sources').register(echoKind(name, listening, options.failFirst ?? 0)), 'echo') } }))
  fibers.push(await ctx.plugin(deskEngine, { passMs: 0 }))
  const desk: DeskService = ctx.get('desk')
  let source: SourceRecord | undefined
  if (options.first) {
    await desk.ensureDesk({ id: 'desk-1', workspace: '/srv/alice', owner: 'acct-alice' })
    source = await desk.addSource('desk-1', { kind: 'echo', config: { name: 'room', listen: true } })
  }
  fibers.push(await ctx.plugin(sourceListeners, { rescanMs: 20, retryMs: 10, renewMs: 10, report: (problem: string) => problems.push(problem) }))
  const stop = async () => { for (const fiber of fibers.reverse()) await fiber.dispose() }
  cleanups.push(stop)
  return { desk, source, problems, stop }
}

it('listens once in the cluster, stores what it hears, and lets go when the Source is turned off', async () => {
  const board = new MemoryLeaseBoard()
  const listening = new Set<string>()
  const a = await node('node-a', board, listening, { first: true })
  const b = await node('node-b', board, listening)
  const sourceId = a.source?.id ?? ''
  await vi.waitFor(() => expect([...listening]).toHaveLength(1))
  await new Promise(resolve => setTimeout(resolve, 80))
  expect([...listening]).toHaveLength(1)
  const replay = await a.desk.replayPolicy('desk-1', { acceptMode: 'observe', rules: [], sources: {} })
  expect(replay.signals).toBe(1)

  await a.desk.setSource('desk-1', sourceId, { enabled: false })
  await vi.waitFor(() => expect([...listening]).toEqual([]))
  expect(b.problems).toEqual([])
})

it('tries again after a connection fails, and says why', async () => {
  const listening = new Set<string>()
  const a = await node('node-a', new MemoryLeaseBoard(), listening, { first: true, failFirst: 2 })
  await vi.waitFor(() => expect([...listening]).toEqual([`node-a:${a.source?.id ?? ''}`]))
  expect(a.problems).toEqual(['cannot reach the platform', 'cannot reach the platform'])
  await a.stop()
  expect([...listening]).toEqual([])
})
