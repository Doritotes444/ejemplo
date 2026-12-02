import { getState, setState, showToast } from '../state.js'
import {
  loginWithCredentials,
  setupOwnerAccount,
  loginWithGooglePayload,
  completeGoogleRegistrationRequest,
} from '../core/session.js'
import { getTheme, toggleTheme } from '../core/theme.js'
import { escapeHTML } from '../utils/sanitize.js'
import { BRAND_WORDMARK, GOOGLE_ICON_SVG, icon } from './icons.js'
import { openDialog, closeDialog } from './dialog.js'

const GOOGLE_DRAFT_KEY_PREFIX = 'kairo_google_reg_draft_'

function openGoogleRegistrationModal(googleProfile, registrationTicket, onAuthenticated) {
  const email = googleProfile.email || ''
  const draftKey = `${GOOGLE_DRAFT_KEY_PREFIX}${email.toLowerCase()}`
  let draft = {}
  try {
    draft = JSON.parse(localStorage.getItem(draftKey) || '{}')
  } catch {}

  const initialStoreName = draft.store_name || ''
  const initialNit = draft.nit || ''
  const initialFullName = draft.full_name || googleProfile.full_name || googleProfile.name || ''
  const initialDoc = draft.owner_document || ''
  const initialAddress = draft.address || ''
  const initialNeighborhood = draft.neighborhood || ''
  const initialPhone = draft.phone || ''
  const initialCity = draft.city || ''

  openDialog({
    title: 'Completar Registro de Negocio (Kairo POS)',
    subtitle: `Hola ${initialFullName}. Cuenta vinculada: ${email}. Completa los datos de tu establecimiento.`,
    maxWidth: '580px',
    bodyHTML: `
      <form id="google-complete-reg-form" class="form-stack">
        <div id="google-reg-error" class="alert-error" role="alert" hidden></div>

        <div class="form-row-2">
          <div class="form-field">
            <label for="greg-store-name">Nombre del establecimiento *</label>
            <input id="greg-store-name" name="store_name" type="text" required minlength="2" placeholder="Ej. Minimarket Los Pinos" value="${escapeHTML(initialStoreName)}" autofocus />
          </div>
          <div class="form-field">
            <label for="greg-nit">NIT o Identificación *</label>
            <input id="greg-nit" name="nit" type="text" required minlength="4" placeholder="Ej. 901.884.220-1" value="${escapeHTML(initialNit)}" />
          </div>
        </div>

        <div class="form-row-2">
          <div class="form-field">
            <label for="greg-owner-name">Nombre del propietario *</label>
            <input id="greg-owner-name" name="full_name" type="text" required minlength="2" value="${escapeHTML(initialFullName)}" />
          </div>
          <div class="form-field">
            <label for="greg-doc">Documento (C.C.) *</label>
            <input id="greg-doc" name="owner_document" type="text" required minlength="5" placeholder="Ej. 1018449201" value="${escapeHTML(initialDoc)}" />
          </div>
        </div>

        <div class="form-row-2">
          <div class="form-field">
            <label for="greg-phone">Teléfono / WhatsApp</label>
            <input id="greg-phone" name="phone" type="tel" placeholder="Ej. 3001234567" value="${escapeHTML(initialPhone)}" />
          </div>
          <div class="form-field">
            <label for="greg-city">Ciudad</label>
            <input id="greg-city" name="city" type="text" placeholder="Ej. Bogotá" value="${escapeHTML(initialCity)}" />
          </div>
        </div>

        <div class="form-row-2">
          <div class="form-field">
            <label for="greg-address">Dirección del local *</label>
            <input id="greg-address" name="address" type="text" required minlength="4" placeholder="Ej. Calle 53 # 14-30 Local 2" value="${escapeHTML(initialAddress)}" />
          </div>
          <div class="form-field">
            <label for="greg-neighborhood">Barrio *</label>
            <input id="greg-neighborhood" name="neighborhood" type="text" required minlength="2" placeholder="Ej. Galerías" value="${escapeHTML(initialNeighborhood)}" />
          </div>
        </div>

        <div class="form-field">
          <label>Cuenta de Google vinculada</label>
          <input type="text" value="${escapeHTML(email)}" disabled class="input-disabled mono" />
        </div>

        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" id="btn-cancel-google-reg">Cancelar</button>
          <button type="submit" class="btn btn-primary" id="btn-submit-google-reg">
            ${icon('check', 16)}
            <span>Crear Establecimiento y Entrar</span>
          </button>
        </div>
      </form>
    `,
    onMount(modal) {
      const form = modal.querySelector('#google-complete-reg-form')
      const errorEl = modal.querySelector('#google-reg-error')
      const btnSubmit = modal.querySelector('#btn-submit-google-reg')

      function saveDraft() {
        const d = {
          store_name: modal.querySelector('#greg-store-name')?.value || '',
          nit: modal.querySelector('#greg-nit')?.value || '',
          full_name: modal.querySelector('#greg-owner-name')?.value || '',
          owner_document: modal.querySelector('#greg-doc')?.value || '',
          phone: modal.querySelector('#greg-phone')?.value || '',
          city: modal.querySelector('#greg-city')?.value || '',
          address: modal.querySelector('#greg-address')?.value || '',
          neighborhood: modal.querySelector('#greg-neighborhood')?.value || '',
        }
        try {
          localStorage.setItem(draftKey, JSON.stringify(d))
        } catch {}
      }

      modal.querySelectorAll('input').forEach((input) => input.addEventListener('input', saveDraft))
      modal.querySelector('#btn-cancel-google-reg')?.addEventListener('click', () => closeDialog())

      form?.addEventListener('submit', async (e) => {
        e.preventDefault()
        errorEl.hidden = true
        btnSubmit.disabled = true
        btnSubmit.textContent = 'Creando negocio...'

        const payload = {
          registration_ticket: registrationTicket || '',
          google_sub: googleProfile.google_sub || googleProfile.sub,
          google_email: email,
          full_name: modal.querySelector('#greg-owner-name')?.value.trim(),
          store_name: modal.querySelector('#greg-store-name')?.value.trim(),
          nit: modal.querySelector('#greg-nit')?.value.trim(),
          owner_name: modal.querySelector('#greg-owner-name')?.value.trim(),
          owner_document: modal.querySelector('#greg-doc')?.value.trim(),
          phone: modal.querySelector('#greg-phone')?.value.trim(),
          city: modal.querySelector('#greg-city')?.value.trim(),
          address: modal.querySelector('#greg-address')?.value.trim(),
          neighborhood: modal.querySelector('#greg-neighborhood')?.value.trim(),
        }

        try {
          const res = await completeGoogleRegistrationRequest(payload)
          try {
            localStorage.removeItem(draftKey)
          } catch {}
          closeDialog()
          setState({
            initialized: true,
            user: res.user,
            storeProfile: res.user.store,
          })
          showToast('ok', `Negocio "${res.user.store?.store_name}" registrado correctamente.`, 5000)
          await onAuthenticated(res.user)
        } catch (err) {
          errorEl.textContent = err.message || 'Error al completar el registro del negocio.'
          errorEl.hidden = false
          btnSubmit.disabled = false
          btnSubmit.textContent = 'Crear Establecimiento y Entrar'
        }
      })
    },
  })
}

