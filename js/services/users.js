import {
  getUsersLocal,
  createUserLocal,
  updateUserLocal,
} from '../core/localStore.js'
import { getState } from '../state.js'
import { apiRequest, ApiError } from '../core/api.js'

export async function fetchUsers() {
  if (getState().backendConnected) {
    try {
      const res = await apiRequest('/api/users')
      if (res?.users) return res.users
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err
      return getState().users || []
    }
  }
  return getUsersLocal(getState().user)
}

export async function createUserRequest(payload) {
  if (getState().backendConnected) {
    const res = await apiRequest('/api/users', {
      method: 'POST',
      body: payload,
    })
    if (res?.user) return res.user
    throw new ApiError('No se pudo crear el usuario.', 500)
  }
  return createUserLocal(payload, getState().user)
}

export async function updateUserRequest(userId, payload) {
  if (getState().backendConnected) {
    const res = await apiRequest(`/api/users/${encodeURIComponent(userId)}`, {
      method: 'PUT',
      body: payload,
    })
    if (res?.user) return res.user
    throw new ApiError('No se pudo actualizar el usuario.', 500)
  }
  return updateUserLocal(userId, payload, getState().user)
}
