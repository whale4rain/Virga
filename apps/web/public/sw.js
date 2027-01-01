// Virga's service worker: makes the Desk installable and opens it from a notification.
// It caches nothing: the Desk is live data, read from the server each time.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))
self.addEventListener('notificationclick', event => {
  event.notification.close()
  const url = new URL(event.notification.data?.url ?? '/virga/', self.location.origin).href
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const desk = open.find(client => client.url.startsWith(new URL('/virga/', self.location.origin).href))
    if (desk) {
      await desk.focus()
      // A window this worker does not control cannot be navigated; tell its page instead.
      return desk.navigate(url).catch(() => desk.postMessage({ hash: new URL(url).hash }))
    }
    return self.clients.openWindow(url)
  })())
})
// A push from the server (when the Desk has Web Push): { title, body, url, tag }.
self.addEventListener('push', event => {
  const data = (() => {
    try { return event.data?.json() ?? {} } catch { return { body: event.data?.text() } }
  })()
  event.waitUntil(self.registration.showNotification(data.title ?? 'Virga', {
    body: data.body, tag: data.tag, data: { url: data.url ?? '/virga/' }, icon: '/virga/icon-192.png',
  }))
})
