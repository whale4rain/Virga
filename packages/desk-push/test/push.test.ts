import { createServer, type IncomingMessage, type Server } from 'node:http'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import { Context } from '@tnega/core'
import { effectsPg } from '@tnega/effects-pg'
import { webServer } from '@tnega/web-kit'
import { DESK_EFFECTS, type PushDevice } from '@virga/desk'
import { deskStorePg } from '@virga/desk-store-pg'
import { deskPush, makeVapidKeys, type PushSender } from '../src/index.js'

let db: PGlite
beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
})
afterAll(async () => { await db.close() })
const cleanups: Array<() => Promise<void>> = []
beforeEach(async () => {
  await db.exec('drop schema public cascade; create schema public;')
})
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const SUBSCRIPTION = (n: number) => ({ endpoint: `https://push.example/send/${n}`, keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } })

async function setup(status = 201) {
  const sent: Array<{ device: PushDevice; payload: unknown; subject: string }> = []
  const send: PushSender = async (device, payload, vapid) => {
    sent.push({ device, payload: JSON.parse(payload), subject: vapid.subject })
    return { statusCode: device.endpoint.endsWith('/gone') ? 410 : status }
  }
  const keys = makeVapidKeys()
  const ctx = new Context()
  const fibers = [
    await ctx.plugin(effectsPg, { sql: db, intervalMs: 0 }),
    await ctx.plugin(deskStorePg, { sql: db }),
    await ctx.plugin(webServer),
  ]
  // Who is signed in: the header says, as the server's sign-in would.
  fibers.push(await ctx.plugin(deskPush, {
    deskFor: async (req: IncomingMessage) => { const who = req.headers['x-who']; return typeof who === 'string' ? { deskId: 'desk-1', accountId: who } : undefined },
    vapid: async () => keys, subject: 'mailto:owner@example.com', send, hosts: ['push.example'],
  }))
  await ctx.get('deskStore').atomic('desk-1', tx => tx.putDesk({
    id: 'desk-1', workspace: '/srv/a', owner: 'alice', createdAt: 0,
    members: ['bob', 'carol'].map(accountId => ({ accountId, name: accountId, addedAt: 0, addedBy: 'alice' })),
  }))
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
  const base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  const call = async (method: string, path: string, who: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, { method, headers: { 'x-who': who, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: response.status, body: await response.json().catch(() => undefined) }
  }
  return { ctx, call, sent, keys }
}

it('keeps each person\'s devices, sends a Work\'s need to all of them, and forgets a device that is gone', async () => {
  const { ctx, call, sent, keys } = await setup()
  expect((await call('GET', '/api/desk/push', 'alice')).body).toEqual({ publicKey: keys.publicKey })
  const phone = await call('POST', '/api/desk/push/subscriptions', 'alice', { subscription: SUBSCRIPTION(1), device: 'Phone' })
  expect(phone.status).toBe(201)
  // The same browser again keeps its id.
  expect((await call('POST', '/api/desk/push/subscriptions', 'alice', { subscription: SUBSCRIPTION(1), device: 'Phone' })).body).toEqual(phone.body)
  await call('POST', '/api/desk/push/subscriptions', 'bob', { subscription: { ...SUBSCRIPTION(2), endpoint: 'https://push.example/send/gone' } })
  expect((await call('POST', '/api/desk/push/subscriptions', 'alice', { subscription: { endpoint: 'http://insecure', keys: {} } })).status).toBe(400)
  // The server posts to a device's endpoint: only to a push service, never an inside address.
  for (const endpoint of ['https://169.254.169.254/latest', 'https://127.0.0.1/x', 'https://push.example.evil.test/x', 'https://push.example:8443/x', 'https://user:pw@push.example/x']) {
    expect((await call('POST', '/api/desk/push/subscriptions', 'alice', { subscription: { ...SUBSCRIPTION(3), endpoint } })).status).toBe(400)
  }
  // Chromium's own FCM front door is a push service too, on its send path only.
  const chromium = await call('POST', '/api/desk/push/subscriptions', 'carol', { subscription: { ...SUBSCRIPTION(4), endpoint: 'https://jmt17.google.com/fcm/send/abc:def' } })
  expect(chromium.status).toBe(201)
  expect((await call('DELETE', `/api/desk/push/subscriptions/${String(Reflect.get(Object(chromium.body), 'id'))}`, 'carol')).status).toBe(200)
  for (const endpoint of ['https://jmt17.google.com/other', 'https://jmtx.google.com/fcm/send/a', 'https://jmt17.google.com.evil.test/fcm/send/a']) {
    expect((await call('POST', '/api/desk/push/subscriptions', 'carol', { subscription: { ...SUBSCRIPTION(5), endpoint } })).status).toBe(400)
  }
  // Alice's browser stays hers.
  expect((await call('POST', '/api/desk/push/subscriptions', 'carol', { subscription: SUBSCRIPTION(1) })).status).toBe(409)
  expect((await call('GET', '/api/desk/push/subscriptions', 'alice')).body).toEqual({ subscriptions: [{ id: expect.any(String), device: 'Phone', createdAt: expect.any(Number) }] })
  // Bob cannot take Alice's device off.
  const id = String(Reflect.get(Object(phone.body), 'id'))
  expect((await call('DELETE', `/api/desk/push/subscriptions/${id}`, 'bob')).status).toBe(404)

  await ctx.get('effects').enqueue({ kind: DESK_EFFECTS.push, key: 'p1', payload: { deskId: 'desk-1', workId: 'w-7', title: 'Fix the flaky test', body: 'It has a question for you.' } })
  await ctx.get('effects').tick()
  expect(sent.map(entry => entry.payload)).toEqual([
    { title: 'Fix the flaky test', body: 'It has a question for you.', url: '/virga/#desk/work/w-7', tag: 'work:w-7' },
    { title: 'Fix the flaky test', body: 'It has a question for you.', url: '/virga/#desk/work/w-7', tag: 'work:w-7' },
  ])
  expect(sent[0]?.subject).toBe('mailto:owner@example.com')
  // The gone one is forgotten; Alice's stays, until she takes it off.
  const left = await ctx.get('deskStore').atomic('desk-1', tx => tx.pushDevices())
  expect(left.map(device => device.accountId)).toEqual(['alice'])
  expect((await call('DELETE', `/api/desk/push/subscriptions/${id}`, 'alice')).status).toBe(200)
  expect((await call('GET', '/api/desk/push/subscriptions', 'alice')).body).toEqual({ subscriptions: [] })
})

it('stops pushing to someone who no longer shares the Desk', async () => {
  const { ctx, call, sent } = await setup()
  await call('POST', '/api/desk/push/subscriptions', 'alice', { subscription: SUBSCRIPTION(1) })
  await call('POST', '/api/desk/push/subscriptions', 'bob', { subscription: SUBSCRIPTION(2) })
  const store = ctx.get('deskStore')
  await store.atomic('desk-1', async tx => {
    const record = await tx.desk()
    if (record) await tx.putDesk({ ...record, members: [] })
  })
  await ctx.get('effects').enqueue({ kind: DESK_EFFECTS.push, key: 'p2', payload: { deskId: 'desk-1', workId: 'w-1', title: 'T', body: 'B' } })
  await ctx.get('effects').tick()
  expect(sent.map(entry => entry.device.accountId)).toEqual(['alice'])
  expect((await store.atomic('desk-1', tx => tx.pushDevices())).map(device => device.accountId)).toEqual(['alice'])
})

it('keeps one key pair for the whole server, whoever makes it first', async () => {
  const ctx = new Context()
  const fiber = await ctx.plugin(deskStorePg, { sql: db })
  cleanups.push(async () => { await fiber.dispose() })
  const store = ctx.get('deskStore')
  const [one, two] = await Promise.all([store.pushKeys(makeVapidKeys()), store.pushKeys(makeVapidKeys())])
  expect(two).toEqual(one)
  expect(await store.pushKeys(makeVapidKeys())).toEqual(one)
})
