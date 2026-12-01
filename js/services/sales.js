import { createLocalSale, getFilteredSalesLocal } from '../core/localStore.js'
import { getState } from '../state.js'
import { apiRequest, ApiError } from '../core/api.js'

export function generateClientOpId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `op-${crypto.randomUUID()}`
  }
  return `op-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export async function registerSaleRequest(payload) {
  const st = getState()
  if (st.backendConnected) {
    if (st.isOnline === false) {
      throw new ApiError(
        'Sin conexión a internet. La venta no se ha guardado aún; tu carrito permanece intacto para reintentar al recuperar red.',
        503
      )
    }
    const res = await apiRequest('/api/sales', {
      method: 'POST',
      body: payload,
    })
    if (res?.sale) return res.sale
    throw new ApiError('El servidor no confirmó el guardado de la venta.', 500)
  }
  return createLocalSale(payload, st.user)
}

export async function fetchSales(filters = {}) {
  if (getState().backendConnected) {
    try {
      const params = new URLSearchParams()
      if (filters.date_from) params.set('date_from', filters.date_from)
      if (filters.date_to) params.set('date_to', filters.date_to)
      if (filters.payment_method) params.set('payment_method', filters.payment_method)
      if (filters.user_id) params.set('user_id', filters.user_id)
      if (filters.product_id) params.set('product_id', filters.product_id)
      if (filters.shift_id) params.set('shift_id', filters.shift_id)
      if (filters.status) params.set('status', filters.status)
      const q = params.toString() ? `?${params.toString()}` : ''
      const res = await apiRequest(`/api/sales${q}`)
      if (res?.sales) return res
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err
      return { sales: getState().sales || [], summary: getState().salesSummary }
    }
  }
  return getFilteredSalesLocal(filters, getState().user)
}

export async function voidSaleRequest(saleId, payload) {
  if (!getState().backendConnected) {
    throw new ApiError('La anulación auditada requiere conexión con el servidor Kairo POS.', 503)
  }
  const res = await apiRequest(`/api/sales/${encodeURIComponent(saleId)}/void`, {
    method: 'POST',
    body: payload,
  })
  return res.sale
}

export async function createPartialReturnRequest(saleId, payload) {
  if (!getState().backendConnected) {
    throw new ApiError('Las devoluciones parciales requieren conexión con el servidor Kairo POS.', 503)
  }
  const res = await apiRequest(`/api/sales/${encodeURIComponent(saleId)}/return`, {
    method: 'POST',
    body: payload,
  })
  return res.sale
}

export async function registerSalePrintRequest(saleId) {
  if (!getState().backendConnected || !saleId) return null
  try {
    const res = await apiRequest(`/api/sales/${encodeURIComponent(saleId)}/print`, {
      method: 'POST',
    })
    return res?.sale || null
  } catch {
    return null
  }
}
