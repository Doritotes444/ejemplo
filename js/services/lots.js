import {
  getEnrichedLots,
  createLotLocal,
  adjustLotLocal,
} from '../core/localStore.js'
import { getState } from '../state.js'
import { apiRequest, ApiError } from '../core/api.js'

export async function fetchLots() {
  if (getState().backendConnected) {
    try {
      const res = await apiRequest('/api/lots')
      if (res?.lots) return res.lots
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err
      return getState().lots || []
    }
  }
  return getEnrichedLots(getState().user)
}

export async function createLotRequest(payload) {
  if (getState().backendConnected) {
    const res = await apiRequest('/api/lots', {
      method: 'POST',
      body: payload,
    })
    if (res?.lot) return res.lot
    throw new ApiError('No se pudo registrar el lote.', 500)
  }
  return createLotLocal(payload, getState().user)
}

export async function adjustLotRequest(lotId, payload) {
  if (getState().backendConnected) {
    const res = await apiRequest(`/api/lots/${encodeURIComponent(lotId)}/adjust`, {
      method: 'POST',
      body: payload,
    })
    if (res?.lot) return res.lot
    throw new ApiError('No se pudo ajustar el lote.', 500)
  }
  return adjustLotLocal(lotId, payload, getState().user)
}
