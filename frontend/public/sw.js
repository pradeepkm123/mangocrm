/* Service worker: installable app shell, offline fallback for navigations, and web push.
 * API calls are never cached — data always comes from the server. */
const SHELL = 'shell-v3'

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(['/', '/manifest.webmanifest', '/icon-192.png'])).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/')) return
  // Navigations: network first, fall back to the cached shell when offline (the SPA then shows its own error states).
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone()
          caches.open(SHELL).then((c) => c.put('/', copy))
          return res
        })
        .catch(() => caches.match('/')),
    )
    return
  }
  // Hashed build assets are immutable: cache on first use.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone()
              caches.open(SHELL).then((c) => c.put(req, copy))
            }
            return res
          }),
      ),
    )
  }
})

/* A notice about someone's resignation or settlement names them in its text (the case number and the person). On a lock screen or a shared desktop
 * anyone can read that, so these show their title alone; the bell inside the app, behind the sign-in, holds the whole text. The tag of a push is
 * the notice's type. Keep in step with HR_PRIVATE_TOAST in src/lib/socket.ts. */
const PRIVATE_NOTICE = /^hrms\.(exit|settlement)\./

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = { title: event.data ? event.data.text() : 'Notification' }
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Notification', {
      body: PRIVATE_NOTICE.test(String(data.tag || '')) ? '' : data.body || '',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: data.tag,
      data: { link: data.link || '/' },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const link = event.notification.data?.link || '/'
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const w of wins) {
        if (new URL(w.url).origin === self.location.origin) {
          w.focus()
          return w.navigate(link)
        }
      }
      return self.clients.openWindow(link)
    }),
  )
})
