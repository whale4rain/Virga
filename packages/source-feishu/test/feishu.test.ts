import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@tnega/core'
import type { SourceRecord } from '@virga/desk'
import { sources, type SocketConnect } from '@virga/sources'
import { decodeFrame, encodeFrame, FRAME_DATA } from '../src/frame.js'
import { feishuApiBase, feishuConfig, feishuDecrypt, feishuSignals, feishuSocketSession, sourceFeishu, validFeishuSignature } from '../src/index.js'

const KEY = 'encrypt-key'
const TOKEN = 'verification-token'
const NOW = Date.parse('2026-12-04T10:00:00Z')

const source: SourceRecord = {
  id: 'src-f', deskId: 'd', kind: 'feishu', name: 'acme', enabled: true, state: {}, createdAt: 0, hookId: 'h', hookSecret: KEY,
  config: { appId: 'cli_a1', botOpenId: 'ou_bot', verificationToken: TOKEN, label: 'acme' },
}

function encrypt(plain: string): string {
  const iv = randomBytes(16)
  const cipher = createCipheriv('aes-256-cbc', createHash('sha256').update(KEY).digest(), iv)
  return Buffer.concat([iv, cipher.update(plain, 'utf8'), cipher.final()]).toString('base64')
}

/** A request as Feishu sends it: the event encrypted, the body signed. */
function request(payload: unknown, options: { sign?: boolean; at?: number } = {}): { headers: Record<string, string>; body: Uint8Array } {
  const body = JSON.stringify({ encrypt: encrypt(JSON.stringify(payload)) })
  if (options.sign === false) return { headers: {}, body: Buffer.from(body) }
  const stamp = String(Math.floor((options.at ?? NOW) / 1000))
  const nonce = 'n-1'
  const signature = createHash('sha256').update(stamp + nonce + KEY + body).digest('hex')
  return { headers: { 'x-lark-request-timestamp': stamp, 'x-lark-request-nonce': nonce, 'x-lark-signature': signature }, body: Buffer.from(body) }
}

const message = (message: Record<string, unknown>, header: Record<string, unknown> = {}) => ({
  schema: '2.0',
  header: { event_id: 'e1', event_type: 'im.message.receive_v1', token: TOKEN, app_id: 'cli_a1', create_time: '1764842400000', ...header },
  event: {
    sender: { sender_id: { open_id: 'ou_dana' }, sender_type: 'user' },
    message: {
      message_id: 'om_1', chat_id: 'oc_ops', chat_type: 'group', message_type: 'text', create_time: '1764842400000',
      content: JSON.stringify({ text: '@_user_1 can someone renew the staging cert?' }),
      mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' }, name: 'tnega' }],
      ...message,
    },
  },
})

describe('feishu config and crypto', () => {
  it('needs the app, the bot and the Verification Token', () => {
    expect(feishuConfig({ appId: 'cli_a1', botOpenId: 'ou_bot', verificationToken: TOKEN, apiBase: 'http://evil' })).toEqual({ appId: 'cli_a1', botOpenId: 'ou_bot', verificationToken: TOKEN })
    expect(() => feishuConfig({ appId: 'a1', botOpenId: 'ou_bot', verificationToken: TOKEN })).toThrow(/appId/)
    expect(() => feishuConfig({ appId: 'cli_a1', botOpenId: 'ou_bot' })).toThrow(/verificationToken/)
  })

  it('sends secrets only over https, or http on loopback', () => {
    expect(feishuApiBase(undefined)).toBe('https://open.feishu.cn/open-apis')
    expect(() => feishuApiBase('http://open.feishu.example')).toThrow(/https/)
  })

  it('opens what Feishu encrypts, and nothing with another key', () => {
    const sealed = encrypt('{"a":1}')
    expect(feishuDecrypt(KEY, sealed)).toBe('{"a":1}')
    expect(feishuDecrypt('other', sealed)).not.toBe('{"a":1}')
    expect(feishuDecrypt(KEY, 'short')).toBeUndefined()
  })

  it('checks the signature and its age', () => {
    const signed = request({ a: 1 })
    expect(validFeishuSignature(KEY, signed.body, signed.headers, NOW)).toBe(true)
    expect(validFeishuSignature(KEY, Buffer.from('{}'), signed.headers, NOW)).toBe(false)
    expect(validFeishuSignature(KEY, signed.body, signed.headers, NOW + 6 * 60_000)).toBe(false)
  })
})

