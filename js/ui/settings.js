/**
 * js/ui/settings.js — Configuración del Negocio, Cuentas Digitales, Calidad Liquid Glass y Hardware.
 */

import {
  getUISettingsSync,
  saveUISettingsSync,
  getTourStateSync,
  saveTourStateSync,
  loadOptional400Catalog,
  getStoredProfileSync,
} from '../core/localStore.js'
import { updateStoreProfileRequest, changeOwnPasswordRequest } from '../core/session.js'
import { getTheme, toggleTheme } from '../core/theme.js'
import { navigateTo } from '../core/router.js'
import { getState, setState, showToast } from '../state.js'
import { escapeHTML } from '../utils/sanitize.js'
import { icon } from './icons.js'

function renderToggleRow({ id, title, desc, checked }) {
  return `
    <div class="settings-toggle-row">
      <div class="settings-toggle-copy">
        <strong class="settings-row-title">${title}</strong>
        <p class="settings-row-desc">${desc}</p>
      </div>
      <button
        type="button"
        id="${id}"
        role="switch"
        aria-checked="${checked ? 'true' : 'false'}"
        aria-label="${escapeHTML(title)}"
        class="ui-switch ${checked ? 'switch-on' : 'switch-off'}"
      >
        <span class="ui-switch-thumb"></span>
      </button>
    </div>
  `
}

