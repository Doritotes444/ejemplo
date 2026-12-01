import { getInventoryMovements } from '../core/localStore.js'
import { getState } from '../state.js'
import { apiRequest, ApiError } from '../core/api.js'

export async function fetchInventoryMovements(filters = {}) {
  if (getState().backendConnected) {
    try {
      const params = new URLSearchParams()
      if (filters.product_id && filters.product_id !== 'ALL') params.set('product_id', filters.product_id)
      if (filters.movement_type && filters.movement_type !== 'ALL') params.set('movement_type', filters.movement_type)
      if (filters.date_from) params.set('date_from', filters.date_from)
      if (filters.date_to) params.set('date_to', filters.date_to)
      const q = params.toString() ? `?${params.toString()}` : ''
      const res = await apiRequest(`/api/inventory/movements${q}`)
      if (res?.movements) return res.movements
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err
      return getState().movements || []
    }
  }
  return getInventoryMovements(getState().user, filters)
}
