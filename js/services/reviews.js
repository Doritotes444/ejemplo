/**
 * js/services/reviews.js — Servicio del muro privado de reseñas por negocio.
 * Persiste en SQLite (/api/reviews) cuando el backend está activo, o en almacenamiento local en modo estático.
 */

import { getPrivateReviewsLocal, createPrivateReviewLocal } from '../core/localStore.js'
import { apiRequest, ApiError } from '../core/api.js'
import { getState } from '../state.js'

export async function fetchReviews() {
  if (getState().backendConnected) {
    try {
      const res = await apiRequest('/api/reviews')
      if (res?.reviews) return res.reviews
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err
      return getState().reviews || []
    }
  }
  return getPrivateReviewsLocal()
}

export async function createReviewRequest(payload) {
  if (getState().backendConnected) {
    const res = await apiRequest('/api/reviews', {
      method: 'POST',
      body: payload,
    })
    if (res?.review) return res.review
    throw new ApiError('No se pudo guardar la reseña.', 500)
  }
  return createPrivateReviewLocal(payload, getState().user)
}
