/**
 * js/utils/export.js — Exportación Contable Compatible con Microsoft Excel (CSV UTF-8 con BOM)
 * - Incluye '\uFEFF' (UTF-8 BOM) y directiva 'sep=;' o delimitador ';' para que Excel en español/Latinoamérica
 *   abra directamente las columnas, tildes, eñes y signos de pesos sin desconfigurar celdas.
 * - Restringido a los datos del negocio (store_id) filtrados en la sesión del Dueño.
 * - Identifica claramente las ventas ANULADAS y garantiza que la fila de resumen coincida 1:1 con la interfaz.
 */

import { isOwner } from '../core/permissions.js'
import { getState, showToast } from '../state.js'
import { roundMoney } from './money.js'

function escapeCSVCell(val) {
  if (val === null || val === undefined) return '""'
  const str = String(val).replace(/"/g, '""').replace(/\r?\n/g, ' ')
  return `"${str}"`
}

export function buildExcelCSV(headers, rows, summaryRows = []) {
  const lines = []
  // Encabezados
  lines.push(headers.map(escapeCSVCell).join(';'))
  // Filas de datos
  for (const r of rows) {
    lines.push(r.map(escapeCSVCell).join(';'))
  }
  // Filas de resumen / totales al pie para auditoría
  if (summaryRows.length > 0) {
    lines.push('')
    for (const sr of summaryRows) {
      lines.push(sr.map(escapeCSVCell).join(';'))
    }
  }
  // Prefijo BOM UTF-8 (\uFEFF) para que Microsoft Excel detecte UTF-8 automáticamente
  return '\uFEFF' + lines.join('\r\n')
}

export function triggerCSVDownload(filename, csvContent) {
  if (typeof document === 'undefined') return
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.setAttribute('download', filename)
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => URL.revokeObjectURL(url), 1500)
}

/**
 * 1. Exportar Ventas Filtradas (con estado COMPLETADA vs ANULADA y cuadre de totales con UI)
 */
export function buildSalesCSVData(sales = [], summary = {}, storeName = 'Mi Tienda') {
  const headers = [
    'Tienda',
    'Folio',
    'Fecha y Hora (ISO)',
    'Estado',
    'Vendedor',
    'Usuario Vendedor',
    'Metodo de Pago',
    'Modo Verificacion Transferencia',
    'Referencia Transferencia',
    'Articulos Vendidos',
    'Total Venta (COP)',
    'Total Computable Vigente (COP)',
    'Motivo Anulacion',
    'Anulado Por',
    'Devolucion Dinero',
    'Monto Devuelto (COP)',
  ]

  let computedActiveTotal = 0
  let computedVoidedTotal = 0

  const rows = sales.map((s) => {
    const isVoided = s.status === 'ANULADA'
    const totalNum = roundMoney(s.total || 0)
    const activeNum = isVoided ? 0 : totalNum

    if (isVoided) {
      computedVoidedTotal = roundMoney(computedVoidedTotal + totalNum)
    } else {
      computedActiveTotal = roundMoney(computedActiveTotal + totalNum)
    }

    const itemsText = (s.items || [])
      .map((i) => `${i.product_name} (x${i.quantity} ${i.unit || ''})`)
      .join(' | ')

    const tv = s.transfer_verification
    return [
      storeName,
      s.folio,
      s.created_at,
      isVoided ? 'ANULADA' : 'COMPLETADA',
      s.seller_name || '',
      s.seller_username || '',
      s.payment_method_name || s.payment_method || '',
      tv?.verification_mode || (s.payment_method === 'efectivo' ? 'EFECTIVO_CAJON' : 'SIN_CAPTURA'),
      tv?.reference || '',
      itemsText,
      totalNum,
      activeNum,
      isVoided ? s.void_reason || 'Anulada' : '',
      isVoided ? s.voided_by_name || 'Dueño' : '',
      isVoided ? (s.refund_issued ? `SI (${s.refund_method || s.payment_method})` : 'NO') : '',
      isVoided ? roundMoney(s.refund_amount || 0) : 0,
    ]
  })

  const byMethod = summary?.by_payment_method || {}
  const summaryRows = [
    ['RESUMEN DE AUDITORIA (COINCIDE CON INTERFAZ)', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''],
    ['Total Ventas Vigentes (COP)', roundMoney(summary?.grand_total ?? computedActiveTotal)],
    ['Total Ventas Anuladas (COP)', roundMoney(summary?.voided_total ?? computedVoidedTotal)],
    ['Efectivo Vigente (COP)', roundMoney(byMethod.efectivo || 0)],
    ['Nequi Vigente (COP)', roundMoney(byMethod.nequi || 0)],
    ['Bancolombia Vigente (COP)', roundMoney(byMethod.bancolombia || 0)],
    ['Daviplata Vigente (COP)', roundMoney(byMethod.daviplata || 0)],
    ['Cantidad Transacciones Vigentes', summary?.completed_count ?? sales.filter((x) => x.status !== 'ANULADA').length],
    ['Cantidad Transacciones Anuladas', summary?.voided_count ?? sales.filter((x) => x.status === 'ANULADA').length],
  ]

  return {
    csv: buildExcelCSV(headers, rows, summaryRows),
    computedActiveTotal,
    computedVoidedTotal,
  }
}

