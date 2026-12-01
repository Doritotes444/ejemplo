/**
 * Cliente HTTP seguro para comunicación con el servidor Kairo POS.
 * Usa cookies de sesión HttpOnly (credentials: 'same-origin') y NO persiste tokens en localStorage.
 * Mantiene respaldo opcional únicamente en memoria de pestaña para compatibilidad con flujos SPA.
 */

const LEGACY_TOKEN_STORAGE_KEY = 'kairo_session_token'
let inMemoryToken = ''

// Limpiar cualquier token heredado de versiones anteriores en localStorage
try {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(LEGACY_TOKEN_STORAGE_KEY)
  }
} catch {
  // ignorar
}

export function getStoredToken() {
  return inMemoryToken
}

export function setStoredToken(token) {
  inMemoryToken = token ? String(token) : ''
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(LEGACY_TOKEN_STORAGE_KEY)
    }
  } catch {
    // ignorar
  }
}

export class ApiError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

export async function apiRequest(path, options = {}) {
  const method = String(options.method || 'GET').toUpperCase()
  const hasBody = options.body !== undefined && options.body !== null
  const headers = {
    Accept: 'application/json',
    ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    ...(inMemoryToken ? { Authorization: `Bearer ${inMemoryToken}` } : {}),
    ...(options.headers || {}),
  }

  const config = {
    method,
    headers,
    credentials: 'same-origin',
  }

  if (hasBody) {
    config.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body)
  }

  let response
  try {
    response = await fetch(path, config)
  } catch {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('kairo:backend-lost', {
          detail: {
            path,
            message:
              'Se perdió la comunicación con el servidor Kairo POS. Tu carrito está protegido; verifica tu conexión o el estado del servicio.',
          },
        })
      )
    }
    throw new ApiError(
      'Sin acceso al servidor Kairo POS. Tu carrito se conserva intacto; reintenta cuando el servidor responda.',
      503
    )
  }

  let data = null
  const text = await response.text()
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = null
    }
  }

  if (!response.ok) {
    if (response.status === 502 || response.status === 503 || response.status === 504) {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('kairo:backend-lost', {
            detail: {
              path,
              message:
                data?.error ||
                `El servidor central no está disponible temporalmente (HTTP ${response.status}). Tu carrito está protegido.`,
            },
          })
        )
      }
    }
    const errMessage = data?.error || `Error HTTP ${response.status}`
    if (
      response.status === 401 &&
      path !== '/api/auth/login' &&
      path !== '/api/auth/status' &&
      path !== '/api/auth/change-password'
    ) {
      setStoredToken('')
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('kairo:unauthorized', { detail: { message: errMessage } }))
      }
    }
    throw new ApiError(errMessage, response.status)
  }

  if (typeof window !== 'undefined' && path.startsWith('/api/')) {
    window.dispatchEvent(new CustomEvent('kairo:backend-restored'))
  }

  return data
}