function openGoogleIdentityPrompt(onAuthenticated) {
  const st = getState()
  const clientId =
    st.googleClientId ||
    (typeof window !== 'undefined' && window.KAIRO_GOOGLE_CLIENT_ID) ||
    ''
  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : ''
  const isRealGisConfigured = Boolean(clientId)

  openDialog({
    title: 'Continuar con Google',
    subtitle: isRealGisConfigured
      ? 'Autenticación oficial mediante Google Identity Services (OAuth 2.0).'
      : 'Entorno local sin GOOGLE_CLIENT_ID configurado: modo de evaluación local controlado.',
    maxWidth: '480px',
    bodyHTML: `
      <div class="google-auth-chooser">
        <div
          id="google-oauth-mode-banner"
          class="google-mode-banner ${isRealGisConfigured ? 'is-real' : 'is-sim'}"
          data-oauth-mode="${isRealGisConfigured ? 'google_gis_real' : 'simulated_test'}"
        >
          <div class="google-mode-head">
            <strong>${isRealGisConfigured ? 'Google OAuth 2.0 Activo (GIS)' : 'Modo Evaluación Local (Sin GOOGLE_CLIENT_ID)'}</strong>
            <span class="status-badge ${isRealGisConfigured ? 'badge-success' : 'badge-neutral'} mono">${isRealGisConfigured ? 'GIS OAuth 2.0' : 'LOCAL-DEV'}</span>
          </div>
          <p class="google-mode-desc">
            ${
              isRealGisConfigured
                ? `Cliente verificado para el origen ${escapeHTML(currentOrigin)}. Inicia sesión con el botón oficial de Google.`
                : `Define GOOGLE_CLIENT_ID en el servidor y autoriza ${escapeHTML(currentOrigin)} para activar OAuth 2.0 real en producción.`
            }
          </p>
        </div>

        ${
          isRealGisConfigured
            ? `<div id="google-gis-button-container" class="google-gis-slot"></div>`
            : `
          <p class="section-micro-label">Cuentas locales de prueba (solo visibles sin GOOGLE_CLIENT_ID)</p>
          <button type="button" class="google-account-tile" data-google-email="ana.rojas@gmail.com" data-google-name="Ana María Rojas" data-google-sub="g_sub_anarojas_01">
            <div class="google-avatar-circle">AR</div>
            <div class="google-account-info">
              <strong>Ana María Rojas</strong>
              <span>ana.rojas@gmail.com</span>
            </div>
            ${icon('chevronDown', 14, 'tile-arrow-icon')}
          </button>

          <button type="button" class="google-account-tile" data-google-email="carlos.mendoza@gmail.com" data-google-name="Carlos Mendoza" data-google-sub="g_sub_carlosmendoza_02">
            <div class="google-avatar-circle">CM</div>
            <div class="google-account-info">
              <strong>Carlos Mendoza</strong>
              <span>carlos.mendoza@gmail.com</span>
            </div>
            ${icon('chevronDown', 14, 'tile-arrow-icon')}
          </button>

          <div class="auth-divider"><span>o usar correo de prueba local</span></div>

          <form id="google-custom-account-form" class="form-stack">
            <div class="form-field">
              <label for="custom-google-email">Correo electrónico</label>
              <input id="custom-google-email" type="email" required placeholder="nombre@gmail.com" />
            </div>
            <div class="form-field">
              <label for="custom-google-name">Nombre completo</label>
              <input id="custom-google-name" type="text" required placeholder="Tu nombre y apellido" />
            </div>
            <button type="submit" class="btn btn-outline btn-block" id="btn-custom-google-submit">
              ${GOOGLE_ICON_SVG}
              <span>Continuar en modo evaluación</span>
            </button>
          </form>
        `
        }
      </div>
    `,
    onMount(modal) {
      async function processAuthResult(res) {
        if (res.registered && res.user) {
          setState({
            user: res.user,
            storeProfile: res.user.store,
            initialized: true,
          })
          showToast('ok', `Sesión iniciada con Google (${res.user.full_name}).`, 4500)
          await onAuthenticated(res.user)
        } else if (res.needs_registration) {
          openGoogleRegistrationModal(
            res.google_profile,
            res.registration_ticket || '',
            onAuthenticated
          )
        }
      }

      async function triggerGoogleCredentialToken(credentialJwt) {
        closeDialog()
        try {
          const res = await loginWithGooglePayload({ credential: credentialJwt })
          await processAuthResult(res)
        } catch (err) {
          showToast('error', err.message || 'No se pudo verificar la credencial JWT de Google.')
        }
      }

      async function triggerGoogleLogin(email, name, sub) {
        closeDialog()
        try {
          const res = await loginWithGooglePayload({
            email,
            name,
            sub: sub || `g_sub_${email.replace(/[^a-zA-Z0-9]/g, '_')}`,
          })
          await processAuthResult(res)
        } catch (err) {
          showToast('error', err.message || 'No se pudo autenticar con Google.')
        }
      }

      if (typeof window !== 'undefined') {
        window.handleGoogleCredentialResponse = (response) => {
          if (response?.credential) triggerGoogleCredentialToken(response.credential)
        }
      }

      if (isRealGisConfigured && typeof window !== 'undefined') {
        const mountGisBtn = () => {
          const container = modal.querySelector('#google-gis-button-container')
          if (window.google?.accounts?.id && container) {
            window.google.accounts.id.initialize({
              client_id: clientId,
              callback: window.handleGoogleCredentialResponse,
            })
            window.google.accounts.id.renderButton(container, {
              theme: getTheme() === 'dark' ? 'filled_black' : 'outline',
              size: 'large',
              width: 360,
              text: 'continue_with',
            })
          }
        }
        if (window.google?.accounts?.id) {
          mountGisBtn()
        } else if (!document.querySelector('#google-gsi-client-script')) {
          const script = document.createElement('script')
          script.id = 'google-gsi-client-script'
          script.src = 'https://accounts.google.com/gsi/client'
          script.async = true
          script.defer = true
          script.onload = mountGisBtn
          document.head.appendChild(script)
        }
      }

      modal.querySelectorAll('[data-google-email]').forEach((tile) => {
        tile.addEventListener('click', () => {
          triggerGoogleLogin(
            tile.getAttribute('data-google-email'),
            tile.getAttribute('data-google-name'),
            tile.getAttribute('data-google-sub')
          )
        })
      })

      modal.querySelector('#google-custom-account-form')?.addEventListener('submit', (e) => {
        e.preventDefault()
        const email = modal.querySelector('#custom-google-email')?.value.trim()
        const name = modal.querySelector('#custom-google-name')?.value.trim()
        if (email && name) triggerGoogleLogin(email, name, null)
      })
    },
  })
}