export function exportSalesToExcel() {
  const st = getState()
  if (!isOwner(st.user)) {
    showToast('error', 'Solo el Dueño puede exportar el reporte de ventas.')
    return null
  }
  const storeName = st.user?.store?.store_name || st.storeProfile?.store_name || 'Tienda Kairo'
  const { csv, computedActiveTotal } = buildSalesCSVData(st.sales || [], st.salesSummary || {}, storeName)
  const dateTag = new Date().toISOString().slice(0, 10)
  const filename = `kairo_ventas_${dateTag}.csv`
  triggerCSVDownload(filename, csv)
  showToast('ok', `Reporte de ventas exportado para Excel (${(st.sales || []).length} registros).`)
  return { filename, csv, computedActiveTotal }
}

/**
 * 2. Exportar Arqueos y Turnos de Caja Filtrados por Fecha
 */
export function buildShiftsCSVData(shifts = [], storeName = 'Mi Tienda', dateFrom = '', dateTo = '') {
  const filtered = shifts.filter((sh) => {
    const d = String(sh.opened_at || '').slice(0, 10)
    if (dateFrom && d < dateFrom) return false
    if (dateTo && d > dateTo) return false
    return true
  })

  const headers = [
    'Tienda',
    'ID Turno',
    'Estado Turno',
    'Apertura (ISO)',
    'Responsable Apertura',
    'Cierre (ISO)',
    'Responsable Cierre',
    'Base Inicial Efectivo (COP)',
    'Cobros Brutos Efectivo (COP)',
    'Egresos Efectivo (COP)',
    'Devoluciones Efectivo (COP)',
    'Efectivo Esperado Cajon (COP)',
    'Efectivo Contado Fisico (COP)',
    'Diferencia Arqueo (COP)',
    'Estado Arqueo',
    'Total Transferencias Turno (COP)',
    'Ventas Completadas',
    'Ventas Anuladas',
    'Observacion Cierre',
  ]

  let sumExpected = 0
  let sumCounted = 0
  let sumTransfers = 0

  const rows = filtered.map((sh) => {
    const exp = roundMoney(sh.expected_cash || 0)
    const cnt = sh.counted_cash !== null && sh.counted_cash !== undefined ? roundMoney(sh.counted_cash) : ''
    const trf = roundMoney(sh.transfer_sales_total || 0)

    sumExpected = roundMoney(sumExpected + exp)
    if (cnt !== '') sumCounted = roundMoney(sumCounted + cnt)
    sumTransfers = roundMoney(sumTransfers + trf)

    return [
      storeName,
      sh.id,
      sh.status,
      sh.opened_at || '',
      sh.opened_by_name || '',
      sh.closed_at || '',
      sh.closed_by_name || '',
      roundMoney(sh.opening_cash || 0),
      roundMoney(sh.gross_cash_collected ?? sh.cash_sales_total ?? 0),
      roundMoney(sh.cash_expenses_total || 0),
      roundMoney(sh.cash_refunds_total || 0),
      exp,
      cnt,
      sh.difference_cash !== null && sh.difference_cash !== undefined ? roundMoney(sh.difference_cash) : '',
      sh.difference_status || (sh.status === 'ABIERTO' ? 'EN_CURSO' : ''),
      trf,
      sh.completed_sales_count || 0,
      sh.voided_sales_count || 0,
      sh.closing_notes || sh.notes || '',
    ]
  })

  const summaryRows = [
    ['RESUMEN DE ARQUEOS EXPORTADOS', ''],
    ['Turnos Incluidos', filtered.length],
    ['Suma Efectivo Esperado (COP)', sumExpected],
    ['Suma Efectivo Contado (COP)', sumCounted],
    ['Suma Transferencias Reportadas (COP)', sumTransfers],
  ]

  return {
    csv: buildExcelCSV(headers, rows, summaryRows),
    count: filtered.length,
    sumExpected,
    sumCounted,
    sumTransfers,
  }
}

