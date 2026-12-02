import {
  getState,
  setState,
  addProductToCart,
  updateCartItemQty,
  removeCartItem,
  calculateCartTotals,
  showToast,
} from '../state.js'
import { isOwner } from '../core/permissions.js'
import { registerSaleRequest, generateClientOpId, fetchSales } from '../services/sales.js'
import {
  getUISettingsSync,
  saveUISettingsSync,
  buildAestheticFallbackSVG,
} from '../core/localStore.js'
import { formatCOP, BILLETES_RAPIDOS, calculateChange, roundMoney } from '../utils/money.js'
import { isBulkUnit, getUnitStep, formatQty, roundQty } from '../utils/quantities.js'
import { escapeHTML, sanitizeImageSrc } from '../utils/sanitize.js'
import { icon } from './icons.js'
import { openSaleReceiptModal } from './receipt.js'
import { openDialog } from './dialog.js'
import {
  openBarcodeScannerModal,
  openTransferVerifierModal,
  handleScannedCode,
  getPaymentStateLabel,
  setHardwareCartMutatedHook,
} from './hardware.js'
import { openProductFormModal } from './lots.js'
import { filterAndRankProducts } from '../utils/search.js'
import {
  renderKairoContextualReminderHTML,
  bindKairoReminderEvents,
} from './mascot.js'
import { openCashShiftModal } from './shifts.js'

const PAYMENT_METHODS = [
  { code: 'efectivo', label: 'Efectivo' },
  { code: 'nequi', label: 'Nequi' },
  { code: 'bancolombia', label: 'Bancolombia' },
  { code: 'daviplata', label: 'Daviplata' },
  { code: 'transferencia', label: 'Transf.' },
  { code: 'mixto', label: 'Mixto' },
]

const DIGITAL_METHODS = new Set(['nequi', 'bancolombia', 'daviplata', 'transferencia'])

export function getFilteredPOSProducts(st) {
  const cat = st.posCategory || 'ALL'
  const activeProducts = (st.products || []).filter((p) => {
    if (!p.is_active) return false
    if (cat !== 'ALL' && String(p.category_id) !== String(cat)) return false
    return true
  })
  return filterAndRankProducts(activeProducts, st.posSearch || '')
}

let saleSubmissionPhase = 'idle'
let searchSequenceId = 0
let isSubmittingSale = false
let currentOperationId = null

export function resetCurrentOperationId() {
  currentOperationId = null
}

setHardwareCartMutatedHook(() => {
  currentOperationId = null
})

let inlineHtml5Scanner = null
let inlineScannerRunning = false
let inlineScannerMountNode = null
let lastInlineCode = ''
let lastInlineAt = 0

export async function stopInline50vhScanner() {
  if (inlineHtml5Scanner) {
    const inst = inlineHtml5Scanner
    inlineHtml5Scanner = null
    inlineScannerRunning = false
    inlineScannerMountNode = null
    try {
      await inst.stop()
    } catch {}
    try {
      await inst.clear()
    } catch {}
  } else {
    inlineScannerRunning = false
    inlineScannerMountNode = null
  }
}

// Lector físico HID USB / Bluetooth global (detecta ráfagas rápidas < 50ms terminadas en Enter)
let hidListenerInstalled = false
let hidBuffer = ''
let hidLastKeyTime = 0

function ensureHIDBarcodeWedge() {
  if (hidListenerInstalled || typeof document === 'undefined') return
  hidListenerInstalled = true

  document.addEventListener('keydown', (e) => {
    const st = getState()
    if (!st.user || st.route !== 'pos') return
    if (document.querySelector('.dialog-backdrop')) return

    const tag = document.activeElement?.tagName?.toLowerCase() || ''
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return
    if (e.ctrlKey || e.altKey || e.metaKey) return

    const now = Date.now()
    if (now - hidLastKeyTime > 80) {
      hidBuffer = ''
    }
    hidLastKeyTime = now

    if (e.key === 'Enter' && hidBuffer.length >= 5) {
      e.preventDefault()
      const scanned = hidBuffer
      hidBuffer = ''
      handleScannedCode(scanned)
      return
    }
    if (e.key.length === 1) {
      hidBuffer += e.key
      if (hidBuffer.length > 48) hidBuffer = hidBuffer.slice(-48)
    }
  })
}

