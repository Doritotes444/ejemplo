import { roundMoney } from './utils/money.js'
import { roundQty, clampQty, isBulkUnit, getUnitStep } from './utils/quantities.js'
import { saveNotificationSync } from './core/localStore.js'

/**
 * Gestión Centralizada de Estado de la SPA y Operaciones del Carrito POS.
 */

const state = {
  booting: true,
  initialized: false,
  backendConnected: true,
  backendConnectionLost: false,
  backendConnectionError: '',
  googleClientId: '',
  googleOAuthMode: 'simulated_test',
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  pwaInstallPromptAvailable: false,
  storeProfile: null,
  user: null,
  route: 'pos',

  // Datos cargados desde backend SQLite o respaldo local (modo estático)
  categories: [],
  products: [],
  lots: [],
  movements: [],
  sales: [],
  reviews: [],
  salesSummary: {
    count: 0,
    grand_total: 0,
    by_payment_method: {
      efectivo: 0,
      nequi: 0,
      bancolombia: 0,
      daviplata: 0,
      transferencia: 0,
      mixto: 0,
    },
  },
  users: [],

  // Turnos y Arqueo de Caja
  activeShift: null,
  shiftHistory: [],

  // Estado operativo del POS y Hardware
  cart: [],
  posSearch: '',
  posCategory: 'ALL',
  posVisibleLimit: 60,
  paymentMethod:
    (typeof localStorage !== 'undefined' &&
      localStorage.getItem('kairo_preferred_payment_method')) ||
    'efectivo',
  amountReceived: '',
  saleDiscount: '',
  saleTaxRate: 0,
  mixedCashAmount: '',
  mixedTransferChannel: 'nequi',
  saleNotes: '',
  transferVerification: null,
  mobileTicketOpen: false,
  mobileMenuOpen: false,
  lastCompletedSale: null,
  receiptWidth:
    (typeof localStorage !== 'undefined' && localStorage.getItem('kairo_receipt_width')) || '80mm',

  // Filtros en vistas de Dueño
  productSearch: '',
  productCategoryFilter: 'ALL',
  productStockFilter: 'ALL',
  productShowInactive: true,
  lotFilterStatus: 'ALL',
  lotFilterProduct: 'ALL',
  kardexProductFilter: 'ALL',
  kardexTypeFilter: 'ALL',
  kardexDateFrom: '',
  kardexDateTo: '',
  salesFilterFrom: '',
  salesFilterTo: '',
  salesFilterUser: '',
  salesFilterProduct: '',
  salesFilterMethod: '',

  // Notificación persistente separada de toasts transitorios (sin pisar errores críticos)
  toast: null,
  criticalAlert: null,
  notificationsOpen: false,

  // Recordatorio contextual de Mascota Kairo (descartable por sesión)
  kairoReminderDismissed: false,

  // Selección táctil en POS móvil (a una mano)
  posSelectedProductId: null,
  posSelectedQty: 1,
}

const listeners = new Set()

export function getState() {
  return state
}

export function setState(patch, notify = true) {
  Object.assign(state, patch)
  if (notify) {
    emitStateChange()
  }
}

export function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function emitStateChange() {
  for (const fn of listeners) {
    try {
      fn(state)
    } catch (err) {
      console.error('State listener error:', err)
    }
  }
}

let toastTimer = null
let lastToastSig = ''
let lastToastAt = 0

export function dismissToast() {
  if (toastTimer) {
    clearTimeout(toastTimer)
    toastTimer = null
  }
  if (state.toast) {
    state.toast = null
    emitStateChange()
  }
}

export function dismissCriticalAlert() {
  if (state.criticalAlert) {
    state.criticalAlert = null
    emitStateChange()
  }
}

export function showToast(type, message, durationMs = null, options = {}) {
  const cleanMsg = String(message || '').trim()
  if (!cleanMsg) return

  // Deduplicación de avisos idénticos en menos de 1.5s
  const sig = `${type}|${cleanMsg}`
  const now = Date.now()
  if (sig === lastToastSig && now - lastToastAt < 1500) {
    return
  }
  lastToastSig = sig
  lastToastAt = now

  // Guardar en historial de notificaciones persistente si corresponde
  if (options.saveToHistory !== false) {
    try {
      saveNotificationSync({
        type: type === 'ok' ? 'ok' : type === 'error' ? 'error' : 'info',
        title:
          options.title ||
          (type === 'ok'
            ? 'Operación exitosa'
            : type === 'error'
              ? 'Aviso o error'
              : 'Información'),
        message: cleanMsg,
        dedupeKey: options.dedupeKey || null,
        role_scope: options.role_scope || 'all',
        action_route: options.actionRoute || options.action_route || null,
      })
    } catch {
      // Ignorar fallos de almacenamiento
    }
  }

  // Errores críticos se muestran en su propio slot persistente para no ser pisados por avisos info/ok
  if (type === 'error') {
    state.criticalAlert = {
      type: 'error',
      message: cleanMsg,
      id: now,
      actionText: options.actionText || null,
      actionRoute: options.actionRoute || options.action_route || null,
    }
    emitStateChange()
    return
  }

  if (toastTimer) {
    clearTimeout(toastTimer)
    toastTimer = null
  }

  // Mínimo 4000ms (estándar 5500ms) para que siempre sea legible sin parpadear
  let effectiveDuration = 5500
  if (durationMs === 0) {
    effectiveDuration = 0
  } else if (typeof durationMs === 'number' && Number.isFinite(durationMs)) {
    effectiveDuration = Math.max(4000, durationMs)
  }

  state.toast = {
    type,
    message: cleanMsg,
    id: now,
    actionText: options.actionText || null,
    actionRoute: options.actionRoute || options.action_route || null,
  }
  emitStateChange()

  if (effectiveDuration > 0) {
    const currentId = state.toast.id
    toastTimer = setTimeout(() => {
      if (state.toast?.id === currentId) {
        state.toast = null
        emitStateChange()
      }
    }, effectiveDuration)
  }
}

