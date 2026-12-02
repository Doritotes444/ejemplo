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

## Rediseño visual de Kairo · `feat/kairo-visual-liquid-glass`

- Acceso, configuración inicial y bienvenida en caja adoptaron un logotipo de texto original inspirado en el carácter redondeado de la referencia Paranice. La tipografía de la referencia quedó sin identificar. Se eligió **DynaPuff** para la marca y **DM Sans** para la operación. Ambas fuentes se sirven localmente con sus licencias OFL.
- La navegación de escritorio agrupa las áreas operativas. El dock móvil tiene un indicador animado, respuesta táctil y soporte de áreas seguras. Los flujos de caja y cobro, catálogo y categorías, inventario y lotes, ventas y arqueo, usuarios, ajustes y perfil del negocio, reseñas, tutorial y notificaciones se revisaron en sus rutas y diálogos existentes. El resumen diario vive en caja. El desglose de pagos y el historial viven en Ventas.
- Se partió de `6c9e36c`, el motor SVG disponible en el historial. El objeto `6fc3269` no se resolvió localmente ni en el repositorio remoto. La captura histórica tampoco estaba en el workspace. Se recreó y revisó una captura con la lente desplazada usando el entorno actual.
- El dock y el comparador usan refracción de fondo aproximada, acotada al bisel y con blur de 0. Las superficies operativas son sólidas. Las preferencias de accesibilidad y los navegadores sin soporte de filtro SVG de fondo reciben una superficie sólida. [Detalle del material](LIQUID_GLASS.md)
- Los inventarios de skills de Cloud y del ejecutor estaban vacíos. Se revisaron también `.agents/skills/`, los paquetes personalizados y los archivos `SKILL.md` accesibles. La edición y validación utilizaron las herramientas nativas y Playwright.
- El lector de cámara incluye el paquete original `html5-qrcode` 2.3.8 y su licencia Apache 2.0. El service worker incorpora localmente el lector y las fuentes para las sesiones instaladas.

### Validación de la rama

| Comprobación | Resultado |
| --- | --- |
| Integración backend | **14/14**. Las fechas de prueba de lotes siguen el calendario de Colombia |
| Lógica frontend | **PASS**. Carrito, búsqueda, unidades fraccionables, FEFO/FIFO, permisos y persistencia |
| Navegador | **25/25** en Chromium. Ventas de contado, Nequi y mixtas, comprobantes térmicos, devoluciones, anulación, arqueo, Kardex y persistencia verificados |
| Capturas | POS, acceso y alta inicial a 360×640, 390×844, 412×915, 768×1024, 1366×768 y 1920×1080 en claro y oscuro. También se inspeccionaron rutas y diálogos operativos, histórico con una venta, recibo y lente desplazada recreada |
| Dock sobre POS | Con y sin filtro sobre las mismas tarjetas se observaron 767 píxeles modificados en claro y 503 en oscuro con diferencia RGB mayor a 12. Todos cayeron dentro de la franja exterior de 15 px de la captura. Centro con cero diferencias sobre el umbral |
| Accesibilidad | axe en 8 rutas, 2 temas y 2 tamaños. Teclado, notificaciones, taps táctiles emulados y modo sólido comprobados manualmente con Playwright |
| Motores y equipos | La suite comercial mantiene Firefox por defecto. En este entorno la descarga de Firefox recibió HTTP 403. Se usó `KAIRO_E2E_COMMERCIAL_BROWSER=chromium`. Firefox, Safari, cámara y dispositivos físicos quedan pendientes de verificación |

Las capturas y el informe de pruebas de esta sesión están en `/workspace/scratch/kairo-visual-final` y `/workspace/scratch/kairo-e2e-chromium`. Los cambios se conservan en commits locales.

### Revisión final desde `030e4c3`

Se reemplazó DynaPuff por un logotipo vectorial dibujado para Kairo. DM Sans permanece como tipografía operativa. La revisión redujo la intensidad del reflejo y estrechó el bisel del dock. También ajustó la alineación de bienvenida, la portada y el aviso de inventario de la caja móvil.

La prueba comercial aislada creó un producto con dos lotes, lo encontró mediante búsqueda sin tildes y cobró tres unidades por $54.000. El recibo mostró $6.000 de cambio. El stock pasó de 10 a 7 unidades y el historial y recibo persistieron tras recargar. Se volvieron a revisar los ocho módulos en Chromium en claro y oscuro.