describe('feishu signals', () => {
  it('turns a group mention into an addressed Signal on its thread', () => {
    expect(feishuSignals(source, message({}))).toEqual([{
      externalId: 'message:om_1',
      at: 1764842400000,
      actor: { id: 'ou_dana', bot: false },
      addressed: 'mention',
      event: 'comment',
      body: { text: '@tnega can someone renew the staging cert?' },
      topics: [{ externalKey: 'thread/oc_ops/om_1', title: 'Group thread', replyPath: { sourceId: 'src-f', address: { messageId: 'om_1' } } }],
      meta: { event: 'im.message.receive_v1', chat: 'oc_ops' },
    }])
  })

  it('keeps a reply on its root, and marks a direct chat as direct', () => {
    const [reply] = feishuSignals(source, message({ message_id: 'om_2', root_id: 'om_1', mentions: [] }))
    expect(reply?.topics[0]?.externalKey).toBe('thread/oc_ops/om_1')
    expect(reply?.addressed).toBeUndefined()
    const [direct] = feishuSignals(source, message({ chat_type: 'p2p', mentions: [] }))
    expect(direct?.addressed).toBe('direct')
  })

  it('reads the text of a rich post', () => {
    const content = JSON.stringify({ title: 'Cert', content: [[{ tag: 'text', text: 'renew ' }, { tag: 'at', user_name: 'tnega' }]] })
    const [signal] = feishuSignals(source, message({ message_type: 'post', content, mentions: [] }))
    expect(signal?.body.text).toBe('Cert\nrenew @tnega')
  })

  it.each([
    ['a wrong Verification Token', message({}, { token: 'nope' })],
    ['another app', message({}, { app_id: 'cli_other' })],
    ['another event', message({}, { event_type: 'im.chat.member.bot.added_v1' })],
    ['its own message', { ...message({}), event: { ...message({}).event, sender: { sender_id: { open_id: 'ou_bot' }, sender_type: 'app' } } }],
  ])('drops %s', (_name, payload) => {
    expect(feishuSignals(source, payload)).toEqual([])
  })
})

