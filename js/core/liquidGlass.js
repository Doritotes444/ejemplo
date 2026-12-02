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
let dockObserver
let lensObserver
let observedDock
let observedLens

// Aproximación óptica de un bisel convexo: centro plano y desplazamiento perimetral.
export function buildSDFRefractionMapDataURL({
  size = 192,
  width = size,
  height = size,
  radius = Math.min(width, height) * 0.18,
  bezel = Math.min(width, height) * 0.16,
  edgeStrength = 1.0,
} = {}) {
  if (typeof document === 'undefined') return ''
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''

  const imgData = ctx.createImageData(width, height)
  const data = imgData.data

  const halfWidth = width * 0.5
  const halfHeight = height * 0.5
  const r = Math.min(radius, halfWidth, halfHeight)
  const bx = halfWidth - r
  const by = halfHeight - r
  const bezelPx = Math.max(4, bezel)

  // Función SDF de rectángulo redondeado centrado en (0, 0)
  function sdRoundedBox(px, py) {
    const qx = Math.abs(px) - bx
    const qy = Math.abs(py) - by
    const ox = Math.max(qx, 0)
    const oy = Math.max(qy, 0)
    return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r
  }

  for (let y = 0; y < height; y++) {
    const py = y + 0.5 - halfHeight
    for (let x = 0; x < width; x++) {
      const px = x + 0.5 - halfWidth
      const d = sdRoundedBox(px, py)
      const idx = (y * width + x) * 4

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
        const refractionCurve = Math.sin(t * Math.PI) * (0.35 + 0.65 * t) * edgeStrength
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

  const map = buildSDFRefractionMapDataURL()
  if (!map) return false

  const svgNS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(svgNS, 'svg')
  svg.setAttribute('id', SVG_CONTAINER_ID)
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('width', '0')
  svg.setAttribute('height', '0')
  svg.style.cssText =
    'position:fixed;left:-9999px;top:-9999px;width:0;height:0;pointer-events:none;overflow:hidden;'

  const filters = [
    ['ultra', 24],
    ['high', 19],
    ['balanced', 14],
    ['pill', 22],
    ['lens', 24],
  ]
  svg.innerHTML = `<defs>${filters.map(([name, scale]) => `
    <filter id="kairo-lg-refract-${name}" x="0%" y="0%" width="100%" height="100%" color-interpolation-filters="sRGB">
      <feImage href="${map}" x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="bezel" />
      <feDisplacementMap in="SourceGraphic" in2="bezel" scale="${scale}" xChannelSelector="R" yChannelSelector="G" />
    </filter>
  `).join('')}</defs>`

  document.body.appendChild(svg)
  svgFiltersReady = true
  return true
}

function updateBezel(element, filterName) {
  if (!element) return
  const width = Math.round(element.clientWidth)
  const height = Math.round(element.clientHeight)
  const image = document.querySelector(`#kairo-lg-refract-${filterName} feImage`)
  if (!image || !width || !height) return

  const radius = parseFloat(getComputedStyle(element).borderTopLeftRadius)
  const bezel = Math.min(12, height * 0.22)
  const geometry = `${width}:${height}:${radius}`
  if (image.dataset.geometry === geometry) return

  image.setAttribute('href', buildSDFRefractionMapDataURL({ width, height, radius, bezel }))
  image.dataset.geometry = geometry
}

function observeOpticalSurfaces() {
  if (typeof ResizeObserver === 'undefined') return
  const dock = document.querySelector('.liquid-glass-dock')
  const lens = document.querySelector('.liquid-glass-showcase')
  if (dock !== observedDock) {
    dockObserver?.disconnect()
    observedDock = dock
    dockObserver = new ResizeObserver(() => updateBezel(observedDock, 'pill'))
    if (dock) dockObserver.observe(dock)
  }
  if (lens !== observedLens) {
    lensObserver?.disconnect()
    observedLens = lens
    lensObserver = new ResizeObserver(() => updateBezel(observedLens, 'lens'))
    if (lens) lensObserver.observe(lens)
  }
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

  window.addEventListener('kairo:dom-updated', observeOpticalSurfaces)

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
  observeOpticalSurfaces()
}
