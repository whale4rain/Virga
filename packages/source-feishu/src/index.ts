import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto'
import type { Context } from '@tnega/core'
import type { ReplyPath, SignalInput, SourceRecord, TopicRef } from '@virga/desk'
import { runSocket, webSocketConnect, type OutgoingMessage, type SendResult, type SignalSink, type SocketConnect, type SocketSession, type SourceKind, type SourceSocket, type WebhookRequest, type WebhookResult } from '@virga/sources'
import { decodeFrame, encodeFrame, FRAME_CONTROL, FRAME_DATA, header, type FeishuFrame } from './frame.js'

/**
 * The Feishu (Lark) Source kind. One Source is one custom app with a bot.
 * Feishu's event subscription posts to the Source's hook URL; the app must
 * have an Encrypt Key (the person pastes it when adding the Source), so every
 * event arrives encrypted and signed. `im.message.receive_v1` messages become
 * Signals on their thread (the Topic), and replies go back into that thread
 * with the app's tenant token.
 *
 * A Source with `connection: 'long'` uses Feishu's long connection instead,
 * for a server with no public URL: it holds one websocket opened with the
 * App Secret, answers each event once it is stored, and needs neither an
 * Encrypt Key nor a Verification Token.
 */

export type FeishuSourceConfig = {
  /** The app's id, `cli_…`: events for any other app are not this Source's. */
  appId: string
  /** The bot's open id, `ou_…`: a mention of it addresses tnega. */
  botOpenId: string
  /** The app's Verification Token; every event carries it, and the URL check is answered only with it. Not used over a long connection. */
  verificationToken: string
  /** A name to list the Source under; the app id when left out. */
  label?: string
  /** `long`: hear Feishu through its long connection, not event callbacks. */
  connection?: 'long'
}

export interface SourceFeishuOptions {
  /** The app's App Secret, for its tenant token; the composition layer reads it from the secret store. */
  appSecret(source: SourceRecord): Promise<string | undefined>
  /**
   * Where Feishu's Open API is: `https://open.feishu.cn/open-apis` by
   * default, `https://open.larksuite.com/open-apis` for Lark. It is the
   * server's setting, never a Source's. Plain `http` only on a loopback
   * address (a test's mock server).
   */
  apiBase?: string
  fetch?: typeof fetch
  /** The clock signatures and tokens are checked against; tests pass their own. */
  now?: () => number
  /** Opens the long connection's websocket; tests pass their own. */
  connect?: SocketConnect
}

export const FEISHU_KIND = 'feishu'
export const FEISHU_API = 'https://open.feishu.cn/open-apis'
/** A request signed longer ago than this is refused, so a captured one cannot be replayed. */
export const FEISHU_MAX_SKEW_MS = 5 * 60_000

type Obj = Record<string, unknown>

function obj(value: unknown): Obj | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function str(o: Obj | undefined, key: string): string | undefined {
  const value = o?.[key]
  return typeof value === 'string' ? value : undefined
}