// =============================================================================
// Lógica pura del Carrito POS (con descuentos, IVA opcional y unidades discretas/granel)
// =============================================================================

export function addProductToCart(cartList, product, delta = null) {
  const maxStock = roundQty(product?.available_stock ?? 0, product?.unit)
  if (!product || !product.is_active || maxStock <= 0) {
    return {
      cart: cartList,
      ok: false,
      error: `Sin existencias disponibles para "${product?.name || 'el producto'}".`,
    }
  }

  const rawStep = delta == null ? getUnitStep(product.unit) : delta
  const step = roundQty(rawStep, product.unit)
  if (step <= 0) {
    return { cart: cartList, ok: false, error: 'Cantidad inválida.' }
  }

  const existing = cartList.find((item) => item.product_id === product.id)
  if (existing) {
    const nextQty = roundQty(existing.quantity + step, product.unit)
    if (nextQty > maxStock) {
      return {
        cart: cartList.map((item) =>
          item.product_id === product.id
            ? { ...item, quantity: maxStock, available_stock: maxStock }
            : item
        ),
        ok: false,
        error: `Existencia máxima alcanzada (${maxStock} ${product.unit}).`,
      }
    }
    return {
      cart: cartList.map((item) =>
        item.product_id === product.id
          ? {
              ...item,
              name: product.name,
              sku: product.sku,
              unit: product.unit,
              unit_price: roundMoney(product.sale_price),
              available_stock: maxStock,
              quantity: nextQty,
            }
          : item
      ),
      ok: true,
      error: null,
    }
  }

  const initialQty = isBulkUnit(product.unit)
    ? Math.min(step, maxStock)
    : Math.min(Math.max(1, Math.round(step)), Math.floor(maxStock))

  if (initialQty <= 0) {
    return {
      cart: cartList,
      ok: false,
      error: `Sin existencias suficientes para "${product.name}".`,
    }
  }

  return {
    cart: [
      ...cartList,
      {
        product_id: product.id,
        sku: product.sku,
        name: product.name,
        unit: product.unit,
        unit_price: roundMoney(product.sale_price),
        available_stock: maxStock,
        quantity: roundQty(initialQty, product.unit),
      },
    ],
    ok: true,
    error: null,
  }
}

export function updateCartItemQty(cartList, productId, rawQuantity, maxOverride = null) {
  return cartList
    .map((item) => {
      if (item.product_id !== productId) return item
      const qty = roundQty(rawQuantity, item.unit)
      if (qty <= 0) return { ...item, quantity: 0 }
      const maxStock =
        maxOverride != null
          ? roundQty(maxOverride, item.unit)
          : roundQty(item.available_stock, item.unit)
      const clamped = clampQty(qty, maxStock, item.unit)
      return { ...item, quantity: clamped, available_stock: maxStock }
    })
    .filter((item) => item.quantity > 0)
}

export function removeCartItem(cartList, productId) {
  return cartList.filter((item) => item.product_id !== productId)
}

export function calculateCartTotals(cartList, discountAmount = 0, taxRate = 0) {
  const subtotal = roundMoney(
    cartList.reduce(
      (sum, item) => sum + roundMoney(item.unit_price) * roundQty(item.quantity, item.unit),
      0
    )
  )
  const cleanDiscount = Math.min(Math.max(0, roundMoney(discountAmount)), subtotal)
  const taxableBase = roundMoney(Math.max(0, subtotal - cleanDiscount))
  const cleanTaxRate = Math.min(Math.max(0, Number(taxRate) || 0), 30)
  const taxAmount = cleanTaxRate > 0 ? roundMoney((taxableBase * cleanTaxRate) / 100) : 0
  const total = roundMoney(taxableBase + taxAmount)

  return {
    subtotal,
    discount: cleanDiscount,
    taxableBase,
    taxRate: cleanTaxRate,
    taxAmount,
    total,
    itemsCount: cartList.length,
    unitsCount: roundQty(cartList.reduce((acc, i) => acc + roundQty(i.quantity, i.unit), 0)),
  }
}

export function syncCartWithProducts(products) {
  const map = new Map(products.map((p) => [p.id, p]))
  const synced = []
  let adjustedNotice = false
  for (const item of state.cart) {
    const fresh = map.get(item.product_id)
    if (!fresh || !fresh.is_active) {
      adjustedNotice = true
      continue
    }
    const avail = roundQty(fresh.available_stock, fresh.unit)
    if (avail <= 0) {
      adjustedNotice = true
      continue
    }
    const q = Math.min(roundQty(item.quantity, fresh.unit), avail)
    if (q !== item.quantity) adjustedNotice = true
    if (q > 0) {
      synced.push({
        ...item,
        name: fresh.name,
        sku: fresh.sku,
        unit: fresh.unit,
        unit_price: roundMoney(fresh.sale_price),
        available_stock: avail,
        quantity: q,
      })
    }
  }
  state.cart = synced
  return adjustedNotice
}
