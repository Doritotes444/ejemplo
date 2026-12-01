# Registro Cronológico de Progreso — Kairo POS MVP

**Rama local:** `improvement/kairo-functional-mvp`  
**Política Git respetada:** 100% trabajo local en rama dedicada; `main` intacto; cero `git push`, cero `force push`, cero borrado de ramas.

---

## Historial de Commits e Hitos

### Hito 1 — Seguridad, Integridad Multi-Tenant y Capacidades Backend (`ad375df`)
- Migración `004_mvp_integrity_and_multitenant.sql` con restricciones compuestas `(store_id, ...)`, secuencias de folio independientes (`POS-000001`), descuentos, IVA, pago mixto, devoluciones parciales (`sale_returns`), reseñas (`reviews`) y snapshots inmutables de cierre de turno (`closed_snapshot_json`).
- Allowlist estricta de estáticos (`403` en `/backend/*`, `/.git/*`, `/data/*`, `/Dockerfile`, `/tests/*`, directorios), CSP sin `'unsafe-inline'` en scripts, CSRF, límite 2 MB, `AuthRateLimiter` (`429`), `X-Robots-Tag: noindex`, zona horaria Colombia UTC-5 (`colombia_date_bounds_utc`), `PRAGMA query_only = ON` en lecturas y eliminación de `/db.js` duplicado.
- Verificación: **14/14** pruebas `unittest` PASS.

### Hito 2 — Corrección Integral POS, Inventario, Pagos Honestos e Impresión Térmica (`b5057d8`)
- Migración a autenticación `HttpOnly` sin tokens en `localStorage` (`js/core/api.js`, `js/core/session.js`).
- Corrección de bugs críticos: importación `roundQty`, 1 toque en móvil para productos discretos, soporte USB/Bluetooth HID, limpieza de cámara al cambiar de ruta, actualización live de faltante/cambio sin pérdida de foco, slot separado de alerta crítica persistente, etiquetas honestas de pagos digitales, descuentos/IVA/Pago Mixto, modal de devolución parcial, toggle térmico 58mm/80mm + `beforeprint` + contador de reimpresión + aviso no-DIAN, remoción de reseña falsa `rev-welcome-1` y unificación total a marca **Kairo**.
- Verificación: `node tests/test_frontend_logic.mjs` PASS + 100% `node --check` PASS.

### Hito 3 — Sistema de Diseño WCAG 2.2 AA y Motor Liquid Glass Auténtico (`6c9e36c`)
- Creación de `js/core/liquidGlass.js` (mapa normal SDF convexo 192×192 -> SVG `<feImage>` + `<feDisplacementMap>` sRGB, 5 tiers, pausa en Page Visibility) y `css/liquid-glass.css` (7 capas selectivas solo en chrome flotante).
- Actualización de `css/theme.css`, `css/base.css`, `css/app.css`, `app/index.html` (`noindex`, `viewport-fit=cover`, sin `role="application"`) y `js/core/theme-boot.js` (anti-FOUC CSP-safe).

### Hito 4 — Rediseño Comercial Landing Colombia y SEO Técnico (`163b7e8`)
- Rediseño de `index.html`, `css/landing.css`, `js/landing.js` con propuesta real para comercio colombiano, comparador interactivo Liquid Glass vs Blur Plano vs Sólido, preguntas frecuentes reales, JSON-LD (`Organization`, `SoftwareApplication`, `FAQPage`), Open Graph, Twitter Card y canonical.
- Creación de `robots.txt`, `sitemap.xml`, íconos PNG PWA (`icon-192.png`, `icon-512.png`, `apple-touch-icon.png`, `og-kairo.png`) y actualización de `manifest.webmanifest`.

### Hito 5 — Verificación E2E Cross-Browser (25/25), Pulido Visual y Documentación Viva (commit actual)
- Desacoplamiento de `js/core/liquidGlass.js` respecto a `localStore.js`/`db.js` (-237 KB en carga de la landing).
- Endurecimiento de `sw.js` (v10: Cache-First en estáticos, Network-First en navegación, bypass total `/api/*` y cross-origin), `Cache-Control` optimizado y `KairoHTTPServer` (`request_queue_size = 128`, extracción resiliente de cookie).
- Corrección de bugs reales encontrados durante E2E e inspección de capturas:
  - Jerarquía móvil `z-index` para que el dock Liquid Glass nunca tape `#btn-pos-submit`.
  - Remoción de `position: relative` genérico en `css/liquid-glass.css` que desplazaba toasts fijos y generaba `+12px` de desborde horizontal en móvil.
  - Sincronización inmediata en `change` de filtros Kardex (`js/ui/lots.js`) y protección de foco en formularios (`js/app.js`).
  - Pulido visual del encabezado móvil (`"Caja POS"` sin recorte), recordatorio Kairo a ancho completo, contraste modal y alineación de los 3 botones del comparador óptico.
- Creación de suite automatizada `tests/test_mvp_acceptance.py` (**25/25 PASS**) y los **15 documentos vivos** en `docs/evolution/`.
