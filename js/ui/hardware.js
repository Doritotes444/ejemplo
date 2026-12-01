/**
 * js/ui/hardware.js — Integración de Hardware (Escáner de Código de Barras y Registro de Comprobantes)
 * 1. Lector de Código de Barras vía cámara (html5-qrcode / getUserMedia) o entrada directa.
 * 2. Registro honesto de comprobantes de transferencia (Nequi / Bancolombia / Daviplata / Transferencia)
 *    sin falsificar confirmaciones bancarias en línea.
 */

import { getState, setState, addProductToCart, showToast } from '../state.js'
import { openDialog, closeDialog } from './dialog.js'
import { formatCOP } from '../utils/money.js'
import { getUnitStep } from '../utils/quantities.js'
import { escapeHTML, sanitizeImageSrc } from '../utils/sanitize.js'
import { icon } from './icons.js'
import { getStoredProfileSync, getUISettingsSync } from '../core/localStore.js'

let onCartMutatedCallback = null

export function setHardwareCartMutatedHook(cb) {
  onCartMutatedCallback = typeof cb === 'function' ? cb : null
}

/**
 * Emite un tono corto de confirmación tipo escáner láser respetando ui.scannerSound.
 */
export function playScannerBeep() {
  try {
    const ui = getUISettingsSync()
    if (ui.scannerSound === false) return
    const AudioCtx = window.AudioContext || window.webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(1046.5, ctx.currentTime)
    gain.gain.setValueAtTime(0.08, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.09)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + 0.095)
    setTimeout(() => ctx.close().catch(() => {}), 200)
  } catch {
    // Ignorar si el navegador bloquea audio sin gesto previo
  }
}

/**
 * Busca el producto por código de barras o SKU y lo agrega al carrito del POS.
 */
export function handleScannedCode(rawCode) {
  const code = String(rawCode || '').trim()
  if (!code) return null

  const st = getState()
  const match = (st.products || []).find(
    (p) =>
      p.is_active &&
      (String(p.barcode || '').toLowerCase() === code.toLowerCase() ||
        String(p.sku || '').toLowerCase() === code.toLowerCase())
  )

  if (!match) {
    showToast('error', `Código "${code}" no encontrado en el catálogo activo.`)
    return null
  }

  const step = getUnitStep(match.unit)
  const res = addProductToCart(st.cart, match, step)
  if (!res.ok) {
    showToast('error', res.error)
    return null
  }
  if (onCartMutatedCallback) onCartMutatedCallback()
  setState({ cart: res.cart })
  playScannerBeep()
  showToast('ok', `Escaneado: ${match.name} (${formatCOP(match.sale_price)})`, 4500)
  return match
}

export function getPaymentStateLabel(verificationMode) {
  switch (verificationMode) {
    case 'EVIDENCIA_FOTO_QR':
      return 'Comprobante fotográfico adjunto (pendiente conciliación)'
    case 'CONFIRMADO_PROVEEDOR':
      return 'Confirmado por proveedor autorizado'
    case 'PAGO_PENDIENTE':
      return 'Pago pendiente'
    case 'RECHAZADO':
      return 'Rechazado'
    case 'REVISION_MANUAL':
    default:
      return 'Registrado manualmente (sin confirmación bancaria)'
  }
}

/**
 * Inicia la captura de código de barras por cámara con liberación garantizada de recursos.
 */
