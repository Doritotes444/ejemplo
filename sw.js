/**
 * sw.js — Service Worker Oficial de Kairo POS & Inventario (App Shell Instalable)
 * - Precachea el shell estático completo incluyendo js/data/db.js y el motor Liquid Glass.
 * - Las peticiones transaccionales /api/* van estrictamente a red (Network-Only).
 */

const CACHE_NAME = 'kairo-pos-shell-v11'

// Precache ligero del shell crítico para disponibilidad offline inmediata
const CORE_SHELL_ASSETS = [
  './',
  './app/',
  './app/index.html',
  './manifest.webmanifest',
  './assets/icons/favicon.svg',
  './assets/icons/icon-192.png',
  './assets/vendor/html5-qrcode-2.3.8.min.js',
  './assets/fonts/dm-sans.woff2',
  './assets/fonts/dynapuff.woff2',
  './css/theme.css',
  './css/base.css',
  './css/app.css',
  './css/liquid-glass.css',
  './js/core/theme-boot.js',
  './js/app.js',
]

function resolveScopedUrls() {
  const baseScope = (self.registration && self.registration.scope) || self.location.href
  return CORE_SHELL_ASSETS.map((rel) => new URL(rel, baseScope).pathname)
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(resolveScopedUrls()))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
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
  if (req.method !== 'GET') return

  const url = new URL(req.url)

  // Solo gestionar activos estáticos same-origin; nunca interceptar API ni orígenes externos
  if (url.origin !== self.location.origin) return
  if (url.pathname.includes('/api/')) return

  // Navegaciones HTML: Network-First con respaldo offline al shell
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200 && networkRes.type === 'basic') {
            const resClone = networkRes.clone()
            event.waitUntil(
              caches
                .open(CACHE_NAME)
                .then((cache) => cache.put(req, resClone))
                .catch(() => {})
            )
          }
          return networkRes
        })
        .catch(() => {
          return caches.match(req).then((cached) => {
            if (cached) return cached
            const baseScope = (self.registration && self.registration.scope) || self.location.href
            const fallbackAppIndex = new URL('./app/index.html', baseScope).pathname
            return caches.match(fallbackAppIndex)
          })
        })
    )
    return
  }

  // Activos estáticos (CSS/JS/íconos): Cache-First rápido con relleno lazy en segundo plano
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached
      return fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200 && networkRes.type === 'basic') {
            const resClone = networkRes.clone()
            event.waitUntil(
              caches
                .open(CACHE_NAME)
                .then((cache) => cache.put(req, resClone))
                .catch(() => {})
            )
          }
          return networkRes
        })
        .catch(() => new Response('Recurso no disponible sin conexión.', { status: 503 }))
    })
  )
})
