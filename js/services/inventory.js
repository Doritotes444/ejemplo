import { getInventoryMovements } from '../core/localStore.js'
import { getState } from '../state.js'
import { apiRequest, ApiError, getStoredToken } from '../core/api.js'

export async function fetchInventoryMovements(filters = {}) {
  const token = getStoredToken()
  if (token) {
    try {
      const params = new URLSearchParams()
      if (filters.product_id) params.set('product_id', filters.product_id)
      if (filters.movement_type) params.set('movement_type', filters.movement_type)
      const q = params.toString() ? `?${params.toString()}` : ''
      const res = await apiRequest(`/api/inventory/movements${q}`)
      if (res?.movements) return res.movements
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err
      if (getState().backendConnected) return getState().movements || []
    }
  }
  return getInventoryMovements(getState().user)
}