export function renderPOSCatalogContentHTML(allFiltered, st, ui) {
  const isStoreBlank = (st.products || []).length === 0
  const owner = isOwner(st.user)

  if (isStoreBlank) {
    return owner
      ? `
        <div class="empty-state blank-store-cta">
          <div class="blank-store-icon">${icon('products', 28)}</div>
          <h3 class="empty-title">Tu tienda está lista y en blanco</h3>
          <p class="empty-subtitle">Registra tu primer producto real con lote inicial para comenzar a vender desde el POS en segundos.</p>
          <button type="button" class="btn btn-primary btn-lg" id="btn-empty-pos-create-first">
            ${icon('plus', 16)}
            <span>Crear Mi Primer Producto</span>
          </button>
        </div>
      `
      : `
        <div class="empty-state blank-store-cta">
          <div class="blank-store-icon">${icon('products', 28)}</div>
          <h3 class="empty-title">Sin productos disponibles en caja</h3>
          <p class="empty-subtitle">El catálogo todavía está vacío. Solicita al Dueño que registre los productos e ingrese existencias.</p>
        </div>
      `
  }

  const limit = st.posSearch ? 120 : st.posVisibleLimit || 60
  const visibleProducts = allFiltered.slice(0, limit)
  const remainingCount = Math.max(0, allFiltered.length - visibleProducts.length)

  if (visibleProducts.length === 0) {
    return `
      <div class="empty-state pos-empty-search-state">
        <div class="blank-store-icon">${icon('search', 28)}</div>
        <p class="empty-title">${st.posSearch ? `Sin resultados para "${escapeHTML(st.posSearch)}"` : 'No hay productos disponibles para este criterio'}</p>
        <p class="empty-subtitle">${st.posSearch ? 'Revisa el término escrito o prueba limpiando la búsqueda.' : 'Ajusta el término de búsqueda o cambia la categoría.'}</p>
        ${
          st.posSearch || st.posCategory !== 'ALL'
            ? `<button type="button" class="btn btn-outline btn-sm empty-action-btn" id="btn-pos-reset-filters">Limpiar filtros</button>`
            : ''
        }
      </div>
    `
  }

  return `
    <div class="pos-catalog-grid" id="pos-catalog-grid">
      ${visibleProducts
        .map((p, idx) => {
          const avail = Number(p.available_stock || 0)
          const isOut = avail <= 0
          const isLow = !isOut && p.is_low_stock
          const inCart = st.cart.find((c) => c.product_id === p.id)
          const isSelected = st.posSelectedProductId === p.id

          let stockBadge = `<span class="status-badge badge-success">${formatQty(avail, p.unit)}</span>`
          if (isOut) {
            stockBadge = `<span class="status-badge badge-danger">${icon('alert', 12)} Agotado</span>`
          } else if (isLow) {
            stockBadge = `<span class="status-badge badge-warning">${icon('alert', 12)} Bajo · ${formatQty(avail, p.unit)}</span>`
          }

          const fallbackImg = buildAestheticFallbackSVG(p.name, p.sku, p.color_tag || 'slate')
          const imgSrc = sanitizeImageSrc(p.image_url, fallbackImg)

          return `
            <button
              type="button"
              class="pos-product-tile ${isOut ? 'tile-disabled' : ''} ${inCart ? 'tile-selected' : ''} ${isSelected ? 'is-selected' : ''}"
              data-pos-tile="${escapeHTML(p.id)}"
              data-pos-tile-idx="${idx}"
              ${isOut ? 'disabled' : ''}
              aria-label="Agregar ${escapeHTML(p.name)}, ${formatCOP(p.sale_price)}, disponible ${formatQty(avail, p.unit)}"
            >
              <div class="tile-top-row">
                ${
                  ui.showThumbnails
                    ? `
                  <div class="tile-thumb-wrap">
                    <img
                      src="${escapeHTML(imgSrc)}"
                      alt="${escapeHTML(p.name)}"
                      class="tile-thumb-img"
                      data-prod-name="${escapeHTML(p.name)}"
                      data-sku="${escapeHTML(p.sku)}"
                      data-color="${escapeHTML(p.color_tag || 'slate')}"
                      loading="lazy"
                    />
                  </div>
                `
                    : ''
                }
                <div class="tile-head-meta">
                  <div class="tile-top">
                    <span class="tile-sku">${escapeHTML(p.sku)}</span>
                    ${stockBadge}
                  </div>
                  <div class="tile-name" title="${escapeHTML(p.name)}">${escapeHTML(p.name)}</div>
                  <div class="tile-barcode-sub">${escapeHTML(p.category_name || 'Sin categoría')}${p.barcode ? ` · ${escapeHTML(p.barcode)}` : ''}</div>
                </div>
              </div>
              <div class="tile-bottom">
                <div class="tile-price">
                  <strong>${formatCOP(p.sale_price)}</strong>
                  <small>/ ${escapeHTML(p.unit)}</small>
                </div>
                ${
                  inCart
                    ? `<span class="tile-cart-qty">${formatQty(inCart.quantity, p.unit)}</span>`
                    : p.next_lot_number
                      ? `<span class="tile-lot-hint">Lote ${escapeHTML(p.next_lot_number)}</span>`
                      : ''
                }
              </div>
            </button>
          `
        })
        .join('')}
    </div>
    ${
      remainingCount > 0
        ? `
      <div class="catalog-load-more">
        <button type="button" class="btn btn-outline btn-sm" id="btn-pos-load-more">
          Mostrar más productos (${remainingCount} restantes de ${allFiltered.length})
        </button>
      </div>
    `
        : ''
    }
  `
}

