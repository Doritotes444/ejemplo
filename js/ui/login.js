import { getState, setState, showToast } from '../state.js'
import {
  loginWithCredentials,
  setupOwnerAccount,
  loginWithGooglePayload,
  completeGoogleRegistrationRequest,
} from '../core/session.js'
import { getTheme, toggleTheme } from '../core/theme.js'
import { BRAND_LOGO_SVG, GOOGLE_ICON_SVG, icon } from './icons.js'
import { openDialog, closeDialog } from './dialog.js'

function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const GOOGLE_DRAFT_KEY_PREFIX = 'kairo_google_reg_draft_'

/**
 * Abre el diálogo de registro obligatorio de negocio para cuentas de Google primerizas.
 * Restaura borrador previo si el usuario había abandonado el formulario.
 */
function openGoogleRegistrationModal(googleProfile, onAuthenticated) {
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

  openDialog({
    title: 'Completar Registro de Negocio (Kairo POS)',
    subtitle: `Hola ${escapeHTML(initialFullName)}. Tu cuenta de Google (${escapeHTML(email)}) está verificada. Define los datos mínimos de tu establecimiento.`,
    maxWidth: '560px',
    bodyHTML: `
      <form id="google-complete-reg-form" class="form-stack">
        <div id="google-reg-error" class="alert-error" role="alert" hidden></div>

        <div class="form-row-2">
          <div class="form-field">
            <label for="greg-store-name">Nombre del establecimiento / tienda *</label>
            <input
              id="greg-store-name"
              name="store_name"
              type="text"
              required
              minlength="2"
              placeholder="Ej. Tienda y Minimarket Los Pinos"
              value="${escapeHTML(initialStoreName)}"
              autofocus
            />
          </div>
          <div class="form-field">
            <label for="greg-nit">NIT o Identificación tributaria *</label>
            <input
              id="greg-nit"
              name="nit"
              type="text"
              required
              minlength="5"
              placeholder="Ej. 901.884.220-1"
              value="${escapeHTML(initialNit)}"
            />
          </div>
        </div>

        <div class="form-row-2">
          <div class="form-field">
            <label for="greg-owner-name">Nombre del propietario o encargado *</label>
            <input
              id="greg-owner-name"
              name="full_name"
              type="text"
              required
              minlength="2"
              value="${escapeHTML(initialFullName)}"
            />
          </div>
          <div class="form-field">
            <label for="greg-doc">Documento de identidad (C.C.) *</label>
            <input
              id="greg-doc"
              name="owner_document"
              type="text"
              required
              minlength="5"
              placeholder="Ej. 1018449201"
              value="${escapeHTML(initialDoc)}"
            />
          </div>
        </div>

        <div class="form-row-2">
          <div class="form-field">
            <label for="greg-address">Dirección del local *</label>
            <input
              id="greg-address"
              name="address"
              type="text"
              required
              minlength="4"
              placeholder="Ej. Calle 53 # 14-30 Local 2"
              value="${escapeHTML(initialAddress)}"
            />
          </div>
          <div class="form-field">
            <label for="greg-neighborhood">Barrio *</label>
            <input
              id="greg-neighborhood"
              name="neighborhood"
              type="text"
              required
              minlength="2"
              placeholder="Ej. Galerías"
              value="${escapeHTML(initialNeighborhood)}"
            />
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
      const btnCancel = modal.querySelector('#btn-cancel-google-reg')

      // Guardar borrador en localStorage ante cada cambio para recuperar abandono
      function saveDraft() {
        const d = {
          store_name: modal.querySelector('#greg-store-name')?.value || '',
          nit: modal.querySelector('#greg-nit')?.value || '',
          full_name: modal.querySelector('#greg-owner-name')?.value || '',
          owner_document: modal.querySelector('#greg-doc')?.value || '',
          address: modal.querySelector('#greg-address')?.value || '',
          neighborhood: modal.querySelector('#greg-neighborhood')?.value || '',
        }
        try {
          localStorage.setItem(draftKey, JSON.stringify(d))
        } catch {}
      }

      modal.querySelectorAll('input').forEach((input) => {
        input.addEventListener('input', saveDraft)
      })

      btnCancel?.addEventListener('click', () => {
        closeDialog()
      })

      form?.addEventListener('submit', async (e) => {
        e.preventDefault()
        errorEl.hidden = true
        btnSubmit.disabled = true
        btnSubmit.textContent = 'Creando negocio...'

        const payload = {
          google_sub: googleProfile.google_sub || googleProfile.sub,
          google_email: email,
          full_name: modal.querySelector('#greg-owner-name')?.value.trim(),
          store_name: modal.querySelector('#greg-store-name')?.value.trim(),
          nit: modal.querySelector('#greg-nit')?.value.trim(),
          owner_name: modal.querySelector('#greg-owner-name')?.value.trim(),
          owner_document: modal.querySelector('#greg-doc')?.value.trim(),
          address: modal.querySelector('#greg-address')?.value.trim(),
          neighborhood: modal.querySelector('#greg-neighborhood')?.value.trim(),
        }

        try {
          const res = await completeGoogleRegistrationRequest(payload)
          // Limpiar borrador al completar con éxito
          try {
            localStorage.removeItem(draftKey)
          } catch {}

          closeDialog()
          setState({
            initialized: true,
            user: res.user,
            storeProfile: res.user.store,
          })
          showToast('ok', `¡Bienvenido! Tienda "${res.user.store?.store_name}" registrada.`)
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

/**
 * Diálogo de simulación / autenticación oficial con Google.
 */
function openGoogleIdentityPrompt(onAuthenticated) {
  openDialog({
    title: 'Continuar con Google',
    subtitle: 'Elige tu cuenta de Google para identificarte en Kairo POS de forma segura.',
    maxWidth: '460px',
    bodyHTML: `
      <div class="google-auth-chooser">
        <p class="section-micro-label">Cuentas disponibles en este navegador</p>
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

        <div class="auth-divider"><span>o usar otra cuenta de Google</span></div>

        <form id="google-custom-account-form" class="form-stack">
          <div class="form-field">
            <label for="custom-google-email">Correo de Google (Gmail / Workspace)</label>
            <input id="custom-google-email" type="email" required placeholder="nombre@gmail.com" />
          </div>
          <div class="form-field">
            <label for="custom-google-name">Nombre completo</label>
            <input id="custom-google-name" type="text" required placeholder="Tu nombre y apellido" />
          </div>
          <button type="submit" class="btn btn-outline btn-block" id="btn-custom-google-submit">
            ${GOOGLE_ICON_SVG}
            <span>Acceder con esta cuenta</span>
          </button>
        </form>
      </div>
    `,
    onMount(modal) {
      async function triggerGoogleLogin(email, name, sub) {
        closeDialog()
        try {
          const res = await loginWithGooglePayload({
            email,
            name,
            sub: sub || `g_sub_${email.replace(/[^a-zA-Z0-9]/g, '_')}`,
          })

          if (res.registered && res.user) {
            setState({
              user: res.user,
              storeProfile: res.user.store,
              initialized: true,
            })
            showToast('ok', `Sesión iniciada con Google (${res.user.full_name})`)
            await onAuthenticated(res.user)
          } else if (res.needs_registration) {
            openGoogleRegistrationModal(res.google_profile, onAuthenticated)
          }
        } catch (err) {
          showToast('error', err.message || 'No se pudo autenticar con Google.')
        }
      }

      modal.querySelectorAll('[data-google-email]').forEach((tile) => {
        tile.addEventListener('click', () => {
          const email = tile.getAttribute('data-google-email')
          const name = tile.getAttribute('data-google-name')
          const sub = tile.getAttribute('data-google-sub')
          triggerGoogleLogin(email, name, sub)
        })
      })

      const customForm = modal.querySelector('#google-custom-account-form')
      customForm?.addEventListener('submit', (e) => {
        e.preventDefault()
        const email = modal.querySelector('#custom-google-email')?.value.trim()
        const name = modal.querySelector('#custom-google-name')?.value.trim()
        if (email && name) {
          triggerGoogleLogin(email, name, null)
        }
      })
    },
  })
}

/**
 * Renderiza la vista de Onboarding (Creación de Tienda) o Inicio de Sesión dentro de /app.
 */
export function renderAuthScreen(container, onAuthenticated) {
  const st = getState()
  const isSetup = !st.initialized
  const currentTheme = getTheme()
  const store = st.storeProfile

  container.innerHTML = `
    <div class="auth-layout">
      <header class="auth-topbar">
        <a href="../?stay=1" class="brand-lockup" title="Ir a la página pública">
          ${BRAND_LOGO_SVG}
        </a>
        <div class="header-right">
          <a href="../?stay=1" class="btn btn-ghost btn-sm">Ver Landing Pública</a>
          <button
            type="button"
            id="auth-theme-toggle"
            class="btn-icon"
            aria-label="Alternar tema visual"
            title="Cambiar modo claro / oscuro"
          >
            ${currentTheme === 'dark' ? icon('sun', 16) : icon('moon', 16)}
          </button>
        </div>
      </header>

      <main class="auth-main">
        <section class="auth-card ${isSetup ? 'auth-card-wide' : ''}" aria-labelledby="auth-heading">
          <div class="auth-card-header">
            <span class="status-tag">${isSetup ? 'Onboarding · Registro de Establecimiento' : escapeHTML(store?.store_name || 'Acceso al Sistema')}</span>
            <h1 id="auth-heading">${isSetup ? 'Registrar Nueva Tienda' : 'Iniciar Sesión Operativa'}</h1>
            <p class="auth-description">
              ${
                isSetup
                  ? 'Tu tienda se creará 100% en blanco (sin productos ficticios) e iniciará el Tutorial Paso a Paso.'
                  : `${escapeHTML(store?.address || '')} · Barrio ${escapeHTML(store?.neighborhood || '')} · NIT ${escapeHTML(store?.nit || '')}`
              }
            </p>
          </div>

          <!-- Botón Oficial Continuar con Google -->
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
            <div class="auth-divider"><span>o mediante credenciales</span></div>
          </div>

          ${
            isSetup
              ? `
              <form id="setup-form" class="form-stack" autocomplete="off">
                <div class="form-row-2">
                  <div class="form-field">
                    <label for="setup-store-name">Nombre del local *</label>
                    <input
                      id="setup-store-name"
                      name="store_name"
                      type="text"
                      required
                      minlength="2"
                      placeholder="Ej. Autoservicio y Papelería El Vecino"
                      autofocus
                    />
                  </div>
                  <div class="form-field">
                    <label for="setup-nit">NIT del establecimiento *</label>
                    <input
                      id="setup-nit"
                      name="nit"
                      type="text"
                      required
                      minlength="5"
                      placeholder="Ej. 901.482.310-4"
                    />
                  </div>
                </div>

                <div class="form-row-2">
                  <div class="form-field">
                    <label for="setup-fullname">Nombre del dueño *</label>
                    <input
                      id="setup-fullname"
                      name="full_name"
                      type="text"
                      required
                      minlength="2"
                      placeholder="Ej. Carlos Mendoza"
                    />
                  </div>
                  <div class="form-field">
                    <label for="setup-doc">Documento de identidad (C.C.) *</label>
                    <input
                      id="setup-doc"
                      name="owner_document"
                      type="text"
                      required
                      minlength="5"
                      placeholder="Ej. 1020784512"
                    />
                  </div>
                </div>

                <div class="form-row-2">
                  <div class="form-field">
                    <label for="setup-address">Dirección del local *</label>
                    <input
                      id="setup-address"
                      name="address"
                      type="text"
                      required
                      minlength="4"
                      placeholder="Ej. Calle 45 # 18-22 Local 1"
                    />
                  </div>
                  <div class="form-field">
                    <label for="setup-neighborhood">Barrio *</label>
                    <input
                      id="setup-neighborhood"
                      name="neighborhood"
                      type="text"
                      required
                      minlength="2"
                      placeholder="Ej. Chapinero Central"
                    />
                  </div>
                </div>

                <div class="fieldset-box">
                  <div class="fieldset-title">Credenciales de Administración (Dueño)</div>
                  <div class="form-row-2">
                    <div class="form-field">
                      <label for="setup-username">Usuario Dueño *</label>
                      <input
                        id="setup-username"
                        name="username"
                        type="text"
                        required
                        minlength="3"
                        value="dueno"
                      />
                    </div>
                    <div class="form-field">
                      <label for="setup-password">Contraseña *</label>
                      <input
                        id="setup-password"
                        name="password"
                        type="password"
                        required
                        minlength="6"
                        value="Password2026!"
                      />
                    </div>
                  </div>
                </div>

                <div id="auth-error" class="alert-error" role="alert" hidden></div>

                <button type="submit" id="setup-submit-btn" class="btn btn-primary btn-block">
                  Crear Tienda en Blanco e Iniciar Tutorial
                </button>
              </form>
            `
              : `
              <form id="login-form" class="form-stack" autocomplete="on">
                <div class="form-field">
                  <label for="login-username">Usuario</label>
                  <input
                    id="login-username"
                    name="username"
                    type="text"
                    required
                    placeholder="dueno o tendero"
                    autofocus
                  />
                </div>

                <div class="form-field">
                  <label for="login-password">Contraseña</label>
                  <input
                    id="login-password"
                    name="password"
                    type="password"
                    required
                    placeholder="••••••••"
                  />
                </div>

                <div id="auth-error" class="alert-error" role="alert" hidden></div>

                <button type="submit" id="login-submit-btn" class="btn btn-primary btn-block">
                  Acceder al Panel
                </button>

                <div class="quick-role-switch">
                  <span class="section-micro-label">Acceso rápido por perfil operativo</span>
                  <div class="form-row-2">
                    <button type="button" class="btn btn-outline btn-sm" id="btn-quick-tendero">
                      ${icon('pos', 14)}
                      <span>Modo Tendero (POS)</span>
                    </button>
                    <button type="button" class="btn btn-outline btn-sm" id="btn-quick-dueno">
                      ${icon('shield', 14)}
                      <span>Modo Dueño (Admin)</span>
                    </button>
                  </div>
                </div>
              </form>
            `
          }
        </section>
      </main>
    </div>
  `

  const themeBtn = container.querySelector('#auth-theme-toggle')
  themeBtn?.addEventListener('click', () => {
    toggleTheme()
    renderAuthScreen(container, onAuthenticated)
  })

  // Evento Continuar con Google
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
      const store_name = container.querySelector('#setup-store-name')?.value.trim()
      const nit = container.querySelector('#setup-nit')?.value.trim()
      const owner_name = container.querySelector('#setup-fullname')?.value.trim()
      const owner_document = container.querySelector('#setup-doc')?.value.trim()
      const address = container.querySelector('#setup-address')?.value.trim()
      const neighborhood = container.querySelector('#setup-neighborhood')?.value.trim()
      const username = container.querySelector('#setup-username')?.value.trim()
      const password = container.querySelector('#setup-password')?.value || ''

      submitBtn.disabled = true
      submitBtn.textContent = 'Creando tienda en blanco...'
      try {
        const res = await setupOwnerAccount({
          nit,
          owner_name,
          owner_document,
          store_name,
          address,
          neighborhood,
          username,
          password,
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
        submitBtn.textContent = 'Crear Tienda en Blanco e Iniciar Tutorial'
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

    container.querySelector('#btn-quick-tendero')?.addEventListener('click', async () => {
      try {
        const res = await loginWithCredentials('tendero', 'Tendero2026!')
        setState({ user: res.user })
        await onAuthenticated(res.user)
      } catch (err) {
        displayError(err.message)
      }
    })

    container.querySelector('#btn-quick-dueno')?.addEventListener('click', async () => {
      try {
        const owner = await import('../core/localStore.js').then((m) =>
          m.findQuickLoginOwnerLocal()
        )
        if (owner) {
          const res = await loginWithCredentials(owner.username, owner.password)
          setState({ user: res.user })
          await onAuthenticated(res.user)
        } else {
          displayError('No se encontró una cuenta de Dueño activa.')
        }
      } catch (err) {
        displayError(err.message)
      }
    })
  }
}

