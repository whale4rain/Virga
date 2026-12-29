import { Service, type Context } from '@tnega/core'
import type { ReplyPath, SignalInput, SourceRecord, TopicRef, TopicStatus } from '@virga/desk'
import { WebSocket } from 'undici'

declare module '@tnega/core' {
  interface ServiceMap {
    sources: SourcesService
  }
}

/** A webhook as it arrived: headers in lower case, and the raw body the signature covers. */
export interface WebhookRequest {
  headers: Readonly<Record<string, string | undefined>>
  body: Uint8Array
}

export type WebhookResult =
  /** Signals to receive; an event the Source does not treat as one gives none. */
  | { kind: 'signals'; signals: SignalInput[] }
  /** The request is not this Source's: wrong signature, malformed body. Answered with `status`. */
  | { kind: 'reject'; status: number; reason: string }
  /**
   * The platform checks the hook URL before it sends events (Slack's and
   * Feishu's `url_verification`): answer it with this body and no Signals.
   */
  | { kind: 'answer'; status: number; contentType: 'application/json' | 'text/plain'; body: string }

export interface OutgoingMessage {
  text: string
  purpose: 'ack' | 'answer' | 'result' | 'ask'
}

export type SendResult =
  | { status: 'sent'; externalId?: string }
  /** The conversation can never receive it (deleted, locked): the message is dropped. */
  | { status: 'gone'; reason: string }

/** Where a listener hands what it heard: stored before it returns, so the platform may be told it arrived. */
export type SignalSink = (signals: readonly SignalInput[]) => Promise<void>

/** What a listener's socket tells it. */
export interface SocketHandlers {
  message(data: string | Uint8Array): void
  /** The connection ended, from either side. Called once. */
  close(reason: string): void
}

export interface SourceSocket {
  send(data: string | Uint8Array): void
  close(): void
}

/** Opens a websocket; resolves once it is open. Tests pass their own. */
export type SocketConnect = (url: string, handlers: SocketHandlers) => Promise<SourceSocket>

/** A websocket a platform hands a listener: `wss://` only (`ws://` on a loopback address for tests). */
export const webSocketConnect: SocketConnect = (url, handlers) => {
  const parsed = new URL(url)
  const loopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]'
  if (parsed.protocol !== 'wss:' && !(parsed.protocol === 'ws:' && loopback)) return Promise.reject(new Error(`refusing ${parsed.protocol}//${parsed.host}: a listener connects over wss:// only`))
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    socket.binaryType = 'arraybuffer'
    let open = false
    let closed = false
    // A handshake that hangs is given up, so the listener can try again.
    const handshake = setTimeout(() => {
      reject(new Error('the socket did not open within 30 s'))
      socket.close()
    }, 30_000)
    const end = (reason: string) => {
      if (closed) return
      closed = true
      handlers.close(reason)
    }
    socket.addEventListener('open', () => {
      clearTimeout(handshake)
      open = true
      resolve({ send: data => socket.send(data), close: () => socket.close() })
    })
    socket.addEventListener('message', event => {
      const data: unknown = event.data
      if (typeof data === 'string') handlers.message(data)
      else if (data instanceof ArrayBuffer) handlers.message(new Uint8Array(data))
    })
    socket.addEventListener('close', event => {
      clearTimeout(handshake)
      if (!open) reject(new Error(`the socket closed before it opened (${event.code})`))
      end(event.reason || `closed (${event.code})`)
    })
    socket.addEventListener('error', () => {
      clearTimeout(handshake)
      if (!open) reject(new Error('the socket could not open'))
      end('socket error')
    })
  })
}

/** What a listener does on one connection: its messages, and what it stops when the connection ends (a ping timer). */
export interface SocketSession {
  message(data: string | Uint8Array): void
  closed?(): void
}

/**
 * Runs `session` on a socket until the connection ends or `signal` aborts
 * (then the socket is closed). `session` gets the socket and a way to end
 * it. With `silenceMs`, a connection that hears nothing for that long is
 * taken for dead (a dropped NAT entry leaves it open on this side) and
 * ended, so the caller opens a new one. Resolves with why it ended.
 */
export async function runSocket(connect: SocketConnect, url: string, signal: AbortSignal, session: (socket: SourceSocket, end: (reason: string) => void) => SocketSession, options: { silenceMs?: number } = {}): Promise<string> {
  if (signal.aborted) return 'stopped'
  // Messages before the session is made (none in practice) are dropped.
  const live: { session?: SocketSession; heard: number } = { heard: Date.now() }
  let finish: (reason: string) => void = () => undefined
  const ended = new Promise<string>(resolve => { finish = resolve })
  const socket = await connect(url, {
    message: data => {
      live.heard = Date.now()
      live.session?.message(data)
    },
    close: reason => finish(reason),
  })
  const end = (reason: string) => {
    finish(reason)
    socket.close()
  }
  // Stopped while the socket opened: it closes before it hears anything.
  if (signal.aborted) {
    end('stopped')
    return 'stopped'
  }
  let current: SocketSession
  try {
    current = session(socket, end)
  } catch (error) {
    end('the session could not start')
    throw error
  }
  live.session = current
  const onAbort = () => end('stopped')
  signal.addEventListener('abort', onAbort, { once: true })
  const silenceMs = options.silenceMs
  const watchdog = silenceMs === undefined ? undefined : setInterval(() => {
    if (Date.now() - live.heard > silenceMs) end(`heard nothing for ${Math.round(silenceMs / 1000)} s`)
  }, Math.max(1, Math.min(silenceMs, 10_000)))
  watchdog?.unref()
  try {
    return await ended
  } finally {
    if (watchdog) clearInterval(watchdog)
    signal.removeEventListener('abort', onAbort)
    current.closed?.()
  }
}

