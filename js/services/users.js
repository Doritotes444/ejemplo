import {
  getUsersLocal,
  createUserLocal,
  updateUserLocal,
} from '../core/localStore.js'
import { getState } from '../state.js'
import { apiRequest, ApiError, getStoredToken } from '../core/api.js'

export async function fetchUsers() {
  const token = getStoredToken()
  if (token) {
    try {
      const res = await apiRequest('/api/users')
      if (res?.users) return res.users
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err
      if (getState().backendConnected) return getState().users || []
    }
  }
  return getUsersLocal(getState().user)
}

export async function createUserRequest(payload) {
  const token = getStoredToken()
  if (token) {
    try {
      const res = await apiRequest('/api/users', {
        method: 'POST',
        body: payload,
      })
      if (res?.user) return res.user
    } catch (err) {
      if (err instanceof ApiError) throw err
    }
  }
  return createUserLocal(payload, getState().user)
}

export async function updateUserRequest(userId, payload) {
  const token = getStoredToken()
  if (token) {
    try {
      const res = await apiRequest(`/api/users/${userId}`, {
        method: 'PUT',
        body: payload,
      })
      if (res?.user) return res.user
    } catch (err) {
      if (err instanceof ApiError) throw err
    }
  }
  return updateUserLocal(userId, payload, getState().user)
}

