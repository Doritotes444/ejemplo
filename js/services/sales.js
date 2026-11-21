import { createLocalSale, getFilteredSalesLocal } from '../core/localStore.js'
import { getState } from '../state.js'
import { apiRequest, ApiError, getStoredToken } from '../core/api.js'

export function generateClientOpId() {
  return `op-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export async function registerSaleRequest(payload) {
  const st = getState()
  const token = getStoredToken()
  if (token || st.backendConnected) {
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
  const currentUser = st.user
  return createLocalSale(payload, currentUser)
}

export async function fetchSales(filters = {}) {
  const token = getStoredToken()
  if (token) {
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
      if (getState().backendConnected) {
        return { sales: getState().sales || [], summary: getState().salesSummary }
      }
    }
  }
  return getFilteredSalesLocal(filters, getState().user)
}

export async function voidSaleRequest(saleId, payload) {
  const res = await apiRequest(`/api/sales/${encodeURIComponent(saleId)}/void`, {
    method: 'POST',
    body: payload,
  })
  return res.sale
}


