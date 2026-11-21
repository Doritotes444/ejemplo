/**
 * js/ui/mascot.js — Mascota Oficial «Kairo» y Recordatorios Contextuales Discretos.
 * - Mascota vectorial original en puro SVG (sin emojis, sin artefactos ajenos).
 * - Coherente con la identidad visual técnica de Kairo y adaptativa a los temas claro y oscuro.
 * - Usada en el tutorial guiado como anfitrión y en el POS como recordatorio contextual.
 * - Descartable con «X» en un solo toque, recordando la decisión en la sesión actual.
 */

import { icon } from './icons.js'
import { getState, setState } from '../state.js'
import { isOwner } from '../core/permissions.js'
import { navigateTo } from '../core/router.js'

/**
 * Devuelve el SVG vectorial minimalista de la mascota «Kairo».
 * @param {'default'|'welcome'|'alert'|'compact'} variant
 * @param {number} size
 * @returns {string} SVG HTML string
 */
export function getKairoMascotSVG(variant = 'default', size = 48) {
  // Colores calculados mediante variables semánticas CSS del tema
  const s = Number(size) || 48

  if (variant === 'compact') {
    return `
      <svg class="kairo-mascot kairo-mascot-compact svg-icon" width="${s}" height="${s}" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <!-- Cabeza y gorra estilizada -->
        <rect x="6" y="8" width="24" height="20" rx="6" fill="var(--bg-surface)" stroke="var(--border-strong)" stroke-width="1.8"/>
        <!-- Visera técnica en acento -->
        <path d="M4 14C4 11.7909 5.79086 10 8 10H28C30.2091 10 32 11.7909 32 14V15H4V14Z" fill="var(--accent)"/>
        <!-- Ojos vectoriales inteligentes (cero emojis) -->
        <circle cx="13" cy="19" r="2.2" fill="var(--text-primary)"/>
        <circle cx="23" cy="19" r="2.2" fill="var(--text-primary)"/>
        <path d="M16 23.5C17.2 24.2 18.8 24.2 20 23.5" stroke="var(--text-primary)" stroke-width="1.5" stroke-linecap="round"/>
        <!-- Indicador de alerta o estado activo -->
        <circle cx="28" cy="8" r="3" fill="var(--warning)" stroke="var(--bg-canvas)" stroke-width="1.5"/>
      </svg>
    `
  }

  // Variante estándar / welcome / alert
  const isAlert = variant === 'alert'
  const isWelcome = variant === 'welcome'

  return `
    <svg class="kairo-mascot kairo-mascot-${variant} svg-icon" width="${s}" height="${s}" viewBox="0 0 72 72" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <!-- Sombra de base sutil -->
      <ellipse cx="36" cy="67" rx="20" ry="3" fill="var(--border-subtle)"/>

      <!-- Cuerpo / Delantal de mostrador técnico -->
      <rect x="22" y="38" width="28" height="26" rx="6" fill="var(--bg-subtle)" stroke="var(--border-strong)" stroke-width="2"/>
      <path d="M26 44H46M36 44V56M28 52H44" stroke="var(--border-default)" stroke-width="1.6" stroke-linecap="round"/>
      <!-- Bolsillo con distintivo / escáner -->
      <rect x="26" y="47" width="8" height="9" rx="2" fill="var(--bg-surface)" stroke="var(--border-strong)" stroke-width="1.4"/>
      <rect x="28" y="49" width="4" height="2" fill="var(--accent)"/>

      <!-- Brazos amigables -->
      ${
        isWelcome
          ? `
        <!-- Brazo izquierdo saludando -->
        <path d="M22 43L13 32C12 30.8 10 31.5 10 33V37C10 39 12 41 14 43L22 49" fill="var(--bg-surface)" stroke="var(--border-strong)" stroke-width="2" stroke-linejoin="round"/>
        <!-- Brazo derecho relajado -->
        <path d="M50 43L58 48C60 49.2 60 52 58 54L50 58" stroke="var(--border-strong)" stroke-width="2" stroke-linecap="round"/>
      `
          : isAlert
            ? `
        <!-- Brazo izquierdo sujetando portapapeles de auditoría -->
        <path d="M22 44L14 48L18 58L24 53" fill="var(--bg-surface)" stroke="var(--border-strong)" stroke-width="2"/>
        <rect x="12" y="46" width="10" height="14" rx="2" fill="var(--bg-surface)" stroke="var(--warning)" stroke-width="1.8"/>
        <line x1="15" y1="50" x2="19" y2="50" stroke="var(--text-secondary)" stroke-width="1.2"/>
        <line x1="15" y1="53" x2="19" y2="53" stroke="var(--text-secondary)" stroke-width="1.2"/>
        <!-- Brazo derecho señalando -->
        <path d="M50 44L60 40L62 43L50 50" fill="var(--bg-surface)" stroke="var(--border-strong)" stroke-width="2"/>
      `
            : `
        <!-- Brazos estándar de mostrador -->
        <path d="M22 44L15 50L18 56L22 52" fill="var(--bg-surface)" stroke="var(--border-strong)" stroke-width="2"/>
        <path d="M50 44L57 50L54 56L50 52" fill="var(--bg-surface)" stroke="var(--border-strong)" stroke-width="2"/>
      `
      }

      <!-- Cabeza con contorno redondeado y pantalla facial -->
      <rect x="16" y="14" width="40" height="28" rx="10" fill="var(--bg-surface)" stroke="var(--border-strong)" stroke-width="2.2"/>

      <!-- Visera / Gorra de tendero con ángulo Kairo -->
      <path d="M12 21C12 16.5817 15.5817 13 20 13H52C56.4183 13 60 16.5817 60 21V23H12V21Z" fill="var(--accent)"/>
      <rect x="32" y="9" width="8" height="4" rx="1.5" fill="var(--accent-hover)"/>

      <!-- Ojos expresivos vectoriales (sin emojis, precisión geométrica) -->
      ${
        isWelcome
          ? `
        <!-- Ojos alegres tipo arco geométrico -->
        <path d="M25 28C25 25.5 28.5 25.5 28.5 28" stroke="var(--text-primary)" stroke-width="2.6" stroke-linecap="round"/>
        <path d="M43.5 28C43.5 25.5 47 25.5 47 28" stroke="var(--text-primary)" stroke-width="2.6" stroke-linecap="round"/>
        <!-- Sonrisa cálida -->
        <path d="M31 33C33.5 35 38.5 35 41 33" stroke="var(--text-primary)" stroke-width="2" stroke-linecap="round"/>
      `
          : isAlert
            ? `
        <!-- Ojos atentos de auditoría -->
        <circle cx="27" cy="27" r="3.2" fill="var(--text-primary)"/>
        <circle cx="45" cy="27" r="3.2" fill="var(--text-primary)"/>
        <circle cx="28.2" cy="26" r="1.1" fill="var(--bg-surface)"/>
        <circle cx="46.2" cy="26" r="1.1" fill="var(--bg-surface)"/>
        <!-- Boca atenta -->
        <path d="M33 34H39" stroke="var(--text-primary)" stroke-width="2" stroke-linecap="round"/>
        <!-- Pinza de alerta sobre la cabeza -->
        <circle cx="56" cy="11" r="5.5" fill="var(--warning)" stroke="var(--bg-surface)" stroke-width="1.8"/>
        <path d="M56 8.5V11.5M56 13.5H56.01" stroke="#ffffff" stroke-width="1.5" stroke-linecap="round"/>
      `
            : `
        <!-- Mirada amigable de asistencia en mostrador -->
        <circle cx="27" cy="27" r="3" fill="var(--text-primary)"/>
        <circle cx="45" cy="27" r="3" fill="var(--text-primary)"/>
        <path d="M32 33.5C34 35 38 35 40 33.5" stroke="var(--text-primary)" stroke-width="2" stroke-linecap="round"/>
      `
      }
    </svg>
  `
}

