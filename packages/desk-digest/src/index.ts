import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@tnega/core'
import { HttpError, errorMessage, readJsonBody, sendError, sendJson } from '@tnega/web-kit'
import { errorText, type DeskLogger, type DigestSetting, type WorkView } from '@virga/desk'
import nodemailer from 'nodemailer'

/**
 * A Desk's daily email: what finished in the last day, what needs the owner,
 * and what waits, with a link to each. For an owner away from the screen.
 *
 * - `GET /api/desk/digest`: `{ email, hour, available }` (owner only);
 *   `available` says whether this server can send mail (`VIRGA_SMTP_URL`).
 * - `PUT /api/desk/digest` (`{ email: string | null, hour?: 0-23 }`, UTC).
 * - Every hour, each Desk whose hour it is and that had none today gets one.
 */

export interface DigestMail {
  to: string
  subject: string
  text: string
}

/** Sends one mail; the server's is SMTP, tests stand one in. */
export type MailSender = (mail: DigestMail) => Promise<void>

export interface DeskDigestConfig {
  /** The Desk this request is for, who sent it, and whether they own it. */
  deskFor(req: IncomingMessage): Promise<{ deskId: string; role: 'owner' | 'member' } | undefined>
  /** Sends mail; absent, the digest cannot be turned on (`available: false`). */
  send?: MailSender
  /** The Desk screen's address, for links: `https://desk.example/virga/`. Absent, the mail has no links. */
  screenUrl?: string
  /** A Desk's Works; the Desk service's by default. */
  works?(deskId: string): Promise<WorkView[]>
  now?(): number
  log?: DeskLogger
}

type RouteHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>

/** A route that answers its own errors: an HttpError as it says, anything else without its text. */
function guarded(run: RouteHandler): RouteHandler {
  return async (req, res) => {
    try {
      await run(req, res)
    } catch (error) {
      const known = error instanceof HttpError
      if (!known) console.error(`[virga] ${req.method ?? ''} ${req.url ?? ''}:`, error)
      if (!res.headersSent) sendError(res, known ? error.status : 500, known ? errorMessage(error) : 'the Desk could not do this; the server\'s log says why')
    }
  }
}

/** The digest's schedule: one entry, every hour. */
export const DESK_DIGEST = 'desk.digest'
const HOUR_MS = 60 * 60_000

/** An SMTP sender from `smtps://user:pass@host:465` (or `smtp://…` with STARTTLS), from `from`. */
export function smtpSender(url: string, from: string): MailSender {
  const transport = nodemailer.createTransport(url)
  return async mail => {
    await transport.sendMail({ from, to: mail.to, subject: mail.subject, text: mail.text })
  }
}

/** A plausible single address: no list, no display name, no header tricks. */
export function emailOf(value: unknown): string {
  if (typeof value !== 'string') throw new HttpError(400, 'email must be a string or null')
  const email = value.trim()
  if (email.length > 254 || !/^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/u.test(email)) throw new HttpError(400, 'email must be one address, like you@example.com')
  return email
}

/** What a Work needs, in a line: a held-back reply says why it was held, never only its thread's question. */
function needSaid(work: WorkView['work']): string | undefined {
  const held = work.heldReply
  const since = Math.max(work.ask?.at ?? -Infinity, work.latestReport?.at ?? -Infinity)
  if (held && held.at >= since) return `its reply was held back: it carried ${held.what}, so nothing was posted`
  return work.ask?.question ?? work.latestReport?.text
}

/** The mail for one Desk's day, or `undefined` when there is nothing to say. */
export function digestMail(to: string, views: readonly WorkView[], now: number, screenUrl?: string): DigestMail | undefined {
  const since = now - 24 * HOUR_MS
  const screen = screenUrl?.replace(/\/+$/u, '')
  const link = (view: WorkView) => screen ? `\n   ${screen}/#desk/work/${encodeURIComponent(view.work.id)}` : ''
  const line = (view: WorkView, said?: string) => ` - ${view.work.title}${said ? `: ${said}` : ''}${link(view)}`
  const needs = views.filter(view => view.group === 'you')
  const done = views.filter(view => view.work.ended && view.work.ended.at >= since && view.work.ended.outcome !== 'stopped' && view.work.ended.outcome !== 'dropped')
  const waiting = views.filter(view => !view.work.ended && view.assignment?.status === 'waiting')
  const working = views.filter(view => !view.work.ended && view.group === 'tnega' && view.assignment?.status !== 'waiting')
  if (needs.length + done.length + waiting.length === 0) return undefined
  const parts: string[] = []
  if (needs.length) parts.push(`Needs you (${needs.length})\n${needs.map(view => line(view, needSaid(view.work))).join('\n')}`)
  if (done.length) parts.push(`Finished in the last day (${done.length})\n${done.map(view => line(view, view.work.ended?.outcome === 'merged' ? 'merged' : view.work.latestReport?.text)).join('\n')}`)
  if (waiting.length) {
    parts.push(`Waiting to start (${waiting.length})\n${waiting.map(view => line(view, view.assignment?.waitingFor === 'cap' ? "this month's token cap is used up" : 'every slot is taken')).join('\n')}`)
  }
  if (working.length) parts.push(`Working now: ${working.length}`)
  const subject = needs.length
    ? `${needs.length} ${needs.length === 1 ? 'thing needs' : 'things need'} you${done.length ? `, ${done.length} finished` : ''}`
    : `${done.length} finished${waiting.length ? `, ${waiting.length} waiting` : ''}`
  const open = screen ? `Open your Desk: ${screen}/\n\n` : ''
  const off = 'This comes once a day. Turn it off in Rules, under "A daily email".'
  return { to, subject: `Your Desk: ${subject}`, text: `${open}${parts.join('\n\n')}\n\n${off}\n` }
}

