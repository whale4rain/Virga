import { createServer, type IncomingMessage, type Server } from 'node:http'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import { Context } from '@tnega/core'
import { effectsPg } from '@tnega/effects-pg'
import { webServer } from '@tnega/web-kit'
import type { Assignment, Mandate, Work, WorkView } from '@virga/desk'
import { deskStorePg } from '@virga/desk-store-pg'
import { DESK_DIGEST, deskDigest, digestMail, emailOf, type DigestMail } from '../src/index.js'

let db: PGlite
beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
})
afterAll(async () => { await db.close() })
const cleanups: Array<() => Promise<void>> = []
beforeEach(async () => { await db.exec('drop schema public cascade; create schema public;') })
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

const DAY = Date.UTC(2026, 11, 30, 7, 5)
const MANDATE: Mandate = {
  askedBy: { sourceId: 'github', actor: { id: 'u1', bot: false } }, topicId: 't', strength: 'explicit', scope: 'x', rules: [], policyVersion: 1, budget: { tokens: 1000, minutes: 10 },
}
const view = (id: string, title: string, extra: { work?: Partial<Work>; group?: WorkView['group']; stage?: WorkView['stage']; assignment?: Assignment } = {}): WorkView => ({
  work: { id, deskId: 'desk-1', title, inputs: [], replyPaths: [], origin: { signalId: 's', signalIds: ['s'], topicId: 't' }, mandate: MANDATE, createdAt: 0, ...extra.work },
  stage: extra.stage ?? 'tnega.working', group: extra.group ?? 'tnega', follows: [],
  ...(extra.assignment ? { assignment: extra.assignment } : {}),
})

it('writes the day: what needs the owner, what finished, what waits, with links', () => {
  const views = [
    view('w1', 'Fix the flaky test', { group: 'you', stage: 'you.answer', work: { ask: { question: 'Keep the old name too?', at: 0 } } }),
    view('w2', 'Tidy the docs', { group: 'done', stage: 'ended', work: { ended: { at: DAY - 3_600_000, by: 'x', outcome: 'merged' } } }),
    view('w3', 'Old one', { group: 'done', stage: 'ended', work: { ended: { at: DAY - 3 * 86_400_000, by: 'x', outcome: 'completed' } } }),
    view('w4', 'Bump deps', { assignment: { id: 'a', deskId: 'desk-1', workId: 'w4', status: 'waiting', createdAt: 0, waitingFor: 'cap' } }),
  ]
  const mail = digestMail('me@example.com', views, DAY, 'https://desk.example/virga/')
  expect(mail?.subject).toBe('Your Desk: 1 thing needs you, 1 finished')
  expect(mail?.text).toContain(' - Fix the flaky test: Keep the old name too?\n   https://desk.example/virga/#desk/work/w1')
  expect(mail?.text).toContain('Finished in the last day (1)\n - Tidy the docs: merged')
  expect(mail?.text).toContain("Bump deps: this month's token cap is used up")
  expect(mail?.text).not.toContain('Old one')
  expect(mail?.text.startsWith('Open your Desk: https://desk.example/virga/\n')).toBe(true)
  expect(mail?.text).toContain('Turn it off in Rules, under "A daily email".')
  expect(digestMail('me@example.com', [view('w5', 'Quiet', {})], DAY)).toBeUndefined()
  // A reply held back for a key says so, not the thread's "run it again?".
  const held = view('w6', 'Post the token', { group: 'you', stage: 'you.answer', work: { ask: { question: 'Run it again, or stop it?', at: 10 }, heldReply: { what: 'a saved key', at: 10 } } })
  expect(digestMail('me@example.com', [held], DAY)?.text).toContain(' - Post the token: its reply was held back: it carried a saved key, so nothing was posted')
})

it('takes one plain address only', () => {
  expect(emailOf(' me@example.com ')).toBe('me@example.com')
  for (const bad of ['me', 'a@b', 'Me <me@example.com>', 'a@example.com, b@example.com', 'a@example.com\nBcc: x@y.z']) expect(() => emailOf(bad)).toThrow()
})

