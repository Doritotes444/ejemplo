import { initTheme } from './core/theme.js'
import { isOwner } from './core/permissions.js'
import { initRouter, parseCurrentRoute, navigateTo } from './core/router.js'
import { fetchAuthStatus } from './core/session.js'
import {
  getPrivateReviewsLocal,
  getUISettingsSync,
  generateSystemAlertsSync,
} from './core/localStore.js'
import {
  getState,
  setState,
  subscribe,
  syncCartWithProducts,
  showToast,
} from './state.js'
import { fetchCategories, fetchProducts } from './services/products.js'
import { fetchLots } from './services/lots.js'
import { fetchInventoryMovements } from './services/inventory.js'
import { fetchSales } from './services/sales.js'
import { fetchUsers } from './services/users.js'
import { fetchCashShifts } from './services/shifts.js'
import { renderAppShell, bindKeyboardShortcuts } from './ui/shell.js'

/**
 * Inicializador Principal de TiendApp POS & Inventario en /app/.
 */

export async function refreshAllData() {
  const st = getState()
  if (!st.user) return

  const owner = isOwner(st.user)
  const [categories, products, reviews, shiftsData] = await Promise.all([
    fetchCategories(),
    fetchProducts(owner),
    getPrivateReviewsLocal(),
    fetchCashShifts(),
  ])

  const patch = {
    categories,
    products,
    reviews,
    activeShift: shiftsData?.active_shift || null,
    shiftHistory: shiftsData?.history || [],
  }

  if (owner) {
    const [lots, movements, salesData, users] = await Promise.all([
      fetchLots(),
      fetchInventoryMovements(),
      fetchSales({
        date_from: st.salesFilterFrom,
        date_to: st.salesFilterTo,
        user_id: st.salesFilterUser,
        product_id: st.salesFilterProduct,
        payment_method: st.salesFilterMethod,
      }),
      fetchUsers(),
    ])
    patch.lots = lots
    patch.movements = movements
    patch.sales = salesData.sales || []
    patch.salesSummary = salesData.summary
    patch.users = users

    generateSystemAlertsSync({
      products,
      lots: patch.lots || [],
      user: st.user,
    })
  }

  setState(patch, false)
  syncCartWithProducts(products)
  setState({ cart: getState().cart }, true)
}


async function handleAuthenticated(user) {
  const initialRoute = isOwner(user) ? parseCurrentRoute() : 'pos'
  setState(
    {
      initialized: true,
      user,
      route: initialRoute,
      cart: [],
    },
    false
  )
  navigateTo(initialRoute, true)
  await refreshAllData()
}

function handleLogout() {
  setState({
    user: null,
    cart: [],
    route: 'pos',
    lastCompletedSale: null,
  })
}

let deferredInstallPrompt = null

export async function triggerPWAInstallPrompt() {
  if (!deferredInstallPrompt) return false
  try {
    deferredInstallPrompt.prompt()
    await deferredInstallPrompt.userChoice
    deferredInstallPrompt = null
    setState({ pwaInstallPromptAvailable: false })
    return true
  } catch {
    return false
  }
}

async function bootstrap() {
  initTheme()
  const ui = getUISettingsSync()
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute(
      'data-density',
      ui.compactDensity ? 'compact' : 'comfortable'
    )
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => {
      setState({ isOnline: true })
      showToast('ok', 'Conexión a internet restablecida. Ya puedes registrar ventas con el servidor.')
      refreshAllData().catch(() => {})
    })
    window.addEventListener('offline', () => {
      setState({ isOnline: false })
      showToast(
        'error',
        'Sin conexión a internet. Tu carrito se conserva intacto; las ventas requieren confirmación del servidor.'
      )
    })
    window.addEventListener('kairo:backend-lost', (e) => {
      const cur = getState()
      if (cur.backendConnected) {
        const msg =
          e?.detail?.message ||
          'Se perdió la comunicación con el servidor Kairo POS. Tu carrito está protegido.'
        setState({
          backendConnectionLost: true,
          backendConnectionError: msg,
        })
      }
    })
    window.addEventListener('kairo:backend-restored', () => {
      const cur = getState()
      if (cur.backendConnectionLost) {
        setState({
          backendConnectionLost: false,
          backendConnectionError: '',
        })
      }
    })
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault()
      deferredInstallPrompt = e
      setState({ pwaInstallPromptAvailable: true })
    })

    // Sincronización automática multidispositivo al recuperar foco y cada 6s en segundo plano
    window.addEventListener('focus', () => {
      const cur = getState()
      if (cur.user && cur.backendConnected && cur.isOnline !== false) {
        const activeTag = document.activeElement?.tagName?.toLowerCase() || ''
        if (
          activeTag !== 'input' &&
          activeTag !== 'textarea' &&
          !document.querySelector('.dialog-backdrop')
        ) {
          refreshAllData().catch(() => {})
        }
      }
    })

    setInterval(() => {
      const cur = getState()
      if (cur.user && cur.backendConnected && cur.isOnline !== false) {
        const activeTag = document.activeElement?.tagName?.toLowerCase() || ''
        if (
          activeTag !== 'input' &&
          activeTag !== 'textarea' &&
          !document.querySelector('.dialog-backdrop')
        ) {
          refreshAllData().catch(() => {})
        }
      }
    }, 6000)

    if ('serviceWorker' in navigator) {
      try {
        const swUrl = new URL('../sw.js', window.location.href).pathname
        const swScope = new URL('../', window.location.href).pathname
        navigator.serviceWorker.register(swUrl, { scope: swScope }).catch(() => {})
      } catch {
        navigator.serviceWorker.register('../sw.js').catch(() => {})
      }
    }
  }

  const root = document.getElementById('app')
  subscribe(() => {
    renderAppShell(root, {
      onAuthenticated: handleAuthenticated,
      onLogout: handleLogout,
      refreshAll: refreshAllData,
    })
  })

  initRouter(() => {
    refreshAllData().catch(() => {})
  })
  bindKeyboardShortcuts(refreshAllData)

  try {
    const status = await fetchAuthStatus()
    const urlParams = new URLSearchParams(window.location.search)
    const modeParam = urlParams.get('mode')

    setState(
      {
        booting: false,
        backendConnected: Boolean(status.backend_connected),
        backendConnectionLost: Boolean(status.backend_lost),
        backendConnectionError: status.backend_error || '',
        googleClientId: status.google_client_id || '',
        googleOAuthMode: status.google_oauth_mode || 'simulated_test',
        initialized: Boolean(status.initialized),
        storeProfile: status.store_profile || null,
        user: modeParam === 'login' ? null : status.user || null,
      },
      false
    )

    if (status.user && modeParam !== 'login') {
      await handleAuthenticated(status.user)
    } else {
      setState({ booting: false }, true)
    }
  } catch (err) {
    setState({ booting: false }, true)
    showToast('error', err.message || 'No se pudo inicializar el entorno local.')
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap)
  } else {
    bootstrap()
  }
}
