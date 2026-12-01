/**
 * js/landing.js — Controlador Ligero de la Landing Pública de Kairo POS
 * - Inicializa tema claro/oscuro y motor óptico Liquid Glass (SVG SDF).
 * - Controla el comparador óptico interactivo (Liquid Glass SVG SDF vs Blur Plano CSS vs Sin Transparencia).
 * - Sin redirecciones forzadas ni credenciales incrustadas.
 */

import { initTheme, getTheme, toggleTheme } from './core/theme.js'
import { initLiquidGlass, applyGlassTier } from './core/liquidGlass.js'

const SUN_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2.5M12 19.5V22M4.93 4.93l1.77 1.77M17.3 17.3l1.77 1.77M2 12h2.5M19.5 12H22M4.93 19.07l1.77-1.77M17.3 6.7l1.77-1.77"/></svg>`
const MOON_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 019.5 3.5a8.5 8.5 0 1011 11z"/></svg>`

function bootstrapLanding() {
  initTheme()
  initLiquidGlass()

  const themeBtn = document.getElementById('lp-theme-toggle')
  const syncThemeIcon = () => {
    if (!themeBtn) return
    themeBtn.innerHTML = getTheme() === 'dark' ? SUN_SVG : MOON_SVG
  }
  syncThemeIcon()
  themeBtn?.addEventListener('click', () => {
    toggleTheme()
    syncThemeIcon()
  })

  // Comparador óptico en vivo: Liquid Glass SVG SDF vs Blur Plano vs Sólido
  const lens = document.getElementById('lp-optical-lens')
  const modeLabel = document.getElementById('lp-lens-mode-label')
  const buttons = Array.from(document.querySelectorAll('[data-lens-mode]'))

  function setLensMode(mode) {
    if (!lens) return
    lens.classList.remove('mode-plain-blur', 'mode-solid')
    if (mode === 'plain-blur') {
      lens.classList.add('mode-plain-blur')
      if (modeLabel) modeLabel.textContent = 'Comparativa · Blur plano CSS (sin refracción)'
    } else if (mode === 'solid') {
      lens.classList.add('mode-solid')
      if (modeLabel) modeLabel.textContent = 'Accesibilidad · Superficie sólida (sin transparencia)'
    } else {
      applyGlassTier('ultra')
      if (modeLabel) modeLabel.textContent = 'Liquid Glass · Refracción SVG SDF'
    }

    buttons.forEach((btn) => {
      const isAct = btn.getAttribute('data-lens-mode') === mode
      btn.className = `btn btn-xs ${isAct ? 'btn-primary' : 'btn-outline'}`
    })
  }

  buttons.forEach((btn) => {
    btn.addEventListener('click', () => {
      setLensMode(btn.getAttribute('data-lens-mode') || 'ultra')
    })
  })
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrapLanding)
} else {
  bootstrapLanding()
}
