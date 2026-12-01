# Kairo POS & Inventario — Contexto del Proyecto

**Última actualización:** 2026-12-01  
**Rama local activa:** `improvement/kairo-functional-mvp`  
**Repositorio:** `https://github.com/Doritotes444/ejemplo`  
**Despliegue estático de referencia:** `https://doritotes444.github.io/ejemplo/app/#/pos`

---

## 1. Propósito del Producto

**Kairo** es un sistema POS (Punto de Venta), gestión de inventario por lotes FEFO/FIFO, arqueo de turnos de caja y control operativo diseñado específicamente para **tiendas de barrio, minimercados, supermercados pequeños y emprendedores de Colombia**.

### Identidad Unificada
- Marca única en toda la plataforma (landing, aplicación, comprobantes, PWA y metadatos SEO): **Kairo**.
- Se eliminaron todos los residuos de nombres anteriores (`TiendApp`, credenciales precargadas de prueba en landing y reseñas sintéticas).

---

## 2. Alcance Real del MVP Comercial (18 Flujos Conectados)

El sistema permite a un comerciante real ejecutar de extremo a extremo, con persistencia ACID en SQLite (`backend/`):

1. Registro inicial seguro del Dueño y configuración de tienda (`/app/#/pos` -> `POST /api/auth/setup`).
2. Autenticación persistente mediante cookies `HttpOnly; SameSite=Lax` (`POST /api/auth/login`, rotación en cambio de contraseña, cierre con revocación en BD) y soporte Google GIS OAuth 2.0 (cuando se configura `GOOGLE_CLIENT_ID`).
3. Configuración persistente del establecimiento (`PUT /api/store`: nombre, NIT/cédula, teléfono/WhatsApp, ciudad, dirección, barrio) y cuentas digitales de referencia (Nequi, Daviplata, Bancolombia).
4. Administración de categorías y productos (unidades discretas `und`, venta a granel `kg`/`g`/`lb`/`L`/`ml`, costo unitario, precio COP, stock mínimo, código de barras EAN-13 y SKU automático por tienda).
5. Gestión de lotes con fechas de vencimiento, orden FEFO/FIFO y bloqueo duro de venta de lotes vencidos.
6. Búsqueda instantánea multipalabra y tolerante a tildes/mayúsculas.
7. Escaneo de códigos de barras por teclado USB/Bluetooth HID (cuña rápida) y lector de cámara embebido/modal.
8. Carrito ágil (1 toque en móvil para productos discretos, bandeja decimal para granel).
9. Cobro con **Efectivo** (cálculo en vivo de cambio/faltante), **Nequi**, **Bancolombia**, **Daviplata**, **Transferencia** y **Pago Mixto** (efectivo + transferencia), además de **descuentos** e **IVA opcional (0%, 5%, 19%)**.
10. Etiquetado honesto de pagos digitales (*"Registrado por cajero — sin confirmación bancaria automática"*).
11. Descuento atómico multi-lote FEFO/FIFO en SQLite (`BEGIN IMMEDIATE`) con idempotencia por `client_operation_id`.
12. Comprobante interno listo para impresora térmica **58 mm** y **80 mm** (incluye reimpresión auditada, leyenda explícita no-DIAN y vista previa WhatsApp).
13. Historial de ventas filtrable, **devoluciones parciales** (`POST /api/sales/<id>/return`) y **anulaciones atómicas** (`POST /api/sales/<id>/void`) con reversión exacta de inventario.
14. Kardex auditable con filtros en pantalla por producto, operación y rango de fechas en zona horaria Colombia (UTC-5).
15. Turnos de caja, egresos de caja menor, arqueo físico con cierre inmutable (`closed_snapshot_json`) y exportación CSV.
16. Alertas de stock bajo/agotado y vencimientos próximos (7 días) en panel de notificaciones y recordatorio contextual de la mascota Kairo.
17. Muro privado de reseñas persistido en SQLite por negocio (`/api/reviews`) y gestión multiusuario con RBAC estricto (**Dueño** vs **Tendero**).
18. Interfaz responsiva verificada en 6 resoluciones (`360×640` hasta `1920×1080`), temas Claro/Oscuro WCAG 2.2 AA y motor óptico **Liquid Glass** selectivo.

---

## 3. Distinción Honesta: MVP Local/Servidor Único vs Producción Cloud Multi-Inquilino

| Capacidad | Estado Actual | Qué falta para Producción Cloud Multi-Usuario |
| :--- | :--- | :--- |
| POS, FEFO/FIFO, Caja, Kardex, Devoluciones, Anulaciones | **Operativo y verificado (PASS)** en servidor único SQLite WAL | Migrar a PostgreSQL si escala a múltiples nodos concurrentes |
| Autenticación `HttpOnly` + PBKDF2 260k + RBAC + CSRF + Rate Limit | **Operativo y verificado (PASS)** | Desplegar detrás de reverse proxy TLS/HTTPS (Caddy/Nginx) para activar `Secure` + `HSTS` |
| Google Sign-In (GIS OAuth 2.0) | **Implementado y verificado con mock JWT (`tokeninfo`)** | Configurar `GOOGLE_CLIENT_ID` real en Google Cloud Console y dominio autorizado |
| Pagos digitales (Nequi, Bancolombia, Daviplata, Transferencia) | **Registro operativo honesto con foto/referencia opcional** | Integración bancaria oficial / pasarela (Wompi, Bold, PSE) si se requiere conciliación automática |
| Facturación electrónica DIAN | **Comprobante interno no-DIAN (declarado explícitamente)** | Proveedor tecnológico autorizado DIAN (XML UBL 2.1, CUFE, firma digital) si aplica al régimen tributario del comercio |
| Respaldos, monitoreo y despliegue | **Dockerfile + SQLite local listo** | Backups cifrados programados, alertas/observabilidad y pipeline CI/CD aprobado |
