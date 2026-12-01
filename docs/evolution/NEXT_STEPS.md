# Próximos Pasos Recomendados — Kairo POS & Inventario

Todo el trabajo del MVP está verificado y comprometido localmente en la rama `improvement/kairo-functional-mvp` sin haber ejecutado `git push`.

---

## 1. Revisión y Publicación de la Rama (Acción del Propietario)

1. Revisar el historial local en `/home/antigravity/Doritotes444/ejemplo`:
   ```bash
   git log --oneline -n 8
   git diff --stat main..improvement/kairo-functional-mvp
   ```
2. Ejecutar una corrida de verificación local si se desea comprobar en vivo:
   ```bash
   python3 -m unittest discover -s tests -v
   node tests/test_frontend_logic.mjs
   python3 tests/test_mvp_acceptance.py
   ```
3. Cuando estés listo para publicar o abrir Pull Request hacia `main`:
   ```bash
   git push -u origin improvement/kairo-functional-mvp
   ```

---

## 2. Pasos para Puesta en Producción Real (Comercio en Vivo)

1. **Servir detrás de Reverse Proxy con HTTPS (Caddy o Nginx):**
   - Configurar certificado TLS automático (Let's Encrypt).
   - Reenviar `X-Forwarded-Proto: https` y `X-Forwarded-Host` hacia `backend/server.py` (o contenedor Docker en puerto `8080`) para habilitar cookies `Secure` y `Strict-Transport-Security`.
2. **Variables de entorno de producción:**
   - `KAIRO_DB_PATH=/var/lib/kairo/kairo_pos.sqlite3` (volumen persistente fuera del contenedor).
   - `KAIRO_APP_SECRET=<64-hex-chars-aleatorios>` (secreto estable para tickets HMAC).
   - `KAIRO_FORCE_SECURE_COOKIE=1` (bajo HTTPS).
   - `GOOGLE_CLIENT_ID=<tu-client-id.apps.googleusercontent.com>` (opcional, para activar Google Sign-In real).
3. **Respaldos automatizados de SQLite:**
   - Programar `cron` diario con `sqlite3 "$KAIRO_DB_PATH" ".backup '/backups/kairo_$(date +%F).sqlite3'"` y copia cifrada externa.
4. **Prueba en campo con hardware físico del mostrador:**
   - Validar rollo real de impresora térmica 58 mm / 80 mm desde el diálogo de impresión del SO.
   - Validar lectura continua con escáner USB/Bluetooth HID y cámara trasera de celular Android/iOS sobre productos reales con EAN-13.

---

## 3. Evolución Funcional Post-MVP (Opcional Según Demanda Comercial)

- **Conciliación bancaria / pasarela Colombia:** Integrar webhooks de Wompi, Bold o PSE si el comercio requiere confirmación bancaria automática en tiempo real.
- **Facturación electrónica DIAN:** Conectar con un proveedor tecnológico autorizado DIAN únicamente si el comercio es responsable obligado a expedir FE electrónica (actualmente el sistema emite comprobantes internos no-DIAN claramente identificados).
- **Escalado multi-tienda cloud:** Migrar capa de acceso a PostgreSQL + pool de conexiones si múltiples sucursales superan la capacidad de un nodo SQLite WAL.
