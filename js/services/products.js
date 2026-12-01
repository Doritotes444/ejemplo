import {
  getCatalogWithStock,
  createOrUpdateCategoryLocal,
  createProductLocal,
  updateProductLocal,
} from '../core/localStore.js'
import { getState } from '../state.js'
import { apiRequest, ApiError } from '../core/api.js'

export async function fetchCategories() {
  if (getState().backendConnected) {
    try {
      const res = await apiRequest('/api/categories')
      if (res?.categories) return res.categories
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err
      return getState().categories || []
    }
  }
  const { categories } = await getCatalogWithStock()
  return categories || []
}

export async function createCategoryRequest(payload) {
  if (getState().backendConnected) {
    const res = await apiRequest('/api/categories', {
      method: 'POST',
      body: payload,
    })
    if (res?.category) return res.category
    throw new ApiError('No se pudo crear la categoría.', 500)
  }
  return createOrUpdateCategoryLocal(payload, getState().user)
}

export async function fetchProducts(includeInactive = false) {
  if (getState().backendConnected) {
    try {
      const q = includeInactive ? '?include_inactive=1' : ''
      const res = await apiRequest(`/api/products${q}`)
      if (res?.products) return res.products
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err
      return getState().products || []
    }
  }
  const { products } = await getCatalogWithStock()
  return products || []
}

export async function createProductRequest(payload) {
  if (getState().backendConnected) {
    const res = await apiRequest('/api/products', {
      method: 'POST',
      body: payload,
    })
    if (res?.product) return res.product
    throw new ApiError('No se pudo crear el producto.', 500)
  }
  return createProductLocal(payload, getState().user)
}

export async function updateProductRequest(productId, payload) {
  if (getState().backendConnected) {
    const res = await apiRequest(`/api/products/${encodeURIComponent(productId)}`, {
      method: 'PUT',
      body: payload,
    })
    if (res?.product) return res.product
    throw new ApiError('No se pudo actualizar el producto.', 500)
  }
  return updateProductLocal(productId, payload, getState().user)
}
