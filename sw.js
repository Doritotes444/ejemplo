/**
 * sw.js — Service Worker Oficial de Kairo POS & Inventario (App Shell Instalable)
 * - Precachea el shell estático completo incluyendo js/data/db.js y el motor Liquid Glass.
 * - Las peticiones transaccionales /api/* van estrictamente a red (Network-Only).
 */

const CACHE_NAME = 'kairo-pos-shell-v7'

const RELATIVE_SHELL_ASSETS = [
  './',
  './index.html',
  './app/',
  './app/index.html',
  './manifest.webmanifest',
  './assets/icons/favicon.svg',
  './assets/icons/logo.svg',
  './css/theme.css',
  './css/base.css',
  './css/app.css',
  './css/liquid-glass.css',
  './css/landing.css',
  './js/app.js',
  './js/state.js',
  './js/landing.js',
  './js/data/db.js',
  './js/core/api.js',
  './js/core/liquidGlass.js',
  './js/core/localStore.js',
  './js/core/permissions.js',
  './js/core/router.js',
  './js/core/session.js',
  './js/core/theme-boot.js',
  './js/core/theme.js',
  './js/services/inventory.js',
  './js/services/lots.js',
  './js/services/products.js',
  './js/services/reviews.js',
  './js/services/sales.js',
  './js/services/shifts.js',
  './js/services/users.js',
  './js/ui/dialog.js',
  './js/ui/hardware.js',
  './js/ui/icons.js',
  './js/ui/login.js',
  './js/ui/lots.js',
  './js/ui/mascot.js',
  './js/ui/pos.js',
  './js/ui/receipt.js',
  './js/ui/reviews.js',
  './js/ui/settings.js',
  './js/ui/shell.js',
  './js/ui/shifts.js',
  './js/ui/tour.js',
  './js/utils/export.js',
  './js/utils/money.js',
  './js/utils/quantities.js',
  './js/utils/sanitize.js',
  './js/utils/search.js',
  './js/utils/validation.js',
]

function resolveScopedUrls() {
  const baseScope = (self.registration && self.registration.scope) || self.location.href
  return RELATIVE_SHELL_ASSETS.map((rel) => new URL(rel, baseScope).pathname)
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(resolveScopedUrls()))
      .then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((k) => {
            if (k !== CACHE_NAME) return caches.delete(k)
            return Promise.resolve()
          })
        )
      )
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  const url = new URL(req.url)

  if (url.pathname.includes('/api/')) {
    event.respondWith(
      fetch(req).catch(() => {
        return new Response(
          JSON.stringify({
            error:
              'Sin conexión con el servidor central. Tu carrito está protegido; reintenta el cobro al recuperar conexión.',
            offline: true,
          }),
          {
            status: 503,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
          }
        )
      })
    )
    return
  }

  if (req.method !== 'GET') return

  event.respondWith(
    fetch(req)
      .then((networkRes) => {
        if (networkRes && networkRes.status === 200 && url.origin === self.location.origin) {
          const resClone = networkRes.clone()
          caches.open(CACHE_NAME).then((cache) => cache.put(req, resClone)).catch(() => {})
        }
        return networkRes
      })
      .catch(() => {
        return caches.match(req).then((cached) => {
          if (cached) return cached
          if (req.mode === 'navigate') {
            const baseScope = (self.registration && self.registration.scope) || self.location.href
            const fallbackAppIndex = new URL('./app/index.html', baseScope).pathname
            return caches.match(fallbackAppIndex)
          }
          return new Response('Recurso no disponible sin conexión.', { status: 503 })
        })
      })
  )
})