/**
 * One kind of Source (GitHub, Slack…). A kind is a reusable implementation;
 * a {@link SourceRecord} is one configuration of it. A kind translates its
 * platform's events into Signals and their Topics, drops its own bot's
 * messages, and writes replies back.
 */
export interface SourceKind {
  kind: string
  title: string
  /** Checks a configuration and returns it in its normal form; throws with a reason. */
  validate(config: unknown): Readonly<Record<string, unknown>>
  /** The name the Source is listed under, from its configuration: `owner/repo`. */
  name(config: Readonly<Record<string, unknown>>): string
  /** Whether this kind takes webhooks; a Source of it gets a hook URL and secret. */
  webhooks: boolean
  /**
   * Where a webhook Source's secret comes from: `generated` (the default) is
   * made by the Desk and shown once for the person to paste into the platform
   * (GitHub); `given` is the platform's own signing secret, which the person
   * pastes when adding the Source (Slack's signing secret, Feishu's Encrypt
   * Key). Either way it is stored as the Source's hook secret, never shown again.
   */
  hookSecret?: 'generated' | 'given'
  /** Configuration keys that are credentials (Feishu's Verification Token): kept, but never shown by the API. */
  privateConfig?: readonly string[]
  webhook?(source: SourceRecord, request: WebhookRequest): Promise<WebhookResult>
  /**
   * Reads a reference a Work's thread gives to follow a Topic (a link, `#12`)
   * into this Source's Topic; `undefined` when the reference is not this
   * Source's (another repository, another platform).
   */
  topicRef?(source: SourceRecord, ref: string): TopicRef | undefined
  /**
   * Whether a Source of this kind hears its platform through a held
   * connection ({@link listen}) instead of webhooks: for a server with no
   * public URL (Slack's Socket Mode, Feishu's long connection).
   */
  listens?(config: Readonly<Record<string, unknown>>): boolean
  /**
   * Holds one connection for the Source and hands what it hears to `sink`
   * until the connection ends (resolve) or `signal` aborts. The caller runs
   * it once in the cluster, under the lease `source:<id>`, and again after it
   * ends; throw when it cannot connect at all.
   */
  listen?(source: SourceRecord, sink: SignalSink, signal: AbortSignal): Promise<void>
  /**
   * Gets the code a Work asked on this Source works on into `dir`, a folder
   * in the Desk's workspace (GitHub: a shallow clone of the repository on
   * the branch `branch`). Answers what is there, for the Work's brief ("the GitHub repository …"), or
   * `undefined` when the Source has no code. Throws when it cannot; the Work
   * then starts without it.
   */
  checkout?(source: SourceRecord, input: { dir: string; branch: string }): Promise<string | undefined>
  /**
   * Reads a Topic's state from the platform now (GitHub: a pull request's
   * title and its checks), for a Work's page; `undefined` when it has none.
   * Throws when it cannot; the page then shows what the Desk kept.
   */
  topicStatus?(source: SourceRecord, externalKey: string): Promise<TopicStatus | undefined>
  /** Writes one message to a Topic's reply path. Throws on a passing failure; it is retried. */
  send(source: SourceRecord, path: ReplyPath, message: OutgoingMessage): Promise<SendResult>
}

/**
 * `ctx.sources`: the registry of Source kinds. Kinds register from their own
 * plugins; the Desk engine reaches them only through here, so it never
 * imports a kind.
 */
export class SourcesService extends Service {
  private readonly registered = new Map<string, SourceKind>()

  constructor(ctx: Context) {
    super(ctx, 'sources')
  }

  /** Adds a kind; a second kind with the same name is a composition error. */
  register(kind: SourceKind): () => void {
    if (this.registered.has(kind.kind)) throw new Error(`source kind ${kind.kind} is already registered`)
    this.registered.set(kind.kind, kind)
    return () => {
      if (this.registered.get(kind.kind) === kind) this.registered.delete(kind.kind)
    }
  }

  kind(name: string): SourceKind | undefined {
    return this.registered.get(name)
  }

  kinds(): SourceKind[] {
    return [...this.registered.values()]
  }
}

/** Mounts the registry: `await ctx.plugin(sources)`. */
export const sources = {
  name: 'desk-sources',
  apply(ctx: Context): void {
    // The service provides itself on `ctx`; kinds unregister with their own plugins.
    new SourcesService(ctx)
  },
}

export const name = '@virga/sources'
export * from './hosts.js'
