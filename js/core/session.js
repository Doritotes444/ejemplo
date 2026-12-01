import {
  getStoredProfileSync,
  saveStoreProfileSync,
  getActiveSessionSync,
  setActiveSessionSync,
  registerStoreOnboarding,
  authenticateLocalUser,
  ensureBaseCategories,
  exportAllLocalDataSync,
} from './localStore.js'
import { apiRequest, setStoredToken, ApiError } from './api.js'
import { getState } from '../state.js'

/**
 * Gestión de Autenticación, Google Auth, Perfil del Negocio y Sesión.
 * Conecta con el backend SQLite ACID (/api/auth/* y /api/store) usando cookies HttpOnly;
 * mantiene respaldo local únicamente en despliegues estáticos (ej. GitHub Pages sin backend).
 */

const CONNECTED_ORIGIN_KEY = 'kairo_connected_origin'

export async function fetchAuthStatus() {
  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : ''
  const isGithubPages =
    typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io')

  try {
    const res = await apiRequest('/api/auth/status')
    if (res && typeof res.initialized === 'boolean') {
      try {
        if (currentOrigin) localStorage.setItem(CONNECTED_ORIGIN_KEY, currentOrigin)
      } catch {}
      const activeUser = res.user
      const profile =
        activeUser?.store ||
        (res.initialized ? getStoredProfileSync() || { store_name: 'Tienda Kairo Central' } : null)
      if (profile) {
        saveStoreProfileSync(profile)
      }
      if (activeUser) {
        setActiveSessionSync(activeUser)
      } else {
        setActiveSessionSync(null)
      }
      return {
        backend_connected: true,
        backend_lost: false,
        initialized: res.initialized,
        needs_setup: !res.initialized,
        store_profile: profile,
        user: activeUser,
        google_client_id: res.google_client_id || '',
        google_oauth_mode: res.google_oauth_mode || 'simulated_test',
      }
    }
  } catch (err) {
    let wasConnectedHere = false
    try {
      wasConnectedHere =
        Boolean(currentOrigin) && localStorage.getItem(CONNECTED_ORIGIN_KEY) === currentOrigin
    } catch {}
    if (!isGithubPages && (wasConnectedHere || (err instanceof ApiError && err.status >= 500))) {
      const profile = getStoredProfileSync()
      const activeUser = getActiveSessionSync()
      return {
        backend_connected: true,
        backend_lost: true,
        backend_error:
          err.message ||
          'No se pudo establecer comunicación con el servidor Kairo POS. Verifica que el backend esté activo.',
        initialized: Boolean(profile),
        needs_setup: false,
        store_profile: profile,
        user: activeUser ? { ...activeUser, store: profile } : null,
        google_client_id: '',
        google_oauth_mode: 'simulated_test',
      }
    }
    // Modo demo estático (ej. GitHub Pages sin servidor API)
  }

  const profile = getStoredProfileSync()
  const activeUser = getActiveSessionSync()
  if (profile) {
    await ensureBaseCategories()
  }
  return {
    backend_connected: false,
    backend_lost: false,
    initialized: Boolean(profile),
    needs_setup: !profile,
    store_profile: profile,
    user: activeUser ? { ...activeUser, store: profile } : null,
    google_client_id: '',
    google_oauth_mode: 'simulated_test',
  }
}

export async function setupOwnerAccount(payload) {
  if (getState().backendConnected) {
    const res = await apiRequest('/api/auth/setup', {
      method: 'POST',
      body: payload,
    })
    if (res?.user) {
      if (res.token) setStoredToken(res.token)
      setActiveSessionSync(res.user)
      if (res.user.store) saveStoreProfileSync(res.user.store)
      return {
        store_profile: res.user.store,
        user: res.user,
      }
    }
    throw new ApiError('El servidor no confirmó la creación de la cuenta.', 500)
  }

  const { profile, user } = await registerStoreOnboarding(payload)
  return {
    store_profile: profile,
    user,
  }
}

export async function loginWithCredentials(username, password) {
  if (getState().backendConnected) {
    const res = await apiRequest('/api/auth/login', {
      method: 'POST',
      body: { username, password },
    })
    if (res?.user) {
      if (res.token) setStoredToken(res.token)
      setActiveSessionSync(res.user)
      if (res.user.store) saveStoreProfileSync(res.user.store)
      return { user: res.user }
    }
    throw new ApiError('No se pudo iniciar sesión en el servidor.', 401)
  }

  const user = await authenticateLocalUser(username, password)
  return { user }
}

export async function loginWithGooglePayload(googlePayload) {
  const res = await apiRequest('/api/auth/google', {
    method: 'POST',
    body: googlePayload,
  })
  if (res?.user) {
    if (res.token) setStoredToken(res.token)
    setActiveSessionSync(res.user)
    if (res.user?.store) saveStoreProfileSync(res.user.store)
  }
  return res
}

export async function completeGoogleRegistrationRequest(payload) {
  const res = await apiRequest('/api/auth/google/complete-registration', {
    method: 'POST',
    body: payload,
  })
  if (res?.user) {
    if (res.token) setStoredToken(res.token)
    setActiveSessionSync(res.user)
    if (res.user?.store) saveStoreProfileSync(res.user.store)
  }
  return res
}

export async function updateStoreProfileRequest(payload) {
  if (getState().backendConnected) {
    const res = await apiRequest('/api/store', {
      method: 'PUT',
      body: payload,
    })
    if (res?.store) {
      saveStoreProfileSync(res.store)
      return res.store
    }
    throw new ApiError('No se pudo actualizar el perfil del negocio.', 500)
  }
  const current = getStoredProfileSync() || {}
  const updated = { ...current, ...payload, updated_at: new Date().toISOString() }
  saveStoreProfileSync(updated)
  return updated
}

export async function changeOwnPasswordRequest(payload) {
  if (!getState().backendConnected) {
    throw new ApiError('El cambio de contraseña requiere conexión al servidor Kairo POS.', 503)
  }
  const res = await apiRequest('/api/auth/change-password', {
    method: 'POST',
    body: payload,
  })
  if (res?.token) setStoredToken(res.token)
  return res
}

export async function migrateLocalDataToServer() {
  if (!getState().backendConnected) return null
  const localData = await exportAllLocalDataSync()
  if (!localData || (!localData.products?.length && !localData.sales?.length)) {
    return null
  }
  try {
    return await apiRequest('/api/sync/migrate-local', {
      method: 'POST',
      body: localData,
    })
  } catch (err) {
    console.warn('No se pudo migrar datos locales al servidor:', err)
    return null
  }
}

export async function logoutSession() {
  if (getState().backendConnected) {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' })
    } catch {}
  }
  setStoredToken('')
  setActiveSessionSync(null)
}
