import {
  getCatalogWithStock,
  createOrUpdateCategoryLocal,
  createProductLocal,
  updateProductLocal,
} from '../core/localStore.js'
import { getState } from '../state.js'
import { apiRequest, ApiError, getStoredToken } from '../core/api.js'

export async function fetchCategories() {
  const token = getStoredToken()
  if (token) {
    try {
      const res = await apiRequest('/api/categories')
      if (res?.categories) return res.categories
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err
      if (getState().backendConnected) return getState().categories || []
    }
  }
  const { categories } = await getCatalogWithStock()
  return categories || []
}

export async function createCategoryRequest(payload) {
  const token = getStoredToken()
  if (token) {
    try {
      const res = await apiRequest('/api/categories', {
        method: 'POST',
        body: payload,
      })
      if (res?.category) return res.category
    } catch (err) {
      if (err instanceof ApiError) throw err
    }
  }
  return createOrUpdateCategoryLocal(payload, getState().user)
}

export async function fetchProducts(includeInactive = false) {
  const token = getStoredToken()
  if (token) {
    try {
      const q = includeInactive ? '?include_inactive=1' : ''
      const res = await apiRequest(`/api/products${q}`)
      if (res?.products) return res.products
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err
      if (getState().backendConnected) return getState().products || []
    }
  }
  const { products } = await getCatalogWithStock()
  return products || []
}

export async function createProductRequest(payload) {
  const token = getStoredToken()
  if (token) {
    try {
      const res = await apiRequest('/api/products', {
        method: 'POST',
        body: payload,
      })
      if (res?.product) return res.product
    } catch (err) {
      if (err instanceof ApiError) throw err
    }
  }
  const currentUser = getState().user
  return createProductLocal(payload, currentUser)
}

export async function updateProductRequest(productId, payload) {
  const token = getStoredToken()
  if (token) {
    try {
      const res = await apiRequest(`/api/products/${productId}`, {
        method: 'PUT',
        body: payload,
      })
      if (res?.product) return res.product
    } catch (err) {
      if (err instanceof ApiError) throw err
    }
  }
  return updateProductLocal(productId, payload, getState().user)
}

