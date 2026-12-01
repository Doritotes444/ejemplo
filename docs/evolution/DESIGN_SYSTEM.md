# Sistema de Diseño — Kairo POS & Inventario

**Principio Rector:** Claridad operativa de grado comercial, velocidad de mostrador, contraste WCAG 2.2 AA en ambos temas (Claro y Oscuro) y aplicación óptica **selectiva** de Liquid Glass únicamente sobre chrome flotante.

---

## 1. Paleta de Color Semántica (`css/theme.css`)

| Token | Modo Claro (`[data-theme="light"]`) | Modo Oscuro (`[data-theme="dark"]`) | Uso Operativo |
| :--- | :--- | :--- | :--- |
| `--bg-canvas` | `#F5F7FA` (`meta theme-color`) | `#0B0F17` (`meta theme-color`) | Fondo principal de la app y landing |
| `--bg-surface` | `#FFFFFF` | `#111723` | Tarjetas de producto, tablas, formularios, paneles sólidos |
| `--bg-elevated` | `#F8FAFC` | `#171F30` | Superficies elevadas, filas destacadas, encabezados |
| `--text-primary` | `#0F172A` | `#F1F5F9` | Títulos, precios COP, totales y acciones principales (contraste > 12:1) |
| `--text-secondary` | `#334155` | `#CBD5E1` | Descripciones, etiquetas y subtítulos (contraste > 7:1) |
| `--text-muted` | `#475569` | `#94A3B8` | SKU, códigos de lote, metadatos secundarios (>= 4.5:1) |
| `--accent` | `#1D4ED8` | `#2563EB` | CTA principal (Cobrar, Abrir Kairo POS, foco activo) |
| `--success` | `#059669` | `#10B981` | Stock saludable, cambio a devolver, venta completada |
| `--warning` | `#B45309` | `#F59E0B` | Stock bajo, lote próximo a vencer (<= 7 días) |
| `--danger` | `#DC2626` | `#EF4444` | Agotado, lote vencido bloqueado, faltante en efectivo, anulación |

### Regla Anti-FOUC Segura (CSP-Compliant)
- `js/core/theme-boot.js` se carga como archivo externo síncrono en `<head>` antes de pintar el DOM, aplicando `data-theme` y `meta[name="theme-color"]` desde `localStorage['kairo_theme']` o `prefers-color-scheme`, sin usar `'unsafe-inline'` en CSP.

---

## 2. Tipografía y Números Tabulares

- **UI Principal:** `'Plus Jakarta Sans', system-ui, -apple-system, sans-serif` (legibilidad geométrica moderna en español).
- **Datos Financieros y Códigos:** `'JetBrains Mono', ui-monospace, monospace` + `font-variant-numeric: tabular-nums` en todos los precios COP, cantidades, totales, arqueo y códigos de barras para alineación perfecta sin saltos visuales.
- **Escala Fluida y Densa:** Títulos operativos concisos; modo compacto opcional (`data-density="compact"`) en Ajustes para tiendas con alto volumen de referencias.

---

## 3. Ergonomía Móvil y Jerarquía de Capas (`z-index`)

Diseñado para operación con una mano en mostrador (`360×640`, `390×844`, `412×915`) y escritorio (`768×1024`, `1366×768`, `1920×1080`):

- **Safe Areas:** `viewport-fit=cover` + `env(safe-area-inset-*)` en header, dock inferior y cajón de checkout.
- **Teclado Virtual:** `window.visualViewport` actualiza `--vvh` y oculta el dock flotante (`.keyboard-open .app-bottom-nav`) al abrir el teclado móvil.
- **Toque Directo POS:** Productos discretos (`und`) se agregan con 1 toque; productos a granel (`kg`, `g`, `L`, `ml`, `lb`) abren la bandeja flotante decimal sobre el pulgar.
- **Jerarquía de Capas Verificada (0 solapamientos):**
  - `30` — `.app-header` (barra superior sticky)
  - `35` — `.app-sidebar` (navegación escritorio)
  - `55` — `.app-bottom-nav.liquid-glass-dock` (dock flotante móvil)
  - `62` — `.pos-mobile-selection-tray` (selector rápido a granel)
  - `70` — `.pos-ticket-panel.mobile-drawer-open` (ticket de cobro a pantalla completa cubriendo el dock)
  - `75` — `.mobile-drawer-backdrop` (menú lateral móvil)
  - `80` — `.dialog-backdrop` y `.tour-modal-backdrop` (modales)
  - `85` — `.notification-drawer-backdrop` (panel de alertas)
  - `950` — `.toast-notification` (confirmaciones fijas en esquina inferior derecha)
  - `960` — `.toast-critical-slot` (alertas críticas persistentes separadas)

---

## 4. Accesibilidad (WCAG 2.2 AA)

- Enlace `Saltar al contenido principal` (`.skip-link`) y foco visible consistente (`:focus-visible`).
- Eliminado `role="application"` en el contenedor raíz para no bloquear navegación estándar de lectores de pantalla.
- Soporte completo de `prefers-reduced-motion: reduce`, `prefers-reduced-transparency: reduce` y toggle manual **"Reducir Transparencia"** en Ajustes (`data-reduced-transparency="true"`).
- Cierre con `Escape` y foco restaurado en todos los modales; botones táctiles mínimos `>= 40px` en barra móvil y acción principal `Cobrar` destacada.

---

## 5. Impresión Térmica Real (58 mm y 80 mm)

- Alternador en el modal de comprobante (`data-thermal-width="58mm"` / `"80mm"`) sincronizado con `html[data-print-width]` y `beforeprint` (incluso al usar `Ctrl+P`).
- `@media print` elimina sombras, bloques negros sólidos y chrome UI; imprime texto nítido monocromático con ancho exacto `54mm` (rollo 58mm) o `76mm` (rollo 80mm), desglose de lotes FEFO, marca de reimpresión (`REIMPRESIÓN #N`) y aviso legal: *"Comprobante interno de control operativo Kairo POS. No equivale a factura electrónica de venta DIAN."*
