/**
 * js/services/shifts.js — Servicio de Turnos de Caja, Egresos y Arqueo.
 */

import { apiRequest, ApiError } from '../core/api.js'
import { getState } from '../state.js'

export async function fetchCashShifts() {
  if (!getState().backendConnected) {
    return { active_shift: null, history: [] }
  }
  try {
    return await apiRequest('/api/cash-shifts')
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err
    return {
      active_shift: getState().activeShift || null,
      history: getState().shiftHistory || [],
    }
  }
}

export async function openCashShiftRequest(payload) {
  if (!getState().backendConnected) {
    throw new ApiError('La gestión de turnos requiere conexión con el servidor Kairo POS.', 503)
  }
  const res = await apiRequest('/api/cash-shifts/open', {
    method: 'POST',
    body: payload,
  })
  return res.shift
}

export async function registerCashExpenseRequest(payload) {
  if (!getState().backendConnected) {
    throw new ApiError('El registro de egresos requiere conexión con el servidor Kairo POS.', 503)
  }
  return await apiRequest('/api/cash-shifts/expenses', {
    method: 'POST',
    body: payload,
  })
}

export async function closeCashShiftRequest(shiftId, payload) {
  if (!getState().backendConnected) {
    throw new ApiError('El cierre de turno requiere conexión con el servidor Kairo POS.', 503)
  }
  const res = await apiRequest(`/api/cash-shifts/${encodeURIComponent(shiftId)}/close`, {
    method: 'POST',
    body: payload,
  })
  return res.shift
}
