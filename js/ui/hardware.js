/**
 * js/ui/hardware.js — Integración de Hardware (Cámara Trasera, Escáner de Código de Barras y Verificador de Pagos)
 * 1. Lector de Código de Barras vía CDN (html5-qrcode) para agregar productos automáticamente al POS.
 * 2. Verificador de Transferencias (Nequi / Bancolombia): captura frame de <video> en <canvas> con sello de fecha/hora (timestamp).
 */

import { getState, setState, addProductToCart, showToast } from '../state.js'
import { openDialog, closeDialog } from './dialog.js'
import { formatCOP } from '../utils/money.js'
import { icon } from './icons.js'
import { getStoredProfileSync } from '../core/localStore.js'

function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Emite un tono corto de confirmación tipo escáner láser usando Web Audio API
 */
function playScannerBeep() {
  try {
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
  } catch {
    // Ignorar si el navegador bloquea audio sin gesto previo
  }
}

/**
 * Busca el producto por código de barras o SKU y lo agrega automáticamente al carrito del POS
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
    showToast('error', `Código "${code}" no encontrado en el catálogo.`)
    return null
  }

  const res = addProductToCart(st.cart, match, 1)
  if (!res.ok) {
    showToast('error', res.error)
    return null
  }
  setState({ cart: res.cart })
  playScannerBeep()
  showToast('ok', `Escaneado: ${match.name} (${formatCOP(match.sale_price)})`)
  return match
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
      try {
        await html5ScannerInstance.stop()
        await html5ScannerInstance.clear()
      } catch {
        // ignore
      }
      html5ScannerInstance = null
    }
    if (activeStream) {
      try {
        activeStream.getTracks().forEach((t) => {
          try {
            t.stop()
          } catch {
            // ignore
          }
        })
      } catch {
        // ignore
      }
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
          container.innerHTML = `
            <video playsinline autoplay muted style="width: 100%; height: 100%; object-fit: cover;"></video>
          `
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
    if (statusBarEl) {
      statusBarEl.textContent = err.message
    }
    onError(err)
  }

  return { stop }
}

/**
 * 1. Lector de Código de Barras con Cámara (html5-qrcode vía CDN)
 */
export function openBarcodeScannerModal() {
  const st = getState()
  const sampleProducts = (st.products || [])
    .filter((p) => p.is_active && p.available_stock > 0 && p.barcode)
    .slice(0, 12)

  let html5QrScanner = null
  let isScanning = false

  async function stopScannerCleanly() {
    if (html5QrScanner && isScanning) {
      try {
        await html5QrScanner.stop()
        await html5QrScanner.clear()
      } catch {
        // Ignorar errores al desmontar cámara
      }
      isScanning = false
    }
  }

  openDialog({
    title: 'Lector de Código de Barras (Cámara)',
    subtitle: 'Apunta la cámara trasera del celular al código EAN-13 / QR del producto para registrarlo en el ticket.',
    maxWidth: '520px',
    onClose: () => {
      stopScannerCleanly()
    },
    bodyHTML: `
      <div class="hardware-modal-stack">
        <div class="scanner-viewport-wrap">
          <div id="barcode-camera-reader" class="barcode-reader-box"></div>
          <div id="scanner-status-bar" class="scanner-status-bar">
            <span>Inicializando cámara trasera (html5-qrcode)...</span>
          </div>
        </div>

        <div class="scanner-manual-box">
          <div class="fieldset-title">Prueba rápida / Entrada directa de código EAN</div>
          <form id="form-manual-barcode" class="scanner-manual-row">
            <input
              id="input-manual-barcode"
              type="text"
              placeholder="Ej. 7701000000015 o SKU ABA-001"
              value="${escapeHTML(sampleProducts[0]?.barcode || '')}"
              required
            />
            <button type="submit" class="btn btn-primary btn-sm" id="btn-trigger-scan">
              ${icon('barcode', 15)}
              <span>Registrar Código</span>
            </button>
          </form>

          <div class="quick-barcode-chips">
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
        </div>

        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" id="btn-close-scanner">Cerrar Escáner</button>
        </div>
      </div>
    `,
    onMount(modal) {
      const statusBar = modal.querySelector('#scanner-status-bar')
      const closeBtn = modal.querySelector('#btn-close-scanner')

      closeBtn?.addEventListener('click', async () => {
        await stopScannerCleanly()
        closeDialog()
      })

      // Botones rápidos de prueba / simulación de escaneo
      modal.querySelectorAll('[data-quick-barcode]').forEach((chip) => {
        chip.addEventListener('click', async () => {
          const code = chip.getAttribute('data-quick-barcode')
          const input = modal.querySelector('#input-manual-barcode')
          if (input) input.value = code
          const found = handleScannedCode(code)
          if (found) {
            await stopScannerCleanly()
            closeDialog()
          }
        })
      })

      modal.querySelector('#form-manual-barcode')?.addEventListener('submit', async (e) => {
        e.preventDefault()
        const code = modal.querySelector('#input-manual-barcode')?.value
        const found = handleScannedCode(code)
        if (found) {
          await stopScannerCleanly()
          closeDialog()
        }
      })

      // Iniciar cámara trasera con Html5Qrcode (cargado vía CDN en /app/index.html)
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
                const found = handleScannedCode(decodedText)
                if (found) {
                  await stopScannerCleanly()
                  closeDialog()
                }
              },
              () => {
                // Frame sin código detectado aún
              }
            )
            .then(() => {
              isScanning = true
              if (statusBar) {
                statusBar.textContent = 'Cámara activa: enfoca el código de barras del producto.'
              }
            })
            .catch((err) => {
              if (statusBar) {
                statusBar.textContent = `Cámara física no disponible (${err?.message || 'sin permisos'}). Usa el lector manual o rápido abajo.`
              }
            })
        } catch {
          if (statusBar) {
            statusBar.textContent =
              'Modo sin cámara física activo. Selecciona o ingresa el código EAN abajo.'
          }
        }
      } else {
        if (statusBar) {
          statusBar.textContent =
            'Librería html5-qrcode lista en modo entrada directa de código.'
        }
      }
    },
  })
}

