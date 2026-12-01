# Seguridad y Endurecimiento — Kairo POS & Inventario

**Estado de verificación:** 14/14 pruebas de backend/seguridad HTTP (`test_backend_api.py`) + `MVP-17` (RBAC) y `MVP-19` (navegador) en **PASS**.

---

## 1. Controles Implementados y Verificados

| Control | Implementación | Prueba que lo verifica |
| :--- | :--- | :--- |
| **Allowlist Estática y Anti-Traversal** | `backend/server.py` (`_resolve_static_request`): solo `index.html`, `manifest.webmanifest`, `sw.js`, `robots.txt`, `sitemap.xml`, `favicon.*` y carpetas `app/`, `css/`, `js/`, `assets/`. Bloquea `..`, `%2e%2e`, `\`, archivos ocultos (`.git`), directorios (`list_directory -> 403`) y `HEAD` a rutas privadas | `test_14` (9 vectores `403`: `/backend/services.py`, `//backend/...`, `/./data/...`, `/.git/config`, `/Dockerfile`, `/tests/...`, `/data.json`, `/css/`, `HEAD /backend/server.py`) + `MVP-19` |
| **Autenticación y Hashing de Contraseñas** | `backend/security.py`: `PBKDF2-HMAC-SHA256` con **260.000 iteraciones**, salt aleatorio de 16 bytes, comparación en tiempo constante (`hmac.compare_digest`) y verificación ficticia constante (`constant_time_dummy_verify`) contra enumeración de usuarios por tiempo | `test_01`, `test_13` |
| **Sesiones y Cookies `HttpOnly`** | Tokens aleatorios de 36 bytes almacenados solo como hash SHA-256 en tabla `sessions`; cookie `HttpOnly; SameSite=Lax; Path=/; Max-Age=604800` (+ `; Secure` en HTTPS); cero tokens en `localStorage`; limpieza automática de sesiones expiradas y revocación total al rotar contraseña | `test_13`, `MVP-19` |
| **Google OAuth 2.0 Endurecido** | Validación contra `oauth2.googleapis.com/tokeninfo` en producción (solo permite modo offline simulado si no hay `GOOGLE_CLIENT_ID` configurado) y tickets de registro guiado firmados con HMAC-SHA256 efímero/configurable (`KAIRO_APP_SECRET`) | `test_06`, `test_10` |
| **Control de Acceso (RBAC) y Multi-Tenant** | `require_role()` en backend y `isRouteAllowed()` en frontend; todas las consultas filtran estrictamente por `store_id`; `GET /api/cash-shifts/<id>` impide que un Tendero lea cierres históricos de otros usuarios | `test_02`, `test_05`, `test_11`, `test_14`, `MVP-17` |
| **Protección CSRF y Validación de Payload** | Verificación `Origin` vs `Host`/`X-Forwarded-Host` en `POST`/`PUT` (`403`), exigencia de `Content-Type: application/json` (`415`), límite duro de cuerpo JSON de **2 MB** (`413`), y validación numérica finita `Decimal` rechazando `NaN`/`Infinity` y decimales en unidades discretas | `test_13`, `test_14` |
| **Rate Limiting Anti-Fuerza Bruta** | `AuthRateLimiter` deslizante por IP (`30 req / 60s` por defecto, configurable vía `KAIRO_AUTH_RATE_LIMIT`) devolviendo HTTP `429` + cabecera `Retry-After` en `/api/auth/login`, `/setup`, `/google`, `/change-password` | `test_14` |
| **Cabeceras HTTP de Seguridad y Anti-Indexación** | `Content-Security-Policy` sin `'unsafe-inline'` en `script-src`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(self), geolocation=(), microphone=()`, `Strict-Transport-Security` bajo HTTPS y `X-Robots-Tag: noindex, nofollow` en `/app/*` y `/api/*` | `test_14`, `MVP-19` |
| **Prevención XSS en Frontend** | `escapeHTML()` en todas las vistas dinámicas (`js/utils/sanitize.js`), eliminación de atributos `onerror=` inline reemplazados por listeners JS seguros | Revisión estática + CSP |
| **Manejo Seguro de Errores y `/api/health`** | Excepciones inesperadas retornan HTTP 500 genérico sin trazas al cliente; `/api/health` devuelve únicamente `{status, database, google_oauth_configured}` sin rutas locales ni métricas sensibles | `test_14` |

---

## 2. Requisitos Obligatorios Antes de Exponer en Internet (Producción)

1. **Reverse Proxy TLS (Caddy / Nginx):** Terminar HTTPS y reenviar `X-Forwarded-Proto: https` y `X-Forwarded-Host` para activar automáticamente cookies `Secure` y `HSTS`.
2. **Secreto persistente:** Configurar `KAIRO_APP_SECRET` (mínimo 32 bytes aleatorios) en variables de entorno para estabilidad de tickets HMAC ante reinicios.
3. **Google OAuth real:** Configurar `GOOGLE_CLIENT_ID` oficial de Google Cloud Console y restringir orígenes autorizados al dominio productivo.
4. **Respaldos cifrados:** Programar backups diarios de `data/kairo_pos.sqlite3` usando `sqlite3 ... ".backup ..."` fuera del host.
