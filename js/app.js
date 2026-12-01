import { initTheme } from './core/theme.js'
import { initLiquidGlass } from './core/liquidGlass.js'
import { isOwner } from './core/permissions.js'
import { initRouter, parseCurrentRoute, navigateTo } from './core/router.js'
import { fetchAuthStatus } from './core/session.js'
import { setStoredToken } from './core/api.js'
import {
  getUISettingsSync,
  generateSystemAlertsSync,
  setActiveSessionSync,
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
import { fetchReviews } from './services/reviews.js'
import { renderAppShell, bindKeyboardShortcuts } from './ui/shell.js'

/**
 * Inicializador Principal de Kairo POS & Inventario en /app/.
 */

let refreshInFlight = false

export async function refreshAllData(options = {}) {
  const st = getState()
  if (!st.user) return
  if (refreshInFlight && !options.force) return
  refreshInFlight = true

  try {
    // Guardar posición de scroll antes de refrescar
    const mainEl = typeof document !== 'undefined' ? document.querySelector('.app-main') : null
    const catalogScrollEl =
      typeof document !== 'undefined' ? document.querySelector('.pos-catalog-scroll') : null
    const savedMainScroll = mainEl ? mainEl.scrollTop : 0
    const savedCatalogScroll = catalogScrollEl ? catalogScrollEl.scrollTop : 0

    const owner = isOwner(st.user)
    const [categories, products, reviews, shiftsData] = await Promise.all([
      fetchCategories(),
      fetchProducts(owner),
      fetchReviews(),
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
        fetchInventoryMovements({
          product_id: st.kardexProductFilter,
          movement_type: st.kardexTypeFilter,
          date_from: st.kardexDateFrom,
          date_to: st.kardexDateTo,
        }),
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
      patch.salesSummary = salesData.summary || st.salesSummary
      patch.users = users

      generateSystemAlertsSync({
        products,
        lots: patch.lots || [],
        user: st.user,
      })
    }

    setState(patch, false)
    const cartAdjusted = syncCartWithProducts(products)
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null
    const activeTag = activeEl?.tagName?.toLowerCase() || ''
    const isEditingFormInput =
      Boolean(options.preserveFormFocus) &&
      (activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select') &&
      Boolean(activeEl?.closest?.('form'))
    setState({ cart: getState().cart }, !isEditingFormInput)

    if (cartAdjusted) {
      showToast(
        'info',
        'El carrito se ajustó automáticamente al stock disponible más reciente.',
        5000,
        { title: 'Stock actualizado' }
      )
    }

    // Restaurar scroll suavemente
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        const nextMain = document.querySelector('.app-main')
        const nextCatalog = document.querySelector('.pos-catalog-scroll')
        if (nextMain && savedMainScroll > 0) nextMain.scrollTop = savedMainScroll
        if (nextCatalog && savedCatalogScroll > 0) nextCatalog.scrollTop = savedCatalogScroll
      })
    }
  } finally {
    refreshInFlight = false
  }
}

function shouldSkipBackgroundRefresh() {
  if (typeof document === 'undefined') return true
  if (document.hidden) return true
  const activeTag = document.activeElement?.tagName?.toLowerCase() || ''
  if (activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select') return true
  if (document.querySelector('.dialog-backdrop')) return true
  if (document.querySelector('#pos-50vh-reader-box video')) return true
  const st = getState()
  if (st.mobileTicketOpen || st.mobileMenuOpen || st.notificationsOpen) return true
  return false
}

async function handleAuthenticated(user) {
  const initialRoute = isOwner(user) ? parseCurrentRoute() : 'pos'
  setState(
    {
      initialized: true,
      user,
      storeProfile: user?.store || getState().storeProfile,
      route: initialRoute,
      cart: [],
      saleDiscount: '',
      saleTaxRate: 0,
      mixedCashAmount: '',
      transferVerification: null,
    },
    false
  )
  navigateTo(initialRoute, true)
  await refreshAllData({ force: true })
}

function handleLogout(reasonMessage = '') {
  setStoredToken('')
  setActiveSessionSync(null)
  setState({
    user: null,
    cart: [],
    route: 'pos',
    lastCompletedSale: null,
    transferVerification: null,
    mobileTicketOpen: false,
    mobileMenuOpen: false,
    notificationsOpen: false,
  })
  if (reasonMessage) {
    showToast('error', reasonMessage, 0, { title: 'Sesión finalizada' })
  }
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
  initLiquidGlass()
  const ui = getUISettingsSync()
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute(
      'data-density',
      ui.compactDensity ? 'compact' : 'comfortable'
    )
    document.documentElement.setAttribute(
      'data-reduced-transparency',
      ui.reducedTransparency ? 'true' : 'false'
    )
  }

  const root = document.getElementById('app')
  const renderNow = () => {
    renderAppShell(root, {
      onAuthenticated: handleAuthenticated,
      onLogout: () => handleLogout(),
      refreshAll: () => refreshAllData({ force: true }),
    })
  }

  // Pintado inicial inmediato (evita pantalla blanca durante fetchAuthStatus)
  renderNow()
  subscribe(renderNow)

  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => {
      setState({ isOnline: true })
      showToast('ok', 'Conexión a internet restablecida. Ya puedes registrar ventas con el servidor.')
      refreshAllData({ force: true }).catch(() => {})
    })
    window.addEventListener('offline', () => {
      setState({ isOnline: false })
      showToast(
        'error',
        'Sin conexión a internet. Tu carrito se conserva intacto; las ventas requieren confirmación del servidor.'
      )
    })
    window.addEventListener('kairo:unauthorized', (e) => {
      const cur = getState()
      if (cur.user) {
        handleLogout(
          e?.detail?.message ||
            'Tu sesión expiró o fue revocada. Inicia sesión nuevamente para continuar.'
        )
      }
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

    // Adaptación al teclado virtual móvil vía visualViewport
    if (window.visualViewport) {
      const syncViewportHeight = () => {
        const vv = window.visualViewport
        if (!vv) return
        document.documentElement.style.setProperty('--vvh', `${Math.round(vv.height)}px`)
        const keyboardOpen = window.innerHeight - vv.height > 140
        document.documentElement.classList.toggle('keyboard-open', keyboardOpen)
      }
      window.visualViewport.addEventListener('resize', syncViewportHeight)
      syncViewportHeight()
    }

    // Sincronización automática segura al recuperar foco y cada 15s (nunca destruye cámara, selects ni scroll)
    window.addEventListener('focus', () => {
      const cur = getState()
      if (cur.user && cur.backendConnected && cur.isOnline !== false && !shouldSkipBackgroundRefresh()) {
        refreshAllData().catch(() => {})
      }
    })

    setInterval(() => {
      const cur = getState()
      if (cur.user && cur.backendConnected && cur.isOnline !== false && !shouldSkipBackgroundRefresh()) {
        refreshAllData().catch(() => {})
      }
    }, 15000)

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

  initRouter((route) => {
    if (route === 'settings') return
    refreshAllData({ force: true, preserveFormFocus: true }).catch(() => {})
  })
  bindKeyboardShortcuts(() => refreshAllData({ force: true }))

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
