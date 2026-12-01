# Arquitectura del Sistema — Kairo POS & Inventario

**Stack:** Backend Python 3.12 (biblioteca estándar `ThreadingHTTPServer` + `sqlite3` WAL ACID) · Frontend Vanilla ES Modules (sin bundler obligatorio) · PWA Instalable (`sw.js` + `manifest.webmanifest`) · Motor Óptico Liquid Glass (Canvas 2D SDF -> SVG Filters).

---

## 1. Vista General de Capas

```mermaid
flowchart LR
  subgraph Client["Navegador Web / PWA (Desktop y Móvil)"]
    LP["Landing Pública (/)<br/>index.html + landing.js<br/>71 KB totales"]
    SPA["App POS SPA (/app/)<br/>js/app.js + js/state.js"]
    LG["Motor Liquid Glass<br/>js/core/liquidGlass.js<br/>Canvas SDF -> SVG feDisplacementMap"]
    SVC["Servicios Frontend<br/>js/services/* + js/core/api.js<br/>Cookies HttpOnly (same-origin)"]
    SW["Service Worker (sw.js v10)<br/>Cache-First estáticos<br/>Bypass total /api/*"]
    SPA --> SVC
    SPA --> LG
    LP --> LG
  end

  subgraph Server["Servidor Kairo (backend/server.py)"]
    HTTP["KairoHTTPServer (backlog=128)<br/>Allowlist Estática + CSP + CSRF<br/>AuthRateLimiter + 2MB Cap"]
    SEC["backend/security.py<br/>PBKDF2 260k + Sessions SHA-256<br/>HMAC Tickets + RBAC"]
    DOM["backend/services.py<br/>POS FEFO/FIFO, Devoluciones,<br/>Anulaciones, Turnos, Kardex"]
    DB["backend/database.py<br/>SQLite WAL + BEGIN IMMEDIATE<br/>PRAGMA query_only en GET<br/>Cortes UTC-5 Colombia"]
    HTTP --> SEC --> DOM --> DB
  end

  SVC <-->|"REST JSON /api/* (HttpOnly Cookie)"| HTTP
```

---

## 2. Estructura de Directorios Clave

```text
/
├── index.html                  # Landing comercial pública (SEO, JSON-LD, comparador Liquid Glass)
├── robots.txt                  # Permite /, bloquea /app/ y /api/
├── sitemap.xml                 # Mapa XML de la URL pública
├── manifest.webmanifest        # Manifiesto PWA con íconos SVG + PNG 192/512
├── sw.js                       # Service Worker v10 (Cache-First estático, Network-First nav, bypass /api/*)
├── app/
│   └── index.html              # Shell operativo POS (noindex, viewport-fit=cover, sin scripts inline)
├── assets/icons/               # favicon.svg, logo.svg, icon-192.png, icon-512.png, apple-touch-icon.png, og-kairo.png
├── css/
│   ├── theme.css               # Tokens semánticos Light/Dark, tipografía y radios
│   ├── base.css                # Reset accesible, focus-visible, skip-link, botones y formularios
│   ├── app.css                 # Layout POS desktop/móvil, tablas, arqueo, impresión térmica 58/80mm
│   ├── liquid-glass.css        # Material óptico de 7 capas selectivo (solo chrome) + 5 tiers
│   └── landing.css             # Diseño comercial de la landing y comparador óptico
├── js/
│   ├── app.js                  # Bootstrap SPA, sync seguro, visualViewport móvil, router
│   ├── state.js                # Estado central reactivo, carrito, toasts y alertas críticas separadas
│   ├── landing.js              # Interacciones de landing (tema, comparador óptico, navegación)
│   ├── core/                   # api.js, session.js, router.js, permissions.js, theme.js, theme-boot.js, liquidGlass.js, localStore.js
│   ├── services/               # products.js, lots.js, sales.js, inventory.js, shifts.js, users.js, reviews.js
│   ├── ui/                     # shell.js, pos.js, lots.js, shifts.js, receipt.js, hardware.js, settings.js, reviews.js, login.js, dialog.js, mascot.js, tour.js, icons.js
│   ├── utils/                  # money.js, quantities.js, search.js, sanitize.js, validation.js, export.js
│   └── data/db.js              # Semilla opcional (237 KB), cargada solo en /app/, nunca en /
├── backend/
│   ├── server.py               # KairoHTTPServer + KairoRequestHandler (API REST + estáticos seguros)
│   ├── database.py             # Conexiones WAL/readonly, migraciones atómicas, zona horaria Colombia UTC-5
│   ├── security.py             # PBKDF2-HMAC-SHA256, tokens SHA-256, tickets HMAC, RBAC
│   ├── services.py             # Lógica transaccional ACID completa
│   └── migrations/             # 001..004 SQL versionadas y verificadas con foreign_key_check
└── tests/
    ├── test_backend_api.py     # 14 pruebas unitarias e integración HTTP/seguridad
    ├── test_frontend_logic.mjs # Pruebas puras de dinero COP, FEFO, granel, búsqueda y RBAC
    └── test_mvp_acceptance.py  # Suite E2E cross-browser (Chromium + Firefox) MVP-01..MVP-25
```

