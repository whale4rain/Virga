import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@tnega/core'
import { DeskError, OWNER_WAYS, type DeskRole, type SourceRecord } from '@virga/desk'
import { normalizePolicy } from '@virga/policy'
import type { SourceKind } from '@virga/sources'
import { DeskStreams } from './stream.js'
import { HttpError, MAX_BODY_BYTES, errorMessage, readJsonBody, sendError, sendJson } from '@tnega/web-kit'

/**
 * The Desk's HTTP surface on a server.
 *
 * - `POST /hooks/<hookId>`: a Source's webhook. It is outside `/api/`, so no
 *   sign-in applies: the unguessable hook id picks the Source, and the
 *   Source checks the platform's signature with its own secret.
 * - `GET /api/desk`: the signed-in person's Desk and its Sources (no secrets).
 * - `POST /api/desk/sources`: add a Source; the answer carries its hook URL
 *   and secret, shown once.
 * - `PUT /api/desk/policy`: replace the Desk's Policy (`{ policy, expectedVersion? }`);
 *   a stale `expectedVersion` is a 409, so two editors do not undo each other.
 *   A rule that would start Work by itself without enough reviewed forecasts is a 400.
 * - `POST /api/desk/policy/replay` (`{ policy, since? }`): what a draft Policy's Gate
 *   would have answered differently on the recorded Signals; nothing is saved.
 * - `GET /api/desk/works`: the Desk's open Works and the latest 100 ended ones (`?ended=` for up to 1000), with their stages.
 * - `POST /api/desk/works` (`{ title, scope, text }`): Work asked of the Desk directly, with a budget like any other.
 * - `GET /api/desk/works/<id>`: one Work, the request it came from, its Topics.
 * - `POST /api/desk/works/<id>/messages` (`{ text }`): tell the Work something;
 *   an ended Work (not a stopped one) resumes.
 * - `POST /api/desk/works/<id>/stop` (`{ reason? }`), `/retry`.
 * - `POST /api/desk/signals/<id>/reassess`: a Signal the Desk set aside goes to
 *   the coordinator again.
 * - `GET /api/desk/sources`, `PUT /api/desk/sources/<id>` (`{ enabled }` and/or `{ config }`, laid over the current configuration).
 * - `GET /api/desk` also says the sender's `role` and the `desks` they can open
 *   (send `x-virga-desk: <id>` to open a shared one). `POST /api/desk/members`
 *   (`{ login }`, the owner) shares the Desk; `DELETE /api/desk/members/<accountId>`
 *   stops (the owner, or a member leaving). Sources, rules and members are the
 *   owner's; members act on Works, relays, forecasts, people and notes.
 * - `GET /api/desk/relays`: messages for the owner from people who may not ask;
 *   `POST /api/desk/relays/<signalId>` (`{ action: 'do' | 'reply' | 'ignore', text? }`).
 * - `GET /api/desk/contacts` (with suggestions), `POST /api/desk/contacts`
 *   (`{ name, accounts: [{ sourceId, actorId }] }`), `PUT` / `DELETE /api/desk/contacts/<id>`.
 * - `GET /api/desk/memory?subject=<subject>` (all without one), `POST /api/desk/memory`
 *   (`{ subject, text }`, the owner's note), `DELETE /api/desk/memory/<id>`.
 * - `GET /api/desk/health` (the owner): `{ ok, checks }`, what keeps the Desk from working
 *   (the model, a Source's key or reach, replies that did not get through).
 * - `GET /api/desk/usage?month=YYYY-MM` (the owner): tokens and minutes the Desk used that
 *   month (default this one, UTC), day by day for its Works and its coordinator, with the
 *   Policy's `limits.monthlyTokens` cap and, with `limits.tokenPrice`, a cost.
 * - `GET /api/desk/keys` (the owner): the keys this server's Sources use and
 *   whether each is saved, never a value; `PUT /api/desk/keys/<NAME>` (`{ value }`)
 *   keeps one in the Desk folder's secrets, `DELETE` forgets it.
 * - `GET /api/desk/stream` (`?desk=<id>` for a shared one): Server-Sent Events,
 *   `event: desk` with `{ revision, areas? }` whenever the Desk changes, so a
 *   screen refetches what changed instead of polling. See `stream.ts`.
 * - `GET /api/desk/forecast?since=<ms>`: what the Desk would have taken on,
 *   with a summary per written rule; `POST /api/desk/forecast/<id>/review`
 *   (`{ right, note? }`) says whether it was right.
 */

