import { formatCOP } from '../utils/money.js'
import { formatQty } from '../utils/quantities.js'
import { escapeHTML, sanitizeImageSrc } from '../utils/sanitize.js'
import { getStoredProfileSync } from '../core/localStore.js'
import { registerSalePrintRequest } from '../services/sales.js'
import { getState, setState, showToast } from '../state.js'
import { getPaymentStateLabel } from './hardware.js'
import { openDialog } from './dialog.js'
import { icon } from './icons.js'

export function openSaleReceiptModal(sale) {
  if (!sale) return

  const st = getState()
  const store = sale.store_snapshot || st.storeProfile || getStoredProfileSync()
  const dateStr = new Date(sale.created_at).toLocaleString('es-CO', {
    dateStyle: 'medium',
    timeStyle: 'medium',
  })

  const isVoided = sale.status === 'ANULADA'
  const isPartialReturn = sale.status === 'DEVOLUCION_PARCIAL'
  const printCount = Number(sale.print_count || 0)
  const thermalWidth = st.receiptWidth === '58mm' ? '58mm' : '80mm'

  const voidedDateStr = sale.voided_at
    ? new Date(sale.voided_at).toLocaleString('es-CO', {
        dateStyle: 'medium',
        timeStyle: 'medium',
      })
    : ''

  const totalUnits = (sale.items || []).reduce((acc, it) => acc + Number(it.quantity || 0), 0)

  const linesHTML = (sale.items || [])
    .map((item) => {
      const lotArr = item.allocations || item.lots || []
      const lotsTag = lotArr
        .map((l) => `${escapeHTML(l.lot_number)} (${isVoided ? 'Revertido' : `-${l.quantity}`})`)
        .join(', ')
      return `
        <tr>
          <td>
            <div class="receipt-prod-name">${escapeHTML(item.product_name)}</div>
            <div class="receipt-prod-meta">SKU: ${escapeHTML(item.product_sku || item.sku || '')}${lotsTag ? ` · Lote: ${lotsTag}` : ''}</div>
          </td>
          <td class="num">${formatQty(item.quantity, item.unit)}</td>
          <td class="num">${formatCOP(item.unit_price)}</td>
          <td class="num"><strong>${formatCOP(item.subtotal)}</strong></td>
        </tr>
      `
    })
    .join('')

  const tv = sale.transfer_verification
  const safePhotoUrl = tv ? sanitizeImageSrc(tv.photo_data_url, '') : ''
  const tvModeLabel = tv ? getPaymentStateLabel(tv.verification_mode) : ''
  const breakdown = sale.payment_breakdown || null

  const storeLocationParts = [store?.address, store?.neighborhood, store?.city].filter(Boolean)

  let beforePrintHandler = null

  openDialog({
    title: `Comprobante · ${sale.folio}${isVoided ? ' [ANULADA]' : isPartialReturn ? ' [DEV. PARCIAL]' : ''}`,
    subtitle: isVoided
      ? 'Comprobante anulado con existencias reintegradas al inventario.'
      : 'Documento interno de control comercial listo para impresión térmica 58mm / 80mm.',
    maxWidth: '540px',
    onClose() {
      if (beforePrintHandler) {
        window.removeEventListener('beforeprint', beforePrintHandler)
        beforePrintHandler = null
      }
    },
    bodyHTML: `
      <div class="receipt-toolbar-row">
        <span class="section-micro-label">Formato térmico</span>
        <div class="thermal-width-toggle" role="group" aria-label="Ancho de papel térmico">
          <button type="button" class="btn btn-xs ${thermalWidth === '58mm' ? 'btn-primary' : 'btn-outline'}" data-thermal-width="58mm">58 mm</button>
          <button type="button" class="btn btn-xs ${thermalWidth === '80mm' ? 'btn-primary' : 'btn-outline'}" data-thermal-width="80mm">80 mm</button>
        </div>
      </div>

      <div class="receipt-sheet ${isVoided ? 'receipt-voided' : ''}" data-receipt-sheet data-thermal-width="${thermalWidth}">
        ${
          printCount > 0
            ? `<div class="receipt-reprint-badge">COPIA / REIMPRESIÓN #${printCount + 1}</div>`
            : ''
        }
        ${
          isVoided
            ? `
          <div class="void-receipt-banner">
            <div class="void-receipt-title">COMPROBANTE ANULADO</div>
            <div class="void-receipt-meta">
              <strong>Motivo:</strong> ${escapeHTML(sale.void_reason || 'No especificado')}<br/>
              <strong>Anulado por:</strong> ${escapeHTML(sale.voided_by_name || 'Dueño')} ${sale.voided_by_username ? `(@${escapeHTML(sale.voided_by_username)})` : ''} · ${escapeHTML(voidedDateStr)}<br/>
              <strong>Devolución:</strong> ${
                sale.refund_issued
                  ? `Sí (${formatCOP(sale.refund_amount)} vía ${escapeHTML(sale.refund_method || sale.payment_method)})`
                  : 'Sin devolución de dinero (solo reversión de inventario)'
              }
            </div>
          </div>
        `
            : ''
        }

        <div class="receipt-header">
          <div class="receipt-brand">${escapeHTML(store?.store_name || 'KAIRO POS')}</div>
          ${store?.nit ? `<div class="receipt-meta">NIT: ${escapeHTML(store.nit)}</div>` : ''}
          ${storeLocationParts.length ? `<div class="receipt-meta">${escapeHTML(storeLocationParts.join(' · '))}</div>` : ''}
          ${store?.phone ? `<div class="receipt-meta">Tel: ${escapeHTML(store.phone)}</div>` : ''}
          <div class="receipt-folio">Folio: <strong>${escapeHTML(sale.folio)}</strong> · Estado: <strong>${escapeHTML(sale.status || 'COMPLETADA')}</strong></div>
          <div class="receipt-meta">Fecha: ${escapeHTML(dateStr)}</div>
          <div class="receipt-meta">Cajero: ${escapeHTML(sale.seller_name)} (@${escapeHTML(sale.seller_username)})</div>
          <div class="receipt-meta">Pago: <strong>${escapeHTML(sale.payment_method_name || sale.payment_method)}</strong></div>
        </div>

        <table class="receipt-table">
          <thead>
            <tr>
              <th>Producto</th>
              <th class="num">Cant.</th>
              <th class="num">Unit.</th>
              <th class="num">Subt.</th>
            </tr>
          </thead>
          <tbody>
            ${linesHTML}
          </tbody>
        </table>

        <div class="receipt-totals">
          <div class="receipt-total-line">
            <span>Artículos (${(sale.items || []).length} líneas · ${Number(totalUnits.toFixed(3))} unid.)</span>
            <span>${formatCOP(sale.subtotal)}</span>
          </div>
          ${
            Number(sale.discount_amount || 0) > 0
              ? `
            <div class="receipt-total-line">
              <span>Descuento</span>
              <span>-${formatCOP(sale.discount_amount)}</span>
            </div>
          `
              : ''
          }
          ${
            Number(sale.tax_amount || 0) > 0
              ? `
            <div class="receipt-total-line">
              <span>IVA (${Number(sale.tax_rate || 0)}%)</span>
              <span>${formatCOP(sale.tax_amount)}</span>
            </div>
          `
              : ''
          }
          <div class="receipt-total-line main">
            <span>${isVoided ? 'Total Original (Anulado)' : 'Total a Pagar'}</span>
            <strong>${formatCOP(sale.total)}</strong>
          </div>
          ${
            sale.payment_method === 'mixto' && breakdown
              ? `
            <div class="receipt-total-line">
              <span>Efectivo aplicado</span>
              <span>${formatCOP(breakdown.cash_amount || 0)}</span>
            </div>
            <div class="receipt-total-line">
              <span>Transferencia (${escapeHTML(breakdown.transfer_channel || 'digital')})</span>
              <span>${formatCOP(breakdown.transfer_amount || 0)}</span>
            </div>
          `
              : ''
          }
          <div class="receipt-total-line">
            <span>Monto Recibido</span>
            <span>${formatCOP(sale.amount_received)}</span>
          </div>
          ${
            sale.payment_method === 'efectivo' || sale.payment_method === 'mixto'
              ? `
            <div class="receipt-total-line">
              <span>Cambio Entregado</span>
              <strong>${formatCOP(sale.change_amount || 0)}</strong>
            </div>
          `
              : ''
          }
        </div>

        ${
          Array.isArray(sale.returns) && sale.returns.length > 0
            ? `
          <div class="receipt-verification-box">
            <div class="fieldset-title">Devoluciones Parciales Registradas (${sale.returns.length})</div>
            ${sale.returns
              .map(
                (ret) =>
                  `<div class="receipt-meta">-${formatCOP(ret.refund_amount)} (${escapeHTML(ret.refund_method)}) · ${escapeHTML(ret.reason)}</div>`
              )
              .join('')}
          </div>
        `
            : ''
        }

        ${
          tv
            ? `
          <div class="receipt-verification-box">
            <div class="fieldset-title">Registro de Transferencia (${escapeHTML(tv.channel)})</div>
            <div class="receipt-meta">Estado: <strong>${escapeHTML(tvModeLabel)}</strong>${tv.reference ? ` · Ref: ${escapeHTML(tv.reference)}` : ''}</div>
            ${safePhotoUrl ? `<img src="${escapeHTML(safePhotoUrl)}" alt="Evidencia de transferencia" class="receipt-verification-img" />` : ''}
            <div class="receipt-meta mono">Fecha registro: ${escapeHTML(tv.timestamp_display || tv.timestamp)}</div>
          </div>
        `
            : ''
        }

        ${sale.notes ? `<div class="receipt-notes">Observación: ${escapeHTML(sale.notes)}</div>` : ''}

        <div class="receipt-legal-disclaimer">
          Comprobante interno de control operativo Kairo POS. No equivale a factura electrónica de venta DIAN.
        </div>
      </div>

      <!-- Panel de Revisión Previa para Compartir por WhatsApp -->
      <div id="whatsapp-share-panel" class="callout-card" hidden>
        <div class="fieldset-title" style="margin-bottom:6px;">Revisar Resumen antes de Enviar por WhatsApp</div>
        <div class="form-field" style="margin-bottom:8px;">
          <label for="wa-phone-input">Teléfono del Cliente (opcional, ej. 3001234567)</label>
          <input id="wa-phone-input" type="tel" placeholder="Dejar vacío para elegir contacto en WhatsApp" />
        </div>
        <div class="form-field" style="margin-bottom:10px;">
          <label for="wa-message-textarea">Mensaje del Comprobante (editable)</label>
          <textarea id="wa-message-textarea" rows="6" style="font-family:var(--font-mono); font-size:12px;"></textarea>
        </div>
        <div style="display:flex; gap:8px; justify-content:flex-end; flex-wrap:wrap;">
          <button type="button" class="btn btn-ghost btn-sm" id="btn-wa-cancel">Ocultar</button>
          <button type="button" class="btn btn-outline btn-sm" id="btn-wa-copy">${icon('copy', 13)} Copiar Texto</button>
          <button type="button" class="btn btn-primary btn-sm" id="btn-wa-send-confirm">
            ${icon('check', 14)}
            <span>Abrir WhatsApp</span>
          </button>
        </div>
      </div>

      <div class="dialog-actions" style="flex-wrap:wrap; gap:8px;">
        <button type="button" class="btn btn-outline" id="btn-share-whatsapp">
          ${icon('message', 15)}
          <span>WhatsApp</span>
        </button>
        <button type="button" class="btn btn-outline" id="btn-print-receipt">
          ${icon('printer', 15)}
          <span>Imprimir (${thermalWidth})</span>
        </button>
        <button type="button" class="btn btn-primary" data-dialog-close>Cerrar</button>
      </div>
    `,
    onMount(modal) {
      const storeName = store?.store_name || 'KAIRO POS'
      const defaultWaLines = [
        `*${storeName}*`,
        store?.nit ? `NIT: ${store.nit}` : null,
        store?.phone ? `Tel: ${store.phone}` : null,
        `Comprobante: *${sale.folio}* (${sale.status || 'COMPLETADA'})`,
        `Fecha: ${dateStr}`,
        `Atendido por: ${sale.seller_name || 'Cajero'}`,
        `---------------------------`,
        ...(sale.items || []).map(
          (it) =>
            `• ${it.product_name}: ${formatQty(it.quantity, it.unit)} x ${formatCOP(it.unit_price)} = *${formatCOP(it.subtotal)}*`
        ),
        `---------------------------`,
        Number(sale.discount_amount || 0) > 0
          ? `Descuento: -${formatCOP(sale.discount_amount)}`
          : null,
        Number(sale.tax_amount || 0) > 0
          ? `IVA (${sale.tax_rate}%): ${formatCOP(sale.tax_amount)}`
          : null,
        `*TOTAL: ${formatCOP(sale.total)}*`,
        `Método de pago: ${sale.payment_method_name || sale.payment_method}`,
        sale.status === 'ANULADA'
          ? `[COMPROBANTE ANULADO]: ${sale.void_reason || ''}`
          : `Comprobante interno Kairo POS (no equivale a factura electrónica DIAN). ¡Gracias por tu compra!`,
      ].filter(Boolean)

      const defaultWaText = defaultWaLines.join('\n')
      const waPanel = modal.querySelector('#whatsapp-share-panel')
      const waTextarea = modal.querySelector('#wa-message-textarea')
      const waPhoneInput = modal.querySelector('#wa-phone-input')
      const receiptEl = modal.querySelector('[data-receipt-sheet]')
      const printBtn = modal.querySelector('#btn-print-receipt')

      let currentThermalWidth = thermalWidth

      modal.querySelectorAll('[data-thermal-width]').forEach((btn) => {
        if (!btn.matches('button')) return
        btn.addEventListener('click', () => {
          currentThermalWidth = btn.getAttribute('data-thermal-width') || '80mm'
          try {
            localStorage.setItem('kairo_receipt_width', currentThermalWidth)
          } catch {}
          setState({ receiptWidth: currentThermalWidth }, false)
          if (receiptEl) receiptEl.setAttribute('data-thermal-width', currentThermalWidth)
          modal.querySelectorAll('button[data-thermal-width]').forEach((b) => {
            const active = b.getAttribute('data-thermal-width') === currentThermalWidth
            b.className = `btn btn-xs ${active ? 'btn-primary' : 'btn-outline'}`
          })
          if (printBtn) {
            printBtn.innerHTML = `${icon('printer', 15)}<span>Imprimir (${currentThermalWidth})</span>`
          }
        })
      })

      modal.querySelector('#btn-share-whatsapp')?.addEventListener('click', () => {
        if (!waPanel) return
        if (waTextarea && !waTextarea.value) {
          waTextarea.value = defaultWaText
        }
        waPanel.hidden = !waPanel.hidden
        if (!waPanel.hidden && waTextarea) waTextarea.focus()
      })

      modal.querySelector('#btn-wa-cancel')?.addEventListener('click', () => {
        if (waPanel) waPanel.hidden = true
      })

      modal.querySelector('#btn-wa-copy')?.addEventListener('click', async () => {
        const text = waTextarea?.value || defaultWaText
        try {
          await navigator.clipboard.writeText(text)
          showToast('ok', 'Texto del comprobante copiado al portapapeles.', 4000)
        } catch {
          showToast('error', 'No se pudo copiar automáticamente; selecciona y copia el texto manualmente.')
        }
      })

      modal.querySelector('#btn-wa-send-confirm')?.addEventListener('click', () => {
        const text = waTextarea?.value || defaultWaText
        const rawPhone = (waPhoneInput?.value || '').replace(/\D/g, '')
        const normalizedPhone = rawPhone
          ? rawPhone.length === 10
            ? `57${rawPhone}`
            : rawPhone
          : ''
        const waUrl = normalizedPhone
          ? `https://wa.me/${normalizedPhone}?text=${encodeURIComponent(text)}`
          : `https://wa.me/?text=${encodeURIComponent(text)}`
        window.open(waUrl, '_blank', 'noopener,noreferrer')
      })

      function preparePrintRoot() {
        let printRoot = document.getElementById('print-root')
        if (!printRoot) {
          printRoot = document.createElement('div')
          printRoot.id = 'print-root'
          printRoot.setAttribute('aria-hidden', 'true')
          document.body.appendChild(printRoot)
        }
        document.documentElement.setAttribute('data-print-width', currentThermalWidth)
        printRoot.innerHTML = receiptEl ? receiptEl.outerHTML : ''
        return printRoot
      }

      beforePrintHandler = () => {
        preparePrintRoot()
      }
      window.addEventListener('beforeprint', beforePrintHandler)

      let isPrinting = false
      printBtn?.addEventListener('click', () => {
        if (isPrinting) return
        isPrinting = true

        const printRoot = preparePrintRoot()
        const cleanup = () => {
          window.removeEventListener('afterprint', cleanup)
          if (printRoot) printRoot.innerHTML = ''
          isPrinting = false
        }
        window.addEventListener('afterprint', cleanup)

        registerSalePrintRequest(sale.id)
          .then((updated) => {
            if (updated) sale.print_count = updated.print_count
          })
          .catch(() => {})

        try {
          window.print()
        } catch {
          cleanup()
        }
      })
    },
  })
}