export function renderSettingsViewHTML(st) {
  const ui = getUISettingsSync()
  const isDark = getTheme() === 'dark'
  const tour = getTourStateSync()
  const store = st?.storeProfile || st?.user?.store || getStoredProfileSync() || {}
  const glassQuality = ui.glassQuality || 'auto'

  return `
    <section class="admin-section">
      <header class="section-header-bar">
        <div>
          <span class="status-tag">Configuración Comercial y Visual</span>
          <h1 class="page-title">Ajustes del Negocio y Sistema</h1>
          <p class="page-subtitle">Personaliza los datos de tus comprobantes, cuentas de cobro colombianas, calidad óptica Liquid Glass y hardware POS.</p>
        </div>
      </header>

      <div class="settings-grid">
        <!-- 1. Datos del Establecimiento -->
        <div class="settings-card">
          <h2 class="subsection-title">Datos del Establecimiento (Comprobantes)</h2>
          <form id="form-store-profile" class="form-stack">
            <div class="form-row-2">
              <div class="form-field">
                <label for="st-store-name">Nombre del negocio *</label>
                <input id="st-store-name" type="text" required minlength="2" value="${escapeHTML(store.store_name || '')}" />
              </div>
              <div class="form-field">
                <label for="st-nit">NIT o Cédula *</label>
                <input id="st-nit" type="text" required minlength="4" value="${escapeHTML(store.nit || '')}" />
              </div>
            </div>
            <div class="form-row-2">
              <div class="form-field">
                <label for="st-phone">Teléfono / WhatsApp</label>
                <input id="st-phone" type="tel" placeholder="Ej. 3001234567" value="${escapeHTML(store.phone || '')}" />
              </div>
              <div class="form-field">
                <label for="st-city">Ciudad</label>
                <input id="st-city" type="text" placeholder="Ej. Bogotá, Medellín, Cali" value="${escapeHTML(store.city || '')}" />
              </div>
            </div>
            <div class="form-row-2">
              <div class="form-field">
                <label for="st-address">Dirección</label>
                <input id="st-address" type="text" value="${escapeHTML(store.address || '')}" />
              </div>
              <div class="form-field">
                <label for="st-neighborhood">Barrio</label>
                <input id="st-neighborhood" type="text" value="${escapeHTML(store.neighborhood || '')}" />
              </div>
            </div>
            <button type="submit" class="btn btn-primary btn-sm" id="btn-save-store-profile">
              ${icon('check', 15)}
              <span>Guardar Datos del Negocio</span>
            </button>
          </form>

          <hr class="settings-divider" />

          <h2 class="subsection-title">Cuentas Digitales Visibles al Cajero</h2>
          <form id="form-digital-accounts" class="form-stack">
            <div class="form-row-3">
              <div class="form-field">
                <label for="acc-nequi">Nequi</label>
                <input id="acc-nequi" type="text" placeholder="300 000 0000" value="${escapeHTML(ui.nequiAccount || '')}" />
              </div>
              <div class="form-field">
                <label for="acc-daviplata">Daviplata</label>
                <input id="acc-daviplata" type="text" placeholder="310 000 0000" value="${escapeHTML(ui.daviplataAccount || '')}" />
              </div>
              <div class="form-field">
                <label for="acc-bancolombia">Bancolombia</label>
                <input id="acc-bancolombia" type="text" placeholder="Ahorros 123-456789-01" value="${escapeHTML(ui.bancolombiaAccount || '')}" />
              </div>
            </div>
            <button type="submit" class="btn btn-outline btn-sm" id="btn-save-digital-accounts">
              ${icon('check', 15)}
              <span>Guardar Cuentas de Referencia</span>
            </button>
          </form>
        </div>

        <!-- 2. Apariencia, Liquid Glass y Accesibilidad -->
        <div class="settings-card">
          <h2 class="subsection-title">Apariencia, Liquid Glass y Accesibilidad</h2>
          <div class="settings-list">
            ${renderToggleRow({
              id: 'toggle-dark-mode',
              title: 'Modo Oscuro de Alto Contraste',
              desc: 'Alterna entre paleta nocturna de bajo deslumbramiento y modo claro diurno.',
              checked: isDark,
            })}
            ${renderToggleRow({
              id: 'toggle-reduced-transparency',
              title: 'Reducir Transparencia (Accesibilidad)',
              desc: 'Desactiva la refracción translúcida y reemplaza los paneles flotantes por superficies sólidas de máximo contraste.',
              checked: Boolean(ui.reducedTransparency),
            })}
            <div class="settings-toggle-row">
              <div class="settings-toggle-copy">
                <strong class="settings-row-title">Calidad Óptica Liquid Glass</strong>
                <p class="settings-row-desc">Controla el nivel del motor de refracción SVG SDF en barra superior, dock móvil y modales (sin afectar legibilidad de tablas ni POS).</p>
              </div>
              <select id="select-glass-quality" aria-label="Nivel de calidad óptica Liquid Glass" style="width:auto; min-width:140px;">
                <option value="auto" ${glassQuality === 'auto' ? 'selected' : ''}>Automático</option>
                <option value="ultra" ${glassQuality === 'ultra' ? 'selected' : ''}>Ultra (Refracción + Rim)</option>
                <option value="high" ${glassQuality === 'high' ? 'selected' : ''}>Alto (Refracción SDF)</option>
                <option value="balanced" ${glassQuality === 'balanced' ? 'selected' : ''}>Balanceado</option>
                <option value="low" ${glassQuality === 'low' ? 'selected' : ''}>Bajo (Estático limpio)</option>
              </select>
            </div>
            ${renderToggleRow({
              id: 'toggle-show-thumbnails',
              title: 'Mostrar Imágenes de Productos en el POS',
              desc: 'Renderiza miniaturas con respaldo SVG seguro en cada tarjeta del catálogo.',
              checked: ui.showThumbnails,
            })}
            ${renderToggleRow({
              id: 'toggle-compact-density',
              title: 'Modo Compacto de Alta Densidad',
              desc: 'Optimiza el espaciado de tablas y tarjetas para mostrar más referencias por pantalla.',
              checked: ui.compactDensity,
            })}
          </div>
        </div>

        <!-- 3. Hardware, Seguridad y Onboarding -->
        <div class="settings-card">
          <h2 class="subsection-title">Hardware POS y Operación</h2>
          <div class="settings-list">
            ${renderToggleRow({
              id: 'toggle-inline-scanner',
              title: 'Cámara Lectora Integrada en el POS',
              desc: 'Muestra el lector de códigos de barras embebido sobre el catálogo del POS.',
              checked: ui.inlineMobileScanner,
            })}
            ${renderToggleRow({
              id: 'toggle-scanner-sound',
              title: 'Confirmación Sonora del Escáner (Beep)',
              desc: 'Emite un pulso acústico corto al registrar un código de barras por cámara o lector USB.',
              checked: ui.scannerSound,
            })}
            ${renderToggleRow({
              id: 'toggle-require-transfer-photo',
              title: 'Exigir Comprobante Fotográfico en Transferencias',
              desc: 'Solicita adjuntar foto o captura antes de cerrar ventas por Nequi, Daviplata o Bancolombia.',
              checked: ui.requireTransferPhoto,
            })}
            ${renderToggleRow({
              id: 'toggle-tour-active',
              title: 'Tutorial Guiado Paso a Paso',
              desc: 'Muestra el asistente interactivo de primeros pasos.',
              checked: Boolean(tour.active && !tour.completed),
            })}
          </div>

          <div class="settings-actions-footer">
            <button type="button" class="btn btn-outline btn-sm" id="btn-restart-tour">
              ${icon('compass', 15)}
              <span>Reiniciar Tutorial</span>
            </button>
            ${
              !st?.backendConnected
                ? `
              <button type="button" class="btn btn-ghost btn-sm" id="btn-seed-optional-400">
                ${icon('products', 15)}
                <span>Importar Catálogo Demo Local (400 productos)</span>
              </button>
            `
                : ''
            }
          </div>
        </div>

        ${
          st?.backendConnected
            ? `
          <div class="settings-card">
            <h2 class="subsection-title">Seguridad de tu Cuenta</h2>
            <p class="page-subtitle" style="margin-bottom:12px;">Cambiar tu contraseña cerrará automáticamente cualquier sesión abierta en otros dispositivos.</p>
            <form id="form-change-own-password" class="form-stack">
              <div class="form-field">
                <label for="pwd-current">Contraseña actual</label>
                <input id="pwd-current" type="password" autocomplete="current-password" placeholder="Ingresa tu contraseña actual" />
              </div>
              <div class="form-field">
                <label for="pwd-new">Nueva contraseña (mínimo 8 caracteres) *</label>
                <input id="pwd-new" type="password" required minlength="8" autocomplete="new-password" placeholder="Mínimo 8 caracteres" />
              </div>
              <button type="submit" class="btn btn-outline btn-sm" id="btn-change-password">
                ${icon('shield', 15)}
                <span>Actualizar Contraseña</span>
              </button>
            </form>
          </div>
        `
            : ''
        }
      </div>
    </section>
  `
}