describe('feishu kind', () => {
  let close: (() => Promise<void>) | undefined
  afterEach(async () => { await close?.(); close = undefined })

  async function mount(api?: (path: string, body: string, auth: string | undefined) => unknown) {
    let apiBase = 'https://open.feishu.cn/open-apis'
    if (api) {
      const server = createServer((req, res) => {
        let body = ''
        req.on('data', chunk => { body += String(chunk) })
        req.on('end', () => {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify(api(req.url ?? '', body, req.headers.authorization)))
        })
      })
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      apiBase = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/open-apis`
      close = () => new Promise(resolve => server.close(() => resolve()))
    }
    const ctx = new Context()
    await ctx.plugin(sources)
    await ctx.plugin(sourceFeishu, { appSecret: async () => 'app-secret', apiBase, now: () => NOW })
    const kind = ctx.get('sources').kind('feishu')
    if (!kind) throw new Error('feishu kind missing')
    return kind
  }

  it('answers the URL check only with the Verification Token, which the API never shows', async () => {
    const kind = await mount()
    expect(kind.privateConfig).toEqual(['verificationToken'])
    expect(await kind.webhook?.(source, request({ type: 'url_verification', token: TOKEN, challenge: 'c-1' }, { sign: false })))
      .toEqual({ kind: 'answer', status: 200, contentType: 'application/json', body: '{"challenge":"c-1"}' })
    expect(await kind.webhook?.(source, request({ type: 'url_verification', token: 'nope', challenge: 'c-1' }, { sign: false }))).toMatchObject({ kind: 'reject', status: 401 })
  })

  it('takes only signed, encrypted events', async () => {
    const kind = await mount()
    const result = await kind.webhook?.(source, request(message({})))
    expect(result?.kind === 'signals' ? result.signals.map(signal => signal.externalId) : result).toEqual(['message:om_1'])
    expect(await kind.webhook?.(source, request(message({}), { sign: false }))).toMatchObject({ kind: 'reject', status: 401 })
    expect(await kind.webhook?.(source, { headers: {}, body: Buffer.from(JSON.stringify(message({}))) })).toMatchObject({ kind: 'reject', status: 400 })
  })

  it('replies in the thread with a tenant token it fetches once', async () => {
    const seen: Array<{ path: string; body: string; auth: string | undefined }> = []
    const kind = await mount((path, body, auth) => {
      seen.push({ path, body, auth })
      if (path.endsWith('/tenant_access_token/internal')) return { code: 0, tenant_access_token: 't-1', expire: 7200 }
      return { code: 0, data: { message_id: 'om_9' } }
    })
    const path = { sourceId: 'src-f', address: { messageId: 'om_1' } }
    expect(await kind.send(source, path, { text: 'On it.', purpose: 'ack' })).toEqual({ status: 'sent', externalId: 'om_9' })
    await kind.send(source, path, { text: 'Done.', purpose: 'result' })
    expect(seen.map(entry => entry.path)).toEqual(['/open-apis/auth/v3/tenant_access_token/internal', '/open-apis/im/v1/messages/om_1/reply', '/open-apis/im/v1/messages/om_1/reply'])
    expect(JSON.parse(seen[0]?.body ?? '{}')).toEqual({ app_id: 'cli_a1', app_secret: 'app-secret' })
    expect(seen[1]?.auth).toBe('Bearer t-1')
    expect(JSON.parse(seen[1]?.body ?? '{}')).toEqual({ msg_type: 'text', content: '{"text":"On it."}', reply_in_thread: true })
  })

  it('drops a reply to a withdrawn message', async () => {
    const kind = await mount(path => path.endsWith('/internal') ? { code: 0, tenant_access_token: 't', expire: 7200 } : { code: 230011, msg: 'message withdrawn' })
    expect(await kind.send(source, { sourceId: 'src-f', address: { messageId: 'om_1' } }, { text: 'x', purpose: 'answer' })).toEqual({ status: 'gone', reason: 'message withdrawn' })
  })
})

describe('feishu long connection', () => {
  const longSource: SourceRecord = { ...source, config: { appId: 'cli_a1', botOpenId: 'ou_bot', connection: 'long' } }
  const frame = (payload: unknown, headers: Record<string, string>): Uint8Array => encodeFrame({
    seqId: 7n, logId: 2n ** 60n, service: 3, method: FRAME_DATA,
    headers: Object.entries({ type: 'event', message_id: 'm1', sum: '1', seq: '0', ...headers }).map(([key, value]) => ({ key, value })),
    payload: Buffer.from(JSON.stringify(payload)),
  })

  it('reads back the frames it writes, large ids included', () => {
    const bytes = frame({ a: 1 }, {})
    const read = decodeFrame(bytes)
    expect(read).toMatchObject({ seqId: 7n, logId: 2n ** 60n, service: 3, method: FRAME_DATA })
    expect(read.headers).toContainEqual({ key: 'type', value: 'event' })
    expect(Buffer.from(read.payload ?? new Uint8Array()).toString()).toBe('{"a":1}')
    expect(() => decodeFrame(Uint8Array.from([0x0a, 0x05, 0x01]))).toThrow(TypeError)
  })

  it('needs no Verification Token on a long connection', () => {
    expect(feishuConfig({ appId: 'cli_a1', botOpenId: 'ou_bot', connection: 'long' })).toMatchObject({ connection: 'long', verificationToken: '' })
    expect(() => feishuConfig({ appId: 'cli_a1', botOpenId: 'ou_bot' })).toThrow(/verificationToken/)
    // A webhook Source still checks it; an event over the connection does not carry it.
    expect(feishuSignals(longSource, message({}, { token: '' }))).toEqual([])
    expect(feishuSignals(longSource, message({}, { token: '' }), { connected: true })).toHaveLength(1)
  })

  it('opens the connection with the App Secret, joins split events, and answers each once stored', async () => {
    const asked: Array<{ url: string; body: string }> = []
    const fetcher: typeof fetch = async (url, init) => {
      asked.push({ url: String(url), body: String(init?.body) })
      return new Response(JSON.stringify({ code: 0, data: { URL: 'wss://msg-frontier.feishu.test/ws?service_id=3', ClientConfig: { PingInterval: 120 } } }))
    }
    const sent: Uint8Array[] = []
    let deliver: ((data: Uint8Array) => void) | undefined
    const connect: SocketConnect = async (_url, handlers) => {
      deliver = data => handlers.message(data)
      return { send: data => { if (typeof data !== 'string') sent.push(data) }, close: () => handlers.close('closed here') }
    }
    const ctx = new Context()
    await ctx.plugin(sources)
    await ctx.plugin(sourceFeishu, { appSecret: async () => 'app-secret', fetch: fetcher, connect })
    const kind = ctx.get('sources').kind('feishu')
    expect(kind?.listens?.(longSource.config)).toBe(true)
    expect(kind?.listens?.(source.config)).toBe(false)
    const heard: string[] = []
    const abort = new AbortController()
    const listening = kind?.listen?.(longSource, async signals => { heard.push(...signals.map(signal => signal.body.text)) }, abort.signal)
    await vi.waitFor(() => expect(deliver).toBeDefined())
    expect(asked).toEqual([{ url: 'https://open.feishu.cn/callback/ws/endpoint', body: JSON.stringify({ AppID: 'cli_a1', AppSecret: 'app-secret' }) }])
    // One event in two parts, the second first.
    const whole = Buffer.from(JSON.stringify(message({}, { token: '' })))
    const half = Math.floor(whole.length / 2)
    const part = (seq: number, bytes: Uint8Array) => encodeFrame({ seqId: 9n, logId: 1n, service: 3, method: FRAME_DATA, headers: [{ key: 'type', value: 'event' }, { key: 'message_id', value: 'm2' }, { key: 'sum', value: '2' }, { key: 'seq', value: String(seq) }], payload: bytes })
    deliver?.(part(1, whole.subarray(half)))
    expect(heard).toEqual([])
    deliver?.(part(0, whole.subarray(0, half)))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(heard).toEqual(['@tnega can someone renew the staging cert?'])
    const answer = decodeFrame(sent[0] ?? new Uint8Array())
    expect(answer).toMatchObject({ seqId: 9n, method: FRAME_DATA })
    expect(JSON.parse(Buffer.from(answer.payload ?? new Uint8Array()).toString())).toEqual({ code: 200 })
    expect(answer.headers.map(entry => entry.key)).toContain('biz_rt')
    abort.abort()
    await listening
  })

  it('stops without answering an event it could not store', async () => {
    const sent: Uint8Array[] = []
    let deliver: ((data: Uint8Array) => void) | undefined
    const connect: SocketConnect = async (_url, handlers) => {
      deliver = data => handlers.message(data)
      return { send: data => { if (typeof data !== 'string') sent.push(data) }, close: () => handlers.close('closed here') }
    }
    const fetcher: typeof fetch = async () => new Response(JSON.stringify({ code: 0, data: { URL: 'wss://x.test/ws?service_id=1' } }))
    const ctx = new Context()
    await ctx.plugin(sources)
    await ctx.plugin(sourceFeishu, { appSecret: async () => 'app-secret', fetch: fetcher, connect })
    const listening = ctx.get('sources').kind('feishu')?.listen?.(longSource, async () => { throw new Error('database down') }, new AbortController().signal)
    await vi.waitFor(() => expect(deliver).toBeDefined())
    deliver?.(frame(message({}, { token: '' }), {}))
    await listening
    expect(sent).toEqual([])
  })
})

it('drops parts that cannot belong to an event, unanswered', () => {
  const longSource: SourceRecord = { ...source, config: { appId: 'cli_a1', botOpenId: 'ou_bot', connection: 'long' } }
  const sent: Uint8Array[] = []
  const heard: number[] = []
  const session = feishuSocketSession(longSource, async signals => { heard.push(signals.length) }, { send: data => { if (typeof data !== 'string') sent.push(data) }, close: () => undefined }, () => undefined, { service: 1, pingMs: 60_000 })
  const part = (headers: Record<string, string>) => encodeFrame({ seqId: 1n, logId: 1n, service: 1, method: FRAME_DATA, headers: Object.entries({ type: 'event', ...headers }).map(([key, value]) => ({ key, value })), payload: Buffer.from('{}') })
  session.message(part({ message_id: 'm', sum: '2', seq: '2' }))
  session.message(part({ message_id: 'm', sum: '500', seq: '0' }))
  session.message(part({ sum: '2', seq: '0' }))
  session.closed?.()
  expect(sent).toEqual([])
  expect(heard).toEqual([])
})
