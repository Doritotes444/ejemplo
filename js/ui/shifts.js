/**
 * js/ui/shifts.js — Modal de Apertura, Egresos en Efectivo y Cierre / Arqueo de Turno de Caja.
 *
 * Política multi-tendero documentada:
 * - Un establecimiento opera con un único cajón físico compartido (1 turno ABIERTO por tienda).
 * - Tanto el Dueño como el Tendero autorizado pueden abrir el turno con la base inicial,
 *   registrar egresos menores pagados desde el cajón y realizar el conteo de cierre.
 * - Las ventas por transferencia (Nequi, Bancolombia, Daviplata) se reportan en el turno
 *   por canal, pero quedan estrictamente fuera del efectivo esperado en el cajón físico.
 * - Efectivo Esperado = Base Inicial + Cobros Brutos en Efectivo - Egresos en Efectivo - Devoluciones en Efectivo.
 */

import { getState, setState, showToast } from '../state.js'
import { formatCOP } from '../utils/money.js'
import { openDialog, closeDialog } from './dialog.js'
import { icon } from './icons.js'
import {
  fetchCashShifts,
  openCashShiftRequest,
  registerCashExpenseRequest,
  closeCashShiftRequest,
} from '../services/shifts.js'

function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatDateTime(isoStr) {
  if (!isoStr) return '—'
  try {
    return new Date(isoStr).toLocaleString('es-CO', {
      dateStyle: 'short',
      timeStyle: 'short',
    })
  } catch {
    return String(isoStr)
  }
}

