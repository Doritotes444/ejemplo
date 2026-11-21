import {
  getEnrichedLots,
  createLotLocal,
  adjustLotLocal,
} from '../core/localStore.js'
import { getState } from '../state.js'
import { apiRequest, ApiError, getStoredToken } from '../core/api.js'

export async function fetchLots() {
  const token = getStoredToken()
  if (token) {
    try {
      const res = await apiRequest('/api/lots')
      if (res?.lots) return res.lots
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err
      if (getState().backendConnected) return getState().lots || []
    }
  }
  return getEnrichedLots(getState().user)
}

export async function createLotRequest(payload) {
  const token = getStoredToken()
  if (token) {
    try {
      const res = await apiRequest('/api/lots', {
        method: 'POST',
        body: payload,
      })
      if (res?.lot) return res.lot
    } catch (err) {
      if (err instanceof ApiError) throw err
    }
  }
  return createLotLocal(payload, getState().user)
}

export async function adjustLotRequest(lotId, payload) {
  const token = getStoredToken()
  if (token) {
    try {
      const res = await apiRequest(`/api/lots/${lotId}/adjust`, {
        method: 'POST',
        body: payload,
      })
      if (res?.lot) return res.lot
    } catch (err) {
      if (err instanceof ApiError) throw err
    }
  }
  return adjustLotLocal(lotId, payload, getState().user)
}