export function renderPOSViewHTML(st) {
  const ui = getUISettingsSync()
  const allFiltered = getFilteredPOSProducts(st)
  const rowsHTML = renderPOSCatalogContentHTML(allFiltered, st, ui)

  const categories = st.categories || []
  const { subtotal, discount, taxRate, taxAmount, total, itemsCount } = calculateCartTotals(
    st.cart,
    st.saleDiscount,
    st.saleTaxRate
  )

  const hasCashTyped = st.paymentMethod === 'efectivo' && st.amountReceived !== ''
  const receivedNum = hasCashTyped ? Number(st.amountReceived) : total
  const cashShortfall = hasCashTyped && Number.isFinite(receivedNum) && receivedNum < total ? roundMoney(total - receivedNum) : 0
  const changeAmount = hasCashTyped && cashShortfall === 0 ? calculateChange(receivedNum, total) : 0

  // Desglose pago mixto
  const mixedCashNum = st.mixedCashAmount !== '' ? Math.max(0, roundMoney(st.mixedCashAmount)) : 0
  const mixedTransferAuto = roundMoney(Math.max(0, total - mixedCashNum))

  const selectedProd = st.posSelectedProductId
    ? (st.products || []).find((p) => p.id === st.posSelectedProductId)
    : null
  const traySubtotal = selectedProd
    ? roundMoney((st.posSelectedQty || getUnitStep(selectedProd.unit)) * selectedProd.sale_price)
    : 0

  const cartHTML =
    st.cart.length === 0
      ? `
        <div class="cart-empty-state">
          <p>Sin artículos en el ticket actual</p>
          <small>Toca cualquier producto para agregarlo al instante, presiona / para buscar o escanea un código.</small>
        </div>
      `
      : st.cart
          .map((item) => {
            const bulk = isBulkUnit(item.unit)
            const lineSubtotal = roundMoney(Number(item.unit_price) * Number(item.quantity))
            return `
              <div class="cart-line">
                <div class="cart-line-main">
                  <div class="cart-line-info">
                    <div class="cart-line-name" title="${escapeHTML(item.name)}">${escapeHTML(item.name)}</div>
                    <div class="cart-line-meta">
                      <span>${escapeHTML(item.sku)}</span>
                      <span>·</span>
                      <span>${formatCOP(item.unit_price)} / ${escapeHTML(item.unit)}</span>
                      <span>·</span>
                      <span>Disp: ${formatQty(item.available_stock, item.unit)}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    class="btn-icon btn-icon-subtle"
                    data-cart-remove="${escapeHTML(item.product_id)}"
                    aria-label="Eliminar ${escapeHTML(item.name)} del ticket"
                  >
                    ${icon('trash', 14)}
                  </button>
                </div>

                <div class="cart-line-controls">
                  <div class="qty-control-group">
                    <button type="button" class="qty-btn" data-cart-dec="${escapeHTML(item.product_id)}" aria-label="Disminuir cantidad">
                      ${icon('minus', 12)}
                    </button>
                    <input
                      type="number"
                      inputmode="${bulk ? 'decimal' : 'numeric'}"
                      class="qty-input"
                      step="${bulk ? '0.001' : '1'}"
                      min="${bulk ? '0.001' : '1'}"
                      max="${item.available_stock}"
                      value="${item.quantity}"
                      data-cart-input="${escapeHTML(item.product_id)}"
                      aria-label="Cantidad de ${escapeHTML(item.name)}"
                    />
                    <button type="button" class="qty-btn" data-cart-inc="${escapeHTML(item.product_id)}" aria-label="Aumentar cantidad">
                      ${icon('plus', 12)}
                    </button>
                  </div>
                  <div class="cart-line-subtotal">${formatCOP(lineSubtotal)}</div>
                </div>
              </div>
            `
          })
          .join('')

  const tv = st.transferVerification
  const safeTvPhoto = tv ? sanitizeImageSrc(tv.photo_data_url, '') : ''
  const show50vhDock = Boolean(ui.inlineMobileScanner)
  const isDigitalSelected = DIGITAL_METHODS.has(st.paymentMethod)
  const accountHint =
    st.paymentMethod === 'nequi' && ui.nequiAccount
      ? `Nequi negocio: ${ui.nequiAccount}`
      : st.paymentMethod === 'daviplata' && ui.daviplataAccount
        ? `Daviplata negocio: ${ui.daviplataAccount}`
        : st.paymentMethod === 'bancolombia' && ui.bancolombiaAccount
          ? `Bancolombia negocio: ${ui.bancolombiaAccount}`
          : ''

  return `
    <div class="pos-layout">
      <!-- Panel Izquierdo: Escáner 50vh opcional + Buscador + Catálogo -->
      <section class="pos-catalog-panel" aria-label="Catálogo de productos disponibles">
        ${
          show50vhDock
            ? `
          <div id="pos-50vh-scanner-dock" class="pos-50vh-scanner-dock" aria-label="Lector de código de barras en pantalla">
            <div class="scanner-50vh-header">
              <div class="scanner-50vh-title">
                ${icon('barcode', 16)}
                <span>Lector de Barras Activo</span>
              </div>
              <button type="button" class="btn btn-ghost btn-xs" id="btn-close-50vh-scanner">
                Cerrar Cámara
              </button>
            </div>
            <div id="pos-50vh-reader-box" class="pos-50vh-reader-box"></div>
            <form id="form-50vh-quick-scan" class="scanner-50vh-footer">
              <input
                id="input-50vh-barcode"
                type="text"
                placeholder="Escanea o escribe código EAN / SKU..."
                autocomplete="off"
              />
              <button type="submit" class="btn btn-primary btn-sm">Registrar</button>
            </form>
          </div>
        `
            : ''
        }

        <header class="panel-toolbar">
          <div class="search-field-wrapper">
            ${icon('search', 16, 'search-icon')}
            <input
              id="pos-search-input"
              type="search"
              value="${escapeHTML(st.posSearch)}"
              placeholder="Producto, SKU o código"
              autocomplete="off"
              aria-label="Buscar producto en catálogo"
            />
            <button
              type="button"
              class="search-clear-btn"
              id="btn-pos-clear-search"
              aria-label="Limpiar búsqueda"
              style="display: ${st.posSearch ? 'inline-flex' : 'none'};"
            >
              ${icon('close', 14)}
            </button>
          </div>

          <div class="toolbar-actions">
            <button
              type="button"
              class="btn ${show50vhDock ? 'btn-primary' : 'btn-outline'} btn-sm"
              id="btn-toggle-50vh-scanner"
              title="Activar cámara lectora integrada en el POS"
            >
              ${icon('camera', 15)}
              <span>Cámara</span>
            </button>
            <button
              type="button"
              class="btn btn-outline btn-sm"
              id="btn-pos-barcode-camera"
              title="Abrir escáner de código de barras"
            >
              ${icon('barcode', 15)}
              <span>Escanear</span>
            </button>
            <button
              type="button"
              class="btn ${st.activeShift ? 'btn-outline' : 'btn-primary'} btn-sm"
              id="btn-pos-cash-shift"
              title="${st.activeShift ? `Turno Abierto · Efectivo esperado: ${formatCOP(st.activeShift.expected_cash)}` : 'Abrir turno de caja con base inicial'}"
            >
              ${icon('pos', 15)}
              <span>${st.activeShift ? `Caja ${formatCOP(st.activeShift.expected_cash)}` : 'Abrir Caja'}</span>
            </button>
            <button type="button" class="btn btn-outline btn-sm" id="btn-pos-my-sales" aria-label="Mis ventas">
              ${icon('sales', 15)}
              <span class="hide-on-xs">Mis ventas</span>
            </button>
          </div>
        </header>

        ${renderKairoContextualReminderHTML(st)}

        <div class="category-filter-bar" role="tablist" aria-label="Filtrar por categoría">
          <button
            type="button"
            role="tab"
            aria-selected="${st.posCategory === 'ALL' ? 'true' : 'false'}"
            class="filter-chip ${st.posCategory === 'ALL' ? 'active' : ''}"
            data-pos-cat="ALL"
          >
            Todos (${(st.products || []).filter((p) => p.is_active).length})
          </button>
          ${categories
            .map((c) => {
              const isAct = String(st.posCategory) === String(c.id)
              return `
              <button
                type="button"
                role="tab"
                aria-selected="${isAct ? 'true' : 'false'}"
                class="filter-chip ${isAct ? 'active' : ''}"
                data-pos-cat="${escapeHTML(c.id)}"
              >
                ${escapeHTML(c.name)}
              </button>
            `
            })
            .join('')}
        </div>

        <div class="pos-catalog-scroll">
          ${rowsHTML}
        </div>

        ${
          selectedProd
            ? `
          <div class="pos-mobile-selection-tray liquid-glass-surface" id="pos-mobile-selection-tray" role="region" aria-label="Selector de cantidad a granel">
            <div class="pos-tray-prod-row">
              <div class="pos-tray-prod-info">
                <strong class="pos-tray-name">${escapeHTML(selectedProd.name)}</strong>
                <div class="pos-tray-meta">
                  <span>${formatCOP(selectedProd.sale_price)} / ${escapeHTML(selectedProd.unit)} · Disp: ${formatQty(selectedProd.available_stock, selectedProd.unit)}</span>
                </div>
              </div>
              <button type="button" class="btn-icon btn-icon-subtle" id="btn-tray-cancel" aria-label="Cancelar selección">
                ${icon('close', 14)}
              </button>
            </div>

            <div class="pos-tray-controls-row">
              <div class="pos-tray-qty-group">
                <button type="button" class="qty-btn" id="btn-tray-dec" aria-label="Disminuir cantidad">
                  ${icon('minus', 13)}
                </button>
                <span class="pos-tray-qty-val" id="tray-qty-display">${formatQty(st.posSelectedQty || getUnitStep(selectedProd.unit), selectedProd.unit)}</span>
                <button type="button" class="qty-btn" id="btn-tray-inc" aria-label="Aumentar cantidad">
                  ${icon('plus', 13)}
                </button>
              </div>

              <button type="button" class="btn btn-primary pos-tray-submit-btn" id="btn-tray-confirm-add">
                ${icon('plus', 16)}
                <span>Agregar (${formatCOP(traySubtotal)})</span>
              </button>
            </div>
          </div>
        `
            : ''
        }
      </section>

      <!-- Panel Derecho: Ticket, Descuentos/IVA, Pagos Colombianos y Cobro Rápido -->
      <aside class="pos-ticket-panel ${st.mobileTicketOpen ? 'mobile-drawer-open liquid-glass-drawer' : ''}" aria-label="Ticket de venta" ${st.mobileTicketOpen ? '' : ''}>
        <header class="ticket-header">
          <div class="ticket-header-title-wrap">
            <div class="ticket-title-row">
              <h2 class="ticket-title">Orden de Venta</h2>
              ${itemsCount > 0 ? `<span class="status-badge badge-accent">${itemsCount}</span>` : ''}
            </div>
            <span class="ticket-subtitle">Descuento automático FEFO / FIFO</span>
          </div>
          <div class="header-actions-group">
            ${
              st.cart.length > 0
                ? `<button type="button" class="btn btn-ghost btn-xs" id="btn-pos-clear-cart">Limpiar</button>`
                : ''
            }
            <button type="button" class="btn-icon mobile-only-close" id="btn-close-mobile-ticket" aria-label="Cerrar ticket">
              ${icon('close', 16)}
            </button>
          </div>
        </header>

        <div class="ticket-lines-container">
          ${cartHTML}
        </div>

        <footer class="ticket-footer">
          <div class="payment-selector">
            <div class="payment-header-row">
              <span class="section-micro-label">Método de pago</span>
              ${
                isDigitalSelected || st.paymentMethod === 'mixto'
                  ? `
                <button
                  type="button"
                  class="btn btn-outline btn-xs"
                  id="btn-verify-transfer"
                  title="Adjuntar captura o referencia de transferencia para conciliación"
                >
                  ${icon('camera', 13)}
                  <span>${tv ? 'Editar Comprobante' : 'Adjuntar Comprobante'}</span>
                </button>
              `
                  : ''
              }
            </div>

            <div class="payment-Segmented" role="radiogroup" aria-label="Seleccionar método de pago">
              ${PAYMENT_METHODS.map(
                (pm) => `
                  <button
                    type="button"
                    role="radio"
                    aria-checked="${st.paymentMethod === pm.code ? 'true' : 'false'}"
                    class="segment-btn ${st.paymentMethod === pm.code ? 'active' : ''}"
                    data-pos-pay="${pm.code}"
                  >
                    ${pm.label}
                  </button>
                `
              ).join('')}
            </div>

            ${
              accountHint
                ? `<div class="payment-account-hint">${icon('info', 13)} <span>${escapeHTML(accountHint)}</span></div>`
                : ''
            }
          </div>

          ${
            tv && (isDigitalSelected || st.paymentMethod === 'mixto')
              ? `
              <div class="transfer-verified-card">
                ${safeTvPhoto ? `<img src="${escapeHTML(safeTvPhoto)}" alt="Evidencia transferencia" class="transfer-thumb-mini" />` : `<div class="transfer-thumb-mini transfer-thumb-icon">${icon('check', 16)}</div>`}
                <div class="transfer-verified-info">
                  <strong>${escapeHTML(tv.channel)} · ${escapeHTML(getPaymentStateLabel(tv.verification_mode))}</strong>
                  <span class="mono">${tv.reference ? `Ref: ${escapeHTML(tv.reference)} · ` : ''}${escapeHTML(tv.timestamp_display || '')}</span>
                </div>
                <button type="button" class="btn-icon btn-icon-subtle" id="btn-remove-transfer-verif" aria-label="Quitar registro de transferencia">
                  ${icon('close', 13)}
                </button>
              </div>
            `
              : isDigitalSelected && st.cart.length > 0
                ? `
              <div class="payment-honest-note">
                ${icon('info', 13)}
                <span>Registrado manualmente (sin confirmación bancaria automática).</span>
              </div>
            `
                : ''
          }

          ${
            st.paymentMethod === 'efectivo' && st.cart.length > 0
              ? `
                <div class="cash-calculator">
                  <div class="quick-denominations">
                    <button type="button" class="denom-btn" data-pos-denom="${Math.round(total)}">Exacto</button>
                    ${BILLETES_RAPIDOS.map(
                      (b) => `<button type="button" class="denom-btn" data-pos-denom="${b}">${formatCOP(b)}</button>`
                    ).join('')}
                  </div>
                  <div class="cash-row-grid">
                    <div class="form-field compact">
                      <label for="pos-cash-input">Efectivo recibido</label>
                      <input
                        id="pos-cash-input"
                        type="number"
                        inputmode="numeric"
                        min="0"
                        step="any"
                        placeholder="${Math.round(total)}"
                        value="${escapeHTML(st.amountReceived)}"
                      />
                    </div>
                    <div class="change-box ${cashShortfall > 0 ? 'change-box-shortfall' : ''}" id="pos-change-box">
                      <span id="pos-change-label">${cashShortfall > 0 ? 'Faltan' : 'Cambio a devolver'}</span>
                      <strong id="pos-change-value">${formatCOP(cashShortfall > 0 ? cashShortfall : changeAmount)}</strong>
                    </div>
                  </div>
                </div>
              `
              : ''
          }

          ${
            st.paymentMethod === 'mixto' && st.cart.length > 0
              ? `
                <div class="cash-calculator mixed-payment-box">
                  <div class="form-row-2">
                    <div class="form-field compact">
                      <label for="pos-mixed-cash">Parte en Efectivo (COP)</label>
                      <input
                        id="pos-mixed-cash"
                        type="number"
                        inputmode="numeric"
                        min="1"
                        step="any"
                        placeholder="Ej. ${Math.round(total / 2)}"
                        value="${escapeHTML(st.mixedCashAmount)}"
                      />
                    </div>
                    <div class="form-field compact">
                      <label for="pos-mixed-channel">Canal Digital</label>
                      <select id="pos-mixed-channel">
                        <option value="nequi" ${st.mixedTransferChannel === 'nequi' ? 'selected' : ''}>Nequi</option>
                        <option value="bancolombia" ${st.mixedTransferChannel === 'bancolombia' ? 'selected' : ''}>Bancolombia</option>
                        <option value="daviplata" ${st.mixedTransferChannel === 'daviplata' ? 'selected' : ''}>Daviplata</option>
                        <option value="transferencia" ${st.mixedTransferChannel === 'transferencia' ? 'selected' : ''}>Transferencia</option>
                      </select>
                    </div>
                  </div>
                  <div class="mixed-balance-readout" id="pos-mixed-balance">
                    <span>Saldo por transferencia:</span>
                    <strong>${formatCOP(mixedTransferAuto)}</strong>
                  </div>
                </div>
              `
              : ''
          }

          ${
            st.cart.length > 0
              ? `
                <div class="pos-adjustments-row">
                  <div class="form-field compact">
                    <label for="pos-discount-input">Descuento ($)</label>
                    <input
                      id="pos-discount-input"
                      type="number"
                      inputmode="numeric"
                      min="0"
                      max="${Math.round(subtotal)}"
                      step="100"
                      placeholder="0"
                      value="${escapeHTML(st.saleDiscount)}"
                    />
                  </div>
                  <div class="form-field compact">
                    <label for="pos-tax-select">IVA opcional</label>
                    <select id="pos-tax-select">
                      <option value="0" ${Number(st.saleTaxRate) === 0 ? 'selected' : ''}>0% (Exento)</option>
                      <option value="5" ${Number(st.saleTaxRate) === 5 ? 'selected' : ''}>5%</option>
                      <option value="19" ${Number(st.saleTaxRate) === 19 ? 'selected' : ''}>19%</option>
                    </select>
                  </div>
                </div>
                <div class="pos-notes-row">
                  <input
                    id="pos-sale-notes"
                    type="text"
                    class="pos-notes-input"
                    value="${escapeHTML(st.saleNotes)}"
                    placeholder="Nota opcional del comprobante (cliente, domicilio)..."
                    aria-label="Observación opcional de la venta"
                  />
                </div>
              `
              : ''
          }

          <div class="ticket-summary">
            <div class="summary-row">
              <span>Subtotal (${itemsCount} líneas)</span>
              <span>${formatCOP(subtotal)}</span>
            </div>
            ${
              discount > 0
                ? `<div class="summary-row summary-discount"><span>Descuento</span><span>-${formatCOP(discount)}</span></div>`
                : ''
            }
            ${
              taxAmount > 0
                ? `<div class="summary-row"><span>IVA (${taxRate}%)</span><span>${formatCOP(taxAmount)}</span></div>`
                : ''
            }
            <div class="summary-row total">
              <span>Total a cobrar</span>
              <strong id="pos-grand-total">${formatCOP(total)}</strong>
            </div>
          </div>

          ${(() => {
            let submitBtnText = `Cobrar Ahora (${formatCOP(total)}) [F2]`
            let submitBtnDisabled = st.cart.length === 0
            let submitBtnIcon = 'check'
            const submitBtnClass = 'btn btn-primary btn-block btn-thumb-giant'

            if (saleSubmissionPhase === 'submitting') {
              submitBtnText = 'Guardando venta...'
              submitBtnDisabled = true
              submitBtnIcon = 'clock'
            } else if (saleSubmissionPhase === 'error') {
              submitBtnText = `Reintentar cobro (${formatCOP(total)})`
              submitBtnDisabled = st.cart.length === 0
              submitBtnIcon = 'refresh'
            }

            return `
              <button
                type="button"
                id="btn-pos-submit"
                class="${submitBtnClass}"
                ${submitBtnDisabled ? 'disabled' : ''}
              >
                ${icon(submitBtnIcon, 18)}
                <span>${submitBtnText}</span>
              </button>
            `
          })()}

          ${
            st.lastCompletedSale
              ? `
                <button type="button" class="btn btn-outline btn-block btn-sm" id="btn-pos-last-receipt">
                  ${icon('printer', 14)}
                  <span>Ver último comprobante (${escapeHTML(st.lastCompletedSale.folio)})</span>
                </button>
              `
              : ''
          }
        </footer>
      </aside>
    </div>
  `
}

