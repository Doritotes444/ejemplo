import { formatCOP } from '../utils/money.js'
import { formatQty } from '../utils/quantities.js'
import { getStoredProfileSync } from '../core/localStore.js'
import { openDialog } from './dialog.js'
import { icon } from './icons.js'

function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function isSafeImageSrc(url) {
  const s = String(url ?? '').trim()
  return (
    s.startsWith('data:image/jpeg;base64,') ||
    s.startsWith('data:image/png;base64,') ||
    s.startsWith('data:image/webp;base64,') ||
    s.startsWith('https://')
  )
}

export function openSaleReceiptModal(sale) {
  if (!sale) return

  const store = sale.store_snapshot || getStoredProfileSync()
  const dateStr = new Date(sale.created_at).toLocaleString('es-CO', {
    dateStyle: 'medium',
    timeStyle: 'medium',
  })

  const isVoided = sale.status === 'ANULADA'
  const voidedDateStr = sale.voided_at
    ? new Date(sale.voided_at).toLocaleString('es-CO', {
        dateStyle: 'medium',
        timeStyle: 'medium',
      })
    : ''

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
            <div class="receipt-prod-meta">SKU: ${escapeHTML(item.product_sku || item.sku || '')} ${lotsTag ? `· Lote: ${lotsTag}` : ''}</div>
          </td>
          <td class="num">${formatQty(item.quantity, item.unit)}</td>
          <td class="num">${formatCOP(item.unit_price)}</td>
          <td class="num"><strong>${formatCOP(item.subtotal)}</strong></td>
        </tr>
      `
    })
    .join('')

  const tv = sale.transfer_verification
  const safePhotoUrl = tv && isSafeImageSrc(tv.photo_data_url) ? tv.photo_data_url : null
  const tvModeLabel =
    tv?.verification_mode === 'EVIDENCIA_FOTO_QR'
      ? 'Evidencia Fotográfica Capturada (QR/Cámara)'
      : tv?.verification_mode === 'CONFIRMADO_PROVEEDOR'
        ? 'Confirmado en Línea por Proveedor'
        : 'Revisión Manual (Pendiente Conciliación)'

  openDialog({
    title: `Comprobante de Venta · ${sale.folio} ${isVoided ? '[ANULADA]' : ''}`,
    subtitle: isVoided
      ? 'Este comprobante fue anulado y sus existencias fueron reintegradas al inventario.'
      : 'Transacción confirmada y descontada del inventario.',
    maxWidth: '520px',
    bodyHTML: `
      <div id="printable-receipt" class="receipt-sheet ${isVoided ? 'receipt-voided' : ''}">
        ${
          isVoided
            ? `
          <div class="void-receipt-banner" style="padding:10px 12px; margin-bottom:12px; background:var(--danger-bg); border:1.5px solid var(--danger); border-radius:var(--radius-sm); color:var(--danger);">
            <div style="font-weight:700; font-size:var(--text-sm); text-transform:uppercase;">COMPROBANTE ANULADO</div>
            <div style="font-size:var(--text-xs); margin-top:3px;">
              <strong>Motivo:</strong> ${escapeHTML(sale.void_reason || 'No especificado')}<br/>
              <strong>Anulado por:</strong> ${escapeHTML(sale.voided_by_name || 'Dueño')} ${sale.voided_by_username ? `(@${escapeHTML(sale.voided_by_username)})` : ''} · ${escapeHTML(voidedDateStr)}<br/>
              <strong>Devolución de dinero:</strong> ${
                sale.refund_issued
                  ? `Sí (${formatCOP(sale.refund_amount)} vía ${escapeHTML(sale.refund_method || sale.payment_method)})`
                  : 'No hubo devolución de dinero (solo reversión de comprobante e inventario)'
              }
            </div>
          </div>
        `
            : ''
        }
        <div class="receipt-header">
          <div class="receipt-brand">${escapeHTML(store?.store_name || 'KAIRO POS')}</div>
          ${
            store
              ? `<div class="receipt-meta">NIT: ${escapeHTML(store.nit)} · ${escapeHTML(store.address)} (${escapeHTML(store.neighborhood)})</div>`
              : ''
          }
          <div class="receipt-folio">Folio: <strong>${escapeHTML(sale.folio)}</strong> · Estado: <strong>${escapeHTML(sale.status || 'COMPLETADA')}</strong></div>
          <div class="receipt-meta">Fecha y hora: ${escapeHTML(dateStr)}</div>
          <div class="receipt-meta">Atendido por: ${escapeHTML(sale.seller_name)} (@${escapeHTML(sale.seller_username)})</div>
          <div class="receipt-meta">Método de pago: <strong>${escapeHTML(sale.payment_method_name)}</strong></div>
        </div>

        <table class="receipt-table">
          <thead>
            <tr>
              <th>Producto</th>
              <th class="num">Cant.</th>
              <th class="num">Unit.</th>
              <th class="num">Subtotal</th>
            </tr>
          </thead>
          <tbody>
            ${linesHTML}
          </tbody>
        </table>

        <div class="receipt-totals">
          <div class="receipt-total-line">
            <span>Subtotal</span>
            <span>${formatCOP(sale.subtotal)}</span>
          </div>
          <div class="receipt-total-line main">
            <span>${isVoided ? 'Total Original (Anulado)' : 'Total Pagado'}</span>
            <strong>${formatCOP(sale.total)}</strong>
          </div>
          <div class="receipt-total-line">
            <span>Monto Recibido</span>
            <span>${formatCOP(sale.amount_received)}</span>
          </div>
          ${
            sale.payment_method === 'efectivo'
              ? `
            <div class="receipt-total-line">
              <span>Cambio Entregado</span>
              <strong>${formatCOP(sale.change_amount)}</strong>
            </div>
          `
              : ''
          }
        </div>

        ${
          tv
            ? `
            <div class="receipt-verification-box">
              <div class="fieldset-title">Verificación de Transferencia (${escapeHTML(tv.channel)})</div>
              <div class="receipt-meta">Modo: <strong>${escapeHTML(tvModeLabel)}</strong> ${tv.reference ? `· Ref: ${escapeHTML(tv.reference)}` : ''}</div>
              ${safePhotoUrl ? `<img src="${escapeHTML(safePhotoUrl)}" alt="Evidencia de transferencia" class="receipt-verification-img" />` : ''}
              <div class="receipt-meta mono">Timestamp: ${escapeHTML(tv.timestamp_display || tv.timestamp)}</div>
            </div>
          `
            : ''
        }

        ${sale.notes ? `<div class="receipt-notes">Observación: ${escapeHTML(sale.notes)}</div>` : ''}
      </div>

      <!-- Panel de Revisión Previa para Compartir por WhatsApp -->
      <div id="whatsapp-share-panel" class="callout-card" hidden style="margin-top:12px; padding:12px; border:1.5px solid var(--accent);">
        <div class="fieldset-title" style="margin-bottom:6px;">Revisar Resumen antes de Enviar por WhatsApp</div>
        <div class="form-field" style="margin-bottom:8px;">
          <label for="wa-phone-input">Teléfono del Cliente (opcional, ej. 3001234567)</label>
          <input id="wa-phone-input" type="tel" placeholder="Dejar vacío para elegir contacto en WhatsApp" />
        </div>
        <div class="form-field" style="margin-bottom:10px;">
          <label for="wa-message-textarea">Mensaje del Comprobante (editable antes de enviar)</label>
          <textarea id="wa-message-textarea" rows="6" style="font-family:var(--font-mono); font-size:12px;"></textarea>
        </div>
        <div style="display:flex; gap:8px; justify-content:flex-end;">
          <button type="button" class="btn btn-ghost btn-sm" id="btn-wa-cancel">Ocultar</button>
          <button type="button" class="btn btn-outline btn-sm" id="btn-wa-copy">Copiar Texto</button>
          <button type="button" class="btn btn-primary btn-sm" id="btn-wa-send-confirm">
            ${icon('check', 14)}
            <span>Abrir WhatsApp y Enviar</span>
          </button>
        </div>
      </div>

      <div class="dialog-actions" style="flex-wrap:wrap; gap:8px;">
        <button type="button" class="btn btn-outline" id="btn-share-whatsapp">
          ${icon('pos', 15)}
          <span>Compartir por WhatsApp</span>
        </button>
        <button type="button" class="btn btn-outline" id="btn-print-receipt">
          ${icon('printer', 15)}
          <span>Imprimir Comprobante</span>
        </button>
        <button type="button" class="btn btn-primary" data-dialog-close>Cerrar</button>
      </div>
    `,
    onMount(modal) {
      const storeName = store?.store_name || 'KAIRO POS'
      const defaultWaLines = [
        `*${storeName}*`,
        store?.nit ? `NIT: ${store.nit}` : null,
        `Comprobante: *${sale.folio}* (${sale.status || 'COMPLETADA'})`,
        `Fecha: ${dateStr}`,
        `Atendido por: ${sale.seller_name || 'Cajero'}`,
        `---------------------------`,
        ...(sale.items || []).map(
          (it) => `• ${it.product_name}: ${formatQty(it.quantity, it.unit)} x ${formatCOP(it.unit_price)} = *${formatCOP(it.subtotal)}*`
        ),
        `---------------------------`,
        `*TOTAL: ${formatCOP(sale.total)}*`,
        `Método de pago: ${sale.payment_method_name || sale.payment_method}`,
        sale.status === 'ANULADA' ? `[COMPROBANTE ANULADO]: ${sale.void_reason || ''}` : `¡Gracias por tu compra!`,
      ].filter(Boolean)

      const defaultWaText = defaultWaLines.join('\n')
      const waPanel = modal.querySelector('#whatsapp-share-panel')
      const waTextarea = modal.querySelector('#wa-message-textarea')
      const waPhoneInput = modal.querySelector('#wa-phone-input')

      modal.querySelector('#btn-share-whatsapp')?.addEventListener('click', () => {
        if (!waPanel) return
        if (waTextarea && !waTextarea.value) {
          waTextarea.value = defaultWaText
        }
        waPanel.hidden = !waPanel.hidden
        if (!waPanel.hidden && waTextarea) {
          waTextarea.focus()
        }
      })

      modal.querySelector('#btn-wa-cancel')?.addEventListener('click', () => {
        if (waPanel) waPanel.hidden = true
      })

      modal.querySelector('#btn-wa-copy')?.addEventListener('click', async () => {
        const text = waTextarea?.value || defaultWaText
        try {
          await navigator.clipboard.writeText(text)
        } catch {}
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

      let isPrinting = false
      modal.querySelector('#btn-print-receipt')?.addEventListener('click', () => {
        if (isPrinting) return
        isPrinting = true

        const receiptEl = modal.querySelector('#printable-receipt')
        let printRoot = document.getElementById('print-root')
        if (!printRoot) {
          printRoot = document.createElement('div')
          printRoot.id = 'print-root'
          printRoot.setAttribute('aria-hidden', 'true')
          document.body.appendChild(printRoot)
        }

        printRoot.innerHTML = receiptEl ? receiptEl.outerHTML : ''

        const cleanup = () => {
          window.removeEventListener('afterprint', cleanup)
          if (printRoot) printRoot.innerHTML = ''
          isPrinting = false
        }
        window.addEventListener('afterprint', cleanup)

        try {
          window.print()
        } catch {
          cleanup()
        }
      })
    },
  })
}