export async function openCashShiftModal(refreshCallback) {
  const shiftsData = await fetchCashShifts()
  const activeShift = shiftsData?.active_shift || null
  const history = shiftsData?.history || []

  setState({ activeShift, shiftHistory: history }, false)

  const renderModalContent = (shift, hist) => {
    const historyRowsHTML =
      hist.length === 0
        ? `<tr><td colspan="6" class="empty-cell">Sin turnos registrados previamente en esta tienda.</td></tr>`
        : hist
            .slice(0, 12)
            .map((h) => {
              const badgeClass =
                h.status === 'ABIERTO'
                  ? 'badge-success'
                  : h.difference_status === 'CUADRADO'
                    ? 'badge-neutral'
                    : h.difference_status === 'SOBRANTE'
                      ? 'badge-accent'
                      : 'badge-danger'
              const diffLabel =
                h.status === 'ABIERTO'
                  ? 'En curso'
                  : `${h.difference_status || 'CERRADO'} (${formatCOP(h.difference_cash || 0)})`
              return `
                <tr>
                  <td>
                    <strong>${escapeHTML(h.opened_by_name)}</strong>
                    <div class="cell-sub">Abierto: ${escapeHTML(formatDateTime(h.opened_at))}</div>
                    ${h.closed_at ? `<div class="cell-sub">Cerrado: ${escapeHTML(formatDateTime(h.closed_at))}</div>` : ''}
                  </td>
                  <td class="num">${formatCOP(h.opening_cash)}</td>
                  <td class="num">${formatCOP(h.expected_cash)}</td>
                  <td class="num">${h.counted_cash !== null && h.counted_cash !== undefined ? formatCOP(h.counted_cash) : '—'}</td>
                  <td><span class="status-badge ${badgeClass}">${escapeHTML(diffLabel)}</span></td>
                  <td class="num">${formatCOP(h.transfer_sales_total)}</td>
                </tr>
              `
            })
            .join('')

    if (!shift) {
      return `
        <div class="shift-modal-wrap">
          <div class="callout-card" style="margin-bottom: 16px;">
            <div class="fieldset-title">Política de Caja Compartida del Establecimiento</div>
            <p class="cell-sub" style="margin-top: 4px;">
              Abre el turno con la base de sencillo disponible en el cajón físico. Todas las ventas nuevas de la tienda quedarán vinculadas a este turno hasta su arqueo de cierre.
            </p>
          </div>

          <form id="form-open-shift" class="form-stack">
            <div class="form-row-2">
              <div class="form-field">
                <label for="shift-opening-cash">Base Inicial en Efectivo ($ COP) *</label>
                <input
                  id="shift-opening-cash"
                  type="number"
                  min="0"
                  step="any"
                  required
                  value="50000"
                  autofocus
                />
              </div>
              <div class="form-field">
                <label for="shift-open-notes">Observación de Apertura (opcional)</label>
                <input
                  id="shift-open-notes"
                  type="text"
                  placeholder="Ej. Base en monedas y billetes de $2.000"
                />
              </div>
            </div>

            <div id="shift-modal-error" class="alert-error" role="alert" hidden></div>

            <div class="dialog-actions">
              <button type="button" class="btn btn-ghost" data-dialog-close>Cancelar</button>
              <button type="submit" class="btn btn-primary" id="btn-submit-open-shift">
                ${icon('check', 16)}
                <span>Abrir Turno de Caja</span>
              </button>
            </div>
          </form>

          <hr style="border: 0; border-top: 1px solid var(--border-subtle); margin: 20px 0;" />

          <h4 class="fieldset-title" style="margin-bottom: 10px;">Historial de Arqueos Recientes</h4>
          <div class="table-container">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Responsable / Horario</th>
                  <th class="num">Base Inicial</th>
                  <th class="num">Efectivo Esperado</th>
                  <th class="num">Efectivo Contado</th>
                  <th>Resultado Arqueo</th>
                  <th class="num">Transferencias</th>
                </tr>
              </thead>
              <tbody>
                ${historyRowsHTML}
              </tbody>
            </table>
          </div>
        </div>
      `
    }

    const byMethod = shift.by_payment_method || {}
    const expensesList = shift.expenses || []
    const expensesHTML =
      expensesList.length === 0
        ? `<tr><td colspan="4" class="empty-cell">No se han registrado egresos en efectivo en este turno.</td></tr>`
        : expensesList
            .map(
              (e) => `
              <tr>
                <td>${escapeHTML(formatDateTime(e.created_at))}</td>
                <td><strong>${escapeHTML(e.reason)}</strong></td>
                <td>${escapeHTML(e.user_name)}</td>
                <td class="num text-danger"><strong>-${formatCOP(e.amount)}</strong></td>
              </tr>
            `
            )
            .join('')

    return `
      <div class="shift-modal-wrap">
        <div class="shift-status-banner" style="display:flex; justify-content:space-between; align-items:center; padding:12px 14px; background:var(--bg-subtle); border:1px solid var(--border-default); border-radius:var(--radius-sm); margin-bottom:16px;">
          <div>
            <span class="status-badge badge-success">TURNO ABIERTO</span>
            <strong style="margin-left:8px;">Responsable apertura: ${escapeHTML(shift.opened_by_name)} (@${escapeHTML(shift.opened_by_username)})</strong>
            <div class="cell-sub" style="margin-top:4px;">Iniciado: ${escapeHTML(formatDateTime(shift.opened_at))} · Ventas completadas: ${shift.completed_sales_count} · Anuladas: ${shift.voided_sales_count}</div>
          </div>
          <div style="text-align:right;">
            <span class="cell-sub">Efectivo esperado en cajón</span>
            <div class="num" style="font-size:var(--text-xl); font-weight:700; color:var(--accent-text);">${formatCOP(shift.expected_cash)}</div>
          </div>
        </div>

        <!-- Desglose del Efectivo en Cajón vs Transferencias -->
        <div class="form-row-2" style="gap:14px; margin-bottom:16px;">
          <div class="callout-card" style="padding:12px;">
            <div class="fieldset-title" style="margin-bottom:8px;">Cálculo de Efectivo en Cajón Físico</div>
            <div class="summary-row" style="display:flex; justify-content:space-between; padding:3px 0;">
              <span>(+) Base inicial de apertura</span>
              <strong class="num">${formatCOP(shift.opening_cash)}</strong>
            </div>
            <div class="summary-row" style="display:flex; justify-content:space-between; padding:3px 0;">
              <span>(+) Cobros brutos en efectivo</span>
              <strong class="num">${formatCOP(shift.gross_cash_collected)}</strong>
            </div>
            <div class="summary-row" style="display:flex; justify-content:space-between; padding:3px 0;">
              <span>(-) Egresos menores en efectivo</span>
              <strong class="num text-danger">-${formatCOP(shift.cash_expenses_total)}</strong>
            </div>
            <div class="summary-row" style="display:flex; justify-content:space-between; padding:3px 0;">
              <span>(-) Devoluciones en efectivo por anulación</span>
              <strong class="num text-danger">-${formatCOP(shift.cash_refunds_total)}</strong>
            </div>
            <hr style="border:0; border-top:1px solid var(--border-default); margin:6px 0;" />
            <div class="summary-row" style="display:flex; justify-content:space-between; padding:3px 0; font-weight:700;">
              <span>(=) Efectivo Esperado en Cajón</span>
              <strong class="num" id="shift-expected-cash-val" data-expected="${shift.expected_cash}">${formatCOP(shift.expected_cash)}</strong>
            </div>
          </div>

          <div class="callout-card" style="padding:12px;">
            <div class="fieldset-title" style="margin-bottom:8px;">Ventas por Método (Transferencias fuera del cajón)</div>
            <div class="summary-row" style="display:flex; justify-content:space-between; padding:3px 0;">
              <span>Efectivo neto (ventas vigentes)</span>
              <strong class="num">${formatCOP(byMethod.efectivo || 0)}</strong>
            </div>
            <div class="summary-row" style="display:flex; justify-content:space-between; padding:3px 0;">
              <span>Nequi (transferencia digital)</span>
              <strong class="num">${formatCOP(byMethod.nequi || 0)}</strong>
            </div>
            <div class="summary-row" style="display:flex; justify-content:space-between; padding:3px 0;">
              <span>Bancolombia (transferencia digital)</span>
              <strong class="num">${formatCOP(byMethod.bancolombia || 0)}</strong>
            </div>
            <div class="summary-row" style="display:flex; justify-content:space-between; padding:3px 0;">
              <span>Daviplata (transferencia digital)</span>
              <strong class="num">${formatCOP(byMethod.daviplata || 0)}</strong>
            </div>
            <hr style="border:0; border-top:1px solid var(--border-default); margin:6px 0;" />
            <div class="summary-row" style="display:flex; justify-content:space-between; padding:3px 0; font-weight:700;">
              <span>Total Transferencias del Turno</span>
              <strong class="num">${formatCOP(shift.transfer_sales_total)}</strong>
            </div>
          </div>
        </div>

        <div id="shift-modal-error" class="alert-error" role="alert" hidden style="margin-bottom:12px;"></div>

        <!-- Registro de Egreso en Efectivo -->
        <div class="callout-card" style="padding:12px; margin-bottom:16px;">
          <div class="fieldset-title" style="margin-bottom:8px;">Registrar Egreso en Efectivo del Cajón</div>
          <form id="form-register-expense" style="display:grid; grid-template-columns: 140px 1fr auto; gap:10px; align-items:end;">
            <div class="form-field" style="margin:0;">
              <label for="expense-amount">Monto ($ COP) *</label>
              <input id="expense-amount" type="number" min="1" step="any" required placeholder="Ej. 15000" />
            </div>
            <div class="form-field" style="margin:0;">
              <label for="expense-reason">Motivo del egreso *</label>
              <input id="expense-reason" type="text" required minlength="3" placeholder="Ej. Pago proveedor de pan / bolsas / hielo" />
            </div>
            <button type="submit" class="btn btn-outline" id="btn-submit-expense">
              ${icon('plus', 15)}
              <span>Registrar Egreso</span>
            </button>
          </form>

          <div class="table-container" style="margin-top:10px; max-height:140px; overflow-y:auto;">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Hora</th>
                  <th>Motivo</th>
                  <th>Registrado por</th>
                  <th class="num">Monto</th>
                </tr>
              </thead>
              <tbody>
                ${expensesHTML}
              </tbody>
            </table>
          </div>
        </div>

        <!-- Cierre y Arqueo de Caja -->
        <div class="callout-card" style="padding:12px; border:1.5px solid var(--border-strong);">
          <div class="fieldset-title" style="margin-bottom:8px;">Cerrar Turno y Realizar Arqueo Físico</div>
          <form id="form-close-shift" class="form-stack">
            <div class="form-row-2">
              <div class="form-field">
                <label for="shift-counted-cash">Efectivo Físico Contado en Cajón ($ COP) *</label>
                <input
                  id="shift-counted-cash"
                  type="number"
                  min="0"
                  step="any"
                  required
                  placeholder="${Math.round(shift.expected_cash)}"
                  value=""
                />
              </div>
              <div class="form-field">
                <label>Diferencia Calculada (Contado - Esperado)</label>
                <div id="shift-diff-preview" class="change-box" style="height:38px; display:flex; align-items:center; justify-content:space-between; padding:0 12px;">
                  <span id="shift-diff-status">Ingresa el conteo físico</span>
                  <strong class="num" id="shift-diff-amount">$0</strong>
                </div>
              </div>
            </div>
            <div class="form-field">
              <label for="shift-close-notes">Observación de Cierre (opcional)</label>
              <input id="shift-close-notes" type="text" placeholder="Ej. Arqueo conforme sin novedad" />
            </div>
            <div class="dialog-actions">
              <button type="button" class="btn btn-ghost" data-dialog-close>Seguir Operando</button>
              <button type="submit" class="btn btn-primary" id="btn-submit-close-shift">
                ${icon('check', 16)}
                <span>Confirmar Cierre y Guardar Arqueo</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    `
  }

  openDialog({
    title: activeShift ? 'Turno de Caja Activo · Egresos y Arqueo' : 'Apertura de Turno de Caja',
    subtitle: activeShift
      ? 'Controla el efectivo esperado en cajón, registra salidas menores o realiza el cierre con conteo físico.'
      : 'Inicia el turno indicando la base de efectivo en el cajón.',
    maxWidth: '760px',
    bodyHTML: renderModalContent(activeShift, history),
    onMount(modal) {
      const bindEvents = (curShift) => {
        const errBox = modal.querySelector('#shift-modal-error')
        const showError = (msg) => {
          if (!errBox) return
          errBox.textContent = msg
          errBox.hidden = false
        }

        // 1. Abrir Turno
        const openForm = modal.querySelector('#form-open-shift')
        openForm?.addEventListener('submit', async (e) => {
          e.preventDefault()
          if (errBox) errBox.hidden = true
          const btn = modal.querySelector('#btn-submit-open-shift')
          const openingCash = Number(modal.querySelector('#shift-opening-cash')?.value || 0)
          const notes = modal.querySelector('#shift-open-notes')?.value.trim() || ''

          if (btn) {
            btn.disabled = true
            btn.textContent = 'Abriendo turno...'
          }
          try {
            const created = await openCashShiftRequest({
              opening_cash: openingCash,
              notes,
            })
            const updatedData = await fetchCashShifts()
            setState({
              activeShift: created,
              shiftHistory: updatedData.history || [],
            })
            showToast('ok', `Turno de caja abierto con base inicial de ${formatCOP(created.opening_cash)}.`)
            if (typeof refreshCallback === 'function') await refreshCallback()
            closeDialog()
          } catch (err) {
            showError(err.message || 'No se pudo abrir el turno.')
            if (btn) {
              btn.disabled = false
              btn.textContent = 'Abrir Turno de Caja'
            }
          }
        })

        // 2. Registrar Egreso
        const expForm = modal.querySelector('#form-register-expense')
        expForm?.addEventListener('submit', async (e) => {
          e.preventDefault()
          if (errBox) errBox.hidden = true
          const btn = modal.querySelector('#btn-submit-expense')
          const amount = Number(modal.querySelector('#expense-amount')?.value || 0)
          const reason = modal.querySelector('#expense-reason')?.value.trim() || ''

          if (btn) btn.disabled = true
          try {
            const res = await registerCashExpenseRequest({ amount, reason })
            const updatedShift = res.shift
            const updatedData = await fetchCashShifts()
            setState({
              activeShift: updatedShift,
              shiftHistory: updatedData.history || [],
            })
            showToast('ok', `Egreso en efectivo de ${formatCOP(amount)} registrado en el turno.`)
            const bodyEl = modal.querySelector('.dialog-body')
            if (bodyEl) {
              bodyEl.innerHTML = renderModalContent(updatedShift, updatedData.history || [])
              bindEvents(updatedShift)
            }
            if (typeof refreshCallback === 'function') await refreshCallback()
          } catch (err) {
            showError(err.message || 'No se pudo registrar el egreso.')
            if (btn) btn.disabled = false
          }
        })

        // 3. Vista previa en vivo del arqueo (Contado - Esperado)
        const countedInput = modal.querySelector('#shift-counted-cash')
        const diffStatusEl = modal.querySelector('#shift-diff-status')
        const diffAmountEl = modal.querySelector('#shift-diff-amount')
        countedInput?.addEventListener('input', () => {
          const raw = countedInput.value.trim()
          if (raw === '') {
            if (diffStatusEl) diffStatusEl.textContent = 'Ingresa el conteo físico'
            if (diffAmountEl) diffAmountEl.textContent = '$0'
            return
          }
          const counted = Number(raw)
          const expected = Number(curShift?.expected_cash || 0)
          const diff = Math.round((counted - expected) * 100) / 100
          if (Math.abs(diff) < 0.01) {
            if (diffStatusEl) diffStatusEl.textContent = 'CUADRADO EXACTO'
            if (diffAmountEl) diffAmountEl.textContent = '$0'
          } else if (diff > 0) {
            if (diffStatusEl) diffStatusEl.textContent = 'SOBRANTE EN CAJA'
            if (diffAmountEl) diffAmountEl.textContent = `+${formatCOP(diff)}`
          } else {
            if (diffStatusEl) diffStatusEl.textContent = 'FALTANTE EN CAJA'
            if (diffAmountEl) diffAmountEl.textContent = formatCOP(diff)
          }
        })

        // 4. Cerrar Turno
        const closeForm = modal.querySelector('#form-close-shift')
        closeForm?.addEventListener('submit', async (e) => {
          e.preventDefault()
          if (errBox) errBox.hidden = true
          if (!curShift) return
          const btn = modal.querySelector('#btn-submit-close-shift')
          const rawCounted = modal.querySelector('#shift-counted-cash')?.value
          const closingNotes = modal.querySelector('#shift-close-notes')?.value.trim() || ''

          if (btn) {
            btn.disabled = true
            btn.textContent = 'Cerrando turno...'
          }
          try {
            const closedShift = await closeCashShiftRequest(curShift.id, {
              counted_cash: Number(rawCounted),
              closing_notes: closingNotes,
            })
            const updatedData = await fetchCashShifts()
            setState({
              activeShift: null,
              shiftHistory: updatedData.history || [],
            })
            const diffText =
              closedShift.difference_status === 'CUADRADO'
                ? 'Caja cuadrada ($0 diferencia)'
                : `${closedShift.difference_status}: ${formatCOP(closedShift.difference_cash)}`
            showToast(
              'ok',
              `Turno cerrado. Esperado: ${formatCOP(closedShift.expected_cash)} · Contado: ${formatCOP(closedShift.counted_cash)} (${diffText}).`
            )
            if (typeof refreshCallback === 'function') await refreshCallback()
            closeDialog()
          } catch (err) {
            showError(err.message || 'No se pudo cerrar el turno.')
            if (btn) {
              btn.disabled = false
              btn.textContent = 'Confirmar Cierre y Guardar Arqueo'
            }
          }
        })
      }

      bindEvents(activeShift)
    },
  })
}
