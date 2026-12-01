# Auditoría Integral Inicial y Estado de Remediación — Kairo

**Fecha de auditoría inicial:** 2026-12-01 (antes de aplicar cambios sobre rama `improvement/kairo-functional-mvp`)  
**Alcance auditado:** Backend Python/SQLite, Frontend POS/Inventario/Pagos, Seguridad HTTP/Auth, Diseño/Móvil/Accesibilidad, Landing/SEO y Rendimiento.

---

## 1. Hallazgos Críticos (P0) Detectados y Remediados

| # | Área | Hallazgo Original | Remediación Aplicada | Verificación |
| :---: | :--- | :--- | :--- | :---: |
| 1 | Seguridad | `SimpleHTTPRequestHandler` exponía potencialmente archivos sensibles (`/backend/*`, `/.git/*`, `/data/*`, `Dockerfile`, `/tests/*`, listados de directorio) | Allowlist estricta (`ALLOWED_STATIC_ROOT_FILES` + `ALLOWED_STATIC_DIRS`), `Path.resolve()`, bloqueo `..`/segmentos ocultos y `403` en `list_directory()` | **PASS** (`test_14`, `MVP-19`) |
| 2 | Seguridad | Token de sesión persistido en `localStorage['kairo_session_token']` (vulnerable a XSS) y CSP permisiva con `'unsafe-inline'` en scripts | Eliminado almacenamiento en `localStorage`; cookie `HttpOnly; SameSite=Lax`, script externo `theme-boot.js`, CSP sin `'unsafe-inline'` en `script-src` | **PASS** (`test_14`, `MVP-19`) |
| 3 | Seguridad | Falta de protección CSRF, límite de tamaño de payload, rate limiting en auth y comprobación RBAC en `GET /api/cash-shifts/<id>` | Validación `Origin`/`Host` + `Content-Type: application/json`, límite 2 MB (413), `AuthRateLimiter` por IP (429 + `Retry-After`) y chequeo RBAC estricto | **PASS** (`test_14`) |
| 4 | Datos / Multi-tenant | Restricciones `UNIQUE` globales sin `store_id` rompían aislamiento entre tiendas; fechas diarias calculadas en UTC desplazaban ventas colombianas nocturnas (19:00–23:59 COT) al día siguiente | Migración `004_mvp_integrity_and_multitenant.sql` con llaves compuestas `(store_id, ...)`, secuencias de folio por tienda y `colombia_date_bounds_utc()` (UTC-5) | **PASS** (`test_11`, `test_12`) |
| 5 | POS Frontend | `roundQty` no importado en `pos.js`, alertas críticas borradas por toasts temporales, pérdida de foco al teclear efectivo, cámara sin limpieza al navegar | Corregido `roundQty`, slot persistente separado `criticalAlert`, actualización in-place de cambio/faltante sin re-render destructivo, teardown limpio de cámara | **PASS** (`MVP-06`, `MVP-08`) |
| 6 | Pagos Colombia | Etiquetas de transferencia sugerían "verificada" aunque no existía API bancaria; faltaban descuentos, IVA opcional, pago mixto y devoluciones parciales | Etiquetas honestas (*"sin confirmación bancaria automática"*), soporte completo de descuentos, IVA 0/5/19%, Pago Mixto y devoluciones parciales en SQLite | **PASS** (`test_12`, `MVP-09..11`) |
| 7 | Móvil / Capas | Dock inferior Liquid Glass (`z-index: 120`) tapaba el botón Cobrar en móvil (`z-index: 60`) y `position: relative` en `.liquid-glass-toast` rompía toasts fijos causando `+12px` de desborde horizontal | Reordenada jerarquía `z-index`, removida sobreescritura `position: relative` en chrome `fixed`/`sticky` | **PASS** (`MVP-20`, `MVP-21`) |

---

## 2. Hallazgos de Diseño, Marca, SEO y Rendimiento Remediados

| # | Hallazgo Original | Remediación Aplicada | Verificación |
| :---: | :--- | :--- | :---: |
| 8 | Referencias residuales a `"TiendApp"`, credenciales quemadas en la landing y reseña falsa presembrada (`rev-welcome-1`) | Marca unificada 100% a **Kairo**, credenciales eliminadas de la landing, muro `/api/reviews` vacío al inicio y persistido en SQLite | **PASS** (`MVP-01`, `MVP-16`) |
| 9 | Landing sin SEO técnico (`robots.txt`, `sitemap.xml`, `canonical`, Open Graph, Twitter Card, JSON-LD), sin íconos PNG en manifest y cargando canvas 3D pesado + `db.js` (237 KB) | Landing comercial enfocada en Colombia con JSON-LD (`Organization`, `SoftwareApplication`, `FAQPage`), `robots.txt` (`Disallow: /app/`), `sitemap.xml`, `noindex` en `/app/`, íconos PNG 192/512/apple-touch/og y desacoplamiento de `db.js` | **PASS** (`MVP-01`, `MVP-19`) |
| 10 | Ausencia de motor óptico Liquid Glass real (solo blur plano) y falta de control de degradación / transparencia reducida | Motor `js/core/liquidGlass.js` (mapa normal SDF en Canvas -> SVG `<feImage>` + `<feDisplacementMap>` sRGB, 5 tiers, `reducedTransparency`, Page Visibility pause) con comparativa verificable en vivo | **PASS** (`MVP-23`, `MVP-24`) |
| 11 | Archivo muerto duplicado `/db.js` en la raíz y `PRAGMA journal_mode = WAL` ejecutado en cada petición | Eliminado `/db.js` raíz; `WAL` ejecutado solo en `run_migrations()` y `PRAGMA query_only = ON` en lecturas | **PASS** (`test_01..14`) |

---

## 3. Hallazgos No Resolvibles Sin Infraestructura Externa (Documentados Honestamente)

- **HTTPS/TLS real:** El servidor Python sirve HTTP plano en local; en despliegue público debe ir detrás de Nginx/Caddy con certificado TLS para que la cookie marque `Secure` y emita `HSTS`.
- **Google OAuth en producción:** Requiere un `GOOGLE_CLIENT_ID` real provisto por el propietario.
- **Impresión directa ESC/POS USB/Bluetooth sin diálogo del navegador:** El MVP usa impresión térmica estándar vía CSS `@media print` 58 mm / 80 mm (compatible con drivers térmicos del SO). WebUSB/WebSerial queda como evolución opcional.
