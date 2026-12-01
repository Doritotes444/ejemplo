/**
 * Manejo de cantidades enteras y fraccionarias (granel: kg, libra, litro, gramo)
 * Con precisión de hasta 3 decimales para evitar errores de punto flotante en JS.
 */

export const UNIDADES_GRANEL = new Set([
  'kg',
  'kilo',
  'lb',
  'libra',
  'lt',
  'l',
  'litro',
  'g',
  'gr',
  'gramo',
  'ml',
  'm',
  'metro',
])

export function isBulkUnit(unidad) {
  return UNIDADES_GRANEL.has(String(unidad || '').trim().toLowerCase())
}

export function getUnitStep(unidad) {
  const u = String(unidad || '').trim().toLowerCase()
  if (u === 'gr' || u === 'g' || u === 'gramo' || u === 'ml') return 50
  if (isBulkUnit(u)) return 0.25
  return 1
}

export function roundQty(value, unidad = null) {
  const num = typeof value === 'string' ? parseFloat(value.replace(',', '.')) : Number(value)
  if (!Number.isFinite(num)) return 0
  if (unidad && !isBulkUnit(unidad)) {
    return Math.round(num)
  }
  return Math.round(num * 1000) / 1000
}

export function formatQty(value, unidad = 'und') {
  const q = roundQty(value, unidad)
  const text = q.toLocaleString('es-CO', {
    minimumFractionDigits: 0,
    maximumFractionDigits: isBulkUnit(unidad) ? 3 : 0,
  })
  return unidad ? `${text} ${unidad}` : text
}

export function clampQty(value, maxAvailable, unidad = null) {
  const q = roundQty(value, unidad)
  const max = roundQty(maxAvailable, unidad)
  if (q <= 0 || max <= 0) return 0
  const clamped = Math.min(q, max)
  return unidad && !isBulkUnit(unidad) ? Math.floor(clamped) : roundQty(clamped)
}
