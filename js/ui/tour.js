/**
 * js/ui/tour.js — Tutorial Interactivo Accesible Paso a Paso
 */

import { getTourStateSync, saveTourStateSync, syncTourProgress } from '../core/localStore.js'
import { navigateTo } from '../core/router.js'
import { getState, setState, addProductToCart, showToast } from '../state.js'
import { isOwner } from '../core/permissions.js'
import { openProductFormModal } from './lots.js'
import { escapeHTML } from '../utils/sanitize.js'
import { icon } from './icons.js'
import { getKairoMascotSVG } from './mascot.js'

export function renderInteractiveTourHTML(st) {
  if (!isOwner(st.user)) return ''

  const productsCount = (st.products || []).length
  const salesCount = (st.sales || []).length
  const tour = syncTourProgress(productsCount, salesCount)

  if (!tour.active || tour.completed) return ''

  const step = Math.min(Math.max(1, tour.step || 1), 3)
  const hasSellableStock = (st.products || []).some(
    (p) => p.is_active && Number(p.available_stock || 0) > 0
  )

  const stepsMeta = [
    {
      num: 1,
      badge: 'Paso 1 de 3',
      title: 'Crea tu primer producto con existencias',
      summary: 'Tu tienda inicia limpia con datos reales, sin catálogo ficticio impuesto.',
      explanation:
        'Registra tu primer artículo con precio de venta y cantidad inicial en lote para habilitarlo inmediatamente en el Punto de Venta.',
      actionText: 'Crear primer producto',
      actionId: 'btn-tour-step1',
      actionIcon: 'plus',
    },
    {
      num: 2,
      badge: 'Paso 2 de 3',
      title: hasSellableStock
        ? 'Registra una venta de prueba en caja'
        : 'Agrega existencias a tu producto',
      summary: hasSellableStock
        ? 'Comprueba la velocidad del POS y la salida automática por lote FEFO/FIFO.'
        : 'Creaste un producto sin stock inicial. Registra su primer lote para poder venderlo.',
      explanation: hasSellableStock
        ? 'Agrega el producto al ticket y cobra en efectivo o billetera digital. Kairo descontará automáticamente el lote más próximo a vencer.'
        : 'Ve al módulo Lotes (FEFO) para ingresar la cantidad física disponible y el costo unitario.',
      actionText: hasSellableStock ? 'Agregar producto al ticket' : 'Ir a Lotes (FEFO)',
      actionId: hasSellableStock ? 'btn-tour-step2' : 'btn-tour-go-lots',
      actionIcon: hasSellableStock ? 'pos' : 'lots',
    },
    {
      num: 3,
      badge: 'Paso 3 de 3',
      title: 'Verifica el Kardex y el saldo de inventario',
      summary: 'Audita en tiempo real cada entrada, venta, devolución y ajuste.',
      explanation:
        'Inspecciona el movimiento generado por la venta en el Kardex con folio, usuario responsable, lote afectado y saldo resultante.',
      actionText: st.route === 'inventory' ? 'Finalizar tutorial' : 'Ir a Inventario / Kardex',
      actionId: st.route === 'inventory' ? 'btn-tour-finish' : 'btn-tour-go-kardex',
      actionIcon: st.route === 'inventory' ? 'check' : 'inventory',
    },
  ]

  const currentMeta = stepsMeta[step - 1]

  return `
    <div class="tour-modal-backdrop" id="tour-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="tour-dialog-title">
      <div class="tour-dialog-panel liquid-glass-modal" id="tour-dialog-panel">
        <header class="tour-dialog-header">
          <div class="tour-header-lead">
            <span class="status-badge badge-accent tour-step-pill">
              ${icon('compass', 14)}
              <span>${currentMeta.badge}</span>
            </span>
            <div class="tour-stepper-dots" aria-hidden="true">
              <span class="stepper-dot ${step === 1 ? 'active' : step > 1 ? 'completed' : ''}"></span>
              <span class="stepper-dot ${step === 2 ? 'active' : step > 2 ? 'completed' : ''}"></span>
              <span class="stepper-dot ${step === 3 ? 'active' : ''}"></span>
            </div>
          </div>
          <button type="button" class="btn-icon btn-icon-subtle" id="btn-tour-dismiss" title="Ocultar tutorial (Esc)" aria-label="Cerrar tutorial">
            ${icon('close', 16)}
          </button>
        </header>

        <div class="tour-dialog-body">
          <div class="tour-mascot-row">
            <div class="tour-mascot-avatar">
              ${getKairoMascotSVG('welcome', 52)}
            </div>
            <div class="tour-mascot-intro">
              <span class="tour-mascot-label">Kairo · Guía de Operación</span>
              <h2 class="tour-dialog-title" id="tour-dialog-title">${escapeHTML(currentMeta.title)}</h2>
            </div>
          </div>
          <p class="tour-dialog-summary">${escapeHTML(currentMeta.summary)}</p>
          <div class="tour-dialog-box">
            <p class="tour-dialog-explanation">${escapeHTML(currentMeta.explanation)}</p>
          </div>
        </div>

        <footer class="tour-dialog-footer">
          <div class="tour-nav-buttons">
            <button
              type="button"
              class="btn btn-outline btn-sm"
              id="btn-tour-prev"
              ${step === 1 ? 'disabled' : ''}
              aria-label="Paso anterior del tutorial"
            >
              ← Atrás
            </button>
            <button
              type="button"
              class="btn btn-outline btn-sm"
              id="btn-tour-next"
              ${step === 3 ? 'disabled' : ''}
              aria-label="Siguiente paso del tutorial"
            >
              Siguiente →
            </button>
          </div>

          <div class="tour-action-primary">
            <button type="button" class="btn btn-primary btn-sm" id="${currentMeta.actionId}">
              ${icon(currentMeta.actionIcon, 15)}
              <span>${currentMeta.actionText}</span>
            </button>
          </div>
        </footer>
      </div>
    </div>
  `
}