function json(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Checks the server's API address: HTTPS, or HTTP on a loopback address for tests. */
export function feishuApiBase(value: string | undefined): string {
  const base = (value?.trim() || FEISHU_API).replace(/\/+$/, '')
  let url: URL
  try {
    url = new URL(base)
  } catch {
    throw new TypeError(`the Feishu API address ${base} is not a URL`)
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new TypeError('the Feishu API address must use https (http only on a loopback address)')
  }
  return base
}

export function feishuConfig(value: unknown): FeishuSourceConfig {
  const input = obj(value)
  const appId = str(input, 'appId')?.trim()
  if (!appId || !/^cli_[A-Za-z0-9]+$/.test(appId)) throw new TypeError('appId must be the Feishu app id (cli_…)')
  const botOpenId = str(input, 'botOpenId')?.trim()
  if (!botOpenId || !/^ou_[A-Za-z0-9]+$/.test(botOpenId)) throw new TypeError('botOpenId must be the bot\'s open id (ou_…)')
  const connection = input?.connection
  if (connection !== undefined && connection !== 'long' && connection !== 'webhook') throw new TypeError('connection must be long or webhook')
  const long = connection === 'long'
  const verificationToken = str(input, 'verificationToken')?.trim() ?? ''
  if (!long && verificationToken.length < 8) throw new TypeError('verificationToken must be the app\'s Verification Token')
  const label = str(input, 'label')?.trim()
  if (label !== undefined && label.length > 80) throw new TypeError('label is at most 80 characters')
  return { appId, botOpenId, verificationToken, ...(label ? { label } : {}), ...(long ? { connection: 'long' as const } : {}) }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/**
 * Checks `X-Lark-Signature` (SHA-256 of timestamp + nonce + Encrypt Key +
 * body, in hex) and that `X-Lark-Request-Timestamp` is within five minutes.
 */
export function validFeishuSignature(encryptKey: string, body: Uint8Array, headers: Readonly<Record<string, string | undefined>>, now: number): boolean {
  const stamp = headers['x-lark-request-timestamp']
  const nonce = headers['x-lark-request-nonce']
  const signature = headers['x-lark-signature']
  if (!stamp || !/^\d{1,12}$/.test(stamp) || nonce === undefined || !signature) return false
  if (Math.abs(now - Number(stamp) * 1000) > FEISHU_MAX_SKEW_MS) return false
  const hash = createHash('sha256')
  hash.update(stamp + nonce + encryptKey)
  hash.update(body)
  return sameText(hash.digest('hex'), signature.toLowerCase())
}

/** Opens an `encrypt` field: AES-256-CBC, key SHA-256 of the Encrypt Key, the first 16 bytes the IV. */
export function feishuDecrypt(encryptKey: string, encrypted: string): string | undefined {
  try {
    const data = Buffer.from(encrypted, 'base64')
    if (data.length < 32) return undefined
    const key = createHash('sha256').update(encryptKey).digest()
    const decipher = createDecipheriv('aes-256-cbc', key, data.subarray(0, 16))
    return Buffer.concat([decipher.update(data.subarray(16)), decipher.final()]).toString('utf8')
  } catch {
    return undefined
  }
}

/** A message's words: a text message's text with mention keys (`@_user_1`) turned into names; a rich post's text runs. */
function messageText(message: Obj | undefined): string {
  const type = str(message, 'message_type')
  const content = obj(json(str(message, 'content') ?? ''))
  let text: string
  if (type === 'text') {
    text = str(content, 'text') ?? ''
  } else if (type === 'post') {
    // A received post is `{ title, content }`; a localized one nests it under a language key.
    const post = Array.isArray(content?.content) ? content : obj(Object.values(content ?? {})[0])
    const lines = Array.isArray(post?.content) ? post.content : []
    const runs = lines.map(line => (Array.isArray(line) ? line : []).map(run => str(obj(run), 'text') ?? (str(obj(run), 'tag') === 'at' ? `@${str(obj(run), 'user_name') ?? ''}` : '')).join(''))
    text = [str(post, 'title'), ...runs].filter(Boolean).join('\n')
  } else {
    text = `[${type ?? 'message'}]`
  }
  for (const mention of Array.isArray(message?.mentions) ? message.mentions.map(obj) : []) {
    const key = str(mention, 'key')
    if (key) text = text.split(key).join(`@${str(mention, 'name') ?? 'someone'}`)
  }
  return text
}

/**
 * The Signals one decrypted event makes, before the Gate. Exported for tests.
 * An `im.message.receive_v1` for this app, in a group the bot is in or a
 * direct chat with it, is a Signal on its thread; a direct chat is addressed
 * `direct`, a mention of the bot `mention`. Other events, other apps, events
 * without the Verification Token and the bot's own messages give none.
 */
export function feishuSignals(source: SourceRecord, payload: unknown, options: { connected?: boolean } = {}): SignalInput[] {
  const config = feishuConfig(source.config)
  const body = obj(payload)
  const header = obj(body?.header)
  if (str(body, 'schema') !== '2.0' || !header) return []
  // Over the long connection the socket itself was opened with the App Secret.
  const token = str(header, 'token')
  if (!options.connected && (!token || !config.verificationToken || !sameText(token, config.verificationToken))) return []
  if (str(header, 'app_id') !== config.appId || str(header, 'event_type') !== 'im.message.receive_v1') return []
  const event = obj(body?.event)
  const sender = obj(event?.sender)
  const message = obj(event?.message)
  const openId = str(obj(sender?.sender_id), 'open_id')
  const messageId = str(message, 'message_id')
  const chatId = str(message, 'chat_id')
  if (!openId || !messageId || !chatId) return []
  if (openId === config.botOpenId) return []
  const direct = str(message, 'chat_type') === 'p2p'
  const mentions = Array.isArray(message?.mentions) ? message.mentions.map(obj) : []
  const mentioned = mentions.some(mention => str(obj(mention?.id), 'open_id') === config.botOpenId)
  const root = str(message, 'root_id') || messageId
  const created = Number(str(message, 'create_time'))
  const replyPath: ReplyPath = { sourceId: source.id, address: { messageId: root } }
  const topic: TopicRef = { externalKey: `thread/${chatId}/${root}`, title: direct ? 'Direct message' : 'Group thread', replyPath }
  return [{
    externalId: `message:${messageId}`,
    at: Number.isFinite(created) && created > 0 ? created : Date.now(),
    actor: { id: openId, bot: str(sender, 'sender_type') !== 'user' },
    ...(direct ? { addressed: 'direct' as const } : mentioned ? { addressed: 'mention' as const } : {}),
    event: 'comment',
    body: { text: messageText(message) },
    topics: [topic],
    meta: { event: 'im.message.receive_v1', chat: chatId, ...(direct ? { direct: true } : {}) },
  }]
}

/** Feishu error codes that mean the thread can never take a message: withdrawn, deleted, or the bot left the chat. */
const GONE = new Set([230002, 230011, 231003])

interface TenantToken {
  token: string
  expiresAt: number
}

function feishuKind(options: SourceFeishuOptions): SourceKind {
  const fetcher = options.fetch ?? fetch
  const apiBase = feishuApiBase(options.apiBase)
  const now = options.now ?? Date.now
  const tokens = new Map<string, TenantToken>()

  const post = async (path: string, body: unknown, token?: string): Promise<Obj | undefined> => {
    const response = await fetcher(`${apiBase}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
      // A redirect must not carry the secret or the token somewhere else.
      redirect: 'error',
    })
    const answer = obj(json(await response.text()))
    if (!response.ok && typeof answer?.code !== 'number') throw new Error(`Feishu answered ${response.status} to ${path}`)
    return answer
  }

  const tenantToken = async (source: SourceRecord, config: FeishuSourceConfig): Promise<string> => {
    const cached = tokens.get(source.id)
    if (cached && cached.expiresAt > now()) return cached.token
    const secret = await options.appSecret(source)
    if (!secret) throw new Error('no Feishu App Secret is saved for this Desk (FEISHU_APP_SECRET)')
    const answer = await post('/auth/v3/tenant_access_token/internal', { app_id: config.appId, app_secret: secret })
    const token = str(answer, 'tenant_access_token')
    const expire = answer?.expire
    if (answer?.code !== 0 || !token) throw new Error(`Feishu refused the app's credentials: ${str(answer, 'msg') ?? 'no token'}`)
    // Renewed a minute early, so a reply never goes out with a token about to lapse.
    tokens.set(source.id, { token, expiresAt: now() + Math.max(0, (typeof expire === 'number' ? expire : 0) - 60) * 1000 })
    return token
  }

  return {
    kind: FEISHU_KIND,
    title: 'Feishu',
    webhooks: true,
    hookSecret: 'given',
    privateConfig: ['verificationToken'],
    validate: feishuConfig,
    name: value => {
      const config = feishuConfig(value)
      return config.label ?? config.appId
    },
    async webhook(source: SourceRecord, request: WebhookRequest): Promise<WebhookResult> {
      const encryptKey = source.hookSecret
      if (!encryptKey) return { kind: 'reject', status: 401, reason: 'no Encrypt Key' }
      const config = feishuConfig(source.config)
      const outer = obj(json(Buffer.from(request.body).toString('utf8')))
      const encrypted = str(outer, 'encrypt')
      // Without an Encrypt Key on the app Feishu sends plain, unsigned events: those are refused.
      if (!encrypted) return { kind: 'reject', status: 400, reason: 'events must be encrypted: set an Encrypt Key on the app' }
      const signed = request.headers['x-lark-signature'] !== undefined
      // A signed request is checked before anything is decrypted: a forged one costs only a hash.
      if (signed && !validFeishuSignature(encryptKey, request.body, request.headers, now())) return { kind: 'reject', status: 401, reason: 'bad signature' }
      const plain = feishuDecrypt(encryptKey, encrypted)
      const payload = plain === undefined ? undefined : obj(json(plain))
      if (!payload) return { kind: 'reject', status: 401, reason: 'could not decrypt' }
      if (str(payload, 'type') === 'url_verification') {
        // The URL check may come unsigned; decrypting it and the Verification Token show it is this app's.
        const token = str(payload, 'token')
        const challenge = str(payload, 'challenge')
        if (!token || !config.verificationToken || !sameText(token, config.verificationToken) || !challenge) return { kind: 'reject', status: 401, reason: 'bad verification token' }
        return { kind: 'answer', status: 200, contentType: 'application/json', body: JSON.stringify({ challenge }) }
      }
      if (!signed) return { kind: 'reject', status: 401, reason: 'bad signature' }
      return { kind: 'signals', signals: feishuSignals(source, payload) }
    },
    listens: config => feishuConfig(config).connection === 'long',
    async listen(source: SourceRecord, sink: SignalSink, signal: AbortSignal): Promise<void> {
      const config = feishuConfig(source.config)
      const secret = await options.appSecret(source)
      if (!secret) throw new Error('no Feishu App Secret is saved for this Desk (FEISHU_APP_SECRET)')
      const response = await fetcher(`${new URL(apiBase).origin}/callback/ws/endpoint`, {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8', locale: 'zh' },
        body: JSON.stringify({ AppID: config.appId, AppSecret: secret }),
        redirect: 'error',
        signal,
      })
      const answer = obj(json(await response.text()))
      const data = obj(answer?.data)
      const url = str(data, 'URL')
      if (answer?.code !== 0 || !url) throw new Error(`Feishu refused a long connection: ${str(answer, 'msg') ?? `answered ${response.status}`}`)
      const ping = obj(data?.ClientConfig)?.PingInterval
      const pingMs = (typeof ping === 'number' && ping > 0 ? ping : 120) * 1000
      const service = Number(new URL(url).searchParams.get('service_id') ?? 0)
      // Every ping is answered with a pong: three missed in a row and the connection is taken for dead.
      await runSocket(options.connect ?? webSocketConnect, url, signal, (socket, end) => feishuSocketSession(source, sink, socket, end, { service, pingMs }), { silenceMs: pingMs * 3 + 10_000 })
    },
    async send(source: SourceRecord, path: ReplyPath, message: OutgoingMessage): Promise<SendResult> {
      const messageId = path.address.messageId
      if (typeof messageId !== 'string' || !/^om_[A-Za-z0-9]+$/.test(messageId)) return { status: 'gone', reason: 'reply path has no Feishu message' }
      const config = feishuConfig(source.config)
      const token = await tenantToken(source, config)
      const answer = await post(`/im/v1/messages/${messageId}/reply`, { msg_type: 'text', content: JSON.stringify({ text: message.text }), reply_in_thread: true }, token)
      const code = answer?.code
      if (code !== 0) {
        // A lapsed token is dropped, so the retry fetches a new one.
        if (code === 99991663 || code === 99991661) tokens.delete(source.id)
        if (typeof code === 'number' && GONE.has(code)) return { status: 'gone', reason: str(answer, 'msg') ?? `code ${code}` }
        throw new Error(`Feishu refused a reply: ${str(answer, 'msg') ?? `code ${String(code)}`}`)
      }
      const id = str(obj(answer?.data), 'message_id')
      return { status: 'sent', ...(id ? { externalId: id } : {}) }
    },
  }
}

/**
 * One long connection: events (`method` 1, header `type` `event`, possibly
 * split into `sum` parts by `seq`) go to `sink`, and each is answered with
 * code 200 once stored, so Feishu sends it again if the server stops first. A
 * ping goes out every `pingMs`. Exported for tests.
 */
const MAX_PARTS = 64
const MAX_SPLIT_EVENTS = 100
const PARTS_TTL_MS = 10_000

export function feishuSocketSession(source: SourceRecord, sink: SignalSink, socket: SourceSocket, end: (reason: string) => void, options: { service: number; pingMs: number }): SocketSession {
  // Parts of split events, by message id; an event whose parts do not all arrive within 10 s is let go.
  const parts = new Map<string, { at: number; got: Array<Uint8Array | undefined> }>()
  let queue = Promise.resolve()
  const timer = setInterval(() => {
    socket.send(encodeFrame({ seqId: 0n, logId: 0n, service: options.service, method: FRAME_CONTROL, headers: [{ key: 'type', value: 'ping' }] }))
  }, options.pingMs)
  timer.unref()
  const stop = (reason: string) => end(reason)
  const answer = (frame: FeishuFrame, started: number) => {
    const reply: FeishuFrame = {
      ...frame,
      headers: [...frame.headers, { key: 'biz_rt', value: String(Date.now() - started) }],
      payload: new TextEncoder().encode(JSON.stringify({ code: 200 })),
    }
    socket.send(encodeFrame(reply))
  }
  const message = (data: string | Uint8Array): void => {
    if (typeof data === 'string') return
    let frame: FeishuFrame
    try {
      frame = decodeFrame(data)
    } catch {
      return
    }
    if (frame.method !== FRAME_DATA) return
    const type = header(frame, 'type')
    const id = header(frame, 'message_id') ?? ''
    const sum = Math.max(1, Number(header(frame, 'sum') ?? 1) || 1)
    const seq = Math.max(0, Number(header(frame, 'seq') ?? 0) || 0)
    let payload = frame.payload ?? new Uint8Array()
    if (sum > 1) {
      // A large event comes in parts; it is whole once every part arrived. A frame that cannot be a part is dropped unanswered.
      if (!id || sum > MAX_PARTS || seq >= sum) return
      const now = Date.now()
      for (const [key, entry] of parts) if (now - entry.at > PARTS_TTL_MS) parts.delete(key)
      if (!parts.has(id) && parts.size >= MAX_SPLIT_EVENTS) return
      const entry = parts.get(id) ?? { at: now, got: Array.from({ length: sum }, (): Uint8Array | undefined => undefined) }
      if (entry.got.length !== sum) return
      entry.got[seq] = payload
      parts.set(id, entry)
      if (entry.got.some(part => part === undefined)) return
      parts.delete(id)
      payload = Buffer.concat(entry.got.flatMap(part => part ? [part] : []))
    }
    const started = Date.now()
    queue = queue.then(async () => {
      if (type === 'event') await sink(feishuSignals(source, json(Buffer.from(payload).toString('utf8')), { connected: true }))
      answer(frame, started)
    }).catch((error: unknown) => {
      // Not answered: Feishu sends it again on the next connection.
      stop(`an event could not be stored: ${error instanceof Error ? error.message : String(error)}`)
    })
  }
  return { message, closed: () => clearInterval(timer) }
}

/** Registers the Feishu kind: `await ctx.plugin(sourceFeishu, { appSecret })`. */
export const sourceFeishu = {
  name: 'desk-source-feishu',
  inject: ['sources'],
  apply(ctx: Context, options: SourceFeishuOptions): void {
    ctx.fiber.effect(() => ctx.get('sources').register(feishuKind(options)), 'desk-source-feishu')
  },
}

export const name = '@virga/source-feishu'