export function startCameraBarcodeReader({
  elementId = 'barcode-camera-reader',
  statusBarEl = null,
  onDetected = () => {},
  onError = () => {},
}) {
  let stopped = false
  let activeStream = null
  let html5ScannerInstance = null

  async function stop() {
    if (stopped) return
    stopped = true
    if (html5ScannerInstance) {
      const inst = html5ScannerInstance
      html5ScannerInstance = null
      try {
        await inst.stop()
      } catch {}
      try {
        await inst.clear()
      } catch {}
    }
    if (activeStream) {
      try {
        activeStream.getTracks().forEach((t) => {
          try {
            t.stop()
          } catch {}
        })
      } catch {}
      activeStream = null
    }
    const container = typeof elementId === 'string' ? document.getElementById(elementId) : elementId
    if (container) {
      container.innerHTML = ''
    }
  }

  if (typeof window.Html5Qrcode === 'function') {
    try {
      html5ScannerInstance = new window.Html5Qrcode(elementId)
      html5ScannerInstance
        .start(
          { facingMode: { ideal: 'environment' } },
          {
            fps: 10,
            qrbox: { width: 260, height: 130 },
          },
          async (decodedText) => {
            if (stopped) return
            const codeStr = String(decodedText ?? '').trim()
            if (!codeStr) return
            playScannerBeep()
            await stop()
            onDetected(codeStr)
          },
          () => {}
        )
        .then(() => {
          if (stopped) {
            stop()
            return
          }
          if (statusBarEl) {
            statusBarEl.textContent = 'Cámara trasera activa: enfoca el código de barras.'
          }
        })
        .catch((err) => {
          if (stopped) return
          if (statusBarEl) {
            statusBarEl.textContent = `Cámara no disponible: ${err?.message || 'permiso denegado'}. Puedes ingresar el código manualmente.`
          }
          onError(err)
        })
    } catch (err) {
      if (statusBarEl) {
        statusBarEl.textContent = `No se pudo iniciar la cámara: ${err?.message || 'error'}.`
      }
      onError(err)
    }
  } else if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
    navigator.mediaDevices
      .getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      })
      .then((stream) => {
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        activeStream = stream
        const container = typeof elementId === 'string' ? document.getElementById(elementId) : elementId
        if (container) {
          container.innerHTML = `<video playsinline autoplay muted style="width: 100%; height: 100%; object-fit: cover;"></video>`
          const video = container.querySelector('video')
          if (video) video.srcObject = stream
        }
        if (statusBarEl) {
          statusBarEl.textContent = 'Cámara activa (visor). Enfoca el código o ingrésalo manualmente.'
        }
      })
      .catch((err) => {
        if (statusBarEl) {
          statusBarEl.textContent = `Cámara no disponible: ${err?.message || 'permiso denegado'}. Ingresa el código manualmente.`
        }
        onError(err)
      })
  } else {
    const err = new Error('El navegador no admite cámara o el contexto no es seguro.')
    if (statusBarEl) statusBarEl.textContent = err.message
    onError(err)
  }

  return { stop }
}

/**
 * 1. Lector de Código de Barras con Cámara + entrada manual / lector USB-Bluetooth
 */