/** Which Desk a request is for, and who sent it. */
export interface DeskAccess {
  deskId: string
  /** The signed-in account: who did what the request does. */
  accountId: string
  role: DeskRole
}

/** A Desk the signed-in account can open, for the switcher. */
export interface DeskChoice {
  id: string
  role: DeskRole
  /** The owner's name. */
  name: string
}

export interface DeskRoutesConfig {
  /**
   * The Desk this request is for and who sent it: the sender's own Desk, made
   * on first use, or a Desk they share (header `x-virga-desk`); `undefined`
   * when the request has no Desk (signed out, or not a server). The
   * composition layer makes the Desk's Project and calls `ctx.desk.ensureDesk`.
   */
  deskFor(req: IncomingMessage): Promise<DeskAccess | undefined>
  /** The Desks the sender can open, own first. Absent: their own alone. */
  desksFor?(req: IncomingMessage): Promise<DeskChoice[]>
  /** An account on this server, by login or id, to share a Desk with. */
  findAccount?(loginOrId: string): Promise<{ id: string; name: string; disabled: boolean } | undefined>
  /**
   * Whether this request's sender has a Desk, without making one: the `desk`
   * feature of `GET /api/info`, so the app shows the Desk only to people who
   * can use it. Absent: everyone who reaches the routes.
   */
  available?(req: IncomingMessage): boolean
  /**
   * The keys the Desk's Sources use, kept in its folder's remembered secrets.
   * Values go in and never come out: the list says only whether one is saved.
   */
  keys?: {
    list(deskId: string): Promise<Array<{ name: string; title: string; kinds: string[]; saved: boolean }>>
    set(deskId: string, name: string, value: string): Promise<void>
    forget(deskId: string, name: string): Promise<boolean>
  }
  /** The server's public URL: Sources then show `hookUrl`, the whole webhook address. */
  publicUrl?: string
  /** `GET /api/desk/health`: what keeps the Desk from working, as a list of checks. */
  health?(deskId: string): Promise<Array<{ id: string; ok: boolean; title: string; detail?: string; fix?: string; sourceId?: string }>>
  /** How often `GET /api/desk/stream` looks for writes made on other servers; default 3 s. */
  streamPollMs?: number
}

const HOOKS = '/hooks/'
/** A platform's event is a few kilobytes; anyone can post to a hook, so its body is kept small. */
export const HOOK_BODY_BYTES = 256 * 1024

async function readRaw(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.byteLength
    if (size > maxBytes) throw new HttpError(413, 'request body too large')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

function headers(req: IncomingMessage): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(req.headers)) out[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value
  return out
}

/** A Source as the API shows it: its hook path, never its secret or the configuration keys its kind keeps private. */
export function publicSource(source: SourceRecord, hidden: readonly string[] = []): Record<string, unknown> {
  const config = Object.fromEntries(Object.entries(source.config).filter(([key]) => !hidden.includes(key)))
  return {
    id: source.id, kind: source.kind, name: source.name, config, enabled: source.enabled, createdAt: source.createdAt,
    ...(source.hookId ? { hookPath: `${HOOKS}${source.hookId}` } : {}),
  }
}

/**
 * A Source as the API shows it, given its kind on this server. A kind the
 * server no longer has (turned off in `VIRGA_SOURCES`) cannot say which
 * keys are credentials, so none of that Source's configuration is shown.
 */
export function shownSource(source: SourceRecord, kind: Pick<SourceKind, 'privateConfig'> | undefined): Record<string, unknown> {
  return kind ? publicSource(source, kind.privateConfig ?? []) : { ...publicSource(source), config: {} }
}

const WORKS = '/api/desk/works/'
const SIGNALS = '/api/desk/signals/'
const SOURCES = '/api/desk/sources/'
const FORECAST = '/api/desk/forecast/'
const RELAYS = '/api/desk/relays/'
const CONTACTS = '/api/desk/contacts/'
const MEMORY = '/api/desk/memory/'
const MEMBERS = '/api/desk/members/'
const KEYS = '/api/desk/keys/'

