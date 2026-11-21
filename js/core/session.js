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
import { apiRequest, setStoredToken, getStoredToken, ApiError } from './api.js'

/**
 * Gestión de Autenticación, Google Auth, Onboarding de Tienda y Sesión
 * Conecta con el backend SQLite ACID /api/auth/* con respaldo local en localStorage.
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
    // Modo demo estático (ej. GitHub Pages): usar almacenamiento local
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
  try {
    const res = await apiRequest('/api/auth/setup', {
      method: 'POST',
      body: payload,
    })
    if (res?.token) {
      setStoredToken(res.token)
      setActiveSessionSync(res.user)
      if (res.user.store) {
        saveStoreProfileSync(res.user.store)
      }
      return {
        store_profile: res.user.store,
        user: res.user,
      }
    }
  } catch (err) {
    if (err instanceof ApiError) throw err
  }

  const { profile, user } = await registerStoreOnboarding(payload)
  return {
    store_profile: profile,
    user,
  }
}

export async function loginWithCredentials(username, password) {
  try {
    const res = await apiRequest('/api/auth/login', {
      method: 'POST',
      body: { username, password },
    })
    if (res?.token) {
      setStoredToken(res.token)
      setActiveSessionSync(res.user)
      if (res.user.store) {
        saveStoreProfileSync(res.user.store)
      }
      return { user: res.user }
    }
  } catch (err) {
    if (err instanceof ApiError) throw err
  }

  const user = await authenticateLocalUser(username, password)
  return { user }
}

export async function loginWithGooglePayload(googlePayload) {
  const res = await apiRequest('/api/auth/google', {
    method: 'POST',
    body: googlePayload,
  })
  if (res?.token) {
    setStoredToken(res.token)
    setActiveSessionSync(res.user)
    if (res.user?.store) {
      saveStoreProfileSync(res.user.store)
    }
  }
  return res
}

export async function completeGoogleRegistrationRequest(payload) {
  const res = await apiRequest('/api/auth/google/complete-registration', {
    method: 'POST',
    body: payload,
  })
  if (res?.token) {
    setStoredToken(res.token)
    setActiveSessionSync(res.user)
    if (res.user?.store) {
      saveStoreProfileSync(res.user.store)
    }
  }
  return res
}

export async function migrateLocalDataToServer() {
  const token = getStoredToken()
  if (!token) return null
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
  try {
    await apiRequest('/api/auth/logout', { method: 'POST' })
  } catch {}
  setStoredToken('')
  setActiveSessionSync(null)
}