export function openBarcodeScannerModal() {
  const st = getState()
  const sampleProducts = (st.products || [])
    .filter((p) => p.is_active && Number(p.available_stock || 0) > 0 && p.barcode)
    .slice(0, 6)

  let html5QrScanner = null
  let isScanning = false
  let isClosed = false
  let lastDecoded = ''
  let lastDecodedAt = 0

  async function stopScannerCleanly() {
    isClosed = true
    if (html5QrScanner && isScanning) {
      const inst = html5QrScanner
      html5QrScanner = null
      isScanning = false
      try {
        await inst.stop()
      } catch {}
      try {
        await inst.clear()
      } catch {}
    }
  }

  openDialog({
    title: 'Lector de Código de Barras',
    subtitle: 'Escanea con cámara trasera, lector físico USB/Bluetooth o escribe el EAN / SKU.',
    maxWidth: '520px',
    onClose: () => {
      stopScannerCleanly()
    },
    bodyHTML: `
      <div class="hardware-modal-stack">
        <div class="scanner-viewport-wrap">
          <div id="barcode-camera-reader" class="barcode-reader-box"></div>
          <div id="scanner-status-bar" class="scanner-status-bar">
            <span>Inicializando cámara trasera...</span>
          </div>
        </div>

        <div class="scanner-manual-box">
          <div class="fieldset-title">Entrada directa de código EAN / SKU</div>
          <form id="form-manual-barcode" class="scanner-manual-row">
            <input
              id="input-manual-barcode"
              type="text"
              placeholder="Escanea o escribe EAN-13 / SKU..."
              autocomplete="off"
              required
            />
            <button type="submit" class="btn btn-primary btn-sm" id="btn-trigger-scan">
              ${icon('barcode', 15)}
              <span>Agregar</span>
            </button>
          </form>

          ${
            sampleProducts.length > 0
              ? `
            <div class="quick-barcode-chips" aria-label="Códigos frecuentes del catálogo">
              ${sampleProducts
                .slice(0, 4)
                .map(
                  (p) => `
                  <button
                    type="button"
                    class="filter-chip"
                    data-quick-barcode="${escapeHTML(p.barcode)}"
                  >
                    ${escapeHTML(p.barcode)} · ${escapeHTML(p.name.slice(0, 22))}
                  </button>
                `
                )
                .join('')}
            </div>
          `
              : ''
          }
        </div>

        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" id="btn-close-scanner">Cerrar Escáner</button>
        </div>
      </div>
    `,
    onMount(modal) {
      const statusBar = modal.querySelector('#scanner-status-bar')
      const closeBtn = modal.querySelector('#btn-close-scanner')
      const manualInput = modal.querySelector('#input-manual-barcode')

      closeBtn?.addEventListener('click', async () => {
        await stopScannerCleanly()
        closeDialog()
      })

      modal.querySelectorAll('[data-quick-barcode]').forEach((chip) => {
        chip.addEventListener('click', async () => {
          const code = chip.getAttribute('data-quick-barcode')
          if (manualInput) manualInput.value = code
          const found = handleScannedCode(code)
          if (found) {
            await stopScannerCleanly()
            closeDialog()
          }
        })
      })

      modal.querySelector('#form-manual-barcode')?.addEventListener('submit', async (e) => {
        e.preventDefault()
        const code = manualInput?.value
        const found = handleScannedCode(code)
        if (found) {
          await stopScannerCleanly()
          closeDialog()
        }
      })

      if (typeof window.Html5Qrcode === 'function') {
        try {
          html5QrScanner = new window.Html5Qrcode('barcode-camera-reader')
          html5QrScanner
            .start(
              { facingMode: 'environment' },
              {
                fps: 12,
                qrbox: { width: 250, height: 130 },
              },
              async (decodedText) => {
                if (isClosed) return
                const clean = String(decodedText || '').trim()
                const now = Date.now()
                if (!clean || (clean === lastDecoded && now - lastDecodedAt < 1200)) return
                lastDecoded = clean
                lastDecodedAt = now
                const found = handleScannedCode(clean)
                if (found) {
                  await stopScannerCleanly()
                  closeDialog()
                }
              },
              () => {}
            )
            .then(async () => {
              if (isClosed) {
                try {
                  await html5QrScanner?.stop()
                  await html5QrScanner?.clear()
                } catch {}
                return
              }
              isScanning = true
              if (statusBar) {
                statusBar.textContent = 'Cámara activa: enfoca el código de barras del producto.'
              }
            })
            .catch((err) => {
              if (statusBar) {
                statusBar.textContent = `Cámara física no disponible (${err?.message || 'sin permisos'}). Usa el campo manual abajo.`
              }
            })
        } catch {
          if (statusBar) {
            statusBar.textContent =
              'Modo sin cámara activo. Ingresa o escanea el código EAN en el campo inferior.'
          }
        }
      } else if (statusBar) {
        statusBar.textContent = 'Modo entrada directa / lector USB-Bluetooth listo.'
      }
    },
  })
}

function defaultChannelForMethod(paymentMethod, existingChannel) {
  if (existingChannel) return existingChannel
  const m = String(paymentMethod || '').toLowerCase()
  if (m === 'bancolombia') return 'Bancolombia'
  if (m === 'daviplata') return 'Daviplata'
  if (m === 'transferencia') return 'Transferencia'
  return 'Nequi'
}

/**
 * 2. Registro de Comprobante de Transferencia (Nequi / Bancolombia / Daviplata / Transferencia)
 * Transparente y honesto: nunca afirma confirmación bancaria automática en línea.
 */