/**
 * Inspecciona el estado y determina si hay un recordatorio contextual relevante para el POS.
 * @param {object} st Estado global
 * @returns {{ title: string, message: string, route?: string, label?: string, type: 'warning'|'info' }|null}
 */
export function findContextualReminder(st) {
  if (!st || st.kairoReminderDismissed) return null

  const now = new Date()
  const todayStr = now.toISOString().split('T')[0]
  const owner = isOwner(st.user)

  // 1. Lotes con vencimiento próximo en <= 7 días o ya vencidos
  const lots = st.lots || []
  for (const lot of lots) {
    if (lot.status === 'agotado' || Number(lot.current_quantity || 0) <= 0) continue
    if (!lot.expiration_date) continue

    const expDate = new Date(lot.expiration_date + 'T00:00:00')
    const diffMs = expDate.getTime() - now.getTime()
    const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24))

    const prod = (st.products || []).find((p) => p.id === lot.product_id)
    const prodName = prod?.name ? `"${prod.name}"` : 'producto'

    if (diffDays < 0) {
      return {
        type: 'warning',
        title: 'Kairo te recuerda: Lote vencido',
        message: `El lote ${lot.lot_number || lot.code || ''} de ${prodName} venció hace ${Math.abs(diffDays)} día(s). Retíralo para evitar despacharlo.`,
        route: owner ? 'lots' : null,
        label: owner ? 'Ver lotes' : null,
      }
    }

    if (diffDays <= 7) {
      return {
        type: 'warning',
        title: 'Kairo te recuerda: Vencimiento próximo',
        message: `El lote ${lot.lot_number || lot.code || ''} de ${prodName} vence en ${diffDays === 0 ? 'hoy' : `${diffDays} día(s)`}. Prioriza su venta (FEFO).`,
        route: owner ? 'lots' : null,
        label: owner ? 'Ver lotes' : null,
      }
    }
  }

  // 2. Existencias críticas o agotadas en productos activos
  const products = st.products || []
  for (const p of products) {
    if (!p.is_active) continue
    const stock = Number(p.available_stock || 0)
    const minStock = Number(p.min_stock || 5)

    if (stock <= 0) {
      return {
        type: 'warning',
        title: 'Kairo te recuerda: Stock agotado',
        message: `El producto "${p.name}" no tiene existencias disponibles en caja.`,
        route: owner ? 'lots' : null,
        label: owner ? 'Registrar lote' : null,
      }
    }

    if (stock <= minStock && minStock > 0) {
      return {
        type: 'info',
        title: 'Kairo te recuerda: Existencia baja',
        message: `Quedan ${stock} ${p.unit || 'und'} de "${p.name}" (mínimo sugerido: ${minStock}).`,
        route: owner ? 'inventory' : null,
        label: owner ? 'Ver Kardex' : null,
      }
    }
  }

  return null
}

