/**
 * Away from the screen (desk.md, "Away from the screen"): the tab's title and icon count what
 * needs you, and, when you turn them on, the browser tells you when something new does.
 */

import { ApiError } from './api'
import { chosenDesk } from '../desk/choice'

const KEY = 'virga.notify'
/** This browser's push device id on the server, while the Desk pushes to it. */
const PUSH = 'virga.push'

/** The few calls push needs, so this module does not depend on the whole client. */
export interface PushApi {
  deskPushKey(): Promise<{ publicKey: string | null }>
  deskAddPushDevice(subscription: unknown, device?: string): Promise<{ id: string }>
  deskRemovePushDevice(deviceId: string): Promise<unknown>
}

/** The service worker, for notifications that open the Desk and for installing it. */
export function registerWorker(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || !import.meta.env.PROD) return
  followNotifications()
  void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL }).catch(() => undefined)
}

export type NotifyState = 'on' | 'off' | 'blocked' | 'unsupported'

export function notifyState(): NotifyState {
  if (typeof Notification === 'undefined') return 'unsupported'
  if (Notification.permission === 'denied') return 'blocked'
  return Notification.permission === 'granted' && localStorage.getItem(KEY) === 'on' ? 'on' : 'off'
}

/**
 * Asks the browser once, and keeps the choice for this browser only. With `push` and a server that
 * pushes, this browser also gets the Desk's pushes, so you hear even with every tab closed.
 */
export async function turnNotifications(on: boolean, push?: PushApi, onPush?: () => void): Promise<NotifyState> {
  try {
    return await turning(on, push, onPush)
  } catch {
    return notifyState()
  }
}

async function turning(on: boolean, push?: PushApi, onPush?: () => void): Promise<NotifyState> {
  if (!on) {
    localStorage.setItem(KEY, 'off')
    if (push) await stopPush(push)
    return notifyState()
  }
  if (typeof Notification === 'undefined') return 'unsupported'
  const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission
  if (permission === 'granted') {
    localStorage.setItem(KEY, 'on')
    // Notifications are on now; push joins in the background (a first subscription can be slow).
    if (push) void startPush(push, onPush).then(onPush)
  }
  return notifyState()
}

/** This browser's push device on the Desk now chosen, as kept here; another Desk's does not count. */
function pushDevice(desk = chosenDesk() ?? ''): string | undefined {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(PUSH) ?? 'null')
    return kept && typeof kept === 'object' && 'desk' in kept && kept.desk === desk && 'id' in kept && typeof kept.id === 'string' ? kept.id : undefined
  } catch {
    return undefined
  }
}

/** Whether the server pushes to this browser for this Desk (then the page itself tells nothing, so nothing shows twice). */
export function pushing(): boolean {
  return pushDevice() !== undefined
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.length) return false
  const bytes = new Uint8Array(a)
  return bytes.every((byte, at) => byte === b[at])
}

/** The URL-safe base64 key the server gives, as the bytes `pushManager.subscribe` takes. */
export function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const text = atob(key.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - key.length % 4) % 4))
  const bytes = new Uint8Array(new ArrayBuffer(text.length))
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  return bytes
}

/** A short name for this device, for the list of devices that get pushes. */
function deviceName(): string {
  return /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? 'Phone' : 'Computer'
}

/**
 * While notifications are on, tell the server about this browser again on each visit: it may have
 * forgotten the device, the subscription may have changed, or push may be new on this server.
 */
export async function keepPush(push: PushApi, onChange?: () => void): Promise<void> {
  if (notifyState() === 'on') await startPush(push, onChange)
}

let problem: string | undefined

/** Why this browser does not get pushes, when the server refused it (another person here takes them, say). */
export function pushProblem(): string | undefined {
  return problem
}

/** Sets up push; `onChange` hears when it is slow, and again when it ends, however late. */
async function startPush(push: PushApi, onChange?: () => void): Promise<void> {
  problem = undefined
  const setUp = setUpPush(push)
  const done = await within(setUp.then(() => true), PUSH_SETUP_MS)
  if (done) return
  problem = SLOW
  onChange?.()
  await setUp
  if (pushing()) problem = undefined
}

async function setUpPush(push: PushApi): Promise<void> {
  try {
    const registration = await activeWorker(10_000)
    if (!registration) {
      // A worker that is there but never got ready: say so rather than nothing.
      if (await navigator.serviceWorker?.getRegistration().catch(() => undefined)) problem = SLOW
      return
    }
    if (!('pushManager' in registration)) return
    const { publicKey } = await push.deskPushKey()
    if (!publicKey) { localStorage.removeItem(PUSH); return }
    const key = keyBytes(publicKey)
    let subscription = await registration.pushManager.getSubscription()
    // Each Desk has its own key; a subscription made under another key cannot carry this Desk's pushes.
    if (subscription && !sameKey(subscription.options.applicationServerKey, key)) {
      await subscription.unsubscribe()
      subscription = null
    }
    subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
    const device = await push.deskAddPushDevice(subscription.toJSON(), deviceName())
    localStorage.setItem(PUSH, JSON.stringify({ desk: chosenDesk() ?? '', id: device.id }))
  } catch (error) {
    // No push here (the browser refused, or the server has none): the page still tells you while it is open.
    // The server's own words matter when it refused this browser (409: someone else here takes its pushes).
    localStorage.removeItem(PUSH)
    if (error instanceof ApiError) problem = `pushes could not be set up: ${error.message}. You are still told while this tab is open`
  }
}