export function bindSettingsViewEvents(root, refreshAll) {
  root.querySelector('#form-store-profile')?.addEventListener('submit', async (e) => {
    e.preventDefault()
    const btn = root.querySelector('#btn-save-store-profile')
    if (btn) btn.disabled = true
    try {
      const updated = await updateStoreProfileRequest({
        store_name: root.querySelector('#st-store-name')?.value.trim(),
        nit: root.querySelector('#st-nit')?.value.trim(),
        phone: root.querySelector('#st-phone')?.value.trim(),
        city: root.querySelector('#st-city')?.value.trim(),
        address: root.querySelector('#st-address')?.value.trim(),
        neighborhood: root.querySelector('#st-neighborhood')?.value.trim(),
      })
      const curUser = getState().user
      setState({
        storeProfile: updated,
        user: curUser ? { ...curUser, store: updated } : curUser,
      })
      showToast('ok', 'Datos del establecimiento actualizados correctamente.', 4500)
    } catch (err) {
      showToast('error', err.message || 'No se pudieron actualizar los datos del negocio.')
    } finally {
      if (btn) btn.disabled = false
    }
  })

  root.querySelector('#form-digital-accounts')?.addEventListener('submit', (e) => {
    e.preventDefault()
    saveUISettingsSync({
      nequiAccount: root.querySelector('#acc-nequi')?.value.trim() || '',
      daviplataAccount: root.querySelector('#acc-daviplata')?.value.trim() || '',
      bancolombiaAccount: root.querySelector('#acc-bancolombia')?.value.trim() || '',
    })
    showToast('ok', 'Cuentas digitales guardadas para mostrar al cajero en el POS.', 4500)
  })

  root.querySelector('#form-change-own-password')?.addEventListener('submit', async (e) => {
    e.preventDefault()
    const btn = root.querySelector('#btn-change-password')
    const current_password = root.querySelector('#pwd-current')?.value || ''
    const new_password = root.querySelector('#pwd-new')?.value || ''
    if (btn) btn.disabled = true
    try {
      await changeOwnPasswordRequest({ current_password, new_password })
      if (root.querySelector('#pwd-current')) root.querySelector('#pwd-current').value = ''
      if (root.querySelector('#pwd-new')) root.querySelector('#pwd-new').value = ''
      showToast('ok', 'Contraseña actualizada y sesiones anteriores revocadas.', 5000)
    } catch (err) {
      showToast('error', err.message || 'No se pudo cambiar la contraseña.')
    } finally {
      if (btn) btn.disabled = false
    }
  })

  root.querySelector('#toggle-dark-mode')?.addEventListener('click', () => {
    toggleTheme()
    setState({})
  })

  root.querySelector('#toggle-reduced-transparency')?.addEventListener('click', () => {
    const cur = getUISettingsSync()
    saveUISettingsSync({ reducedTransparency: !cur.reducedTransparency })
    window.dispatchEvent(new CustomEvent('kairo:glass-settings-changed'))
    setState({})
    showToast(
      'ok',
      `Transparencia reducida ${!cur.reducedTransparency ? 'activada' : 'desactivada'}.`,
      4500
    )
  })

  root.querySelector('#select-glass-quality')?.addEventListener('change', (e) => {
    const val = e.target.value || 'auto'
    saveUISettingsSync({ glassQuality: val })
    window.dispatchEvent(new CustomEvent('kairo:glass-settings-changed'))
    showToast('ok', `Calidad Liquid Glass configurada en: ${val.toUpperCase()}.`, 4500)
  })

  root.querySelector('#toggle-show-thumbnails')?.addEventListener('click', () => {
    const cur = getUISettingsSync()
    saveUISettingsSync({ showThumbnails: !cur.showThumbnails })
    setState({})
    showToast('ok', `Miniaturas de productos ${!cur.showThumbnails ? 'activadas' : 'ocultas'}.`, 4500)
  })

  root.querySelector('#toggle-compact-density')?.addEventListener('click', () => {
    const cur = getUISettingsSync()
    saveUISettingsSync({ compactDensity: !cur.compactDensity })
    setState({})
    showToast('ok', `Modo compacto ${!cur.compactDensity ? 'activado' : 'desactivado'}.`, 4500)
  })

  root.querySelector('#toggle-inline-scanner')?.addEventListener('click', () => {
    const cur = getUISettingsSync()
    saveUISettingsSync({ inlineMobileScanner: !cur.inlineMobileScanner })
    setState({})
    showToast(
      'ok',
      `Cámara integrada en POS ${!cur.inlineMobileScanner ? 'activada' : 'desactivada'}.`,
      4500
    )
  })

  root.querySelector('#toggle-scanner-sound')?.addEventListener('click', () => {
    const cur = getUISettingsSync()
    saveUISettingsSync({ scannerSound: !cur.scannerSound })
    setState({})
    showToast('ok', `Sonido de escáner ${!cur.scannerSound ? 'activado' : 'silenciado'}.`, 4500)
  })

  root.querySelector('#toggle-require-transfer-photo')?.addEventListener('click', () => {
    const cur = getUISettingsSync()
    saveUISettingsSync({ requireTransferPhoto: !cur.requireTransferPhoto })
    setState({})
    showToast(
      'ok',
      `Comprobante fotográfico obligatorio ${!cur.requireTransferPhoto ? 'activado' : 'opcional'}.`,
      4500
    )
  })

  root.querySelector('#toggle-tour-active')?.addEventListener('click', () => {
    const cur = getTourStateSync()
    const isNowActive = !(cur.active && !cur.completed)
    saveTourStateSync({
      active: isNowActive,
      completed: !isNowActive,
      step: isNowActive ? 1 : 3,
      manualStep: false,
    })
    setState({})
    showToast('ok', `Tutorial interactivo ${isNowActive ? 'activado' : 'oculto'}.`, 4500)
  })

  root.querySelector('#btn-restart-tour')?.addEventListener('click', () => {
    saveTourStateSync({ active: true, step: 1, completed: false, manualStep: false })
    navigateTo('products')
    showToast('ok', 'Tutorial reiniciado en el Paso 1.', 4500)
  })

  root.querySelector('#btn-seed-optional-400')?.addEventListener('click', async () => {
    const btn = root.querySelector('#btn-seed-optional-400')
    const originalHTML = btn?.innerHTML || ''
    if (btn) {
      btn.disabled = true
      btn.textContent = 'Importando 400 productos...'
    }
    try {
      await loadOptional400Catalog(getState().user)
      if (typeof refreshAll === 'function') await refreshAll()
      showToast('ok', 'Catálogo demo de 400 productos importado en almacenamiento local.', 5000)
    } catch (err) {
      if (btn) {
        btn.disabled = false
        btn.innerHTML = originalHTML
      }
      showToast('error', err.message || 'Error al importar catálogo.')
    }
  })
}