export function exportShiftsToExcel(dateFrom = '', dateTo = '') {
  const st = getState()
  if (!isOwner(st.user)) {
    showToast('error', 'Solo el Dueño puede exportar los arqueos de caja.')
    return null
  }
  const storeName = st.user?.store?.store_name || st.storeProfile?.store_name || 'Tienda Kairo'
  const { csv, count } = buildShiftsCSVData(st.shiftHistory || [], storeName, dateFrom, dateTo)
  const dateTag = new Date().toISOString().slice(0, 10)
  const filename = `kairo_arqueos_turnos_${dateTag}.csv`
  triggerCSVDownload(filename, csv)
  showToast('ok', `Reporte de arqueos exportado para Excel (${count} turnos).`)
  return { filename, csv, count }
}

/**
 * 3. Exportar Movimientos de Inventario (Kardex) Filtrados por Fecha
 */
export function buildKardexCSVData(movements = [], storeName = 'Mi Tienda', dateFrom = '', dateTo = '') {
  const filtered = movements.filter((m) => {
    const d = String(m.created_at || '').slice(0, 10)
    if (dateFrom && d < dateFrom) return false
    if (dateTo && d > dateTo) return false
    return true
  })

  const headers = [
    'Tienda',
    'Fecha y Hora (ISO)',
    'Tipo Movimiento',
    'SKU Producto',
    'Nombre Producto',
    'Unidad',
    'Numero Lote',
    'Variacion Cantidad',
    'Stock Anterior Lote',
    'Nuevo Stock Lote',
    'Costo Unitario (COP)',
    'Motivo / Referencia',
    'Responsable',
  ]

  const rows = filtered.map((m) => [
    storeName,
    m.created_at || '',
    m.movement_type || '',
    m.product_sku || '',
    m.product_name || '',
    m.product_unit || 'und',
    m.lot_number || '—',
    m.quantity,
    m.previous_stock,
    m.new_stock,
    roundMoney(m.unit_cost || 0),
    m.reason || '',
    m.user_name || '',
  ])

  const summaryRows = [
    ['RESUMEN KARDEX EXPORTADO', ''],
    ['Total Movimientos Exportados', filtered.length],
  ]

  return {
    csv: buildExcelCSV(headers, rows, summaryRows),
    count: filtered.length,
  }
}

export function exportKardexToExcel(dateFrom = '', dateTo = '') {
  const st = getState()
  if (!isOwner(st.user)) {
    showToast('error', 'Solo el Dueño puede exportar la bitácora del Kardex.')
    return null
  }
  const storeName = st.user?.store?.store_name || st.storeProfile?.store_name || 'Tienda Kairo'
  const { csv, count } = buildKardexCSVData(st.movements || [], storeName, dateFrom, dateTo)
  const dateTag = new Date().toISOString().slice(0, 10)
  const filename = `kairo_kardex_${dateTag}.csv`
  triggerCSVDownload(filename, csv)
  showToast('ok', `Bitácora de Kardex exportada para Excel (${count} movimientos).`)
  return { filename, csv, count }
}
