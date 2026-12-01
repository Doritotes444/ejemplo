# Motor Óptico Liquid Glass Auténtico — Kairo

**Archivos clave:** [`js/core/liquidGlass.js`](file:///home/antigravity/Doritotes444/ejemplo/js/core/liquidGlass.js) · [`css/liquid-glass.css`](file:///home/antigravity/Doritotes444/ejemplo/css/liquid-glass.css)

---

## 1. Arquitectura Óptica (Por qué NO es Blur Plano)

Un efecto "glassmorphism" convencional usa solo `backdrop-filter: blur(10px)` + fondo semitransparente, lo que produce un difuminado uniforme sin refracción real en bordes.

El motor **Liquid Glass** de Kairo implementa refracción física aproximada mediante un pipeline procedural de **7 capas**:

1. **Capa 1 — Mapa Normal SDF Procedural (Canvas 2D `192×192`):**  
   [`generateConvexBezelMap()`](file:///home/antigravity/Doritotes444/ejemplo/js/core/liquidGlass.js) calcula para cada píxel el campo de distancia con signo (SDF) de una cápsula redondeada y evalúa la derivada de un perfil de bisel convexo (refracción Snell aproximada en los bordes, plano sin distorsión en el centro para proteger la legibilidad del texto). Codifica el vector de desplazamiento $(dx, dy)$ en los canales **R** y **G** (`128` = neutro, `0..255` = desplazamiento negativo/positivo) y lo exporta como Data URI PNG.
2. **Capa 2 — Filtro SVG `<feImage>` + `<feDisplacementMap>` en espacio `sRGB`:**  
   Inyecta un `<svg id="kairo-liquid-glass-defs">` oculto con 4 filtros (`#kairo-lg-refract-ultra`, `#kairo-lg-refract-high`, `#kairo-lg-refract-balanced`, `#kairo-lg-refract-pill`), todos con `color-interpolation-filters="sRGB"` para evitar desvíos gamma en Chromium. En tier `ultra`, añade dispersión cromática sutil por canal R/B en el borde del bisel.
3. **Capa 3 — Tinte Calibrado WCAG AA:**  
   Tintes independientes para tema claro (`--lg-tint-*`) y oscuro (`html[data-theme="dark"]`), con mayor opacidad en modales (`0.94` / `0.92`) y toasts (`0.94`) para garantizar contraste `>= 4.5:1` / `>= 6:1`.
4. **Capa 4 — Reflejo Especular Direccional:**  
   Pseudo-elemento `::before` con gradiente radial dinámico dirigido por `--lg-light-x` / `--lg-light-y` (sigue suavemente el puntero vía `requestAnimationFrame` solo en escritorio `ultra`/`high`, pausado automáticamente en `document.hidden`).
5. **Capa 5 — Borde Fresnel Perimetral:**  
   Bisel luminoso superior (`inset 0 1px 0 var(--lg-rim-highlight)`) y labio de profundidad inferior (`inset 0 -1px 0 var(--lg-rim-inner-bottom)`).
6. **Capa 6 — Sombra Ambiental Multicapa:**  
   Elevación física separada de la superficie subyacente.
7. **Capa 7 — Contenido Interactivo Aislado (`z-index: 2`):**  
   Botones, totales y etiquetas quedan siempre nítidos por encima de las capas ópticas, nunca refractados.

---

## 2. Política de Aplicación Selectiva

- **SÍ lleva Liquid Glass:** Barra superior (`.liquid-glass-bar`), dock móvil (`.liquid-glass-dock`), modales (`.liquid-glass-modal`), drawers (`.liquid-glass-drawer`), toasts (`.liquid-glass-toast`), bandeja flotante de granel (`.liquid-glass-surface`) y vitrina comparativa en la landing (`.liquid-glass-showcase`).
- **NUNCA lleva Liquid Glass:** Tablas de inventario/Kardex/ventas, tarjetas de producto POS, inputs de cobro, recibos térmicos ni contenido de lectura densa.

---

## 3. Los 5 Niveles de Calidad y Degradación Automática

| Tier (`data-glass-tier`) | Pipeline Activo | Activación Automática / Manual |
| :--- | :--- | :--- |
| **`ultra`** | SVG SDF `<feDisplacementMap>` + dispersión cromática + blur + specularity dinámica | Hardware escritorio >= 8 núcleos y >= 8 GB RAM o selección manual en Ajustes |
| **`high`** | SVG SDF `<feDisplacementMap>` limpio + blur + specularity | Escritorio estándar >= 4 núcleos |
| **`balanced`** | SVG SDF ligero (`#kairo-lg-refract-balanced`) + blur suave | Móviles / tablets / hardware medio (`<= 4` núcleos) |
| **`low`** | Superficie sólida/tinte limpio sin `backdrop-filter` SVG | Dispositivos limitados (`<= 2` GB RAM / `saveData`) o selección manual |
| **`reduced-motion`** | Sólido de máximo contraste sin filtros ni movimiento | `prefers-reduced-motion: reduce`, `prefers-reduced-transparency: reduce` o toggle **Reducir Transparencia** |

- **Pausa de energía:** Al pasar a segundo plano (`visibilitychange` / `document.hidden`), se detiene el seguimiento de luz `rAF` y se marca `data-glass-paused="true"`.
- **Degradación Cross-Browser:** En Chromium/Blink se aplica `backdrop-filter: url(#kairo-lg-refract-...)` con desplazamiento óptico real; en Safari/Firefox, donde `backdrop-filter: url(#svg)` aún no está habilitado por el motor, el navegador aplica limpiamente la caída progresiva `-webkit-backdrop-filter` / superficie tintada con borde Fresnel y reflejo especular sin errores JS.

---

## 4. Prueba Óptica Cuantitativa y Visual (`MVP-23`)

En la landing pública (`/#optica-glass`), el comparador interactivo permite alternar la misma cápsula flotante sobre filas reales y diagonales geométricas entre:
1. **Liquid Glass (SVG SDF)** — `#btn-lens-ultra` (`proof_01_lens_liquid_glass_sdf.png`)
2. **Blur Plano CSS** — `#btn-lens-blur` (`proof_02_lens_plain_blur.png`)
3. **Sin Transparencia (WCAG sólido)** — `#btn-lens-solid` (`proof_03_lens_solid_reduced_transparency.png`)

**Resultado medido en Chromium real (`tests/test_mvp_acceptance.py`):**
- Filtro `#kairo-lg-refract-ultra` verificado en DOM con `<feImage>` + `<feDisplacementMap>`.
- Diferencia real de píxeles entre **Liquid Glass (SVG SDF)** y **Blur Plano CSS** (misma escena exacta, umbral `> 8` RGB): **`17.536` píxeles modificados (`6.68%` del área del escenario)**, concentrados en la refracción visible de los bordes del bisel y el rim Fresnel.
- Inspección visual confirmada: las líneas diagonales y el borde inferior de la tarjeta se curvan físicamente al atravesar el labio convexo de la cápsula Liquid Glass, mientras en Blur Plano permanecen rectas.