export function bindPOSViewEvents(root, refreshCatalogAndContext) {
  ensureHIDBarcodeWedge()

  const searchInput = root.querySelector('#pos-search-input')
  const clearSearchBtn = root.querySelector('#btn-pos-clear-search')
  let activeKeyboardIndex = -1
  let isConfirmingTrayAdd = false

  function bindCatalogTiles() {
    // Fallback seguro de imágenes sin atributos inline onerror= (compatible con CSP estricta)
    root.querySelectorAll('.tile-thumb-img').forEach((img) => {
      img.addEventListener('error', () => {
        if (img.dataset.fallbackApplied === '1') return
        img.dataset.fallbackApplied = '1'
        img.src = buildAestheticFallbackSVG(
          img.dataset.prodName || img.alt || 'Producto',
          img.dataset.sku || 'ITEM',
          img.dataset.color || 'slate'
        )
      })
    })

    const tiles = root.querySelectorAll('[data-pos-tile]')
    tiles.forEach((tile) => {
      let touchStartX = 0
      let touchStartY = 0
      let wasSwipe = false

      tile.addEventListener(
        'touchstart',
        (e) => {
          if (!e.touches || !e.touches[0]) return
          touchStartX = e.touches[0].clientX
          touchStartY = e.touches[0].clientY
          wasSwipe = false
        },
        { passive: true }
      )

      tile.addEventListener(
        'touchmove',
        (e) => {
          if (!e.touches || !e.touches[0]) return
          const dx = Math.abs(e.touches[0].clientX - touchStartX)
          const dy = Math.abs(e.touches[0].clientY - touchStartY)
          if (dx > 8 || dy > 8) wasSwipe = true
        },
        { passive: true }
      )

      tile.addEventListener('click', () => {
        if (wasSwipe) {
          wasSwipe = false
          return
        }
        const pid = tile.getAttribute('data-pos-tile')
        const st = getState()
        const prod = (st.products || []).find((p) => p.id === pid)
        if (!prod) return

        const isMobile = window.matchMedia('(max-width: 900px)').matches
        if (isMobile && isBulkUnit(prod.unit)) {
          // Para productos a granel en móvil (kg/lb/lt/gr), abrir selector de cantidad con pulgar
          setState({ posSelectedProductId: pid, posSelectedQty: getUnitStep(prod.unit) })
          return
        }

        // 1 toque instantáneo tanto en PC como en móvil para venta simple <= 7s
        const step = getUnitStep(prod.unit)
        const res = addProductToCart(st.cart, prod, step)
        if (!res.ok) {
          showToast('error', res.error)
          return
        }
        currentOperationId = null
        setState({ cart: res.cart })
      })
    })

    // Reenlazar botones dinámicos dentro de .pos-catalog-scroll
    root.querySelector('#btn-pos-reset-filters')?.addEventListener('click', () => {
      const st = getState()
      st.posSearch = ''
      if (searchInput) searchInput.value = ''
      setState({ posSearch: '', posCategory: 'ALL', posVisibleLimit: 60 })
      document.querySelector('#pos-search-input')?.focus()
    })

    root.querySelector('#btn-pos-load-more')?.addEventListener('click', () => {
      const cur = getState().posVisibleLimit || 60
      setState({ posVisibleLimit: cur + 80 })
    })

    root.querySelector('#btn-empty-pos-create-first')?.addEventListener('click', () => {
      if (!isOwner(getState().user)) {
        showToast('error', 'Solo el Dueño puede crear productos.')
        return
      }
      openProductFormModal(null, refreshCatalogAndContext)
    })

    activeKeyboardIndex = -1
  }

  function updateCatalogDom(seq = null) {
    if (seq !== null && seq !== searchSequenceId) return
    const st = getState()
    const allFiltered = getFilteredPOSProducts(st)
    const scrollContainer = root.querySelector('.pos-catalog-scroll')
    if (scrollContainer) {
      scrollContainer.innerHTML = renderPOSCatalogContentHTML(
        allFiltered,
        st,
        getUISettingsSync()
      )
      bindCatalogTiles()
    }
    if (clearSearchBtn) {
      clearSearchBtn.style.display = st.posSearch ? 'inline-flex' : 'none'
    }
  }

  bindCatalogTiles()

  // Tray a granel en móvil
  root.querySelector('#btn-tray-cancel')?.addEventListener('click', () => {
    setState({ posSelectedProductId: null, posSelectedQty: 1 })
  })

  root.querySelector('#btn-tray-dec')?.addEventListener('click', () => {
    const st = getState()
    const prod = (st.products || []).find((p) => p.id === st.posSelectedProductId)
    if (!prod) return
    const step = getUnitStep(prod.unit)
    const cur = st.posSelectedQty || step
    const next = Math.max(step, roundQty(cur - step, prod.unit))
    setState({ posSelectedQty: next })
  })

  root.querySelector('#btn-tray-inc')?.addEventListener('click', () => {
    const st = getState()
    const prod = (st.products || []).find((p) => p.id === st.posSelectedProductId)
    if (!prod) return
    const step = getUnitStep(prod.unit)
    const cur = st.posSelectedQty || step
    const next = roundQty(cur + step, prod.unit)
    if (next > Number(prod.available_stock || 0)) {
      showToast(
        'error',
        `Existencia máxima alcanzada para "${prod.name}" (${formatQty(prod.available_stock, prod.unit)}).`
      )
      return
    }
    setState({ posSelectedQty: next })
  })

  root.querySelector('#btn-tray-confirm-add')?.addEventListener('click', () => {
    if (isConfirmingTrayAdd) return
    isConfirmingTrayAdd = true
    try {
      const st = getState()
      const prod = (st.products || []).find((p) => p.id === st.posSelectedProductId)
      if (!prod) return
      const qty = st.posSelectedQty || getUnitStep(prod.unit)
      const res = addProductToCart(st.cart, prod, qty)
      if (!res.ok) {
        showToast('error', res.error)
      } else {
        currentOperationId = null
        showToast('ok', `Agregado: ${prod.name} (${formatQty(qty, prod.unit)})`, 4500)
        setState({ cart: res.cart, posSelectedProductId: null, posSelectedQty: 1 })
      }
    } finally {
      setTimeout(() => {
        isConfirmingTrayAdd = false
      }, 300)
    }
  })

  // Búsqueda en vivo sin destruir el foco del input
  searchInput?.addEventListener('input', (e) => {
    const seq = ++searchSequenceId
    const st = getState()
    st.posSearch = e.target.value
    updateCatalogDom(seq)
  })

  searchInput?.addEventListener('keydown', (e) => {
    const tiles = Array.from(root.querySelectorAll('.pos-product-tile:not([disabled])'))

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (tiles.length === 0) return
      activeKeyboardIndex = (activeKeyboardIndex + 1) % tiles.length
      tiles.forEach((t, i) => t.classList.toggle('is-keyboard-focus', i === activeKeyboardIndex))
      tiles[activeKeyboardIndex]?.scrollIntoView({ block: 'nearest' })
      return
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (tiles.length === 0) return
      if (activeKeyboardIndex <= 0) {
        activeKeyboardIndex = -1
        tiles.forEach((t) => t.classList.remove('is-keyboard-focus'))
        searchInput.focus()
      } else {
        activeKeyboardIndex -= 1
        tiles.forEach((t, i) => t.classList.toggle('is-keyboard-focus', i === activeKeyboardIndex))
        tiles[activeKeyboardIndex]?.scrollIntoView({ block: 'nearest' })
      }
      return
    }

    if (e.key === 'Enter') {
      e.preventDefault()
      const st = getState()

      if (activeKeyboardIndex >= 0 && tiles[activeKeyboardIndex]) {
        const pid = tiles[activeKeyboardIndex].getAttribute('data-pos-tile')
        const prod = (st.products || []).find((p) => p.id === pid)
        if (prod) {
          const res = addProductToCart(st.cart, prod, getUnitStep(prod.unit))
          if (!res.ok) {
            showToast('error', res.error)
          } else {
            currentOperationId = null
            showToast('ok', `Agregado: ${prod.name}`, 4500)
            setState({ cart: res.cart })
            requestAnimationFrame(() => document.querySelector('#pos-search-input')?.focus())
          }
        }
        return
      }

      const q = String(st.posSearch || '').trim().toLowerCase()
      if (!q) return

      const exactMatch = (st.products || []).find(
        (p) =>
          p.is_active &&
          (String(p.barcode || '').toLowerCase() === q ||
            String(p.sku || '').toLowerCase() === q)
      )
      const filtered = getFilteredPOSProducts(st)
      const target = exactMatch || (filtered.length === 1 ? filtered[0] : null)

      if (!target) {
        showToast('error', `No se encontró producto activo para "${st.posSearch}".`)
        return
      }

      const res = addProductToCart(st.cart, target, getUnitStep(target.unit))
      if (!res.ok) {
        showToast('error', res.error)
      } else {
        currentOperationId = null
        showToast('ok', `Agregado: ${target.name}`, 4500)
        st.posSearch = ''
        if (searchInput) searchInput.value = ''
        setState({ cart: res.cart, posSearch: '' })
        requestAnimationFrame(() => document.querySelector('#pos-search-input')?.focus())
      }
    }
  })

  clearSearchBtn?.addEventListener('click', () => {
    const seq = ++searchSequenceId
    const st = getState()
    st.posSearch = ''
    if (searchInput) {
      searchInput.value = ''
      searchInput.focus()
    }
    updateCatalogDom(seq)
    setState({ posSearch: '' }, false)
  })

  root.querySelector('#btn-pos-barcode-camera')?.addEventListener('click', () => {
    openBarcodeScannerModal()
  })

  root.querySelector('#btn-toggle-50vh-scanner')?.addEventListener('click', async () => {
    const cur = getUISettingsSync()
    const next = !cur.inlineMobileScanner
    if (!next) {
      await stopInline50vhScanner()
    }
    saveUISettingsSync({ inlineMobileScanner: next })
    setState({})
  })

  root.querySelector('#btn-close-50vh-scanner')?.addEventListener('click', async () => {
    await stopInline50vhScanner()
    saveUISettingsSync({ inlineMobileScanner: false })
    setState({})
  })

  root.querySelector('#form-50vh-quick-scan')?.addEventListener('submit', (e) => {
    e.preventDefault()
    const inp = root.querySelector('#input-50vh-barcode')
    const code = inp?.value
    const found = handleScannedCode(code)
    if (found && inp) inp.value = ''
  })

  // Montaje seguro del escáner embebido con debounce y detección de desmontaje DOM
  const dockReader = root.querySelector('#pos-50vh-reader-box')
  if (dockReader) {
    if (inlineScannerRunning && inlineScannerMountNode !== dockReader) {
      inlineScannerRunning = false
      inlineHtml5Scanner = null
    }
    if (typeof window.Html5Qrcode === 'function' && !inlineScannerRunning) {
      inlineScannerMountNode = dockReader
      try {
        inlineHtml5Scanner = new window.Html5Qrcode('pos-50vh-reader-box')
        inlineHtml5Scanner
          .start(
            { facingMode: 'environment' },
            { fps: 10, qrbox: { width: 220, height: 110 } },
            (decodedText) => {
              const clean = String(decodedText || '').trim()
              const now = Date.now()
              if (!clean || (clean === lastInlineCode && now - lastInlineAt < 1200)) return
              lastInlineCode = clean
              lastInlineAt = now
              handleScannedCode(clean)
            },
            () => {}
          )
          .then(() => {
            inlineScannerRunning = true
          })
          .catch(() => {
            inlineScannerRunning = false
            dockReader.innerHTML = `<div class="scanner-fallback-msg">Cámara no disponible: ingresa o escanea el código EAN abajo.</div>`
          })
      } catch {
        inlineScannerRunning = false
        dockReader.innerHTML = `<div class="scanner-fallback-msg">Visor listo para entrada manual de códigos.</div>`
      }
    }
  } else if (inlineScannerRunning) {
    stopInline50vhScanner()
  }

  root.querySelector('#btn-close-mobile-ticket')?.addEventListener('click', () => {
    setState({ mobileTicketOpen: false })
  })

  root.querySelector('#btn-verify-transfer')?.addEventListener('click', () => {
    const st = getState()
    const { total } = calculateCartTotals(st.cart, st.saleDiscount, st.saleTaxRate)
    openTransferVerifierModal(total)
  })

  root.querySelector('#btn-remove-transfer-verif')?.addEventListener('click', () => {
    setState({ transferVerification: null })
  })

  root.querySelectorAll('[data-pos-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setState({ posCategory: btn.getAttribute('data-pos-cat'), posVisibleLimit: 60 })
    })
  })

  root.querySelectorAll('[data-cart-inc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pid = btn.getAttribute('data-cart-inc')
      const st = getState()
      const prod = st.products.find((p) => p.id === pid)
      if (!prod) return
      const res = addProductToCart(st.cart, prod, getUnitStep(prod.unit))
      if (!res.ok) showToast('error', res.error)
      currentOperationId = null
      setState({ cart: res.cart })
    })
  })

  root.querySelectorAll('[data-cart-dec]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pid = btn.getAttribute('data-cart-dec')
      const st = getState()
      const item = st.cart.find((c) => c.product_id === pid)
      if (!item) return
      const next = updateCartItemQty(st.cart, pid, item.quantity - getUnitStep(item.unit))
      currentOperationId = null
      setState({ cart: next })
    })
  })

  root.querySelectorAll('[data-cart-input]').forEach((input) => {
    input.addEventListener('change', (e) => {
      const pid = input.getAttribute('data-cart-input')
      const st = getState()
      const prod = st.products.find((p) => p.id === pid)
      const requested = Number(e.target.value)
      if (prod && Number.isFinite(requested) && requested > Number(prod.available_stock || 0)) {
        showToast(
          'error',
          `Existencia máxima alcanzada para "${prod.name}" (${formatQty(prod.available_stock, prod.unit)}).`
        )
      }
      const next = updateCartItemQty(st.cart, pid, e.target.value, prod?.available_stock)
      currentOperationId = null
      setState({ cart: next })
    })
  })

  root.querySelectorAll('[data-cart-remove]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pid = btn.getAttribute('data-cart-remove')
      currentOperationId = null
      setState({ cart: removeCartItem(getState().cart, pid) })
    })
  })

  root.querySelector('#btn-pos-clear-cart')?.addEventListener('click', () => {
    currentOperationId = null
    setState({
      cart: [],
      amountReceived: '',
      saleDiscount: '',
      saleTaxRate: 0,
      mixedCashAmount: '',
      saleNotes: '',
      transferVerification: null,
    })
  })

  root.querySelectorAll('[data-pos-pay]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const method = btn.getAttribute('data-pos-pay')
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('kairo_preferred_payment_method', method)
      }
      saleSubmissionPhase = 'idle'
      const patch = { paymentMethod: method }
      if (method === 'efectivo') {
        patch.transferVerification = null
      }
      setState(patch)

      // Solo abrir modal de evidencia automáticamente si el dueño activó el requisito obligatorio
      const ui = getUISettingsSync()
      const st = getState()
      if (
        ui.requireTransferPhoto &&
        DIGITAL_METHODS.has(method) &&
        st.cart.length > 0 &&
        !st.transferVerification
      ) {
        const { total } = calculateCartTotals(st.cart, st.saleDiscount, st.saleTaxRate)
        openTransferVerifierModal(total)
      }
    })
  })

  root.querySelectorAll('[data-pos-denom]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setState({ amountReceived: btn.getAttribute('data-pos-denom') })
    })
  })

  // Cálculo de cambio/faltante en tiempo real SIN destruir DOM ni perder cursor
  root.querySelector('#pos-cash-input')?.addEventListener('input', (e) => {
    const rawVal = e.target.value
    setState({ amountReceived: rawVal }, false)
    const st = getState()
    const { total } = calculateCartTotals(st.cart, st.saleDiscount, st.saleTaxRate)
    const box = root.querySelector('#pos-change-box')
    const lbl = root.querySelector('#pos-change-label')
    const valEl = root.querySelector('#pos-change-value')
    if (!box || !lbl || !valEl) return
    if (rawVal === '') {
      box.classList.remove('change-box-shortfall')
      lbl.textContent = 'Cambio a devolver'
      valEl.textContent = formatCOP(0)
      return
    }
    const num = Number(rawVal)
    if (Number.isFinite(num) && num < total) {
      box.classList.add('change-box-shortfall')
      lbl.textContent = 'Faltan'
      valEl.textContent = formatCOP(roundMoney(total - num))
    } else {
      box.classList.remove('change-box-shortfall')
      lbl.textContent = 'Cambio a devolver'
      valEl.textContent = formatCOP(calculateChange(num, total))
    }
  })

  // Pago mixto en vivo
  root.querySelector('#pos-mixed-cash')?.addEventListener('input', (e) => {
    const raw = e.target.value
    setState({ mixedCashAmount: raw }, false)
    const st = getState()
    const { total } = calculateCartTotals(st.cart, st.saleDiscount, st.saleTaxRate)
    const cashVal = Math.max(0, roundMoney(raw))
    const balanceEl = root.querySelector('#pos-mixed-balance strong')
    if (balanceEl) {
      balanceEl.textContent = formatCOP(roundMoney(Math.max(0, total - cashVal)))
    }
  })

  root.querySelector('#pos-mixed-channel')?.addEventListener('change', (e) => {
    setState({ mixedTransferChannel: e.target.value }, false)
  })

  // Descuento e IVA
  root.querySelector('#pos-discount-input')?.addEventListener('change', (e) => {
    const val = e.target.value
    currentOperationId = null
    setState({ saleDiscount: val })
  })

  root.querySelector('#pos-tax-select')?.addEventListener('change', (e) => {
    currentOperationId = null
    setState({ saleTaxRate: Number(e.target.value) || 0 })
  })

  root.querySelector('#pos-sale-notes')?.addEventListener('input', (e) => {
    setState({ saleNotes: e.target.value }, false)
  })

  root.querySelector('#btn-pos-submit')?.addEventListener('click', () => {
    submitCurrentSale(refreshCatalogAndContext)
  })

  root.querySelector('#btn-pos-last-receipt')?.addEventListener('click', () => {
    const sale = getState().lastCompletedSale
    if (sale) openSaleReceiptModal(sale)
  })

  root.querySelector('#btn-pos-cash-shift')?.addEventListener('click', () => {
    openCashShiftModal(refreshCatalogAndContext)
  })

  root.querySelector('#btn-pos-my-sales')?.addEventListener('click', async () => {
    try {
      const data = await fetchSales({})
      openMyRecentSalesModal(data.sales || [])
    } catch (err) {
      showToast('error', err.message || 'No se pudieron consultar las ventas recientes.')
    }
  })

  bindKairoReminderEvents(root)
}

