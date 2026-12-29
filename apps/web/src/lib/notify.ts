/**
 * Away from the screen (desk.md, "Away from the screen"): the tab's title and icon count what
 * needs you, and, when you turn them on, the browser tells you when something new does.
 */

const KEY = 'virga.notify'

/** The service worker, for notifications that open the Desk and for installing it. */
export function registerWorker(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || !import.meta.env.PROD) return
  void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL }).catch(() => undefined)
}

export type NotifyState = 'on' | 'off' | 'blocked' | 'unsupported'

export function notifyState(): NotifyState {
  if (typeof Notification === 'undefined') return 'unsupported'
  if (Notification.permission === 'denied') return 'blocked'
  return Notification.permission === 'granted' && localStorage.getItem(KEY) === 'on' ? 'on' : 'off'
}

/** Asks the browser once, and keeps the choice for this browser only. */
export async function turnNotifications(on: boolean): Promise<NotifyState> {
  if (!on) { localStorage.setItem(KEY, 'off'); return notifyState() }
  if (typeof Notification === 'undefined') return 'unsupported'
  const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission
  if (permission === 'granted') localStorage.setItem(KEY, 'on')
  return notifyState()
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
export interface NeedsYou { id: string; title: string; body: string; hash: string }

/**
 * Tells the browser about what newly needs you, while the Desk is not in front of you. `seen`
 * holds what was already there, so a reload or the first reading tells nothing.
 */
export async function notifyNew(items: readonly NeedsYou[], seen: Set<string>, first: boolean): Promise<void> {
  const fresh = items.filter(item => !seen.has(item.id))
  for (const item of items) seen.add(item.id)
  if (first || fresh.length === 0 || notifyState() !== 'on' || document.visibilityState === 'visible') return
  const registration = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration().catch(() => undefined) : undefined
  for (const item of fresh.slice(0, 3)) {
    const url = `${import.meta.env.BASE_URL}${item.hash}`
    const options: NotificationOptions = { body: item.body, tag: `virga-${item.id}`, data: { url }, icon: `${import.meta.env.BASE_URL}icon-192.png` }
    if (registration) await registration.showNotification(item.title, options).catch(() => undefined)
    else {
      const shown = new Notification(item.title, options)
      shown.onclick = () => { window.focus(); location.hash = item.hash; shown.close() }
    }
  }
}
