# Matriz de Aceptación del MVP (`MVP-01`..`MVP-25`) — Kairo POS

**Fuente verificada:** Ejecución real de `python3 tests/test_mvp_acceptance.py` (2026-12-01) — **25/25 PASS**.  
**Motores verificados:** Google Chrome (Fase 1: Landing, SEO, Óptica SVG SDF, Light/Dark, CLS/FPS) + Firefox (Fase 2: Flujo completo POS, SQLite, Cookies `HttpOnly`, RBAC, Móvil y 6 Resoluciones).

---

| Código | Escenario Verificado | Estado | Evidencia Real Medida |
| :---: | :--- | :---: | :--- |
| **MVP-01** | Landing comercial, marca Kairo sin `"TiendApp"`, canonical, OG, JSON-LD, `robots.txt` y `sitemap.xml` | **PASS** | HTTP 200 (`945.5 ms`), cero `TiendApp`, JSON-LD (`FAQPage`, `Organization`, `SoftwareApplication`), `Disallow: /app/` en `robots.txt` |
| **MVP-02** | Onboarding inicial de tienda y Dueño desde `/app/#/pos` con catálogo limpio | **PASS** | `POST /api/auth/setup` 201, chip de tienda visible, tour controlable |
| **MVP-03** | Configuración persistente de perfil del negocio y cuentas digitales (Nequi/Bancolombia) tras recarga | **PASS** | `PUT /api/store` 200, `ciudad=Medellín` y cuenta Nequi `315 999 8877` recuperadas tras `page.reload()` |
| **MVP-04** | Creación de categorías y productos (discreto `und`, auto-SKU y granel `kg`) | **PASS** | 1 categoría + 3 productos reales creados (`POST /api/categories`, `POST /api/products`) |
| **MVP-05** | Registro de lotes FEFO (vencido bloqueado + próximo a vencer + lejano) | **PASS** | `L-VENC-01` marcado `Vencido` y bloqueado; `L-LEJ-02` activo |
| **MVP-06** | Búsqueda multipalabra sin tildes (`"leche alqueria"`) y escáner EAN-13 (`7702129000110`) | **PASS** | 1 coincidencia exacta + adición directa al carrito por escaneo |
| **MVP-07** | Apertura de turno de caja (`$50.000`) y registro de egreso (`$5.000`) | **PASS** | Efectivo esperado recalculado exactamente en `$45.000` |
| **MVP-08** | Venta en efectivo multi-lote FEFO (`5 + 1` und), faltante/cambio en vivo y comprobante térmico 58/80 mm | **PASS** | Faltante `$10.000` -> cambio `$20.000`, lotes `L-20261201-01(-5), L-LEJ-02(-1)`, toggle `58mm`/`80mm` y aviso no-DIAN |
| **MVP-09** | Venta Nequi con Descuento (`$2.000`) + IVA `19%` y estado de pago honesto | **PASS** | Total `$11.900`, cuenta Nequi visible, leyenda *"sin confirmación bancaria automática"*, cero texto falso `"verificada"` |
| **MVP-10** | Venta con Pago Mixto (`$5.000` efectivo + `$7.000` transferencia) | **PASS** | Desglose exacto en vivo y en comprobante (`Efectivo aplicado` + `Transferencia`) |
| **MVP-11** | Devolución parcial de 1 unidad desde Historial de Ventas | **PASS** | `POST /api/sales/<id>/return` 201, reingreso exacto al lote y estado `DEV. PARCIAL` |
| **MVP-12** | Anulación atómica de venta con comprobante `ANULADA` y reversión de stock | **PASS** | `POST /api/sales/<id>/void` 200, modal con sello `ANULADA` y estado en tabla |
| **MVP-13** | Kardex auditable con filtros vivos en pantalla por operación/producto/fechas | **PASS** | `ENTRADA_DEVOLUCION` y `ENTRADA_ANULACION` presentes; filtro `ENTRADA_DEVOLUCION` excluye `SALIDA_VENTA` |
| **MVP-14** | Cierre de turno y arqueo físico desde Ventas | **PASS** | Arqueo cerrado cuadrado en `$63.000` (diferencia `$0`) |
| **MVP-15** | Alertas de vencimiento y stock en Mascota Kairo y panel de notificaciones | **PASS** | Recordatorio `#kairo-contextual-reminder` + notificación `Lote Vencido` / `Lote Próximo a Vencer` |
| **MVP-16** | Muro privado de reseñas persistido en SQLite (`/api/reviews`) | **PASS** | Reseña guardada (`POST /api/reviews`) y recuperada tras recarga completa |
| **MVP-17** | RBAC estricto entre Dueño y Tendero (rutas SPA y API) | **PASS** | Tendero `laura_pos` intentando `#/users` redirigido a `#/pos`; `GET /api/users` devuelve HTTP `403` |
| **MVP-18** | Persistencia completa tras cerrar y reabrir sesión en navegador limpio | **PASS** | Re-login Dueño en contexto nuevo recupera los 3 productos y toda la base SQLite intacta |
| **MVP-19** | Seguridad en navegador (`HttpOnly`, bloqueo `/backend/`, `noindex` en `/app/`) | **PASS** | `localStorage['kairo_session_token'] === null`, `/backend/services.py` -> `403`, `<meta name="robots" content="noindex, nofollow">` |
| **MVP-20** | Venta simple en móvil (`390×844`) medida en tiempo real (`<= 7s`) | **PASS** | Completada en **`0.67 s`** (1 toque producto + abrir ticket + cobrar efectivo) |
| **MVP-21** | Responsividad en 6 resoluciones (`360×640`, `390×844`, `412×915`, `768×1024`, `1366×768`, `1920×1080`) | **PASS** | **`0 px`** de desborde horizontal en Landing y App POS en las 6 resoluciones |
| **MVP-22** | Alternancia bidireccional Modo Claro / Modo Oscuro y sincronización `meta[name="theme-color"]` | **PASS** | `#F5F7FA` (light) <-> `#0B0F17` (dark) sincronizados en DOM y meta |
| **MVP-23** | Prueba óptica real Liquid Glass (SVG SDF `feImage` + `feDisplacementMap` vs Blur Plano vs Sólido) | **PASS** | **`17.536 px` (`6.68%`)** de diferencia real de píxeles en Chromium frente a blur plano |
| **MVP-24** | Niveles de calidad Liquid Glass y toggle de accesibilidad Reducir Transparencia | **PASS** | Cambio manual a `tier=low`, `data-reduced-transparency="true"` y retorno a `tier=ultra` |
| **MVP-25** | Telemetría real de rendimiento (`DCL`, `CLS`, FPS) y cero errores JS cross-browser | **PASS** | `DCL=400 ms`, `CLS=0.0009`, `avgFrame=22.02 ms (~45 FPS)`, `pageErrors=0`, `consoleErrors=0` |

---

## Veredicto Honesto de Aceptación

- **MVP Funcional Local / Servidor Único:** **APROBADO (25/25 escenarios E2E + 14/14 backend + lógica frontend PASS).** Listo para ser operado por un comerciante real en servidor local o VPS configurado con TLS.
- **Producción Cloud Multi-Inquilino Masiva:** Requiere los pasos de infraestructura listados en [`NEXT_STEPS.md`](./NEXT_STEPS.md) (TLS/Nginx/Caddy, `GOOGLE_CLIENT_ID` real, backups programados y monitoreo).
