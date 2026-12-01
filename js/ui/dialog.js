import { icon } from './icons.js'

/**
 * Gestor de Diálogos Modales Sobrios, Accesibles (WCAG 2.2 AA) y con marco Liquid Glass.
 */

let currentModal = null
let currentOnClose = null
let previouslyFocusedEl = null
let escapeHandler = null

export function closeDialog() {
  if (escapeHandler) {
    window.removeEventListener('keydown', escapeHandler)
    escapeHandler = null
  }
  if (currentOnClose) {
    try {
      currentOnClose()
    } catch {
      // ignore cleanup errors
    }
    currentOnClose = null
  }
  if (currentModal) {
    currentModal.remove()
    currentModal = null
  }
  if (previouslyFocusedEl && typeof previouslyFocusedEl.focus === 'function') {
    try {
      if (document.contains(previouslyFocusedEl)) {
        previouslyFocusedEl.focus()
      }
    } catch {
      // ignore focus restore errors
    }
  }
  previouslyFocusedEl = null
}

export function openDialog({
  title,
  subtitle = '',
  bodyHTML = '',
  maxWidth = '540px',
  onMount,
  onClose,
}) {
  closeDialog()
  previouslyFocusedEl = document.activeElement instanceof HTMLElement ? document.activeElement : null
  currentOnClose = typeof onClose === 'function' ? onClose : null

  const titleId = `dialog-title-${Date.now()}`
  const backdrop = document.createElement('div')
  backdrop.className = 'dialog-backdrop'
  backdrop.setAttribute('role', 'dialog')
  backdrop.setAttribute('aria-modal', 'true')
  backdrop.setAttribute('aria-labelledby', titleId)

  const safeMaxWidth = /^[0-9]+(px|rem|%|vw)$/.test(String(maxWidth).trim())
    ? String(maxWidth).trim()
    : '540px'

  backdrop.innerHTML = `
    <div class="dialog-panel liquid-glass-modal" style="max-width: ${safeMaxWidth}">
      <header class="dialog-header">
        <div>
          <h3 class="dialog-title" id="${titleId}"></h3>
          ${subtitle ? `<p class="dialog-subtitle"></p>` : ''}
        </div>
        <button type="button" class="btn-icon" data-dialog-close aria-label="Cerrar ventana">
          ${icon('close', 16)}
        </button>
      </header>
      <div class="dialog-body">
        ${bodyHTML}
      </div>
    </div>
  `
  const titleEl = backdrop.querySelector('.dialog-title')
  if (titleEl) titleEl.textContent = String(title ?? '')
  const subEl = backdrop.querySelector('.dialog-subtitle')
  if (subEl && subtitle) subEl.textContent = String(subtitle ?? '')

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop || e.target.closest('[data-dialog-close]')) {
      closeDialog()
    }
  })

  backdrop.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      const focusables = Array.from(
        backdrop.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => el.offsetParent !== null)
      if (focusables.length === 0) return
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
  })

  escapeHandler = (e) => {
    if (e.key === 'Escape' && currentModal === backdrop) {
      e.preventDefault()
      closeDialog()
    }
  }
  window.addEventListener('keydown', escapeHandler)

  document.body.appendChild(backdrop)
  currentModal = backdrop

  if (typeof onMount === 'function') {
    onMount(backdrop, closeDialog)
  }

  // Garantizar foco inicial dentro del diálogo (WCAG 2.2 AA)
  setTimeout(() => {
    if (currentModal !== backdrop) return
    const target =
      backdrop.querySelector('[autofocus]') ||
      backdrop.querySelector(
        '.dialog-body input:not([disabled]):not([type="hidden"]), .dialog-body select:not([disabled]), .dialog-body textarea:not([disabled]), .dialog-body button:not([disabled]), [data-dialog-close]'
      )
    if (target && typeof target.focus === 'function') {
      target.focus()
    }
  }, 15)

  return backdrop
}