/**
 * Renderiza el pill de recordatorio contextual discreto en el POS.
 * Diseñado específicamente para NO obstruir el botón de cobro, el ticket ni las alertas de error.
 * @param {object} st Estado global
 * @returns {string} HTML markup
 */
export function renderKairoContextualReminderHTML(st) {
  if (st.kairoReminderDismissed) return ''

  const reminder = findContextualReminder(st)
  if (!reminder) return ''

  return `
    <aside
      class="kairo-reminder-bar reminder-${reminder.type}"
      id="kairo-contextual-reminder"
      role="complementary"
      aria-label="Aviso contextual de la mascota Kairo"
    >
      <div class="kairo-reminder-lead">
        ${getKairoMascotSVG(reminder.type === 'warning' ? 'alert' : 'default', 32)}
        <div class="kairo-reminder-content">
          <strong class="kairo-reminder-title">${escapeHTML(reminder.title)}</strong>
          <span class="kairo-reminder-text">${escapeHTML(reminder.message)}</span>
        </div>
      </div>
      <div class="kairo-reminder-actions">
        ${
          reminder.route && reminder.label
            ? `
          <button
            type="button"
            class="btn btn-outline btn-xs kairo-reminder-link"
            data-kairo-route="${reminder.route}"
          >
            ${reminder.label} →
          </button>
        `
            : ''
        }
        <button
          type="button"
          class="btn-icon btn-icon-subtle kairo-dismiss-btn"
          id="btn-dismiss-kairo-reminder"
          aria-label="Descartar recordatorio de Kairo en esta sesión"
          title="Descartar en esta sesión"
        >
          ${icon('close', 13)}
        </button>
      </div>
    </aside>
  `
}

/**
 * Vincula los eventos del recordatorio de Kairo.
 * @param {HTMLElement} root
 */
export function bindKairoReminderEvents(root) {
  const dismissBtn = root.querySelector('#btn-dismiss-kairo-reminder')
  if (dismissBtn) {
    const handleDismiss = (e) => {
      e?.preventDefault()
      e?.stopPropagation()
      setState({ kairoReminderDismissed: true })
    }
    dismissBtn.addEventListener('pointerdown', handleDismiss)
    dismissBtn.addEventListener('click', handleDismiss)
  }

  root.querySelectorAll('[data-kairo-route]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-kairo-route')
      if (target) {
        navigateTo(target)
      }
    })
  })
}

function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
