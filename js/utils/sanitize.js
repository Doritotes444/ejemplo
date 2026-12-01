/**
 * Utilidades centralizadas de sanitización HTML y validación segura de URLs de imagen.
 */

export function escapeHTML(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function isSafeImageSrc(rawUrl) {
  const s = String(rawUrl || '').trim()
  if (!s || s.length > 1200000) return false
  if (/^https?:\/\//i.test(s)) return true
  if (s.startsWith('/') && !s.startsWith('//')) return true
  if (s.startsWith('./') || s.startsWith('../')) return true
  if (/^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml)(;|,)/i.test(s)) return true
  return false
}

export function sanitizeImageSrc(rawUrl, fallback = '') {
  return isSafeImageSrc(rawUrl) ? String(rawUrl).trim() : fallback
}
