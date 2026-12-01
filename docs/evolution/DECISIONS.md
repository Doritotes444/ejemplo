# Registro de Decisiones de Arquitectura y Producto (ADR) — Kairo

---

## ADR-001: Cookies `HttpOnly` en lugar de tokens en `localStorage`
- **Contexto:** La versión inicial almacenaba el token de sesión en `localStorage['kairo_session_token']`, exponiéndolo a cualquier vector XSS.
- **Decisión:** El backend emite `Set-Cookie: kairo_session=...; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800` (añadiendo `; Secure` automáticamente cuando detecta HTTPS vía `X-Forwarded-Proto: https` o `KAIRO_FORCE_SECURE_COOKIE=1`). `js/core/api.js` elimina cualquier clave heredada en `localStorage` y opera con `credentials: 'same-origin'`.
- **Consecuencia:** Mayor resistencia frente a robo de sesión por scripts; compatible con navegación SPA y recargas completas.

## ADR-002: Allowlist estricta de archivos estáticos y bloqueo de rutas sensibles
- **Contexto:** `SimpleHTTPRequestHandler` servía por defecto el directorio raíz del repositorio completo.
- **Decisión:** Implementar `_resolve_static_request()` en `backend/server.py` con `ALLOWED_STATIC_ROOT_FILES` y `ALLOWED_STATIC_DIRS = {"app", "css", "js", "assets"}`, resolución canónica `Path.resolve().is_relative_to(...)`, bloqueo de segmentos ocultos (`.` / `..` / `.git`) y `403` en `list_directory()` y `HEAD` no permitidos.
- **Consecuencia:** Imposible descargar `/backend/*`, `/data/*.sqlite3`, `/.git/*`, `/Dockerfile` o `/tests/*` vía HTTP.

## ADR-003: Zona Horaria Oficial de Colombia (`America/Bogota`, UTC-5) para Cortes
- **Contexto:** Filtrar fechas de ventas/Kardex por `created_at LIKE 'YYYY-MM-DD%'` en UTC atribuía compras nocturnas colombianas (19:00–23:59 COT) al día siguiente.
- **Decisión:** Introducir `colombia_date_bounds_utc()` en `backend/database.py` para convertir cada fecha local colombiana al intervalo exacto `[start_utc, end_exclusive_utc)` en todas las consultas de ventas, turnos y Kardex.

## ADR-004: Honestidad Operativa en Pagos Digitales y Comprobantes No-DIAN
- **Contexto:** Etiquetar Nequi/Bancolombia/Daviplata como *"transferencia verificada"* sin integración bancaria real engaña al comerciante sobre el riesgo de comprobantes falsos.
- **Decisión:** Mostrar explícitamente *"Registrado por cajero — sin confirmación bancaria automática"* en POS y recibos, junto con la cuenta de referencia del negocio y adjunto fotográfico/referencia opcional, y declarar explícitamente *"No equivale a factura electrónica de venta DIAN"* en todo comprobante térmico.

## ADR-005: Motor Liquid Glass SVG SDF Procedural sin Dependencias Externas ni `db.js` en Landing
- **Contexto:** La landing cargaba canvas 3D pesado y heredaba `js/data/db.js` (237 KB) a través de `localStore.js`.
- **Decisión:** Implementar `js/core/liquidGlass.js` leyendo directamente `localStorage['kairo_ui_settings']` (cero dependencia de `localStore.js`/`db.js`), generando el mapa normal SDF convexo en un Canvas 2D ligero (`192×192`) e inyectándolo en filtros SVG `<feImage>` + `<feDisplacementMap>` con 5 niveles de degradación.
- **Consecuencia:** El payload total de la landing cayó a ~71 KB sin comprimir (17.8 KB de JS), con refracción real medible (`6.68%` diff vs blur plano) y `CLS = 0.0009`.

## ADR-006: Service Worker v10 Cache-First para Estáticos y Bypass Total de `/api/*`
- **Contexto:** Interceptar `/api/*` dentro de `sw.js` y revalidar 45 módulos JS vía `no-cache` en cada recarga introducía sobrecarga de red y ráfagas `304`.
- **Decisión:** En `sw.js` v10, nunca llamar `event.respondWith()` para `/api/*` ni orígenes externos; usar Network-First solo en navegaciones HTML y Cache-First en activos estáticos; en `backend/server.py`, emitir `Cache-Control: public, max-age=300` para `/css/`, `/js/`, `/assets/` y mantener `no-cache, must-revalidate` en HTML y `sw.js`.

## ADR-007: Verificación E2E Cross-Browser (Chromium + Firefox)
- **Contexto:** Chromium es indispensable para probar `backdrop-filter: url(#svg-filter)` y Layout Instability API (`CLS`), mientras que el contenedor Linux `6.18.57` presentaba traps intermitentes `Chrome_ChildIOT` en sesiones largas de Chromium (`> 10s`).
- **Decisión:** Estructurar `tests/test_mvp_acceptance.py` en 2 fases reales dentro de cada ejecución: Fase 1 en Chromium (Landing SEO, prueba óptica SVG SDF + pixel-diff, temas Light/Dark, CLS y FPS) y Fase 2 en Firefox (los 22 escenarios transaccionales, auth `HttpOnly`, recargas, RBAC, móvil `<= 7s` y 6 resoluciones). Esto provee validación real en ambos motores (Blink + Gecko).