it('sends each Desk its digest once a day at its hour, and again the next hour when the mail failed', async () => {
  let clock = DAY
  const sent: DigestMail[] = []
  let fail = false
  const ctx = new Context()
  const fibers = [
    await ctx.plugin(effectsPg, { sql: db, intervalMs: 0, now: () => clock }),
    await ctx.plugin(deskStorePg, { sql: db }),
    await ctx.plugin(webServer),
  ]
  fibers.push(await ctx.plugin(deskDigest, {
    deskFor: async (req: IncomingMessage) => req.headers['x-who'] === 'owner' ? { deskId: 'desk-1', role: 'owner' as const } : { deskId: 'desk-1', role: 'member' as const },
    send: async (mail: DigestMail) => {
      if (fail) {
        // The owner changes the address while the mail is on its way, and the send fails.
        await ctx.get('deskStore').atomic('desk-1', async tx => {
          const setting = await tx.digest()
          if (setting) await tx.setDigest({ ...setting, email: 'new@example.com' })
        })
        throw new Error('smtp down')
      }
      sent.push(mail)
    },
    works: async () => [view('w1', 'Fix the flaky test', { group: 'you', stage: 'you.answer' })],
    now: () => clock,
  }))
  cleanups.push(async () => { for (const fiber of fibers.reverse()) await fiber.dispose() })
  await ctx.get('deskStore').atomic('desk-1', async tx => {
    await tx.putDesk({ id: 'desk-1', workspace: '/srv/a', owner: 'acct-a', createdAt: 0 })
    await tx.setDigest({ deskId: 'desk-1', email: 'me@example.com', hour: 7 })
  })
  const run = async () => {
    await ctx.get('effects').enqueue({ kind: DESK_DIGEST, key: String(clock), payload: {} })
    await ctx.get('effects').tick()
  }
  fail = true
  await run()
  expect(sent).toHaveLength(0)
  fail = false
  clock += 3_600_000
  await run()
  clock += 3_600_000
  await run()
  expect(sent.map(mail => mail.to)).toEqual(['new@example.com'])
  clock += 24 * 3_600_000
  await run()
  expect(sent).toHaveLength(2)
})

it('lets only the owner set it, checks the hour, and says so when the server sends no mail', async () => {
  const setup = async (send?: (mail: DigestMail) => Promise<void>) => {
    const ctx = new Context()
    const fibers = [
      await ctx.plugin(effectsPg, { sql: db, intervalMs: 0 }),
      await ctx.plugin(deskStorePg, { sql: db }),
      await ctx.plugin(webServer),
      await ctx.plugin(deskDigest, {
        deskFor: async (req: IncomingMessage) => ({ deskId: 'desk-1', role: req.headers['x-who'] === 'owner' ? 'owner' : 'member' }),
        works: async () => [],
        ...(send ? { send } : {}),
      }),
    ]
    const web = ctx.get('webServer')
    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x')
      const found = web.match(req.method ?? 'GET', url.pathname)
      if (found.kind !== 'route') { res.writeHead(404).end(); return }
      void found.handler(req, res, url)
    })
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    cleanups.push(async () => { await new Promise<void>(done => server.close(() => done())); for (const fiber of fibers.reverse()) await fiber.dispose() })
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    return Object.assign(async (method: string, who: string, body?: unknown) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/desk/digest`, { method, headers: { 'x-who': who, 'content-type': 'application/json', origin: 'http://desk.lan:8080' }, ...(body ? { body: JSON.stringify(body) } : {}) })
      return { status: response.status, body: await response.json().catch(() => undefined) }
    }, { ctx })
  }
  const quiet = await setup()
  expect((await quiet('GET', 'owner')).body).toEqual({ email: null, hour: 7, available: false })
  expect((await quiet('PUT', 'owner', { email: 'me@example.com' })).status).toBe(409)

  const call = await setup(async () => {})
  expect((await call('PUT', 'member', { email: 'me@example.com' })).status).toBe(403)
  expect((await call('PUT', 'owner', { email: 'me@example.com', hour: 24 })).status).toBe(400)
  expect((await call('PUT', 'owner', { email: 'Me <me@example.com>' })).status).toBe(400)
  expect((await call('PUT', 'owner', { email: 'me@example.com', hour: 6 })).body).toEqual({ email: 'me@example.com', hour: 6, available: true })
  // With no public URL, the mail links to the address the owner set it from.
  expect(await call.ctx.get('deskStore').atomic('desk-1', tx => tx.digest())).toMatchObject({ screen: 'http://desk.lan:8080/virga/' })
  expect((await call('GET', 'owner')).body).toEqual({ email: 'me@example.com', hour: 6, available: true })
  expect((await call('PUT', 'owner', { email: null })).status).toBe(200)
  expect((await call('GET', 'owner')).body).toEqual({ email: null, hour: 7, available: true })
})
