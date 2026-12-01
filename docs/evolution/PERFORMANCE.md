# Rendimiento y Telemetría Real — Kairo POS & Inventario

**Principio:** Cero números inventados. Todas las métricas reportadas abajo fueron medidas directamente en ejecuciones reales de `tests/test_mvp_acceptance.py` y `stat` sobre el repositorio el 2026-12-01.

---

## 1. Métricas Medidas en Navegador Real (Chromium + Firefox)

Fuente directa: `mvp_acceptance_report.json` (corrida 25/25 PASS).

| Métrica | Valor Medido | Objetivo / Referencia | Estado |
| :--- | :---: | :---: | :---: |
| **Tiempo de carga Landing (`/` — `networkidle`)** | **945.5 ms** | `< 2000 ms` | **PASS** |
| **DOMContentLoaded (Blink Navigation Timing)** | **400 ms** | `< 1000 ms` | **PASS** |
| **Cumulative Layout Shift (`CLS`, Blink LayoutInstability API)** | **0.0009** | `<= 0.1` (Good `< 0.1`) | **PASS** |
| **Tiempo de cuadro medio durante scroll (30 frames)** | **22.02 ms (~45 FPS en VM sin GPU hardware)** | Fluido sin bloqueos de hilo principal | **PASS** |
| **Venta simple completa en móvil (`390×844`)** | **0.67 s** | `<= 7.0 s` | **PASS** |
| **Errores de consola JS / excepciones no capturadas** | **0 / 0** | `0 / 0` | **PASS** |
| **Desborde horizontal en 6 resoluciones (`360..1920px`)** | **0 px** | `0 px` | **PASS** |

*Nota honesta de entorno:* Los 45 FPS medidos durante el scroll de la landing corresponden a Chromium headless ejecutando software rendering sobre 2 vCPU Xeon sin GPU dedicada; en hardware de usuario con aceleración GPU (desktop y móvil moderno) el filtro SVG estático (`feImage` cacheado) y la composición `backdrop-filter` corren sobre compositor GPU.

---

## 2. Peso Exacto de Recursos (Bytes Reales sin Comprimir)

### Landing Pública (`/`) — Ligera y Desacoplada
| Archivo | Tamaño Exacto |
| :--- | :---: |
| `index.html` | `22.115 B` (21.6 KB) |
| `css/theme.css` + `base.css` + `liquid-glass.css` + `landing.css` | `32.437 B` (31.7 KB) |
| `js/core/theme-boot.js` + `theme.js` + `liquidGlass.js` + `landing.js` | `18.198 B` (17.8 KB) |
| **Total payload crítico Landing** | **`72.750 B` (~71.0 KB)** |

- **Optimización clave aplicada:** Al desacoplar `js/core/liquidGlass.js` de `localStore.js`, se eliminó por completo la descarga de `js/data/db.js` (`237.054 B`) en la landing pública, además de retirar el antiguo canvas 3D de partículas continuo.

### Aplicación Operativa (`/app/`)
| Archivo / Carpeta | Tamaño Exacto |
| :--- | :---: |
| `app/index.html` | `1.930 B` |
| `css/app.css` | `80.164 B` |
| `sw.js` (Service Worker v10) | `3.470 B` |
| `js/data/db.js` (catálogo semilla opcional offline) | `237.054 B` |
| Carpeta `assets/icons/` (SVG + PNG 192/512/apple-touch/og) | `36 KB` |

---

## 3. Optimizaciones de Red, Caché y Backend Aplicadas

1. **Cache-Control inteligente (`backend/server.py`):**
   - `/api/*`: `Cache-Control: no-store` (siempre datos frescos ACID).
   - HTML y `sw.js`: `Cache-Control: no-cache, must-revalidate` (despliegues inmediatos).
   - `/css/*`, `/js/*`, `/assets/*`: `Cache-Control: public, max-age=300` (elimina tormentas de 45 validaciones `304` en recargas sobre redes móviles 3G/4G colombianas).
2. **Service Worker v10 (`sw.js`):** Precache liviano de 12 archivos críticos del shell en `install`, Cache-First para activos estáticos con llenado diferido en `event.waitUntil()`, Network-First para navegaciones y **bypass completo de `/api/*`**.
3. **Concurrencia HTTP y SQLite (`backend/server.py`, `backend/database.py`):**
   - `KairoHTTPServer` con `request_queue_size = 128`, `daemon_threads = True` y manejo limpio de `BrokenPipeError`/`ConnectionResetError`.
   - `PRAGMA journal_mode = WAL` configurado una sola vez al arrancar/migrar; conexiones de lectura con `PRAGMA query_only = ON`.
4. **Liquid Glass consciente de batería/hardware:** 5 tiers automáticos según `hardwareConcurrency`, `deviceMemory`, `saveData` y tamaño de pantalla, más pausa automática de animación especular al perder visibilidad (`visibilitychange`).