/**
 * The Desk screen's address as this request came to it (the browser's
 * Origin), for the mail's links when the server has no public URL.
 */
export function screenOf(req: IncomingMessage): string | undefined {
  const origin = req.headers.origin
  if (typeof origin !== 'string') return undefined
  try {
    const url = new URL(origin)
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return undefined
    return `${url.origin}/virga/`
  } catch {
    return undefined
  }
}

/** Mounts the routes and the hourly digest: `await ctx.plugin(deskDigest, config)`. */
export const deskDigest = {
  name: 'desk-digest',
  inject: ['deskStore', 'effects', 'webServer'],
  async apply(ctx: Context, config: DeskDigestConfig): Promise<void> {
    const store = ctx.get('deskStore')
    const web = ctx.get('webServer')
    const effects = ctx.get('effects')
    const now = config.now ?? Date.now
    const works = config.works ?? (deskId => ctx.get('desk').works(deskId))
    const owner = async (req: IncomingMessage) => {
      const found = await config.deskFor(req)
      if (!found) throw new HttpError(404, 'no Desk for this account')
      if (found.role !== 'owner') throw new HttpError(403, 'only the Desk\'s owner can do this')
      return found.deskId
    }
    ctx.fiber.effect(() => web.register({
      kind: 'exact', method: 'GET', path: '/api/desk/digest', scope: 'principal',
      handler: guarded(async (req, res) => {
        const deskId = await owner(req)
        const setting = await store.atomic(deskId, tx => tx.digest(), { lock: false })
        sendJson(res, 200, { email: setting?.email ?? null, hour: setting?.hour ?? 7, available: config.send !== undefined })
      }),
    }), 'desk digest GET')
    ctx.fiber.effect(() => web.register({
      kind: 'exact', method: 'PUT', path: '/api/desk/digest', scope: 'principal',
      handler: guarded(async (req, res) => {
        const deskId = await owner(req)
        const body = await readJsonBody(req)
        const hour = body.hour === undefined ? 7 : body.hour
        if (typeof hour !== 'number' || !Number.isInteger(hour) || hour < 0 || hour > 23) throw new HttpError(400, 'hour must be a whole hour, 0 to 23 (UTC)')
        if (body.email === null) {
          await store.atomic(deskId, tx => tx.setDigest(undefined))
          sendJson(res, 200, { email: null, hour, available: config.send !== undefined })
          return
        }
        if (!config.send) throw new HttpError(409, 'this server sends no mail: whoever runs it sets VIRGA_SMTP_URL and VIRGA_MAIL_FROM')
        const email = emailOf(body.email)
        await store.atomic(deskId, async tx => {
          const known = await tx.digest()
          // A new hour or address waits for its hour; today's, if sent, stays sent.
          const screen = screenOf(req) ?? known?.screen
          const setting: DigestSetting = { deskId, email, hour, ...(known?.sentDay ? { sentDay: known.sentDay } : {}), ...(screen ? { screen } : {}) }
          await tx.setDigest(setting)
        })
        sendJson(res, 200, { email, hour, available: true })
      }),
    }), 'desk digest PUT')

    const send = config.send
    if (!send) return
    ctx.fiber.effect(() => effects.scheduleKind(DESK_DIGEST, { effect: DESK_DIGEST, next: (_spec, after) => (Math.floor(after / HOUR_MS) + 1) * HOUR_MS }), 'desk digest schedule')
    ctx.fiber.effect(() => effects.handle(DESK_DIGEST, async () => {
      const at = now()
      const day = new Date(at).toISOString().slice(0, 10)
      const hour = new Date(at).getUTCHours()
      for (const desk of await store.desks()) {
        try {
          // Taken for today first, by one process: a crash after this skips a day rather than sending twice.
          const claimed = await store.atomic(desk.id, async tx => {
            const setting = await tx.digest()
            if (!setting || setting.sentDay === day || hour < setting.hour) return undefined
            await tx.setDigest({ ...setting, sentDay: day })
            return setting
          })
          if (!claimed) continue
          const mail = digestMail(claimed.email, await works(desk.id), at, config.screenUrl ?? claimed.screen)
          try {
            if (mail) await send(mail)
          } catch (error) {
            // Not sent: given back, so the next hour tries again.
            await store.atomic(desk.id, async tx => {
              // Only the day goes back: an address or hour the owner changed meanwhile stays.
              const current = await tx.digest()
              if (current?.sentDay !== day) return
              await tx.setDigest({ deskId: current.deskId, email: current.email, hour: current.hour, ...(claimed.sentDay ? { sentDay: claimed.sentDay } : {}), ...(current.screen ? { screen: current.screen } : {}) })
            })
            throw error
          }
        } catch (error) {
          config.log?.({ level: 'warn', deskId: desk.id, text: `the daily digest was not sent, tried again in an hour: ${errorText(error)}` })
        }
      }
    }), 'desk digest')
    await effects.schedule({ kind: DESK_DIGEST, key: 'all', spec: {}, nextRunAt: (Math.floor(now() / HOUR_MS) + 1) * HOUR_MS })
  },
}

export const name = '@virga/desk-digest'
