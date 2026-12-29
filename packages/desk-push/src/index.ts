import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@tnega/core'
import type { Effect } from '@tnega/effects'
import { HttpError, errorMessage, readJsonBody, sendError, sendJson } from '@tnega/web-kit'
import { DESK_EFFECTS, errorText, type DeskLogger, type PushDevice, type PushMessage } from '@virga/desk'
import webpush from 'web-push'

/**
 * Web Push for a Desk: the people on a Desk take notices on their devices
 * (a phone, a laptop) when a Work needs them, with the screen closed.
 *
 * - `GET /api/desk/push`: `{ publicKey }`, the Desk's VAPID public key for
 *   `PushManager.subscribe` (`null` when this server cannot push).
 * - `POST /api/desk/push/subscriptions` (`{ subscription, device? }`): this
 *   person's device; `GET` lists theirs, `DELETE …/<id>` takes one off.
 * - The `desk.push` effect sends `{ title, body, url, tag }` to every device on
 *   the Desk; a device the push service says is gone is forgotten.
 */

/** A Desk's VAPID keys (base64url), made once and kept sealed by the composition layer. */
export interface VapidKeys {
  publicKey: string
  privateKey: string
}

/** One push as `web-push` sends it; tests stand one in. */
export type PushSender = (device: PushDevice, payload: string, vapid: VapidKeys & { subject: string }) => Promise<{ statusCode: number }>

export interface DeskPushConfig {
  /** The Desk this request is for, and who sent it (as the Desk's routes find it). */
  deskFor(req: IncomingMessage): Promise<{ deskId: string; accountId: string } | undefined>
  /** The Desk's keys: made on first use and kept (sealed) by the server. */
  vapid(deskId: string): Promise<VapidKeys>
  /** Who the pushes are from, for the push services: a `mailto:` or the server's https URL. */
  subject: string
  /** Where a Work opens on the Desk screen, from its id. */
  workUrl?(workId: string): string
  send?: PushSender
  log?: DeskLogger
}

/** At most this many devices per person on a Desk: the oldest goes. */
export const MAX_DEVICES = 10

/** A route that answers its own errors: an HttpError as it says, anything else without its text. */
export type DeskRouteHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void>

export function guarded(run: DeskRouteHandler): DeskRouteHandler {
  return async (req, res, url) => {
    try {
      await run(req, res, url)
    } catch (error) {
      const known = error instanceof HttpError
      if (!known) console.error(`[virga] ${req.method ?? ''} ${url.pathname}:`, error)
      if (!res.headersSent) sendError(res, known ? error.status : 500, known ? errorMessage(error) : 'the Desk could not do this; the server\'s log says why')
    }
  }
}

/** Fresh VAPID keys. */
export function makeVapidKeys(): VapidKeys {
  return webpush.generateVAPIDKeys()
}

const sendWithWebPush: PushSender = async (device, payload, vapid) => {
  const answer = await webpush.sendNotification(
    { endpoint: device.endpoint, keys: device.keys },
    payload,
    { vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey }, TTL: 24 * 60 * 60, urgency: 'high' },
  )
  return { statusCode: answer.statusCode }
}

/** A device from a browser's `PushSubscription.toJSON()`; throws 400 with a reason. */
export function deviceFrom(body: Record<string, unknown>, deskId: string, accountId: string, now: number): PushDevice {
  const subscription = body.subscription
  if (typeof subscription !== 'object' || subscription === null) throw new HttpError(400, 'subscription must be a PushSubscription')
  const endpoint: unknown = Reflect.get(subscription, 'endpoint')
  const keys: unknown = Reflect.get(subscription, 'keys')
  const p256dh: unknown = typeof keys === 'object' && keys !== null ? Reflect.get(keys, 'p256dh') : undefined
  const auth: unknown = typeof keys === 'object' && keys !== null ? Reflect.get(keys, 'auth') : undefined
  if (typeof endpoint !== 'string' || !/^https:\/\//u.test(endpoint) || endpoint.length > 2000) throw new HttpError(400, 'subscription.endpoint must be an https URL')
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || !/^[A-Za-z0-9_-]{16,200}={0,2}$/u.test(p256dh) || !/^[A-Za-z0-9_-]{8,100}={0,2}$/u.test(auth)) {
    throw new HttpError(400, 'subscription.keys must hold p256dh and auth')
  }
  const device = typeof body.device === 'string' ? body.device.trim().slice(0, 80) : ''
  return { id: randomUUID(), deskId, accountId, endpoint, keys: { p256dh, auth }, ...(device ? { device } : {}), createdAt: now }
}