async function stopPush(push: PushApi): Promise<void> {
  const id = pushDevice()
  localStorage.removeItem(PUSH)
  problem = undefined
  // Only this Desk forgets this browser; the browser's subscription may still serve someone else here.
  try {
    if (id) await push.deskRemovePushDevice(id)
  } catch {
    // Already gone.
  }
}

/** The tab's title with what needs you first: "(2) Renew the certificate · Virga". */
export function titleWithCount(title: string, count: number): string {
  return count > 0 ? `(${count}) ${title}` : title
}

/** The tab's icon: the cloud, with a rust bead when something needs you (colours read from the tokens). */
export function badgeIcon(count: number, colours: { paper: string; ink: string; rust: string }): string {
  const bead = count > 0 ? `<circle cx="50" cy="16" r="12" fill="${colours.rust}" stroke="${colours.paper}" stroke-width="4"/>` : ''
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${colours.paper}"/><path d="M16.5 50 A9.5 9.5 0 0 1 12.99 31.67 A14 14 0 0 1 38.32 20.49 A10.5 10.5 0 0 1 51.88 32.07 A9.5 9.5 0 0 1 47.5 50 Z" fill="${colours.ink}"/>${bead}</svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

/** Sets the tab's icon from the current theme's tokens (they live on `.desk`); nothing before the Desk shows. */
export function setTabIcon(count: number): void {
  const desk = document.querySelector('.desk')
  if (!desk) return
  const style = getComputedStyle(desk)
  const token = (name: string) => style.getPropertyValue(name).trim()
  const colours = { paper: token('--d-bg'), ink: token('--d-cloud-bottom'), rust: token('--d-attention') }
  if (!colours.paper || !colours.ink || !colours.rust) return
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.append(link) }
  link.type = 'image/svg+xml'
  link.href = badgeIcon(count, colours)
}

/** What needs you now, by id, with the words for a notification and where it opens. */
export interface NeedsYou { id: string; workId: string; title: string; body: string; hash: string }

/**
 * Tells the browser about what newly needs you, while the Desk is not in front of you. `seen`
 * holds what was already there, so a reload or the first reading tells nothing.
 */
export async function notifyNew(items: readonly NeedsYou[], seen: Set<string>, first: boolean): Promise<void> {
  const fresh = items.filter(item => !seen.has(item.id))
  // Only what needs you now stays seen, so a Work that needs you again later is told again.
  seen.clear()
  for (const item of items) seen.add(item.id)
  if (first || fresh.length === 0 || notifyState() !== 'on' || pushing() || document.visibilityState === 'visible') return
  const registration = await activeWorker()
  for (const item of fresh.slice(0, 3)) {
    const url = `${import.meta.env.BASE_URL}${item.hash}`
    const options: NotificationOptions = { body: item.body, tag: `work:${item.workId}`, data: { url }, icon: `${import.meta.env.BASE_URL}icon-192.png` }
    if (registration) await registration.showNotification(item.title, options).catch(() => undefined)
    else {
      try {
        const shown = new Notification(item.title, options)
        shown.onclick = () => { window.focus(); location.hash = item.hash; shown.close() }
      } catch {
        // Some browsers (Android) show notifications only from a service worker; nothing to show then.
      }
    }
  }
}

/** The active service worker, if one becomes ready soon; none in development or without support. */
async function activeWorker(waitMs = 2_000): Promise<ServiceWorkerRegistration | undefined> {
  if (!('serviceWorker' in navigator) || !(await navigator.serviceWorker.getRegistration().catch(() => undefined))) return undefined
  return within(navigator.serviceWorker.ready, waitMs)
}

/** `work`'s answer, or `undefined` once `ms` pass first. */
function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([work, new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), ms))])
}

/** How long setting up push may take: a browser's first subscription can hang. */
const PUSH_SETUP_MS = 15_000
const SLOW = 'pushes could not be set up: the browser did not answer in time. Try again later. You are still told while this tab is open'

/** A notification pressed while the Desk's page is open but not controlled by the worker: open its Work here. */
export function followNotifications(): void {
  if (!('serviceWorker' in navigator)) return
  navigator.serviceWorker.addEventListener('message', event => {
    const data: unknown = event.data
    if (data && typeof data === 'object' && 'hash' in data && typeof data.hash === 'string' && data.hash.startsWith('#desk')) location.hash = data.hash
  })
}
