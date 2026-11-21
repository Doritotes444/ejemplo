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

export async function fetchAuthStatus() {
  try {
    const res = await apiRequest('/api/auth/status')
    if (res && typeof res.initialized === 'boolean') {
      const activeUser = res.user
      const profile = activeUser?.store || (res.initialized ? getStoredProfileSync() || { store_name: 'Tienda Kairo Central' } : null)
      if (profile) {
        saveStoreProfileSync(profile)
      }
      if (activeUser) {
        setActiveSessionSync(activeUser)
      }
      return {
        backend_connected: true,
        initialized: res.initialized,
        needs_setup: !res.initialized,
        store_profile: profile,
        user: activeUser,
      }
    }
  } catch (err) {
    // Servidor no disponible o modo estático: usar almacenamiento local
  }

  const profile = getStoredProfileSync()
  const activeUser = getActiveSessionSync()
  if (profile) {
    await ensureBaseCategories()
  }
  return {
    backend_connected: false,
    initialized: Boolean(profile),
    needs_setup: !profile,
    store_profile: profile,
    user: activeUser ? { ...activeUser, store: profile } : null,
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