export async function submitCurrentSale(refreshCatalogAndContext) {
  const st = getState()
  if (!st.cart.length || isSubmittingSale) return

  const ui = getUISettingsSync()
  const { discount, taxRate, total } = calculateCartTotals(
    st.cart,
    st.saleDiscount,
    st.saleTaxRate
  )

  if (
    ui.requireTransferPhoto &&
    DIGITAL_METHODS.has(st.paymentMethod) &&
    !st.transferVerification?.photo_data_url
  ) {
    showToast(
      'error',
      'Tienes activo el requisito de comprobante fotográfico. Adjunta la imagen antes de cobrar.'
    )
    openTransferVerifierModal(total)
    return
  }

  let paymentBreakdown = null
  let amountReceivedPayload = total

  if (st.paymentMethod === 'efectivo') {
    if (st.amountReceived !== '') {
      const rec = Number(st.amountReceived)
      if (!Number.isFinite(rec) || rec < total) {
        showToast(
          'error',
          `Efectivo insuficiente: recibiste ${formatCOP(rec)} y faltan ${formatCOP(roundMoney(total - rec))}.`
        )
        return
      }
      amountReceivedPayload = rec
    }
  } else if (st.paymentMethod === 'mixto') {
    const cashPart = roundMoney(st.mixedCashAmount)
    const transferPart = roundMoney(total - cashPart)
    if (cashPart <= 0 || transferPart <= 0) {
      showToast(
        'error',
        `Para pago mixto ingresa un monto en efectivo mayor a $0 y menor al total (${formatCOP(total)}).`
      )
      return
    }
    paymentBreakdown = {
      cash_amount: cashPart,
      transfer_amount: transferPart,
      transfer_channel: st.mixedTransferChannel || 'nequi',
    }
    amountReceivedPayload = total
  }

  saleSubmissionPhase = 'submitting'
  isSubmittingSale = true
  if (!currentOperationId) {
    currentOperationId = generateClientOpId()
  }

  const btn = document.querySelector('#btn-pos-submit')
  if (btn) {
    btn.disabled = true
    btn.innerHTML = `${icon('clock', 18)} <span>Guardando venta...</span>`
  }

  try {
    const payload = {
      client_operation_id: currentOperationId,
      payment_method: st.paymentMethod,
      amount_received: amountReceivedPayload,
      discount_amount: discount,
      tax_rate: taxRate,
      payment_breakdown: paymentBreakdown,
      notes: st.saleNotes || '',
      transfer_verification:
        DIGITAL_METHODS.has(st.paymentMethod) || st.paymentMethod === 'mixto'
          ? st.transferVerification || null
          : null,
      items: st.cart.map((c) => ({
        product_id: c.product_id,
        quantity: c.quantity,
      })),
    }

    const sale = await registerSaleRequest(payload)
    currentOperationId = null
    // Resetear fase ANTES de setState para que el botón jamás quede bloqueado
    saleSubmissionPhase = 'idle'

    setState(
      {
        cart: [],
        amountReceived: '',
        saleDiscount: '',
        saleTaxRate: 0,
        mixedCashAmount: '',
        saleNotes: '',
        transferVerification: null,
        mobileTicketOpen: false,
        lastCompletedSale: sale,
      },
      true
    )

    showToast('ok', `Venta ${sale.folio} registrada por ${formatCOP(sale.total)}.`, 5500)
    openSaleReceiptModal(sale)

    if (typeof refreshCatalogAndContext === 'function') {
      refreshCatalogAndContext().catch(() => {})
    }
  } catch (err) {
    saleSubmissionPhase = 'error'
    showToast('error', err.message || 'Error al registrar la venta.')
    setState({})
  } finally {
    isSubmittingSale = false
  }
}