/** `<prefix><id>` or `<prefix><id>/<action>`; ids are opaque and never hold a slash. */
function pathParts(pathname: string, prefix: string): { id: string; action?: string } {
  const [id, action, ...rest] = pathname.slice(prefix.length).split('/')
  if (!id || rest.length > 0) throw new HttpError(404, 'not found')
  let decoded: string
  try {
    decoded = decodeURIComponent(id)
  } catch {
    throw new HttpError(404, 'not found')
  }
  // Postgres refuses a NUL in text; no id holds a control character.
  if ([...decoded].some(char => char.charCodeAt(0) < 0x20)) throw new HttpError(404, 'not found')
  return { id: decoded, ...(action ? { action } : {}) }
}

function optionalText(body: Record<string, unknown>, name: string): string | undefined {
  const value = body[name]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new HttpError(400, `${name} must be a string`)
  return value.trim() || undefined
}

function status(error: unknown): number {
  if (error instanceof HttpError) return error.status
  if (error instanceof DeskError) {
    switch (error.code) {
      case 'DESK_INVALID': return 400
      case 'DESK_NOT_FOUND': return 404
      case 'DESK_CONFLICT': return 409
      case 'DESK_BUSY': return 503
      default: return 500
    }
  }
  return 500
}

export const deskRoutes = {
  name: 'desk-routes',
  inject: ['desk', 'webServer'],
  apply(ctx: Context, config: DeskRoutesConfig): void {
    const web = ctx.get('webServer')
    const desk = ctx.get('desk')
    const handle = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, kind: 'exact' | 'prefix', run: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void>): void => {
      ctx.fiber.effect(() => web.register({
        kind, method, path,
        // The Desk is found from who is signed in; a member reaches only their own.
        ...(path.startsWith('/api/') ? { scope: 'principal' as const } : {}),
        handler: async (req, res, url) => {
          try {
            await run(req, res, url)
          } catch (error) {
            // An unexpected error's text can name internals (a database, a host, a token's error): logged, not sent.
            const unexpected = !(error instanceof HttpError) && !(error instanceof DeskError)
            if (unexpected) console.error(`[virga] ${method} ${url.pathname}:`, error)
            if (!res.headersSent) sendError(res, status(error), unexpected ? 'the Desk could not do this; the server\'s log says why' : errorMessage(error))
          }
        },
      }), `desk route ${method} ${path}`)
    }
    ctx.fiber.effect(() => web.registerFeature('desk', req => config.available?.(req) ?? true), 'desk feature')
    /** A Source for the API, with its kind's private configuration left out. */
    const base = config.publicUrl?.replace(/\/+$/u, '')
    // With a public URL, the whole address to paste into the platform, not only its path.
    const shown = (source: SourceRecord) => {
      const view = shownSource(source, ctx.get('sources', false)?.kind(source.kind))
      return base && source.hookId ? { ...view, hookUrl: `${base}${HOOKS}${source.hookId}` } : view
    }
    /** A Source as a member sees it: what it is, not where its hook is or how it is set up; those are the owner's. */
    const shownTo = (req: IncomingMessage, heard: Readonly<Record<string, number>> = {}) => (source: SourceRecord): Record<string, unknown> => {
      // When it last heard something: the first thing to check after connecting one.
      const last = heard[source.id]
      const when = last !== undefined ? { lastSignalAt: last } : {}
      if (access.get(req)?.role === 'owner') return { ...shown(source), ...when }
      return { id: source.id, kind: source.kind, name: source.name, config: {}, enabled: source.enabled, createdAt: source.createdAt, ...when }
    }
    const access = new WeakMap<IncomingMessage, DeskAccess>()
    /** The request's Desk; with `owner`, only its owner may do this (Sources, rules, members). */
    const signedIn = async (req: IncomingMessage, need?: 'owner'): Promise<string> => {
      const found = await config.deskFor(req)
      if (!found) throw new HttpError(404, 'no Desk for this account')
      if (need === 'owner' && found.role !== 'owner') throw new HttpError(403, 'only the Desk\'s owner can do this')
      access.set(req, found)
      return found.deskId
    }
    /** Who sent a request {@link signedIn} has read. */
    const actor = (req: IncomingMessage): string => {
      const found = access.get(req)
      if (!found) throw new HttpError(404, 'no Desk for this account')
      return found.accountId
    }

    handle('POST', HOOKS, 'prefix', async (req, res, url) => {
      const hookId = url.pathname.slice(HOOKS.length)
      if (!/^[0-9a-f]{32}$/.test(hookId)) return sendError(res, 404, 'no such hook')
      const body = await readRaw(req, HOOK_BODY_BYTES)
      const answer = await desk.receiveWebhook(hookId, { headers: headers(req), body })
      res.writeHead(answer.status, { 'content-type': `${answer.contentType ?? 'text/plain'}; charset=utf-8` })
      res.end(answer.text)
    })
    handle('GET', '/api/desk', 'exact', async (req, res) => {
      const deskId = await signedIn(req)
      const [record, sources, policy, heard] = await Promise.all([desk.desk(deskId), desk.sources(deskId), desk.policy(deskId), desk.sourcesHeard(deskId)])
      if (!record) throw new HttpError(404, 'no Desk for this account')
      // The Source kinds this server has, so the screen offers only those.
      const kinds = (ctx.get('sources', false)?.kinds() ?? []).map(kind => ({ kind: kind.kind, title: kind.title, hookSecret: kind.webhooks ? kind.hookSecret ?? 'generated' : undefined }))
      const role = access.get(req)?.role ?? 'owner'
      const desks = config.desksFor ? await config.desksFor(req) : [{ id: record.id, role: 'owner' as const, name: '' }]
      sendJson(res, 200, { desk: record, role, you: actor(req), desks, sources: sources.map(shownTo(req, heard)), policy, kinds })
    })
    handle('POST', '/api/desk/members', 'exact', async (req, res) => {
      const deskId = await signedIn(req, 'owner')
      const body = await readJsonBody(req)
      const login = optionalText(body, 'login')
      if (!login) throw new HttpError(400, 'login must name an account')
      const account = await config.findAccount?.(login)
      if (!account || account.disabled) throw new HttpError(404, `no account ${login} on this server`)
      sendJson(res, 201, { member: await desk.addMember(deskId, { accountId: account.id, name: account.name, by: actor(req) }) })
    })
    handle('DELETE', MEMBERS, 'prefix', async (req, res, url) => {
      const deskId = await signedIn(req)
      const { id, action } = pathParts(url.pathname, MEMBERS)
      if (action) throw new HttpError(404, 'not found')
      // The owner removes anyone; a member can leave.
      if (access.get(req)?.role !== 'owner' && id !== actor(req)) throw new HttpError(403, 'only the Desk\'s owner can do this')
      await desk.removeMember(deskId, id)
      sendJson(res, 200, { ok: true })
    })
    handle('POST', '/api/desk/sources', 'exact', async (req, res) => {
      const deskId = await signedIn(req, 'owner')
      const body = await readJsonBody(req)
      if (typeof body.kind !== 'string') throw new HttpError(400, 'kind must be a string')
      if (body.secret !== undefined && typeof body.secret !== 'string') throw new HttpError(400, 'secret must be a string')
      const config = typeof body.config === 'object' && body.config !== null ? Object.fromEntries(Object.entries(body.config)) : {}
      const source = await desk.addSource(deskId, { kind: body.kind, config, ...(typeof body.secret === 'string' ? { secret: body.secret } : {}) })
      // A secret the Desk made is shown once, to set up the platform's webhook; one the person gave is never echoed.
      const made = source.hookSecret !== undefined && body.secret === undefined
      sendJson(res, 201, { source: shown(source), ...(made ? { hookSecret: source.hookSecret } : {}) })
    })
    handle('PUT', '/api/desk/policy', 'exact', async (req, res) => {
      const deskId = await signedIn(req, 'owner')
      const body = await readJsonBody(req)
      const expected = body.expectedVersion
      if (expected !== undefined && !(typeof expected === 'number' && Number.isInteger(expected) && expected >= 0)) {
        throw new HttpError(400, 'expectedVersion must be a whole number')
      }
      let policy
      try {
        policy = normalizePolicy(body.policy)
      } catch (error) {
        throw new HttpError(400, errorMessage(error))
      }
      const saved = await desk.savePolicy(deskId, policy, { by: actor(req), ...(expected !== undefined ? { expectedVersion: expected } : {}) })
      sendJson(res, 200, { policy: saved })
    })
    handle('POST', '/api/desk/policy/replay', 'exact', async (req, res) => {
      const deskId = await signedIn(req)
      const body = await readJsonBody(req)
      const since = body.since
      if (since !== undefined && !(typeof since === 'number' && Number.isFinite(since) && since >= 0)) {
        throw new HttpError(400, 'since must be a time in milliseconds')
      }
      let policy
      try {
        policy = normalizePolicy(body.policy)
      } catch (error) {
        throw new HttpError(400, errorMessage(error))
      }
      sendJson(res, 200, { replay: await desk.replayPolicy(deskId, policy, since !== undefined ? { since } : {}) })
    })
    handle('GET', '/api/desk/relays', 'exact', async (req, res) => {
      const deskId = await signedIn(req)
      sendJson(res, 200, { relays: await desk.relays(deskId) })
    })
    handle('POST', RELAYS, 'prefix', async (req, res, url) => {
      const deskId = await signedIn(req)
      const { id, action: extra } = pathParts(url.pathname, RELAYS)
      if (extra) throw new HttpError(404, 'not found')
      const body = await readJsonBody(req)
      const action = body.action
      if (action !== 'do' && action !== 'reply' && action !== 'ignore') throw new HttpError(400, 'action must be do, reply or ignore')
      const text = optionalText(body, 'text')
      const disposition = await desk.answerRelay(deskId, id, { action, by: actor(req), ...(text ? { text } : {}) })
      sendJson(res, 200, { ok: true, disposition })
    })
    const contactBody = async (req: IncomingMessage): Promise<{ name: string; accounts: Array<{ sourceId: string; actorId: string }> }> => {
      const body = await readJsonBody(req)
      if (typeof body.name !== 'string') throw new HttpError(400, 'name must be a string')
      if (!Array.isArray(body.accounts)) throw new HttpError(400, 'accounts must be a list')
      const accounts = body.accounts.map((entry: unknown) => {
        const account = typeof entry === 'object' && entry !== null ? Object.fromEntries(Object.entries(entry)) : {}
        if (typeof account.sourceId !== 'string' || typeof account.actorId !== 'string') throw new HttpError(400, 'each account needs sourceId and actorId')
        return { sourceId: account.sourceId, actorId: account.actorId }
      })
      return { name: body.name, accounts }
    }
    handle('GET', '/api/desk/contacts', 'exact', async (req, res) => {
      const deskId = await signedIn(req)
      sendJson(res, 200, await desk.contacts(deskId))
    })
    handle('POST', '/api/desk/contacts', 'exact', async (req, res) => {
      const deskId = await signedIn(req)
      sendJson(res, 201, { contact: await desk.saveContact(deskId, await contactBody(req)) })
    })
    handle('PUT', CONTACTS, 'prefix', async (req, res, url) => {
      const deskId = await signedIn(req)
      const { id, action: extra } = pathParts(url.pathname, CONTACTS)
      if (extra) throw new HttpError(404, 'not found')
      sendJson(res, 200, { contact: await desk.saveContact(deskId, { id, ...await contactBody(req) }) })
    })
    handle('DELETE', CONTACTS, 'prefix', async (req, res, url) => {
      const deskId = await signedIn(req)
      const { id, action: extra } = pathParts(url.pathname, CONTACTS)
      if (extra) throw new HttpError(404, 'not found')
      await desk.deleteContact(deskId, id)
      sendJson(res, 200, { ok: true })
    })
    handle('GET', '/api/desk/memory', 'exact', async (req, res, url) => {
      const deskId = await signedIn(req)
      const subject = url.searchParams.get('subject')?.trim()
      sendJson(res, 200, { notes: await desk.memory(deskId, subject || undefined) })
    })
    handle('POST', '/api/desk/memory', 'exact', async (req, res) => {
      const deskId = await signedIn(req)
      const body = await readJsonBody(req)
      if (typeof body.subject !== 'string' || typeof body.text !== 'string') throw new HttpError(400, 'subject and text must be strings')
      if (body.subject.startsWith('signal:')) throw new HttpError(400, 'name a person or a rule')
      // Every Work follows the owner's ways: a member sharing the Desk cannot set them.
      if (body.subject === OWNER_WAYS && access.get(req)?.role === 'member') throw new HttpError(403, 'only the owner says how Works are done')
      sendJson(res, 201, { note: await desk.remember(deskId, { subject: body.subject, text: body.text, by: access.get(req)?.role === 'member' ? 'member' : 'owner' }) })
    })
    handle('DELETE', MEMORY, 'prefix', async (req, res, url) => {
      const deskId = await signedIn(req)
      const { id, action: extra } = pathParts(url.pathname, MEMORY)
      if (extra) throw new HttpError(404, 'not found')
      await desk.forget(deskId, id)
      sendJson(res, 200, { ok: true })
    })
    handle('GET', '/api/desk/usage', 'exact', async (req, res, url) => {
      // The owner's: what the Desk costs is theirs to see and cap.
      const deskId = await signedIn(req, 'owner')
      const month = url.searchParams.get('month') ?? undefined
      sendJson(res, 200, await desk.usage(deskId, month ? { month } : {}))
    })
    const health = config.health
    if (health) {
      handle('GET', '/api/desk/health', 'exact', async (req, res) => {
        // The owner's: errors and key names are about their setup.
        const checks = await health(await signedIn(req, 'owner'))
        sendJson(res, 200, { ok: checks.every(check => check.ok), checks })
      })
    }
    const keys = config.keys
    if (keys) {
      handle('GET', '/api/desk/keys', 'exact', async (req, res) => {
        sendJson(res, 200, { keys: await keys.list(await signedIn(req, 'owner')) })
      })
      handle('PUT', KEYS, 'prefix', async (req, res, url) => {
        const deskId = await signedIn(req, 'owner')
        const { id, action } = pathParts(url.pathname, KEYS)
        if (action) throw new HttpError(404, 'not found')
        const body = await readJsonBody(req, 16 * 1024)
        const value = typeof body.value === 'string' ? body.value.trim() : ''
        if (!value) throw new HttpError(400, 'value must be the key')
        if (/[\r\n]/u.test(value)) throw new HttpError(400, 'a key is one line')
        await keys.set(deskId, id, value)
        sendJson(res, 200, { ok: true })
      })
      handle('DELETE', KEYS, 'prefix', async (req, res, url) => {
        const deskId = await signedIn(req, 'owner')
        const { id, action } = pathParts(url.pathname, KEYS)
        if (action) throw new HttpError(404, 'not found')
        sendJson(res, 200, { ok: await keys.forget(deskId, id) })
      })
    }
    const streams = new DeskStreams(desk, config.streamPollMs)
    ctx.fiber.effect(() => () => streams.close(), 'desk streams')
    handle('GET', '/api/desk/stream', 'exact', async (req, res, url) => {
      // An EventSource cannot send headers: `?desk=<id>` opens a shared Desk's stream instead.
      const asked = url.searchParams.get('desk')
      if (asked && req.headers['x-virga-desk'] === undefined) req.headers['x-virga-desk'] = asked
      await streams.open(await signedIn(req), res)
    })
    handle('POST', '/api/desk/works', 'exact', async (req, res) => {
      // The owner's own ask skips the Gate, so it is the owner's alone.
      const deskId = await signedIn(req, 'owner')
      const body = await readJsonBody(req, 16 * 1024)
      const title = optionalText(body, 'title')
      const scope = optionalText(body, 'scope')
      const text = optionalText(body, 'text')
      if (!title || !scope || !text) throw new HttpError(400, 'a Work needs title, scope and text')
      sendJson(res, 201, { work: await desk.startOwnWork(deskId, { title, scope, text, by: actor(req) }) })
    })
    handle('GET', '/api/desk/works', 'exact', async (req, res, url) => {
      const deskId = await signedIn(req)
      // Every open Work, and the latest ended ones: `?ended=` asks for more (at most 1000).
      const asked = url.searchParams.get('ended')
      const ended = asked === null ? undefined : Number(asked)
      if (ended !== undefined && (!Number.isInteger(ended) || ended < 0 || ended > 1000)) throw new HttpError(400, 'ended must be a whole number up to 1000')
      sendJson(res, 200, { works: await desk.works(deskId, ended === undefined ? {} : { ended }) })
    })
    handle('GET', WORKS, 'prefix', async (req, res, url) => {
      const deskId = await signedIn(req)
      const { id, action } = pathParts(url.pathname, WORKS)
      if (action) throw new HttpError(404, 'not found')
      const work = await desk.workDetail(deskId, id)
      if (!work) throw new HttpError(404, 'no such Work')
      sendJson(res, 200, { work })
    })
    handle('POST', WORKS, 'prefix', async (req, res, url) => {
      const deskId = await signedIn(req)
      const { id, action } = pathParts(url.pathname, WORKS)
      const body = await readJsonBody(req)
      const by = actor(req)
      if (action === 'messages') {
        const text = optionalText(body, 'text')
        if (!text) throw new HttpError(400, 'text must not be empty')
        const from = access.get(req)?.role === 'owner' ? 'person' : 'member'
        return sendJson(res, 200, { work: await desk.note(deskId, id, { from, by, text }) })
      }
      if (action === 'stop') {
        if (!await desk.work(deskId, id)) throw new HttpError(404, 'no such Work')
        const reason = optionalText(body, 'reason')
        return sendJson(res, 200, { work: await desk.stop(deskId, id, by, reason) })
      }
      if (action === 'retry') return sendJson(res, 200, { work: await desk.retry(deskId, id, by) })
      throw new HttpError(404, 'not found')
    })
    handle('POST', SIGNALS, 'prefix', async (req, res, url) => {
      const deskId = await signedIn(req)
      const { id, action } = pathParts(url.pathname, SIGNALS)
      if (action !== 'reassess') throw new HttpError(404, 'not found')
      await readJsonBody(req)
      const disposition = await desk.reassess(deskId, id, actor(req))
      sendJson(res, 200, { ok: true, disposition })
    })
    handle('GET', '/api/desk/forecast', 'exact', async (req, res, url) => {
      const deskId = await signedIn(req)
      const since = url.searchParams.get('since')
      const sinceMs = since === null ? undefined : Number(since)
      if (sinceMs !== undefined && !Number.isFinite(sinceMs)) throw new HttpError(400, 'since must be a time in milliseconds')
      sendJson(res, 200, await desk.forecasts(deskId, sinceMs !== undefined ? { since: sinceMs } : {}))
    })
    handle('POST', FORECAST, 'prefix', async (req, res, url) => {
      const deskId = await signedIn(req)
      const { id, action } = pathParts(url.pathname, FORECAST)
      if (action !== 'review') throw new HttpError(404, 'not found')
      const body = await readJsonBody(req)
      if (typeof body.right !== 'boolean') throw new HttpError(400, 'right must be true or false')
      const note = optionalText(body, 'note')
      const decision = await desk.reviewForecast(deskId, id, { right: body.right, by: actor(req), ...(note ? { note } : {}) })
      sendJson(res, 200, { decision })
    })
    handle('GET', '/api/desk/sources', 'exact', async (req, res) => {
      const deskId = await signedIn(req)
      const [list, heard] = await Promise.all([desk.sources(deskId), desk.sourcesHeard(deskId)])
      sendJson(res, 200, { sources: list.map(shownTo(req, heard)) })
    })
    handle('PUT', SOURCES, 'prefix', async (req, res, url) => {
      const deskId = await signedIn(req, 'owner')
      const { id, action } = pathParts(url.pathname, SOURCES)
      if (action) throw new HttpError(404, 'not found')
      const body = await readJsonBody(req)
      if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false')
      const config = body.config
      if (config !== undefined && (typeof config !== 'object' || config === null || Array.isArray(config))) throw new HttpError(400, 'config must be an object')
      if (body.enabled === undefined && config === undefined) throw new HttpError(400, 'give enabled or config')
      const patch = {
        ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
        ...(config ? { config: Object.fromEntries(Object.entries(config)) } : {}),
      }
      sendJson(res, 200, { source: shown(await desk.setSource(deskId, id, patch)) })
    })
  },
}

export const name = '@virga/desk-routes'
