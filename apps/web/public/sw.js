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
    if (desk) { await desk.focus(); return desk.navigate(url) }
    return self.clients.openWindow(url)
  })())
})