function openMyRecentSalesModal(salesList) {
  const rows =
    salesList.length === 0
      ? `<tr><td colspan="5" class="empty-cell">No has registrado ventas todavía.</td></tr>`
      : salesList
          .slice(0, 25)
          .map((s) => {
            const dt = new Date(s.created_at).toLocaleString('es-CO', {
              dateStyle: 'short',
              timeStyle: 'short',
            })
            const evBadge = s.transfer_verification
              ? `<span class="status-badge badge-info">${escapeHTML(
                  s.transfer_verification.photo_data_url ? 'Foto adjunta' : 'Reg. manual'
                )}</span>`
              : ''
            return `
              <tr>
                <td><strong>${escapeHTML(s.folio)}</strong></td>
                <td>${escapeHTML(dt)}</td>
                <td>
                  <span class="status-badge badge-neutral">${escapeHTML(s.payment_method_name || s.payment_method)}</span>
                  ${evBadge}
                </td>
                <td class="num"><strong>${formatCOP(s.total)}</strong></td>
                <td class="actions-cell">
                  <button type="button" class="btn btn-outline btn-xs" data-view-receipt="${escapeHTML(s.id)}">Comprobante</button>
                </td>
              </tr>
            `
          })
          .join('')

  openDialog({
    title: 'Mis Ventas Operativas',
    subtitle: 'Consulta e impresión de comprobantes registrados en tu sesión.',
    maxWidth: '640px',
    bodyHTML: `
      <div class="table-container">
        <table class="data-table">
          <thead>
            <tr>
              <th>Folio</th>
              <th>Fecha y Hora</th>
              <th>Método</th>
              <th class="num">Total</th>
              <th>Comprobante</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>
      </div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-primary" data-dialog-close>Cerrar</button>
      </div>
    `,
    onMount(modal) {
      modal.querySelectorAll('[data-view-receipt]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sid = btn.getAttribute('data-view-receipt')
          const found = salesList.find((x) => x.id === sid)
          if (found) openSaleReceiptModal(found)
        })
      })
    },
  })
}
