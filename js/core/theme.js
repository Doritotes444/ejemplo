/**
 * Sistema de Temas Nativo (Claro / Oscuro) con sincronización de meta[name="theme-color"].
 */

const THEME_STORAGE_KEY = 'kairo_theme_preference'

let currentTheme = 'dark'

function detectSystemTheme() {
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return 'dark'
}

export function initTheme() {
  let saved = null
  try {
    saved = localStorage.getItem(THEME_STORAGE_KEY)
  } catch {
    saved = null
  }

  if (saved === 'dark' || saved === 'light') {
    currentTheme = saved
  } else {
    currentTheme = detectSystemTheme()
  }

  applyTheme(currentTheme)

  if (typeof window !== 'undefined' && window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', (e) => {
      try {
        if (!localStorage.getItem(THEME_STORAGE_KEY)) {
          currentTheme = e.matches ? 'dark' : 'light'
          applyTheme(currentTheme)
        }
      } catch {
        // ignore
      }
    })
  }

  return currentTheme
}

function applyTheme(theme) {
  if (typeof document === 'undefined') return
  const normalized = theme === 'light' ? 'light' : 'dark'
  document.documentElement.setAttribute('data-theme', normalized)
  const metaTheme = document.querySelector('meta[name="theme-color"]')
  if (metaTheme) {
    metaTheme.setAttribute('content', normalized === 'light' ? '#F5F7FA' : '#0B0F17')
  }
}

export function getTheme() {
  return currentTheme
}

export function setTheme(theme) {
  currentTheme = theme === 'light' ? 'light' : 'dark'
  try {
    localStorage.setItem(THEME_STORAGE_KEY, currentTheme)
  } catch {
    // ignore
  }
  applyTheme(currentTheme)
  return currentTheme
}

export function toggleTheme() {
  return setTheme(currentTheme === 'dark' ? 'light' : 'dark')
}