export function renderAuthScreen(container, onAuthenticated) {
  const st = getState()
  const isSetup = !st.initialized
  const currentTheme = getTheme()
  const store = st.storeProfile

  container.innerHTML = `
    <div class="auth-layout">
      <header class="auth-topbar liquid-glass-bar">
        <a href="../?stay=1" class="brand-lockup" title="Volver al sitio principal de Kairo">
          ${BRAND_WORDMARK}
        </a>
        <div class="header-right">
          <a href="../?stay=1" class="btn btn-ghost btn-sm">Inicio Kairo</a>
          <button
            type="button"
            id="auth-theme-toggle"
            class="btn-icon"
            aria-label="Alternar tema visual claro u oscuro"
            title="Cambiar modo claro / oscuro"
          >
            ${currentTheme === 'dark' ? icon('sun', 16) : icon('moon', 16)}
          </button>
        </div>
      </header>

      <main class="auth-main ${isSetup ? 'auth-main-setup' : 'auth-main-login'}">
        <aside class="auth-identity" aria-label="Kairo">
          ${BRAND_WORDMARK}
          <p>Punto de venta<br />e inventario</p>
        </aside>
        <section class="auth-card ${isSetup ? 'auth-card-wide' : ''}" aria-labelledby="auth-heading">
          <div class="auth-card-header">
            ${!isSetup && store?.store_name ? `<p class="auth-store">${escapeHTML(store.store_name)}</p>` : ''}
            <h1 id="auth-heading">${isSetup ? 'Configura tu negocio' : 'Iniciar sesión'}</h1>
            <p class="auth-description">
              ${
                isSetup
                  ? 'Crea tu cuenta de Dueño y comienza con un catálogo limpio, listo para operar en computador y celular.'
                  : `${escapeHTML(store?.address || 'Terminal POS e Inventario')}${store?.neighborhood ? ` · ${escapeHTML(store.neighborhood)}` : ''}${store?.nit ? ` · NIT ${escapeHTML(store.nit)}` : ''}`
              }
            </p>
          </div>

          ${
            st.backendConnectionLost
              ? `
            <div class="alert-error" id="backend-connection-error-banner" role="alert" style="margin-bottom:14px;">
              <strong>Sin acceso al servidor Kairo POS:</strong>
              <span>${escapeHTML(st.backendConnectionError || 'Verifica que el servicio esté en ejecución.')}</span>
            </div>
          `
              : !st.backendConnected
                ? `
            <div class="callout-card" id="static-demo-banner" style="margin-bottom:14px;">
              <strong style="font-size:var(--text-xs); text-transform:uppercase; color:var(--warning);">Modo Demo Local (Sin Servidor Compartido)</strong>
              <p style="font-size:var(--text-xs); margin-top:4px; color:var(--text-secondary);">
                Los datos se guardan únicamente en este navegador. Conecta el servidor Kairo POS para sincronizar caja y celular en tiempo real.
              </p>
            </div>
          `
                : ''
          }

          ${
            st.backendConnected
              ? `
            <div class="google-auth-entry-block">
              <button
                type="button"
                class="btn btn-outline btn-block btn-google-official"
                id="btn-continue-google"
                aria-label="Continuar con Google"
              >
                ${GOOGLE_ICON_SVG}
                <span>Continuar con Google</span>
              </button>
              <div class="auth-divider"><span>o con usuario y contraseña</span></div>
            </div>
          `
              : ''
          }

          ${
            isSetup
              ? `
              <form id="setup-form" class="form-stack" autocomplete="off">
                <div class="form-row-2">
                  <div class="form-field">
                    <label for="setup-store-name">Nombre del local *</label>
                    <input id="setup-store-name" name="store_name" type="text" required minlength="2" placeholder="Ej. Minimarket El Vecino" autofocus />
                  </div>
                  <div class="form-field">
                    <label for="setup-nit">NIT o Cédula *</label>
                    <input id="setup-nit" name="nit" type="text" required minlength="4" placeholder="Ej. 901.482.310-4" />
                  </div>
                </div>

                <div class="form-row-2">
                  <div class="form-field">
                    <label for="setup-fullname">Nombre del dueño *</label>
                    <input id="setup-fullname" name="full_name" type="text" required minlength="2" placeholder="Ej. Carlos Mendoza" />
                  </div>
                  <div class="form-field">
                    <label for="setup-doc">Documento (C.C.)</label>
                    <input id="setup-doc" name="owner_document" type="text" placeholder="Ej. 1020784512" />
                  </div>
                </div>

                <div class="form-row-2">
                  <div class="form-field">
                    <label for="setup-phone">Teléfono / WhatsApp</label>
                    <input id="setup-phone" name="phone" type="tel" placeholder="Ej. 3001234567" />
                  </div>
                  <div class="form-field">
                    <label for="setup-city">Ciudad</label>
                    <input id="setup-city" name="city" type="text" placeholder="Ej. Bogotá" />
                  </div>
                </div>

                <div class="form-row-2">
                  <div class="form-field">
                    <label for="setup-address">Dirección del local *</label>
                    <input id="setup-address" name="address" type="text" required minlength="4" placeholder="Ej. Calle 45 # 18-22" />
                  </div>
                  <div class="form-field">
                    <label for="setup-neighborhood">Barrio *</label>
                    <input id="setup-neighborhood" name="neighborhood" type="text" required minlength="2" placeholder="Ej. Chapinero" />
                  </div>
                </div>

                <div class="fieldset-box">
                  <div class="fieldset-title">Credenciales de Administración (Dueño)</div>
                  <div class="form-row-2">
                    <div class="form-field">
                      <label for="setup-username">Usuario Dueño *</label>
                      <input id="setup-username" name="username" type="text" required minlength="3" placeholder="ej. carlos_dueno" />
                    </div>
                    <div class="form-field">
                      <label for="setup-password">Contraseña *</label>
                      <input id="setup-password" name="password" type="password" required minlength="8" placeholder="Mínimo 8 caracteres" />
                    </div>
                  </div>
                </div>

                <div id="auth-error" class="alert-error" role="alert" hidden></div>

                <button type="submit" id="setup-submit-btn" class="btn btn-primary btn-block">
                  Crear Tienda e Ingresar
                </button>
              </form>
            `
              : `
              <form id="login-form" class="form-stack" autocomplete="on">
                <div class="form-field">
                  <label for="login-username">Usuario</label>
                  <input id="login-username" autocomplete="username" name="username" type="text" required placeholder="Ingresa tu usuario" autofocus />
                </div>

                <div class="form-field">
                  <label for="login-password">Contraseña</label>
                  <input id="login-password" autocomplete="current-password" name="password" type="password" required placeholder="••••••••" />
                </div>

                <div id="auth-error" class="alert-error" role="alert" hidden></div>

                <button type="submit" id="login-submit-btn" class="btn btn-primary btn-block">
                  Acceder al Panel
                </button>
              </form>
            `
          }
        </section>
      </main>
    </div>
  `

  // Alternar tema SIN destruir lo que el usuario está escribiendo en el formulario
  const themeBtn = container.querySelector('#auth-theme-toggle')
  themeBtn?.addEventListener('click', () => {
    const nextTheme = toggleTheme()
    themeBtn.innerHTML = nextTheme === 'dark' ? icon('sun', 16) : icon('moon', 16)
  })

  container.querySelector('#btn-continue-google')?.addEventListener('click', () => {
    openGoogleIdentityPrompt(onAuthenticated)
  })

  const errorBox = container.querySelector('#auth-error')
  function displayError(msg) {
    if (!errorBox) return
    errorBox.textContent = msg
    errorBox.hidden = false
  }

  if (isSetup) {
    const setupForm = container.querySelector('#setup-form')
    const submitBtn = container.querySelector('#setup-submit-btn')

    setupForm?.addEventListener('submit', async (e) => {
      e.preventDefault()
      errorBox.hidden = true
      submitBtn.disabled = true
      submitBtn.textContent = 'Creando tienda...'
      try {
        const res = await setupOwnerAccount({
          nit: container.querySelector('#setup-nit')?.value.trim(),
          owner_name: container.querySelector('#setup-fullname')?.value.trim(),
          full_name: container.querySelector('#setup-fullname')?.value.trim(),
          owner_document: container.querySelector('#setup-doc')?.value.trim(),
          store_name: container.querySelector('#setup-store-name')?.value.trim(),
          phone: container.querySelector('#setup-phone')?.value.trim(),
          city: container.querySelector('#setup-city')?.value.trim(),
          address: container.querySelector('#setup-address')?.value.trim(),
          neighborhood: container.querySelector('#setup-neighborhood')?.value.trim(),
          username: container.querySelector('#setup-username')?.value.trim(),
          password: container.querySelector('#setup-password')?.value || '',
        })
        setState({
          initialized: true,
          storeProfile: res.store_profile,
          user: res.user,
        })
        await onAuthenticated(res.user)
      } catch (err) {
        displayError(err.message || 'No se pudo completar el registro de la tienda.')
        submitBtn.disabled = false
        submitBtn.textContent = 'Crear Tienda e Ingresar'
      }
    })
  } else {
    const loginForm = container.querySelector('#login-form')
    const submitBtn = container.querySelector('#login-submit-btn')

    loginForm?.addEventListener('submit', async (e) => {
      e.preventDefault()
      errorBox.hidden = true
      const username = container.querySelector('#login-username')?.value.trim()
      const password = container.querySelector('#login-password')?.value || ''

      submitBtn.disabled = true
      submitBtn.textContent = 'Verificando...'
      try {
        const res = await loginWithCredentials(username, password)
        setState({ user: res.user })
        await onAuthenticated(res.user)
      } catch (err) {
        displayError(err.message || 'Credenciales inválidas.')
        submitBtn.disabled = false
        submitBtn.textContent = 'Acceder al Panel'
      }
    })
  }
}