/**
 * 2. Verificador de Pagos (Nequi / Bancolombia):
 * Abre la cámara trasera del dispositivo, permite tomar una foto capturando el frame de video
 * en un <canvas>, estampa fecha y hora exacta (timestamp) y la guarda en el registro de la venta.
 */
export function openTransferVerifierModal(totalAmount) {
  const st = getState()
  const existing = st.transferVerification
  const storeProfile = getStoredProfileSync()
  let mediaStream = null
  let capturedDataUrl = existing?.photo_data_url || null
  let capturedTimestampISO = existing?.timestamp || null
  let capturedTimestampDisplay = existing?.timestamp_display || null
  let autoCaptureLoopId = null
  let isAnalyzingFrame = false
  let hasCapturedFrame = Boolean(capturedDataUrl)

  function stopCameraStream() {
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

  openDialog({
    title: 'Verificar Transferencia (Nequi / Bancolombia)',
    subtitle: `Captura automática al detectar QR o comprobante en vivo por ${formatCOP(totalAmount)}. Sin pulsar obturador.`,
    maxWidth: '560px',
    onClose: () => {
      stopCameraStream()
    },
    bodyHTML: `
      <div class="hardware-modal-stack">
        <div class="form-row-2">
          <div class="form-field">
            <label for="tv-channel">Entidad / Billetera *</label>
            <select id="tv-channel">
              <option value="Nequi" ${existing?.channel === 'Nequi' ? 'selected' : ''}>Nequi</option>
              <option value="Bancolombia" ${existing?.channel === 'Bancolombia' ? 'selected' : ''}>Bancolombia (A la Mano / QR)</option>
              <option value="Daviplata" ${existing?.channel === 'Daviplata' ? 'selected' : ''}>Daviplata</option>
            </select>
          </div>
          <div class="form-field">
            <label for="tv-reference">Referencia / Código detectado</label>
            <input id="tv-reference" type="text" placeholder="Ej. QR-98402 o M89402" value="${escapeHTML(existing?.reference || '')}" />
          </div>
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
            <span id="tv-camera-status-text">${capturedDataUrl ? 'Fotograma conservado' : 'Analizando video en vivo para auto-captura...'}</span>
          </div>

          <div id="tv-auto-scanner-line" class="qr-scanner-line" ${capturedDataUrl ? 'hidden' : ''}></div>
        </div>

        <div id="tv-timestamp-readout" class="timestamp-readout" ${capturedTimestampDisplay ? '' : 'hidden'}>
          <strong>Fecha y hora exacta de captura:</strong>
          <span id="tv-timestamp-val" class="mono">${escapeHTML(capturedTimestampDisplay || '')}</span>
        </div>

        <div class="camera-controls-bar">
          <button type="button" class="btn btn-outline btn-sm" id="btn-retake-transfer" ${capturedDataUrl ? '' : 'hidden'}>
            ${icon('refresh', 14)}
            <span>Repetir Captura</span>
          </button>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-manual-transfer-snap" ${capturedDataUrl ? 'hidden' : ''} title="Capturar fotograma manual si la pantalla no tiene código QR">
            ${icon('camera', 14)}
            <span>Captura manual</span>
          </button>
        </div>

        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" id="btn-cancel-transfer">Cancelar</button>
          <button
            type="button"
            class="btn btn-primary"
            id="btn-save-transfer-verification"
            ${capturedDataUrl ? '' : 'disabled'}
          >
            ${icon('check', 16)}
            <span>Guardar Verificación en la Venta</span>
          </button>
        </div>
      </div>
    `,
    onMount(modal) {
      const video = modal.querySelector('#transfer-video-stream')
      const canvas = modal.querySelector('#transfer-capture-canvas')
      const statusText = modal.querySelector('#tv-camera-status-text')
      const btnManual = modal.querySelector('#btn-manual-transfer-snap')
      const btnRetake = modal.querySelector('#btn-retake-transfer')
      const btnSave = modal.querySelector('#btn-save-transfer-verification')
      const btnCancel = modal.querySelector('#btn-cancel-transfer')
      const tsBox = modal.querySelector('#tv-timestamp-readout')
      const tsVal = modal.querySelector('#tv-timestamp-val')
      const scanLine = modal.querySelector('#tv-auto-scanner-line')

      let barcodeDetectorInstance = null
      if ('BarcodeDetector' in window) {
        try {
          barcodeDetectorInstance = new window.BarcodeDetector({ formats: ['qr_code', 'code_128', 'ean_13'] })
        } catch {
          barcodeDetectorInstance = null
        }
      }

      let capturedVerificationMode = st.transferVerification?.verification_mode || 'EVIDENCIA_FOTO_QR'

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
        const channel = modal.querySelector('#tv-channel')?.value || 'Nequi'
        const refInput = modal.querySelector('#tv-reference')

        if (detectedCode && detectedCode !== 'MANUAL-CAPTURE' && refInput && !refInput.value) {
          refInput.value = detectedCode
        }
        const ref = refInput?.value.trim() || detectedCode || 'PENDIENTE-REF'

        const now = new Date()
        capturedTimestampISO = now.toISOString()
        capturedTimestampDisplay = now.toLocaleString('es-CO', {
          dateStyle: 'medium',
          timeStyle: 'medium',
        })

        // 1. Distinguir entre fotograma real capturado de cámara vs Revisión Manual sin cámara
        if (video && mediaStream && video.readyState >= 2 && !isManualFallback) {
          capturedVerificationMode = 'EVIDENCIA_FOTO_QR'
          ctx.drawImage(video, 0, 0, width, height)
        } else {
          capturedVerificationMode = 'REVISION_MANUAL'
          ctx.fillStyle = '#11161f'
          ctx.fillRect(0, 0, width, height)

          ctx.strokeStyle = '#d97706'
          ctx.lineWidth = 2
          ctx.strokeRect(24, 24, width - 48, height - 110)

          ctx.fillStyle = '#fbbf24'
          ctx.font = 'bold 17px sans-serif'
          ctx.fillText(`REGISTRO MANUAL DE TRANSFERENCIA (${channel.toUpperCase()})`, 42, 68)

          ctx.fillStyle = '#f3f4f6'
          ctx.font = 'bold 32px monospace'
          ctx.fillText(formatCOP(totalAmount), 42, 122)

          ctx.fillStyle = '#9ca3af'
          ctx.font = '14px sans-serif'
          ctx.fillText(
            `Establecimiento: ${storeProfile?.store_name || 'Tienda Kairo POS'} (NIT: ${storeProfile?.nit || '900.000.000-1'})`,
            42,
            165
          )
          ctx.fillText(`Referencia declarada: ${ref}`, 42, 195)
          ctx.fillStyle = '#fbbf24'
          ctx.fillText(`Estado: PENDIENTE DE CONCILIACIÓN / REVISIÓN MANUAL DEL DUEÑO`, 42, 225)
          ctx.fillStyle = '#94a3b8'
          ctx.font = '12px sans-serif'
          ctx.fillText(`(Sin confirmación en línea del proveedor bancario ni fotograma de cámara)`, 42, 250)
        }

        // 2. Estampar franja inferior con sello de auditoría y modo explícito
        ctx.fillStyle = 'rgba(9, 12, 16, 0.94)'
        ctx.fillRect(0, height - 74, width, 74)

        ctx.fillStyle = capturedVerificationMode === 'EVIDENCIA_FOTO_QR' ? '#10b981' : '#fbbf24'
        ctx.font = 'bold 12.5px monospace'
        ctx.fillText(
          `MODO: ${capturedVerificationMode} · ${channel.toUpperCase()} · ${formatCOP(totalAmount)} · REF: ${ref}`,
          18,
          height - 44
        )

        ctx.fillStyle = '#ffffff'
        ctx.font = '11.5px monospace'
        ctx.fillText(
          `TIMESTAMP: ${capturedTimestampDisplay} (${capturedTimestampISO})`,
          18,
          height - 20
        )

        capturedDataUrl = canvas.toDataURL('image/jpeg', 0.88)

        // Detener inmediatamente los tracks de hardware de la cámara
        if (mediaStream) {
          try {
            mediaStream.getTracks().forEach((t) => t.stop())
          } catch {}
          mediaStream = null
        }

        playScannerBeep()

        if (video) video.hidden = true
        canvas.hidden = false
        if (scanLine) scanLine.hidden = true
        if (btnManual) btnManual.hidden = true
        if (btnRetake) btnRetake.hidden = false
        if (btnSave) btnSave.disabled = false
        if (tsBox && tsVal) {
          tsVal.textContent = `${capturedTimestampDisplay} (${capturedVerificationMode})`
          tsBox.hidden = false
        }
        if (statusText) {
          statusText.textContent =
            capturedVerificationMode === 'EVIDENCIA_FOTO_QR'
              ? 'Evidencia fotográfica capturada de cámara.'
              : 'Registrado para revisión manual (pendiente de conciliación bancaria).'
        }
      }

      // Si ya existía captura previa
      if (capturedDataUrl && canvas) {
        const img = new Image()
        img.onload = () => {
          const ctx = canvas.getContext('2d')
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        }
        img.src = capturedDataUrl
      }

      async function startVideoAnalysis() {
        hasCapturedFrame = false
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          if (statusText) {
            statusText.textContent = 'Cámara no disponible · Usa registro de referencia para revisión manual.'
          }
          return
        }

        try {
          mediaStream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 640 },
              height: { ideal: 420 },
            },
            audio: false,
          })

          if (video) {
            video.srcObject = mediaStream
            await video.play().catch(() => {})
          }

          if (statusText) {
            statusText.textContent = 'Cámara trasera activa · Muestra el QR o comprobante frente al lente'
          }

          // Bucle de análisis de video en vivo (120ms) sin obturador
          autoCaptureLoopId = setInterval(async () => {
            if (hasCapturedFrame || isAnalyzingFrame || !video || video.readyState < 2) return
            isAnalyzingFrame = true
            try {
              if (barcodeDetectorInstance) {
                const barcodes = await barcodeDetectorInstance.detect(video).catch(() => [])
                if (barcodes && barcodes.length > 0 && !hasCapturedFrame) {
                  const detected = barcodes[0].rawValue || 'QR-TRANSFER-DETECTED'
                  executeCaptureSnapshot(detected, false)
                }
              }
            } catch {
              // Ignore frame detection hiccups
            } finally {
              isAnalyzingFrame = false
            }
          }, 120)

        } catch (err) {
          if (statusText) {
            statusText.textContent = 'Permiso de cámara no concedido · Usa registro manual para conciliación.'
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
        if (canvas) canvas.hidden = true
        if (video) video.hidden = false
        if (scanLine) scanLine.hidden = false
        if (btnManual) btnManual.hidden = false
        if (btnRetake) btnRetake.hidden = true
        if (btnSave) btnSave.disabled = true
        if (tsBox) tsBox.hidden = true
        startVideoAnalysis()
      })

      btnCancel?.addEventListener('click', () => {
        stopCameraStream()
        closeDialog()
      })

      btnSave?.addEventListener('click', () => {
        if (!capturedDataUrl) return
        const channel = modal.querySelector('#tv-channel')?.value || 'Nequi'
        const reference = modal.querySelector('#tv-reference')?.value.trim() || ''
        const methodCode =
          channel.toLowerCase() === 'bancolombia'
            ? 'bancolombia'
            : channel.toLowerCase() === 'daviplata'
              ? 'daviplata'
              : 'nequi'

        setState({
          paymentMethod: methodCode,
          transferVerification: {
            channel,
            reference,
            verification_mode: capturedVerificationMode,
            photo_data_url: capturedDataUrl,
            timestamp: capturedTimestampISO,
            timestamp_display: capturedTimestampDisplay,
          },
        })

        stopCameraStream()
        closeDialog()
        const modeLabel =
          capturedVerificationMode === 'EVIDENCIA_FOTO_QR'
            ? 'Evidencia fotográfica capturada'
            : 'Registrado para revisión manual'
        showToast('ok', `${channel}: ${modeLabel} y adjuntado a la venta.`)
      })
    },
  })
}

