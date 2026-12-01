/**
 * js/core/liquidGlass.js — Motor Óptico Auténtico Liquid Glass (SVG SDF Displacement Refraction)
 *
 * Implementa refracción real basada en campo de distancia con signo (SDF) de caja redondeada:
 * - Capa 2: Mapa normal (R=nx, G=ny) generado proceduralmente en <canvas> con perfil de bisel convexo
 *   (ley de Snell aproximada h(t) = sqrt(1 - (1-t)^2)) e inyectado en filtros SVG <feImage> + <feDisplacementMap>
 *   en espacio sRGB (evitando sesgo de punto medio 128).
 * - Centro plano sin distorsión (R=128, G=128) para máxima nitidez de texto y controles.
 * - Borde biselado con refracción progresiva y dispersión cromática sutil en nivel Ultra.
 * - 5 niveles de calidad: ultra, high, balanced, low, reduced-motion.
 * - Respeta prefers-reduced-motion, prefers-reduced-transparency, ajuste manual y Page Visibility.
 */

const SVG_CONTAINER_ID = 'kairo-liquid-glass-svg-defs'
const UI_SETTINGS_KEY = 'kairo_ui_settings'

function readGlassUISettings() {
  try {
    const raw = localStorage.getItem(UI_SETTINGS_KEY)
    return raw ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
}

let initialized = false
let activeTier = 'balanced'
let svgFiltersReady = false
let pointerBound = false
let rafScheduled = false
let latestPointerX = 0.5
let latestPointerY = 0.15
let isPageHidden = false

/**
 * Sintetiza un mapa de desplazamiento óptico (normal map SDF de lente convexa en los bordes)
 * codificado en PNG Data URI para SVG <feImage>.
 * Centro = (128, 128) => desplazamiento 0 (lectura 100% nítida).
 * Perímetro biselado => vector normal saliente modulado por curva convexa física.
 */
export function buildSDFRefractionMapDataURL({
  size = 192,
  cornerRadiusRatio = 0.18,
  bezelWidthRatio = 0.16,
  edgeStrength = 1.0,
} = {}) {
  if (typeof document === 'undefined') return ''
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''

  const imgData = ctx.createImageData(size, size)
  const data = imgData.data

  const half = size * 0.5
  const r = size * cornerRadiusRatio
  const bx = half - r
  const by = half - r
  const bezelPx = Math.max(4, size * bezelWidthRatio)

  // Función SDF de rectángulo redondeado centrado en (0, 0)
  function sdRoundedBox(px, py) {
    const qx = Math.abs(px) - bx
    const qy = Math.abs(py) - by
    const ox = Math.max(qx, 0)
    const oy = Math.max(qy, 0)
    return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r
  }

  for (let y = 0; y < size; y++) {
    const py = y + 0.5 - half
    for (let x = 0; x < size; x++) {
      const px = x + 0.5 - half
      const d = sdRoundedBox(px, py)
      const idx = (y * size + x) * 4

      let nx = 0
      let ny = 0

      // Dentro de la zona de bisel óptico (-bezelPx <= d <= 0)
      if (d <= 0 && d > -bezelPx) {
        // t = 0 en límite interior plano, t = 1 en el filo exterior del vidrio
        const t = 1 - Math.abs(d) / bezelPx
        // Gradiente numérico del SDF => normal geométrica perpendicular al borde
        const eps = 1.0
        const gx = sdRoundedBox(px + eps, py) - sdRoundedBox(px - eps, py)
        const gy = sdRoundedBox(px, py + eps) - sdRoundedBox(px, py - eps)
        const len = Math.hypot(gx, gy) || 1
        const ux = gx / len
        const uy = gy / len

        // Curvatura convexa tipo lente de vidrio líquido (pendiente creciente hacia el borde)
        const refractionCurve = Math.sin(t * Math.PI * 0.5) * (0.45 + 0.55 * t) * edgeStrength
        nx = ux * refractionCurve
        ny = uy * refractionCurve
      }

      // Canal R = desplazamiento X (128 = neutro), Canal G = desplazamiento Y (128 = neutro)
      const rByte = Math.max(0, Math.min(255, Math.round(128 + nx * 124)))
      const gByte = Math.max(0, Math.min(255, Math.round(128 + ny * 124)))

      data[idx] = rByte
      data[idx + 1] = gByte
      data[idx + 2] = 128
      data[idx + 3] = 255
    }
  }

  ctx.putImageData(imgData, 0, 0)
  return canvas.toDataURL('image/png')
}

/**
 * Inyecta los filtros SVG ópticos en el DOM con interpolación sRGB exacta.
 */
function ensureOpticalSVGDefs() {
  if (typeof document === 'undefined' || !document.body) return false
  if (document.getElementById(SVG_CONTAINER_ID)) {
    svgFiltersReady = true
    return true
  }

  const mapUltra = buildSDFRefractionMapDataURL({
    size: 192,
    cornerRadiusRatio: 0.17,
    bezelWidthRatio: 0.17,
    edgeStrength: 1.0,
  })
  const mapDock = buildSDFRefractionMapDataURL({
    size: 192,
    cornerRadiusRatio: 0.36,
    bezelWidthRatio: 0.22,
    edgeStrength: 1.0,
  })

  if (!mapUltra || !mapDock) return false

  const svgNS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(svgNS, 'svg')
  svg.setAttribute('id', SVG_CONTAINER_ID)
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('width', '0')
  svg.setAttribute('height', '0')
  svg.style.cssText =
    'position:fixed;left:-9999px;top:-9999px;width:0;height:0;pointer-events:none;overflow:hidden;'

  svg.innerHTML = `
    <defs>
      <!-- Nivel ULTRA: Refracción SDF convexa + dispersión cromática sutil en el borde -->
      <filter id="kairo-lg-refract-ultra" x="0%" y="0%" width="100%" height="100%" filterUnits="objectBoundingBox" color-interpolation-filters="sRGB">
        <feImage href="${mapUltra}" x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="sdfMap" />
        <feDisplacementMap in="SourceGraphic" in2="sdfMap" scale="26" xChannelSelector="R" yChannelSelector="G" result="dispBase" />
        <feDisplacementMap in="SourceGraphic" in2="sdfMap" scale="29" xChannelSelector="R" yChannelSelector="G" result="dispR" />
        <feDisplacementMap in="SourceGraphic" in2="sdfMap" scale="23" xChannelSelector="R" yChannelSelector="G" result="dispB" />
        <feColorMatrix in="dispR" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="redOnly" />
        <feColorMatrix in="dispBase" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="greenOnly" />
        <feColorMatrix in="dispB" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="blueOnly" />
        <feBlend in="redOnly" in2="greenOnly" mode="screen" result="rgBlend" />
        <feBlend in="rgBlend" in2="blueOnly" mode="screen" result="chromaticRefract" />
      </filter>

      <!-- Nivel HIGH: Refracción SDF limpia para barras y modales -->
      <filter id="kairo-lg-refract-high" x="0%" y="0%" width="100%" height="100%" filterUnits="objectBoundingBox" color-interpolation-filters="sRGB">
        <feImage href="${mapUltra}" x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="sdfMap" />
        <feDisplacementMap in="SourceGraphic" in2="sdfMap" scale="18" xChannelSelector="R" yChannelSelector="G" />
      </filter>

      <!-- Nivel BALANCED: Refracción ligera optimizada para móviles -->
      <filter id="kairo-lg-refract-balanced" x="0%" y="0%" width="100%" height="100%" filterUnits="objectBoundingBox" color-interpolation-filters="sRGB">
        <feImage href="${mapUltra}" x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="sdfMap" />
        <feDisplacementMap in="SourceGraphic" in2="sdfMap" scale="11" xChannelSelector="R" yChannelSelector="G" />
      </filter>

      <!-- Lente tipo cápsula para Dock flotante y Showcase óptico -->
      <filter id="kairo-lg-refract-pill" x="0%" y="0%" width="100%" height="100%" filterUnits="objectBoundingBox" color-interpolation-filters="sRGB">
        <feImage href="${mapDock}" x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="sdfDock" />
        <feDisplacementMap in="SourceGraphic" in2="sdfDock" scale="24" xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </defs>
  `

  document.body.appendChild(svg)
  svgFiltersReady = true
  return true
}

/**
 * Evalúa las capacidades del dispositivo y preferencias de accesibilidad para elegir el tier óptimo.
 */
export function resolveOptimalGlassTier() {
  if (typeof window === 'undefined') return 'low'

  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches || false
  const reducedTransparencyOS =
    window.matchMedia?.('(prefers-reduced-transparency: reduce)')?.matches || false

  const ui = readGlassUISettings()

  const reducedTransparency = Boolean(ui.reducedTransparency || reducedTransparencyOS)
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute(
      'data-reduced-transparency',
      reducedTransparency ? 'true' : 'false'
    )
  }

  if (reducedMotion || reducedTransparency) {
    return 'reduced-motion'
  }

  const manualPref = String(ui.glassQuality || 'auto').toLowerCase()
  if (['ultra', 'high', 'balanced', 'low', 'reduced-motion'].includes(manualPref)) {
    return manualPref
  }

  const supportsBackdrop =
    typeof CSS !== 'undefined' &&
    (CSS.supports('backdrop-filter', 'blur(2px)') ||
      CSS.supports('-webkit-backdrop-filter', 'blur(2px)'))

  if (!supportsBackdrop) return 'low'

  const cores = Number(navigator.hardwareConcurrency || 4)
  const mem = Number(navigator.deviceMemory || 4)
  const isTouchSmall = window.matchMedia?.('(max-width: 768px)')?.matches || false

  if (cores >= 8 && mem >= 8 && !isTouchSmall) return 'ultra'
  if (cores >= 4 && mem >= 4) return isTouchSmall ? 'balanced' : 'high'
  if (cores >= 2) return 'balanced'
  return 'low'
}

