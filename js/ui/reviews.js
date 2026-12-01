/**
 * js/ui/reviews.js — Muro de Reseñas Privado por Negocio (persistido en SQLite /api/reviews).
 */

import { fetchReviews, createReviewRequest } from '../services/reviews.js'
import { getState, setState, showToast } from '../state.js'
import { escapeHTML } from '../utils/sanitize.js'
import { icon } from './icons.js'

function renderStarsHTML(rating) {
  const n = Math.min(5, Math.max(0, Math.round(Number(rating || 0))))
  let html = ''
  for (let i = 1; i <= 5; i++) {
    html += `<span class="star-glyph ${i <= n ? 'star-filled' : 'star-empty'}">${icon('star', 14)}</span>`
  }
  return html
}

export function renderReviewsViewHTML(st) {
  if (!st.user) return ''

  const reviews = st.reviews || []
  const selectedRating = st.reviewDraftRating || 5
  const hasReviews = reviews.length > 0
  const avg = hasReviews
    ? (reviews.reduce((acc, r) => acc + Number(r.rating || 5), 0) / reviews.length).toFixed(1)
    : '—'
  const storeName = st.storeProfile?.store_name || st.user?.store?.store_name || 'Mi Negocio'

  const wallCardsHTML = !hasReviews
    ? `<div class="empty-state"><p class="empty-title">Aún no hay comentarios registrados en este negocio</p><p class="empty-subtitle">Registra observaciones del equipo sobre el POS, el escáner o el control de inventario.</p></div>`
    : reviews
        .map((r) => {
          const dt = new Date(r.created_at).toLocaleString('es-CO', {
            dateStyle: 'medium',
            timeStyle: 'short',
          })
          return `
            <article class="review-wall-card">
              <div class="review-card-top">
                <div class="review-author-block">
                  <div class="review-avatar">${escapeHTML(String(r.author_name || 'U')[0].toUpperCase())}</div>
                  <div>
                    <strong class="review-author-name">${escapeHTML(r.author_name)}</strong>
                    <div class="review-author-meta">
                      <span class="status-badge badge-neutral">${escapeHTML(r.author_role || 'Equipo')}</span>
                      <span>·</span>
                      <span>${escapeHTML(r.store_name || storeName)}</span>
                    </div>
                  </div>
                </div>
                <div class="review-stars-row" aria-label="Calificación ${r.rating} de 5">
                  ${renderStarsHTML(r.rating)}
                </div>
              </div>

              <p class="review-comment-body">"${escapeHTML(r.comment)}"</p>

              <div class="review-card-footer">
                <span class="review-category-pill">${escapeHTML(r.category || 'General')}</span>
                <span class="review-date-text">${escapeHTML(dt)}</span>
              </div>
            </article>
          `
        })
        .join('')

  return `
    <section class="admin-section">
      <header class="section-header-bar">
        <div>
          <span class="status-tag">Bitácora Interna · Acceso Privado Autenticado</span>
          <h1 class="page-title">Muro de Reseñas de Kairo</h1>
          <p class="page-subtitle">Espacio interno del equipo para evaluar velocidad en caja, escáner e inventario.${st.backendConnected ? ' Guardado en la base de datos del negocio.' : ''}</p>
        </div>
        <div class="reviews-score-pill">
          <div class="score-big">${avg}</div>
          <div>
            <div class="review-stars-row">${renderStarsHTML(hasReviews ? Math.round(Number(avg)) : 0)}</div>
            <small>${hasReviews ? `${reviews.length} registro(s) reales` : 'Sin reseñas aún'}</small>
          </div>
        </div>
      </header>

      <div class="reviews-layout-grid">
        <aside class="review-composer-card">
          <h2 class="subsection-title">Publicar Comentario Operativo</h2>
          <p class="page-subtitle">Registra mejoras o feedback real del punto de venta.</p>

          <form id="form-private-review" class="form-stack">
            <div class="form-field">
              <label>Calificación *</label>
              <div class="interactive-stars-picker" id="review-star-picker">
                ${[1, 2, 3, 4, 5]
                  .map(
                    (num) => `
                  <button
                    type="button"
                    class="star-pick-btn ${num <= selectedRating ? 'active' : ''}"
                    data-rate-star="${num}"
                    aria-label="${num} estrellas"
                  >
                    ${icon('star', 18)}
                    <span>${num}</span>
                  </button>
                `
                  )
                  .join('')}
              </div>
            </div>

            <div class="form-field">
              <label for="review-category">Módulo evaluado</label>
              <select id="review-category">
                <option value="Velocidad del POS">Velocidad del POS</option>
                <option value="Escáner de Cámara">Escáner de Código de Barras</option>
                <option value="Control de Inventario">Control de Lotes FEFO y Kardex</option>
                <option value="Diseño y Usabilidad">Diseño, Contraste y Modo Móvil</option>
                <option value="General">Experiencia General Kairo</option>
              </select>
            </div>

            <div class="form-field">
              <label for="review-comment">Tu comentario *</label>
              <textarea
                id="review-comment"
                rows="4"
                required
                minlength="5"
                placeholder="Describe qué funcionó bien o qué se puede agilizar en caja..."
              ></textarea>
            </div>

            <button type="submit" class="btn btn-primary btn-block" id="btn-submit-review">
              ${icon('message', 15)}
              <span>Publicar Comentario</span>
            </button>
          </form>
        </aside>

        <div class="reviews-wall-column">
          <h2 class="subsection-title">Comentarios Registrados</h2>
          <div id="reviews-wall-grid" class="reviews-wall-grid">
            ${wallCardsHTML}
          </div>
        </div>
      </div>
    </section>
  `
}

export function bindReviewsViewEvents(root) {
  root.querySelectorAll('[data-rate-star]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = Number(btn.getAttribute('data-rate-star') || 5)
      setState({ reviewDraftRating: val })
    })
  })

  const form = root.querySelector('#form-private-review')
  form?.addEventListener('submit', async (e) => {
    e.preventDefault()
    const st = getState()
    const comment = root.querySelector('#review-comment')?.value.trim()
    const category = root.querySelector('#review-category')?.value || 'General'
    const rating = st.reviewDraftRating || 5

    try {
      await createReviewRequest({ comment, category, rating })
      const updatedReviews = await fetchReviews()
      setState({
        reviews: updatedReviews,
        reviewDraftRating: 5,
      })
      showToast('ok', 'Comentario guardado en el muro privado del negocio.', 4500)
    } catch (err) {
      showToast('error', err.message || 'No se pudo publicar el comentario.')
    }
  })
}
