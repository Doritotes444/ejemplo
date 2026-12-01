# Backlog Vivo — Kairo POS & Inventario

**Estado:** Prioridades P0 y P1 del MVP funcional completadas y verificadas. Se listan ítems cerrados y backlog real post-MVP para producción cloud.

---

## 1. Ítems Cerrados en `improvement/kairo-functional-mvp`

| ID | Prioridad | Descripción | Estado |
| :--- | :---: | :--- | :---: |
| KAI-01 | P0 | Allowlist estricta de archivos estáticos, bloqueo de `/backend/`, `/.git/`, `/data/`, `Dockerfile`, `/tests/` y listado de directorios (HTTP 403) | **DONE** |
| KAI-02 | P0 | Endurecimiento HTTP: CSP sin `'unsafe-inline'` en scripts, CSRF `Origin`/`Content-Type`, límite JSON 2 MB, rate-limit auth por IP (429 + `Retry-After`), HSTS en HTTPS, `X-Robots-Tag: noindex` en `/app/*` y `/api/*` | **DONE** |
| KAI-03 | P0 | Eliminación de tokens en `localStorage`; autenticación basada en cookie `HttpOnly; SameSite=Lax` | **DONE** |
| KAI-04 | P0 | Migración `004_mvp_integrity_and_multitenant.sql`: llaves compuestas multi-tenant `(store_id, ...)`, folios `POS-000001` por tienda, devoluciones parciales, descuentos, IVA, pago mixto, `reviews`, `closed_snapshot_json` | **DONE** |
| KAI-05 | P0 | Zona horaria oficial Colombia (`America/Bogota`, UTC-5) para cortes diarios y filtros de fecha sin desfase nocturno | **DONE** |
| KAI-06 | P0 | Corrección `roundQty` en POS, escáner USB/Bluetooth HID, limpieza de cámara al cambiar de ruta y cálculo live de faltante/cambio sin destruir el foco | **DONE** |
| KAI-07 | P0 | Etiquetas honestas de pagos digitales (Efectivo, Nequi, Bancolombia, Daviplata, Transferencia, Mixto) sin falsificar verificación bancaria | **DONE** |
| KAI-08 | P0 | Impresión térmica real 58 mm / 80 mm (`@media print` sin bloques negros sólidos, `beforeprint`, contador de reimpresión, leyenda no-DIAN) | **DONE** |
| KAI-09 | P0 | Motor óptico Liquid Glass auténtico (`Canvas` normal map SDF -> SVG `<feImage>` + `<feDisplacementMap>`, 5 tiers, reduced-transparency, pausa en Page Visibility) | **DONE** |
| KAI-10 | P1 | Rediseño comercial de Landing Page Colombia + SEO (`robots.txt`, `sitemap.xml`, JSON-LD, OG/Twitter, PNG PWA icons) y remoción total de `"TiendApp"` | **DONE** |
| KAI-11 | P1 | Devoluciones parciales con reingreso exacto a lotes + filtros vivos en Kardex + `PUT /api/store` + cambio de contraseña con revocación de sesiones | **DONE** |
| KAI-12 | P1 | Suite E2E cross-browser automatizada `MVP-01..MVP-25` + 14 pruebas de backend + pruebas de lógica frontend | **DONE** |
| KAI-13 | P1 | Corrección de capas móviles (`z-index`), toasts fijos, desborde `0px` en 6 resoluciones y `sw.js` v10 Cache-First + passthrough `/api/*` | **DONE** |

---

## 2. Backlog Post-MVP (Requerido para Despliegue Cloud Multi-Comercio)

| ID | Prioridad | Descripción | Bloqueo / Dependencia Externa |
| :--- | :---: | :--- | :--- |
| POST-01 | P0-Cloud | Terminación TLS/HTTPS con reverse proxy (Nginx/Caddy) + `KAIRO_FORCE_SECURE_COOKIE=1` + `KAIRO_APP_SECRET` persistente | Infraestructura de servidor / dominio propio |
| POST-02 | P1-Cloud | Activar Google Sign-In real configurando `GOOGLE_CLIENT_ID` en producción | Credenciales OAuth de Google Cloud Console |
| POST-03 | P1-Cloud | Respaldos automáticos cifrados de SQLite (`sqlite3 .backup`) o migración a PostgreSQL para alta concurrencia multi-tienda | Entorno cloud y almacenamiento de backups |
| POST-04 | P2-CO | Generación opcional de QR interoperable Bre-B / Nequi o conciliación vía pasarela (Wompi / Bold / PSE) | Contrato comercial y llaves API de pasarela |
| POST-05 | P2-CO | Integración opcional de Facturación Electrónica DIAN (solo para comercios obligados a facturar electrónicamente) | Proveedor tecnológico DIAN y certificado digital |
| POST-06 | P2-UX | Carga de fotos reales de productos con compresión client-side WebP y caché offline para catálogos >500 referencias | Opcional post-MVP |
| POST-07 | P3-Ops | CI automatizado en GitHub Actions ejecutando `unittest`, `test_frontend_logic.mjs` y `test_mvp_acceptance.py` | Aprobación del propietario para push / workflows |
