# Resultados de Pruebas Automatizadas — Kairo POS

**Fecha de corrida final verificada:** 2026-12-01  
**Entorno:** Linux Ubuntu 24.04 (`6.18.57`), Python 3.12.16, Node.js 22, Playwright (Google Chrome + Firefox).

---

## 1. Resumen Ejecutivo de Suites Ejecutadas

| Suite | Comando Ejecutado | Resultado | Cobertura |
| :--- | :--- | :---: | :--- |
| **Backend & Seguridad HTTP** | `python3 -m unittest discover -s tests -v` | **PASS (14/14)** en `8.043s` | Auth, RBAC, FEFO/FIFO, concurrencia ACID, idempotencia, multi-tenant, Google GIS JWT, devoluciones parciales, descuentos/IVA, pago mixto, rotación contraseña, allowlist estática `403`, CSRF, payload cap, rate-limit `429` |
| **Lógica Pura Frontend** | `node tests/test_frontend_logic.mjs` | **PASS** | Formato COP, carrito, unidades granel, FEFO/FIFO, métricas rápidas, RBAC, fallback SVG, búsqueda multipalabra sin tildes, notificaciones persistentes |
| **Sintaxis ES Modules & SW** | `for f in sw.js js/*.js js/*/*.js; do node --check "$f"; done` | **PASS (100%)** | Todos los módulos JS y `sw.js` sin errores de sintaxis |
| **E2E Navegador Real (Cross-Browser)** | `python3 tests/test_mvp_acceptance.py` | **PASS (25/25)** | Chromium (SEO, óptica SVG SDF pixel-diff, Light/Dark, CLS/FPS) + Firefox (flujo comercial completo, recargas `HttpOnly`, RBAC, móvil `<= 7s`, 6 resoluciones `360..1920px`, 0 errores JS/consola) |

---

## 2. Detalle de Pruebas Backend (`tests/test_backend_api.py`)

| Caso | Estado |
| :--- | :---: |
| `test_01_initial_setup_and_authentication_lifecycle` | **PASS** |
| `test_02_strict_rbac_enforcement_between_dueno_and_tendero` | **PASS** |
| `test_03_fefo_fifo_lot_allocation_and_expired_lot_blocking` | **PASS** |
| `test_04_inventory_adjustments_and_kardex_traceability` | **PASS** |
| `test_05_multi_tenant_store_isolation` | **PASS** |
| `test_06_google_auth_and_registration_lifecycle` | **PASS** |
| `test_07_concurrent_sales_and_idempotency` | **PASS** |
| `test_08_cash_shift_lifecycle_expenses_and_void_reconciliation` | **PASS** |
| `test_09_void_unauthorized_post_closure_and_expired_lot_protection` | **PASS** |
| `test_10_google_gis_real_jwt_verification_and_persistent_volume_redeploy` | **PASS** |
| `test_11_multi_tenant_same_sku_barcode_category_and_folios` | **PASS** |
| `test_12_discounts_iva_mixed_payments_print_and_partial_returns` | **PASS** |
| `test_13_numeric_hardening_store_profile_password_rotation_and_reviews` | **PASS** |
| `test_14_http_security_static_allowlist_csrf_rate_limit_and_health` | **PASS** |

---

## 3. Pruebas No Ejecutadas / Bloqueadas por Dependencias Externas

| Prueba | Estado | Motivo Real |
| :--- | :---: | :--- |
| Inicio de sesión real con cuenta Google contra `oauth2.googleapis.com` en producción | **BLOCKED (infraestructura externa)** | No existe `GOOGLE_CLIENT_ID` productivo configurado ni credenciales Google OAuth del propietario en este entorno; el flujo real con `tokeninfo` sí se validó mediante simulación HTTP controlada en `test_10` |
| Impresión física en impresora térmica real USB/Bluetooth 58mm/80mm | **NOT RUN (hardware físico)** | No hay impresora física conectada a la VM; sí se verificaron CSS `@media print`, alternador 58mm/80mm, `beforeprint`, leyenda no-DIAN y capturas visuales (`05_receipt_thermal_58mm.png`) |
| Lectura real con cámara física de celular o escáner láser USB físico | **NOT RUN (hardware físico)** | Verificados en software el listener de cuña teclado HID, limpieza de stream de cámara y entrada/disparo del lector EAN-13 en `MVP-06` |
| Validación en vivo de `https://doritotes444.github.io/ejemplo/` tras cambios | **NOT RUN (restricción Git)** | Por restricción explícita de seguridad operacional, todos los commits permanecen en la rama local `improvement/kairo-functional-mvp` sin `git push` hasta aprobación del propietario |