export function bindInteractiveTourEvents(root, refreshAll) {
  const backdrop = root.querySelector('#tour-modal-backdrop')
  const panel = root.querySelector('#tour-dialog-panel')
  if (!backdrop) return

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) {
      saveTourStateSync({ active: false })
      setState({})
    }
  })
  panel?.addEventListener('click', (e) => e.stopPropagation())

  root.querySelector('#btn-tour-dismiss')?.addEventListener('click', (e) => {
    e.stopPropagation()
    saveTourStateSync({ active: false })
    setState({})
    showToast('ok', 'Tutorial ocultado. Puedes reactivarlo en Ajustes.', 4500)
  })

  root.querySelector('#btn-tour-prev')?.addEventListener('click', (e) => {
    e.stopPropagation()
    const cur = getTourStateSync()
    if (cur.step > 1) {
      saveTourStateSync({ step: cur.step - 1, manualStep: true })
      setState({})
    }
  })

  root.querySelector('#btn-tour-next')?.addEventListener('click', (e) => {
    e.stopPropagation()
    const cur = getTourStateSync()
    if (cur.step < 3) {
      saveTourStateSync({ step: cur.step + 1, manualStep: true })
      setState({})
    }
  })

  root.querySelector('#btn-tour-step1')?.addEventListener('click', (e) => {
    e.stopPropagation()
    saveTourStateSync({ active: false, manualStep: false })
    navigateTo('products')
    openProductFormModal(null, () => {
      saveTourStateSync({ active: true, step: 2, manualStep: false })
      if (typeof refreshAll === 'function') refreshAll()
    })
  })

  root.querySelector('#btn-tour-go-lots')?.addEventListener('click', (e) => {
    e.stopPropagation()
    saveTourStateSync({ active: false, step: 2 })
    navigateTo('lots')
  })

  root.querySelector('#btn-tour-step2')?.addEventListener('click', (e) => {
    e.stopPropagation()
    const st = getState()
    navigateTo('pos')
    const firstProd = (st.products || []).find((p) => p.is_active && Number(p.available_stock || 0) > 0)
    if (firstProd && st.cart.length === 0) {
      const res = addProductToCart(st.cart, firstProd, 1)
      if (res.ok) {
        saveTourStateSync({ active: false, step: 2, manualStep: false })
        setState({ cart: res.cart })
        showToast(
          'ok',
          `Producto "${firstProd.name}" agregado. Pulsa "Cobrar Ahora" para registrar la venta.`,
          5000
        )
      }
    } else {
      saveTourStateSync({ active: false, step: 2 })
      setState({})
      showToast('info', 'Toca un producto para agregarlo al ticket y pulsa "Cobrar Ahora".', 5000)
    }
  })

  root.querySelector('#btn-tour-go-kardex')?.addEventListener('click', (e) => {
    e.stopPropagation()
    saveTourStateSync({ active: true, step: 3, manualStep: true })
    navigateTo('inventory')
  })

  root.querySelector('#btn-tour-finish')?.addEventListener('click', (e) => {
    e.stopPropagation()
    saveTourStateSync({ active: false, step: 3, completed: true, manualStep: false })
    showToast('ok', 'Has completado el tutorial inicial de Kairo.', 5000)
    setState({})
  })
}