---

## 3. Modelo de Datos y Concurrencia SQLite

- **Modo de escritura:** `PRAGMA journal_mode = WAL` configurado una sola vez en `run_migrations()`; todas las operaciones mutantes usan `BEGIN IMMEDIATE ... COMMIT / ROLLBACK` para serializar ventas simultáneas y evitar carreras de sobreventa.
- **Modo de lectura:** Todos los endpoints `GET` usan `readonly_connection()` con `PRAGMA query_only = ON`.
- **Aislamiento multi-inquilino:** Restricciones `UNIQUE(store_id, ...)` en categorías, SKU, código de barras y folios de venta (`store_sequences` -> `POS-000001` independiente por tienda).
- **Idempotencia transaccional:** `client_operation_id` en ventas y anulaciones previene cobros o reversiones duplicadas ante reintentos de red.
- **Inmutabilidad contable:** Al cerrar un turno de caja se congela `closed_snapshot_json`; las ventas cerradas mantienen trazabilidad de devoluciones parciales (`sale_returns` + `sale_return_items`) y reimpresiones (`print_count`).

---

## 4. Contrato de Endpoints REST (`/api/*`)

| Grupo | Endpoints | Protección |
| :--- | :--- | :--- |
| Salud | `GET /api/health` | Público (respuesta mínima sin rutas ni conteos internos) |
| Autenticación | `GET /api/auth/status`, `POST /api/auth/setup`, `POST /api/auth/login`, `POST /api/auth/google`, `POST /api/auth/google/complete-registration`, `POST /api/auth/logout`, `GET /api/auth/me`, `POST /api/auth/change-password` | Rate-limit por IP + CSRF + Cookie `HttpOnly` |
| Tienda | `PUT /api/store`, `POST /api/sync/migrate-local` | Solo Dueño |
| Catálogo y Lotes | `GET/POST /api/categories`, `GET/POST/PUT /api/products`, `GET/POST /api/lots`, `POST /api/lots/<id>/adjust` | Lectura autenticada; escritura Solo Dueño |
| Kardex | `GET /api/inventory/movements` (filtros: `product_id`, `movement_type`, `date_from`, `date_to`) | Solo Dueño |
| Ventas y Recibos | `GET/POST /api/sales`, `GET /api/sales/<id>`, `POST /api/sales/<id>/void`, `POST /api/sales/<id>/return`, `POST /api/sales/<id>/print` | Venta/impresión: Dueño y Tendero; anulación/devolución: Solo Dueño |
| Turnos de Caja | `GET /api/cash-shifts`, `GET /api/cash-shifts/<id>`, `POST /api/cash-shifts/open`, `POST /api/cash-shifts/expenses`, `POST /api/cash-shifts/<id>/close` | RBAC verificado (Tendero no puede consultar cierres históricos ajenos) |
| Usuarios y Reseñas | `GET/POST/PUT /api/users`, `GET/POST /api/reviews` | Usuarios: Solo Dueño; Reseñas: autenticados por tienda |