/** Mounts the routes and the `desk.push` handler: `await ctx.plugin(deskPush, config)`. */
export const deskPush = {
  name: 'desk-push',
  inject: ['deskStore', 'effects', 'webServer'],
  apply(ctx: Context, config: DeskPushConfig): void {
    const store = ctx.get('deskStore')
    const web = ctx.get('webServer')
    const send = config.send ?? sendWithWebPush
    const workUrl = config.workUrl ?? ((workId: string) => `/virga/#desk/work/${encodeURIComponent(workId)}`)
    const who = async (req: IncomingMessage) => {
      const found = await config.deskFor(req)
      if (!found) throw new HttpError(404, 'no Desk for this account')
      return found
    }
    const route = (method: 'GET' | 'POST' | 'DELETE', path: string, kind: 'exact' | 'prefix', run: DeskRouteHandler) => {
      ctx.fiber.effect(() => web.register({ kind, method, path, scope: 'principal', handler: guarded(run) }), `desk push ${method} ${path}`)
    }
    route('GET', '/api/desk/push', 'exact', async (req, res) => {
      const { deskId } = await who(req)
      const keys = await config.vapid(deskId).catch(() => undefined)
      sendJson(res, 200, { publicKey: keys?.publicKey ?? null })
    })
    route('GET', '/api/desk/push/subscriptions', 'exact', async (req, res) => {
      const { deskId, accountId } = await who(req)
      const devices = await store.atomic(deskId, tx => tx.pushDevices(accountId), { lock: false })
      sendJson(res, 200, { subscriptions: devices.map(device => ({ id: device.id, ...(device.device ? { device: device.device } : {}), createdAt: device.createdAt })) })
    })
    route('POST', '/api/desk/push/subscriptions', 'exact', async (req, res) => {
      const { deskId, accountId } = await who(req)
      const body = await readJsonBody(req)
      const device = deviceFrom(body, deskId, accountId, Date.now())
      await store.atomic(deskId, async tx => {
        const known = await tx.pushDevices(accountId)
        // The same browser again keeps its id; past the limit the oldest goes.
        const same = known.find(entry => entry.endpoint === device.endpoint)
        if (same) device.id = same.id
        else for (const old of known.slice(0, Math.max(0, known.length - MAX_DEVICES + 1))) await tx.deletePushDevice(old.id)
        await tx.putPushDevice(device)
      })
      sendJson(res, 201, { id: device.id })
    })
    route('DELETE', '/api/desk/push/subscriptions/', 'prefix', async (req, res, url) => {
      const { deskId, accountId } = await who(req)
      const id = decodeURIComponent(url.pathname.slice('/api/desk/push/subscriptions/'.length))
      const gone = await store.atomic(deskId, async tx => {
        // Only one's own device.
        if (!(await tx.pushDevices(accountId)).some(device => device.id === id)) return false
        return await tx.deletePushDevice(id)
      })
      if (!gone) throw new HttpError(404, 'no such device')
      sendJson(res, 200, { ok: true })
    })

    ctx.fiber.effect(() => ctx.get('effects').handle(DESK_EFFECTS.push, async (effect: Effect) => {
      const deskId = String(effect.payload.deskId)
      const workId = typeof effect.payload.workId === 'string' ? effect.payload.workId : undefined
      const message: PushMessage = {
        title: String(effect.payload.title ?? 'A Work needs you'),
        body: String(effect.payload.body ?? 'Open it to see what it needs.'),
        url: workId ? workUrl(workId) : '/virga/',
        tag: workId ? `work:${workId}` : 'desk',
      }
      const devices = await store.atomic(deskId, tx => tx.pushDevices(), { lock: false })
      if (devices.length === 0) return
      const keys = await config.vapid(deskId)
      const payload = JSON.stringify(message)
      // One device at a time, each once: a device that failed is not tried again with the rest.
      for (const device of devices) {
        try {
          const answer = await send(device, payload, { ...keys, subject: config.subject })
          if (answer.statusCode === 404 || answer.statusCode === 410) await store.atomic(deskId, tx => tx.deletePushDevice(device.id).then(() => undefined))
        } catch (error) {
          const code = typeof error === 'object' && error !== null ? Reflect.get(error, 'statusCode') : undefined
          // The push service says this browser unsubscribed or expired: forget it.
          if (code === 404 || code === 410) await store.atomic(deskId, tx => tx.deletePushDevice(device.id).then(() => undefined))
          else config.log?.({ level: 'warn', deskId, ...(workId ? { workId } : {}), text: `a push to ${device.device ?? 'a device'} failed: ${errorText(error)}` })
        }
      }
    }), 'desk push')
  },
}

export const name = '@virga/desk-push'