export function applyGlassTier(forcedTier = null) {
  if (typeof document === 'undefined') return 'low'
  const tier = forcedTier || resolveOptimalGlassTier()
  activeTier = tier

  if (tier === 'ultra' || tier === 'high' || tier === 'balanced') {
    ensureOpticalSVGDefs()
  }

  document.documentElement.setAttribute('data-glass-tier', tier)
  document.documentElement.setAttribute(
    'data-glass-refraction',
    svgFiltersReady && (tier === 'ultra' || tier === 'high' || tier === 'balanced') ? 'svg-sdf' : 'off'
  )

  updateInspectionHandle()
  return tier
}

function scheduleSpecularUpdate() {
  if (rafScheduled || isPageHidden) return
  if (activeTier !== 'ultra' && activeTier !== 'high') return
  rafScheduled = true
  requestAnimationFrame(() => {
    rafScheduled = false
    if (isPageHidden) return
    const root = document.documentElement
    root.style.setProperty('--lg-light-x', `${(latestPointerX * 100).toFixed(1)}%`)
    root.style.setProperty('--lg-light-y', `${(latestPointerY * 100).toFixed(1)}%`)
  })
}

function bindEnvironmentalListeners() {
  if (pointerBound || typeof window === 'undefined') return
  pointerBound = true

  window.addEventListener(
    'pointermove',
    (e) => {
      if (isPageHidden || (activeTier !== 'ultra' && activeTier !== 'high')) return
      if (e.pointerType === 'touch') return
      latestPointerX = Math.max(0, Math.min(1, e.clientX / (window.innerWidth || 1)))
      latestPointerY = Math.max(0, Math.min(1, e.clientY / (window.innerHeight || 1)))
      scheduleSpecularUpdate()
    },
    { passive: true }
  )

  document.addEventListener('visibilitychange', () => {
    isPageHidden = document.hidden
    document.documentElement.setAttribute('data-page-hidden', isPageHidden ? 'true' : 'false')
  })

  window.addEventListener('kairo:glass-settings-changed', () => {
    applyGlassTier()
  })

  const mqMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  mqMotion?.addEventListener?.('change', () => applyGlassTier())

  const mqTransp = window.matchMedia?.('(prefers-reduced-transparency: reduce)')
  mqTransp?.addEventListener?.('change', () => applyGlassTier())
}

function updateInspectionHandle() {
  if (typeof window === 'undefined') return
  window.__KAIRO_LIQUID_GLASS__ = {
    activeTier,
    svgFiltersReady,
    refractionEnabled:
      svgFiltersReady &&
      (activeTier === 'ultra' || activeTier === 'high' || activeTier === 'balanced'),
    reducedMotion:
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ||
      activeTier === 'reduced-motion',
    reducedTransparency:
      document.documentElement.getAttribute('data-reduced-transparency') === 'true',
    setTier: (t) => applyGlassTier(t),
  }
}

export function initLiquidGlass() {
  if (typeof document === 'undefined') return
  if (!initialized) {
    initialized = true
    bindEnvironmentalListeners()
  }
  ensureOpticalSVGDefs()
  applyGlassTier()
}