export function openTransferVerifierModal(totalAmount) {
  const st = getState()
  const existing = st.transferVerification
  const storeProfile = st.storeProfile || getStoredProfileSync()
  const ui = getUISettingsSync()
  const initialChannel = defaultChannelForMethod(
    st.paymentMethod === 'mixto' ? st.mixedTransferChannel : st.paymentMethod,
    existing?.channel
  )

  let mediaStream = null
  let isClosed = false
  let capturedDataUrl = sanitizeImageSrc(existing?.photo_data_url, '') || null
  let capturedTimestampISO = existing?.timestamp || null
  let capturedTimestampDisplay = existing?.timestamp_display || null
  let capturedVerificationMode = existing?.verification_mode || 'REVISION_MANUAL'
  let autoCaptureLoopId = null
  let isAnalyzingFrame = false
  let hasCapturedFrame = Boolean(capturedDataUrl)

  function stopCameraStream() {
    isClosed = true
    if (autoCaptureLoopId) {
      clearInterval(autoCaptureLoopId)
      autoCaptureLoopId = null
    }
    if (mediaStream) {
      try {
        mediaStream.getTracks().forEach((t) => {
          try {
            t.stop()
          } catch {}
        })
      } catch {}
      mediaStream = null
    }
  }

  const configuredAccounts = [
    ui.nequiAccount ? `Nequi: ${escapeHTML(ui.nequiAccount)}` : null,
    ui.daviplataAccount ? `Daviplata: ${escapeHTML(ui.daviplataAccount)}` : null,
    ui.bancolombiaAccount ? `Bancolombia: ${escapeHTML(ui.bancolombiaAccount)}` : null,
  ].filter(Boolean)

  openDialog({
    title: 'Registrar Comprobante de Transferencia',
    subtitle: `Monto a registrar: ${formatCOP(totalAmount)}. Kairo adjunta tu evidencia o referencia para conciliación (sin conexión bancaria automática).`,
    maxWidth: '580px',
    onClose: () => {
      stopCameraStream()
    },
    bodyHTML: `
      <div class="hardware-modal-stack">
        ${
          configuredAccounts.length > 0
            ? `
          <div class="callout-card compact-callout">
            <strong>Cuentas del negocio:</strong> ${configuredAccounts.join(' · ')}
          </div>
        `
            : ''
        }

        <div class="form-row-2">
          <div class="form-field">
            <label for="tv-channel">Entidad / Billetera *</label>
            <select id="tv-channel">
              <option value="Nequi" ${initialChannel === 'Nequi' ? 'selected' : ''}>Nequi</option>
              <option value="Bancolombia" ${initialChannel === 'Bancolombia' ? 'selected' : ''}>Bancolombia (A la Mano / QR)</option>
              <option value="Daviplata" ${initialChannel === 'Daviplata' ? 'selected' : ''}>Daviplata</option>
              <option value="Transferencia" ${initialChannel === 'Transferencia' ? 'selected' : ''}>Transferencia bancaria</option>
            </select>
          </div>
          <div class="form-field">
            <label for="tv-reference">Referencia / Comprobante</label>
            <input id="tv-reference" type="text" placeholder="Ej. M89402 o últimos 6 dígitos" value="${escapeHTML(existing?.reference || '')}" />
          </div>
        </div>

        <div class="form-field">
          <label for="tv-state-select">Estado real del pago</label>
          <select id="tv-state-select">
            <option value="REVISION_MANUAL" ${capturedVerificationMode === 'REVISION_MANUAL' ? 'selected' : ''}>Registrado manualmente (sin confirmación bancaria)</option>
            <option value="EVIDENCIA_FOTO_QR" ${capturedVerificationMode === 'EVIDENCIA_FOTO_QR' ? 'selected' : ''}>Comprobante fotográfico adjunto (pendiente conciliación)</option>
            <option value="PAGO_PENDIENTE" ${capturedVerificationMode === 'PAGO_PENDIENTE' ? 'selected' : ''}>Pago pendiente por confirmar</option>
          </select>
        </div>

        <div class="camera-capture-stage" style="position: relative;">
          <video
            id="transfer-video-stream"
            class="transfer-video-el"
            autoplay
            playsinline
            muted
            ${capturedDataUrl ? 'hidden' : ''}
          ></video>

          <canvas
            id="transfer-capture-canvas"
            width="640"
            height="420"
            class="transfer-canvas-el"
            ${capturedDataUrl ? '' : 'hidden'}
          ></canvas>

          <div id="tv-camera-badge" class="camera-live-badge">
            ${icon('camera', 14)}
            <span id="tv-camera-status-text">${capturedDataUrl ? getPaymentStateLabel(capturedVerificationMode) : 'Cámara lista (opcional) · Toma foto del comprobante o registra referencia manual'}</span>
          </div>
        </div>

        <div id="tv-timestamp-readout" class="timestamp-readout" ${capturedTimestampDisplay ? '' : 'hidden'}>
          <strong>Registro de marca de tiempo:</strong>
          <span id="tv-timestamp-val" class="mono">${escapeHTML(capturedTimestampDisplay || '')}</span>
        </div>

        <div class="camera-controls-bar">
          <button type="button" class="btn btn-outline btn-sm" id="btn-retake-transfer" ${capturedDataUrl ? '' : 'hidden'}>
            ${icon('refresh', 14)}
            <span>Repetir Foto</span>
          </button>
          <button type="button" class="btn btn-outline btn-sm" id="btn-manual-transfer-snap" ${capturedDataUrl ? 'hidden' : ''}>
            ${icon('camera', 14)}
            <span>Capturar Fotograma / Constancia</span>
          </button>
          <label class="btn btn-ghost btn-sm" style="cursor:pointer;">
            ${icon('upload', 14)}
            <span>Subir Captura</span>
            <input id="tv-file-upload" type="file" accept="image/png,image/jpeg,image/webp" hidden />
          </label>
        </div>

        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" id="btn-cancel-transfer">Cancelar</button>
          <button type="button" class="btn btn-primary" id="btn-save-transfer-verification">
            ${icon('check', 16)}
            <span>Guardar en la Venta</span>
          </button>
        </div>
      </div>
    `,
    onMount(modal) {
      const video = modal.querySelector('#transfer-video-stream')
      const canvas = modal.querySelector('#transfer-capture-canvas')
      const statusText = modal.querySelector('#tv-camera-status-text')
      const stateSelect = modal.querySelector('#tv-state-select')
      const btnManual = modal.querySelector('#btn-manual-transfer-snap')
      const btnRetake = modal.querySelector('#btn-retake-transfer')
      const btnSave = modal.querySelector('#btn-save-transfer-verification')
      const btnCancel = modal.querySelector('#btn-cancel-transfer')
      const fileInput = modal.querySelector('#tv-file-upload')
      const tsBox = modal.querySelector('#tv-timestamp-readout')
      const tsVal = modal.querySelector('#tv-timestamp-val')

      let barcodeDetectorInstance = null
      if ('BarcodeDetector' in window) {
        try {
          barcodeDetectorInstance = new window.BarcodeDetector({
            formats: ['qr_code', 'code_128', 'ean_13'],
          })
        } catch {
          barcodeDetectorInstance = null
        }
      }

      function executeCaptureSnapshot(detectedCode = null, isManualFallback = false) {
        if (!canvas || hasCapturedFrame) return
        hasCapturedFrame = true

        if (autoCaptureLoopId) {
          clearInterval(autoCaptureLoopId)
          autoCaptureLoopId = null
        }

        const ctx = canvas.getContext('2d')
        const width = canvas.width
        const height = canvas.height
        const channel = modal.querySelector('#tv-channel')?.value || initialChannel
        const refInput = modal.querySelector('#tv-reference')

        if (detectedCode && detectedCode !== 'MANUAL-CAPTURE' && refInput && !refInput.value) {
          refInput.value = detectedCode
        }
        const ref = refInput?.value.trim() || 'SIN-REF'

        const now = new Date()
        capturedTimestampISO = now.toISOString()
        capturedTimestampDisplay = now.toLocaleString('es-CO', {
          dateStyle: 'medium',
          timeStyle: 'medium',
        })

        if (video && mediaStream && video.readyState >= 2 && !isManualFallback) {
          capturedVerificationMode = 'EVIDENCIA_FOTO_QR'
          ctx.drawImage(video, 0, 0, width, height)
        } else {
          capturedVerificationMode =
            stateSelect?.value === 'PAGO_PENDIENTE' ? 'PAGO_PENDIENTE' : 'REVISION_MANUAL'
          ctx.fillStyle = '#0f172a'
          ctx.fillRect(0, 0, width, height)
          ctx.strokeStyle = '#f59e0b'
          ctx.lineWidth = 2
          ctx.strokeRect(24, 24, width - 48, height - 110)

          ctx.fillStyle = '#fbbf24'
          ctx.font = 'bold 16px sans-serif'
          ctx.fillText(`CONSTANCIA MANUAL (${channel.toUpperCase()})`, 42, 68)

          ctx.fillStyle = '#f8fafc'
          ctx.font = 'bold 30px monospace'
          ctx.fillText(formatCOP(totalAmount), 42, 120)

          ctx.fillStyle = '#cbd5e1'
          ctx.font = '14px sans-serif'
          ctx.fillText(`Negocio: ${storeProfile?.store_name || 'Kairo POS'}`, 42, 162)
          ctx.fillText(`Referencia declarada: ${ref}`, 42, 192)
          ctx.fillStyle = '#fbbf24'
          ctx.fillText(`Estado: ${getPaymentStateLabel(capturedVerificationMode)}`, 42, 224)
        }

        ctx.fillStyle = 'rgba(9, 12, 16, 0.94)'
        ctx.fillRect(0, height - 68, width, 68)
        ctx.fillStyle = capturedVerificationMode === 'EVIDENCIA_FOTO_QR' ? '#38bdf8' : '#fbbf24'
        ctx.font = 'bold 12px monospace'
        ctx.fillText(
          `${channel.toUpperCase()} · ${formatCOP(totalAmount)} · REF: ${ref} · PENDIENTE CONCILIACIÓN`,
          16,
          height - 40
        )
        ctx.fillStyle = '#ffffff'
        ctx.font = '11px monospace'
        ctx.fillText(`CAPTURA: ${capturedTimestampDisplay}`, 16, height - 18)

        capturedDataUrl = canvas.toDataURL('image/jpeg', 0.85)
        if (stateSelect) stateSelect.value = capturedVerificationMode

        if (mediaStream) {
          try {
            mediaStream.getTracks().forEach((t) => t.stop())
          } catch {}
          mediaStream = null
        }

        playScannerBeep()

        if (video) video.hidden = true
        canvas.hidden = false
        if (btnManual) btnManual.hidden = true
        if (btnRetake) btnRetake.hidden = false
        if (tsBox && tsVal) {
          tsVal.textContent = `${capturedTimestampDisplay} · ${getPaymentStateLabel(capturedVerificationMode)}`
          tsBox.hidden = false
        }
        if (statusText) {
          statusText.textContent = getPaymentStateLabel(capturedVerificationMode)
        }
      }

      if (capturedDataUrl && canvas) {
        const img = new Image()
        img.onload = () => {
          const ctx = canvas.getContext('2d')
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        }
        img.src = capturedDataUrl
      }

      fileInput?.addEventListener('change', (e) => {
        const file = e.target.files?.[0]
        if (!file) return
        if (file.size > 1.5 * 1024 * 1024) {
          showToast('error', 'La imagen del comprobante no debe superar 1.5 MB.')
          return
        }
        const reader = new FileReader()
        reader.onload = () => {
          const img = new Image()
          img.onload = () => {
            if (!canvas) return
            const ctx = canvas.getContext('2d')
            ctx.fillStyle = '#0f172a'
            ctx.fillRect(0, 0, canvas.width, canvas.height)
            const ratio = Math.min(canvas.width / img.width, canvas.height / img.height)
            const dw = img.width * ratio
            const dh = img.height * ratio
            ctx.drawImage(img, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh)
            const now = new Date()
            capturedTimestampISO = now.toISOString()
            capturedTimestampDisplay = now.toLocaleString('es-CO', {
              dateStyle: 'medium',
              timeStyle: 'medium',
            })
            capturedVerificationMode = 'EVIDENCIA_FOTO_QR'
            capturedDataUrl = canvas.toDataURL('image/jpeg', 0.85)
            hasCapturedFrame = true
            if (stateSelect) stateSelect.value = 'EVIDENCIA_FOTO_QR'
            if (video) video.hidden = true
            canvas.hidden = false
            if (btnManual) btnManual.hidden = true
            if (btnRetake) btnRetake.hidden = false
            if (tsBox && tsVal) {
              tsVal.textContent = `${capturedTimestampDisplay} · ${getPaymentStateLabel('EVIDENCIA_FOTO_QR')}`
              tsBox.hidden = false
            }
            if (statusText) statusText.textContent = getPaymentStateLabel('EVIDENCIA_FOTO_QR')
            stopCameraStream()
          }
          img.src = String(reader.result || '')
        }
        reader.readAsDataURL(file)
      })

      async function startVideoAnalysis() {
        hasCapturedFrame = false
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          if (statusText) {
            statusText.textContent =
              'Cámara no disponible · Puedes subir captura o guardar referencia manual.'
          }
          return
        }

        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 640 },
              height: { ideal: 420 },
            },
            audio: false,
          })

          if (isClosed) {
            stream.getTracks().forEach((t) => t.stop())
            return
          }
          mediaStream = stream

          if (video) {
            video.srcObject = mediaStream
            await video.play().catch(() => {})
          }

          if (statusText) {
            statusText.textContent = 'Cámara activa · Captura el comprobante del cliente si lo deseas.'
          }

          if (barcodeDetectorInstance) {
            autoCaptureLoopId = setInterval(async () => {
              if (hasCapturedFrame || isAnalyzingFrame || !video || video.readyState < 2) return
              isAnalyzingFrame = true
              try {
                const barcodes = await barcodeDetectorInstance.detect(video).catch(() => [])
                if (barcodes && barcodes.length > 0 && !hasCapturedFrame) {
                  const detected = barcodes[0].rawValue || 'QR-TRANSFER-DETECTED'
                  executeCaptureSnapshot(detected, false)
                }
              } catch {
                // ignore
              } finally {
                isAnalyzingFrame = false
              }
            }, 150)
          }
        } catch {
          if (statusText) {
            statusText.textContent =
              'Sin acceso a cámara · Puedes subir imagen o registrar la referencia manualmente.'
          }
        }
      }

      if (!capturedDataUrl) {
        startVideoAnalysis()
      }

      btnManual?.addEventListener('click', () => {
        const hasLiveVideo = Boolean(video && mediaStream && video.readyState >= 2)
        executeCaptureSnapshot('MANUAL-CAPTURE', !hasLiveVideo)
      })

      btnRetake?.addEventListener('click', () => {
        capturedDataUrl = null
        hasCapturedFrame = false
        isClosed = false
        if (canvas) canvas.hidden = true
        if (video) video.hidden = false
        if (btnManual) btnManual.hidden = false
        if (btnRetake) btnRetake.hidden = true
        if (tsBox) tsBox.hidden = true
        startVideoAnalysis()
      })

      btnCancel?.addEventListener('click', () => {
        stopCameraStream()
        closeDialog()
      })

      btnSave?.addEventListener('click', () => {
        const channel = modal.querySelector('#tv-channel')?.value || initialChannel
        const reference = modal.querySelector('#tv-reference')?.value.trim() || ''
        const selectedMode = stateSelect?.value || capturedVerificationMode || 'REVISION_MANUAL'
        const effectiveMode =
          selectedMode === 'EVIDENCIA_FOTO_QR' && !capturedDataUrl
            ? 'REVISION_MANUAL'
            : selectedMode

        const now = new Date()
        const tsIso = capturedTimestampISO || now.toISOString()
        const tsDisp =
          capturedTimestampDisplay ||
          now.toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'medium' })

        const curState = getState()
        const chLower = channel.toLowerCase()
        const methodCode =
          chLower === 'bancolombia'
            ? 'bancolombia'
            : chLower === 'daviplata'
              ? 'daviplata'
              : chLower === 'transferencia'
                ? 'transferencia'
                : 'nequi'

        const patch = {
          transferVerification: {
            channel,
            reference,
            verification_mode: effectiveMode,
            photo_data_url: capturedDataUrl || null,
            timestamp: tsIso,
            timestamp_display: tsDisp,
          },
        }
        if (curState.paymentMethod === 'mixto') {
          patch.mixedTransferChannel = methodCode
        } else {
          patch.paymentMethod = methodCode
        }

        setState(patch)
        stopCameraStream()
        closeDialog()
        showToast('ok', `${channel}: ${getPaymentStateLabel(effectiveMode)}.`, 5000)
      })
    },
  })
}
