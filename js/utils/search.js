/**
 * js/utils/search.js — Normalización de texto y ordenamiento por relevancia para búsquedas.
 * - Búsqueda insensible a mayúsculas, minúsculas y acentos/diacríticos.
 * - Soporta consultas multipalabra no contiguas ("leche alqueria") y coincidencia por categoría/descripción.
 * - Clasificación por relevancia:
 *   1. Coincidencia exacta de Código de barras o SKU (1000)
 *   2. Código de barras o SKU comienza por la consulta (800)
 *   3. Nombre del producto comienza por la consulta (600)
 *   4. Una palabra del nombre comienza por la consulta (400)
 *   5. Nombre del producto contiene la consulta exacta (250)
 *   6. Todas las palabras de la consulta coinciden en nombre/categoría/SKU (180)
 *   7. Código de barras o SKU contiene la consulta (120)
 *   8. Categoría o descripción contiene la consulta (80)
 */

export function normalizeSearch(str) {
  return String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

export function scoreProductSearch(product, rawQuery) {
  const q = normalizeSearch(rawQuery)
  if (!q) return 0

  const barcodeNorm = normalizeSearch(product?.barcode)
  const skuNorm = normalizeSearch(product?.sku)
  const nameNorm = normalizeSearch(product?.name)
  const categoryNorm = normalizeSearch(product?.category_name)
  const descNorm = normalizeSearch(product?.description)

  // 1. Coincidencia exacta en código de barras o SKU
  if ((barcodeNorm && barcodeNorm === q) || (skuNorm && skuNorm === q)) {
    return 1000
  }

  // 2. Prefijo en código de barras o SKU
  if ((barcodeNorm && barcodeNorm.startsWith(q)) || (skuNorm && skuNorm.startsWith(q))) {
    return 800
  }

  // 3. Prefijo en el nombre del producto
  if (nameNorm.startsWith(q)) {
    return 600
  }

  // 4. Prefijo en alguna palabra del nombre
  const words = nameNorm.split(/\s+/).filter(Boolean)
  if (words.some((w) => w.startsWith(q))) {
    return 400
  }

  // 5. Contenido en el nombre del producto
  if (nameNorm.includes(q)) {
    return 250
  }

  // 6. Búsqueda multipalabra no contigua (ej. "leche alqueria" o "arroz 500")
  const tokens = q.split(/\s+/).filter(Boolean)
  if (tokens.length > 1) {
    const haystack = `${nameNorm} ${categoryNorm} ${skuNorm} ${barcodeNorm} ${descNorm}`
    if (tokens.every((tok) => haystack.includes(tok))) {
      const nameStartsFirst = nameNorm.startsWith(tokens[0]) ? 40 : 0
      return 180 + nameStartsFirst
    }
  }

  // 7. Contenido en código de barras o SKU
  if ((barcodeNorm && barcodeNorm.includes(q)) || (skuNorm && skuNorm.includes(q))) {
    return 120
  }

  // 8. Categoría o descripción
  if ((categoryNorm && categoryNorm.includes(q)) || (descNorm && descNorm.includes(q))) {
    return 80
  }

  return -1
}

export function filterAndRankProducts(products = [], rawQuery = '') {
  const q = normalizeSearch(rawQuery)
  if (!q) return products

  const scored = []
  for (const p of products) {
    const score = scoreProductSearch(p, q)
    if (score >= 0) {
      scored.push({ product: p, score })
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score
    }
    return String(a.product.name || '').localeCompare(String(b.product.name || ''), 'es', {
      sensitivity: 'base',
    })
  })

  return scored.map((item) => item.product)
}
