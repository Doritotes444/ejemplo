# Plan Maestro de Evolución — Kairo POS MVP

**Rama de trabajo local:** `improvement/kairo-functional-mvp`  
**Estado general:** Fases 0 a 7 completadas y verificadas localmente (sin `push` externo).

---

## Fases Ejecutadas

| Fase | Objetivo | Estado | Evidencia / Commits |
| :--- | :--- | :--- | :--- |
| **Fase 0** | Inspección forense del repositorio, rama aislada `improvement/kairo-functional-mvp` y recuperación de contexto previo | **COMPLETADA** | Auditoría en 3 frentes (Seguridad/Backend, POS/Flujos, Diseño/Móvil/SEO) |
| **Fase 1** | Endurecimiento de seguridad HTTP, SQLite multi-tenant, validación numérica estricta y nuevas capacidades backend | **COMPLETADA** | Commit `ad375df` — 14/14 pruebas `unittest` PASS |
| **Fase 2** | Corrección de bugs P0 de POS/Inventario, cookies `HttpOnly`, descuentos/IVA, pago mixto, devoluciones parciales, impresión térmica 58/80mm y marcas honestas | **COMPLETADA** | Commit `b5057d8` — `test_frontend_logic.mjs` + `node --check` PASS |
| **Fase 3** | Sistema de diseño Kairo (WCAG 2.2 AA, Light/Dark, móvil ergonómico) + Motor óptico **Liquid Glass** auténtico (Canvas SDF -> SVG `feImage` + `feDisplacementMap`, 5 tiers) | **COMPLETADA** | Commit `6c9e36c` + ajustes visuales tras inspección de capturas |
| **Fase 4** | Rediseño comercial de Landing Page Colombia + SEO técnico (`robots.txt`, `sitemap.xml`, JSON-LD, OG/Twitter, íconos PNG PWA, desacoplamiento de `db.js`) | **COMPLETADA** | Commit `163b7e8` + desacoplamiento en `liquidGlass.js` (-237 KB en landing) |
| **Fase 5** | Verificación E2E automatizada en navegadores reales (`MVP-01..MVP-25`, 6 resoluciones, prueba óptica pixel-diff) + corrección de defectos reales encontrados | **COMPLETADA** | **25/25 PASS** en Chromium + Firefox (`test_mvp_acceptance.py`), 4 bugs reales corregidos en corrida |
| **Fase 6** | Inspección visual de las 11 capturas generadas y corrección de defectos de posicionamiento, contraste modal y desborde móvil | **COMPLETADA** | `0px` overflow en 6 viewports, toasts fijos limpios, modal térmico legible |
| **Fase 7** | Documentación viva completa (`docs/evolution/` — 15 documentos), regresión final y cierre local limpio | **COMPLETADA** | 15/15 archivos actualizados con datos reales medidos |

---

## Defectos Reales Descubiertos y Corregidos Durante la Verificación (Fase 5 y 6)

1. **P0 — Service Worker interceptando `/api/*` y ráfaga de 45 `304`:** Corregido en `sw.js` (v10: bypass absoluto de `/api/*` y orígenes externos, Cache-First para activos estáticos, Network-First solo en navegaciones) y `Cache-Control: public, max-age=300` para `/css/`, `/js/`, `/assets/` en `backend/server.py`.
2. **P0 — Dock móvil Liquid Glass tapando el botón Cobrar (`#btn-pos-submit`):** Corregido en `css/app.css` reordenando la jerarquía `z-index` (`dock: 55 < tray: 62 < ticket móvil full-height: 70 < drawers: 75 < modales: 80 < toasts: 950`).
3. **P1 — Regla `position: relative` genérica en `css/liquid-glass.css` rompiendo toasts fijos y causando `+12px` de desborde móvil:** Corregido removiendo `position: relative` de los elementos `fixed`/`sticky`/`absolute` en `css/liquid-glass.css` y reforzando `.toast-notification { position: fixed; z-index: 950; }` en `css/app.css`.
4. **P1 — Refresco asíncrono sobrescribiendo filtros del Kardex o formularios de Ajustes:** Corregido en `js/ui/lots.js` (sincronización inmediata en `change`) y `js/app.js` (`preserveFormFocus` + omitir refresco pesado al entrar a Ajustes).
5. **P2 — Carga innecesaria de `js/data/db.js` (237 KB) en la Landing:** Eliminada desacoplando `js/core/liquidGlass.js` de `localStore.js`.
