/**
 * js/services/shifts.js — Servicio de Turnos de Caja, Egresos y Arqueo.
 */

import { apiRequest, getStoredToken } from '../core/api.js'
import { getState } from '../state.js'

export async function fetchCashShifts() {
  const token = getStoredToken()
  if (!token) {
    return { active_shift: null, history: [] }
  }
  try {
    return await apiRequest('/api/cash-shifts')
  } catch {
    if (getState().backendConnected) {
      return {
        active_shift: getState().activeShift || null,
        history: getState().shiftHistory || [],
      }
    }
    return { active_shift: null, history: [] }
  }
}

export async function openCashShiftRequest(payload) {
  const res = await apiRequest('/api/cash-shifts/open', {
    method: 'POST',
    body: payload,
  })
  return res.shift
}

export async function registerCashExpenseRequest(payload) {
  return await apiRequest('/api/cash-shifts/expenses', {
    method: 'POST',
    body: payload,
  })
}

export async function closeCashShiftRequest(shiftId, payload) {
  const res = await apiRequest(`/api/cash-shifts/${encodeURIComponent(shiftId)}/close`, {
    method: 'POST',
    body: payload,
  })
  return res.shift
}
