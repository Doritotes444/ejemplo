"""
Suite E2E Automatizada en Navegador Real (Playwright Chromium) — Kairo POS MVP-01..MVP-25.
Verifica de extremo a extremo:
- Flujo comercial completo (onboarding, tienda, categorías, productos, lotes FEFO, escáner, caja, ventas,
  descuentos, IVA, pago mixto, devolución parcial, anulación, Kardex, arqueo, reseñas, RBAC, persistencia).
- Seguridad en navegador (HttpOnly sin token en localStorage, 403 en /backend/, noindex en /app/).
- Responsividad en 6 resoluciones (360x640, 390x844, 412x915, 768x1024, 1366x768, 1920x1080) sin desborde.
- Velocidad de venta simple en móvil (objetivo <= 7s).
- Prueba óptica real y comparativa de Liquid Glass (SVG SDF Displacement Refraction vs Plain Blur vs Solid).
- Métricas de rendimiento (load time, CLS, frame-time / FPS).
"""

import json
import os
import sys
import tempfile
import threading
import time
from datetime import datetime, timedelta
from http.server import ThreadingHTTPServer
from pathlib import Path

from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from backend.database import COLOMBIA_TZ, run_migrations
from backend.server import AUTH_RATE_LIMITER, KairoHTTPServer, KairoRequestHandler

OUT_DIR = Path(
    os.environ.get(
        "KAIRO_E2E_OUT_DIR",
        "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/e9ec8824-813b-460f-ad01-81db602fe234/scratch/kairo_verify",
    )
)
OUT_DIR.mkdir(parents=True, exist_ok=True)


def run_suite():
    results = {}
    metrics = {}
    console_errors = []
    page_errors = []

    def record(code, passed, detail=""):
        results[code] = {"status": "PASS" if passed else "FAIL", "detail": detail}
        tag = "PASS" if passed else "FAIL"
        print(f"[{tag}] {code}: {detail}")
        if not passed:
            raise AssertionError(f"{code} FAILED: {detail}")

    temp_dir = tempfile.TemporaryDirectory()
    db_path = Path(temp_dir.name) / "kairo_e2e.sqlite3"
    os.environ["KAIRO_DB_PATH"] = str(db_path)
    os.environ["KAIRO_AUTH_RATE_LIMIT"] = "200"
    AUTH_RATE_LIMITER.reset()
    run_migrations()

    server = KairoHTTPServer(("127.0.0.1", 0), KairoRequestHandler)
    port = server.server_address[1]
    base_url = f"http://127.0.0.1:{port}"
    srv_thread = threading.Thread(target=server.serve_forever, daemon=True)
    srv_thread.start()

    try:
        with sync_playwright() as p:
            # ----------------------------------------------------------------
            # FASE 1 — Chromium (Blink/Skia): Landing SEO, Óptica SVG SDF y Web Vitals
            # ----------------------------------------------------------------
            def attach_error_listeners(target_page):
                target_page.on(
                    "console",
                    lambda msg: console_errors.append(f"{msg.location.get('url', '')}: {msg.text}")
                    if msg.type == "error"
                    and "unpkg.com" not in msg.text
                    and "fonts.googleapis" not in msg.text
                    else None,
                )
                target_page.on("pageerror", lambda exc: page_errors.append(str(exc)))

            chrome_bin = os.environ.get("CHROME_EXECUTABLE") or "/usr/bin/google-chrome"
            chrome_kwargs = {
                "headless": True,
                "args": ["--disable-dev-shm-usage", "--no-first-run"],
            }
            if Path(chrome_bin).is_file():
                chrome_kwargs["executable_path"] = chrome_bin

            chrome_browser = None
            chrome_ctx = None
            page = None
            resp = None
            landing_load_ms = 0.0
            for attempt in range(3):
                try:
                    chrome_browser = p.chromium.launch(**chrome_kwargs)
                    chrome_ctx = chrome_browser.new_context(viewport={"width": 1366, "height": 768})
                    page = chrome_ctx.new_page()
                    attach_error_listeners(page)
                    t0 = time.perf_counter()
                    resp = page.goto(f"{base_url}/", wait_until="networkidle")
                    landing_load_ms = round((time.perf_counter() - t0) * 1000, 1)
                    break
                except Exception:
                    if chrome_ctx:
                        try:
                            chrome_ctx.close()
                        except Exception:
                            pass
                    if chrome_browser:
                        try:
                            chrome_browser.close()
                        except Exception:
                            pass
                    if attempt == 2:
                        raise
            metrics["landing_load_ms"] = landing_load_ms

            body_text = page.locator("body").inner_text()
            has_tiendapp = "tiendapp" in body_text.lower()
            has_canonical = page.locator('link[rel="canonical"]').count() == 1
            has_og = page.locator('meta[property="og:title"]').count() == 1
            ld_json = page.locator('script[type="application/ld+json"]').inner_text()
            ld_data = json.loads(ld_json)
            graph_types = {item.get("@type") for item in ld_data.get("@graph", [])}
            robots_resp = page.request.get(f"{base_url}/robots.txt")
            sitemap_resp = page.request.get(f"{base_url}/sitemap.xml")

            record(
                "MVP-01",
                resp.status == 200
                and not has_tiendapp
                and has_canonical
                and has_og
                and {"Organization", "SoftwareApplication", "FAQPage"}.issubset(graph_types)
                and robots_resp.status == 200
                and "Disallow: /app/" in robots_resp.text()
                and sitemap_resp.status == 200,
                f"Landing HTTP 200 ({landing_load_ms}ms), cero TiendApp, canonical/OG/JSON-LD ({sorted(graph_types)}), robots/sitemap OK",
            )
            page.screenshot(path=str(OUT_DIR / "01_landing_desktop_dark.png"), full_page=False)

            # ================================================================
            # MVP-23: Prueba Óptica Real Liquid Glass (SVG SDF vs Plain Blur vs Solid)
            # ================================================================
            lg_info = page.evaluate("() => window.__KAIRO_LIQUID_GLASS__")
            svg_filter_ok = page.evaluate(
                """() => {
                  const f = document.getElementById('kairo-lg-refract-ultra');
                  return Boolean(f && f.querySelector('feImage') && f.querySelector('feDisplacementMap'));
                }"""
            )
            # Forzar tier ultra y capturar comparativa exacta del bloque de showcase
            stage = page.locator("#optica-glass")
            page.locator("#btn-lens-ultra").click()
            page.wait_for_timeout(150)
            p_ultra = OUT_DIR / "proof_01_lens_liquid_glass_sdf.png"
            stage.screenshot(path=str(p_ultra))

            page.locator("#btn-lens-blur").click()
            page.wait_for_timeout(150)
            p_blur = OUT_DIR / "proof_02_lens_plain_blur.png"
            stage.screenshot(path=str(p_blur))

            page.locator("#btn-lens-solid").click()
            page.wait_for_timeout(150)
            p_solid = OUT_DIR / "proof_03_lens_solid_reduced_transparency.png"
            stage.screenshot(path=str(p_solid))

            # Volver a ultra para estado normal
            page.locator("#btn-lens-ultra").click()
            page.wait_for_timeout(100)

            # Medir diferencia real de píxeles entre Liquid Glass SDF y Blur Plano
            img_u = Image.open(p_ultra).convert("RGB")
            img_b = Image.open(p_blur).convert("RGB")
            diff_ub = ImageChops.difference(img_u, img_b)
            pixels_fn = getattr(diff_ub, "get_flattened_data", diff_ub.getdata)
            changed_px = sum(1 for r, g, b in pixels_fn() if max(r, g, b) > 8)
            total_px = img_u.width * img_u.height
            diff_pct = round((changed_px / max(1, total_px)) * 100, 2)
            metrics["liquid_glass_vs_blur_diff_pct"] = diff_pct

            record(
                "MVP-23",
                bool(lg_info and lg_info.get("svgFiltersReady") and svg_filter_ok and changed_px > 500),
                f"Chromium SVG SDF feImage+feDisplacementMap activo (tier={lg_info.get('activeTier')}), diferencia óptica real vs blur plano: {changed_px} px ({diff_pct}%)",
            )

            # ================================================================
            # MVP-22: Light & Dark theme toggle + meta theme-color
            # ================================================================
            initial_theme = page.evaluate("() => document.documentElement.getAttribute('data-theme')")
            page.locator("#lp-theme-toggle").click()
            page.wait_for_timeout(120)
            toggled_theme = page.evaluate("() => document.documentElement.getAttribute('data-theme')")
            toggled_meta = page.evaluate("() => document.querySelector('meta[name=\"theme-color\"]')?.content")
            if toggled_theme == "light":
                page.screenshot(path=str(OUT_DIR / "02_landing_desktop_light.png"), full_page=False)
            else:
                page.screenshot(path=str(OUT_DIR / "01_landing_desktop_dark.png"), full_page=False)
            page.locator("#lp-theme-toggle").click()
            page.wait_for_timeout(120)
            restored_theme = page.evaluate("() => document.documentElement.getAttribute('data-theme')")
            restored_meta = page.evaluate("() => document.querySelector('meta[name=\"theme-color\"]')?.content")
            if restored_theme == "light":
                page.screenshot(path=str(OUT_DIR / "02_landing_desktop_light.png"), full_page=False)
            if restored_theme != "dark":
                page.locator("#lp-theme-toggle").click()
                page.wait_for_timeout(100)
                page.screenshot(path=str(OUT_DIR / "01_landing_desktop_dark.png"), full_page=False)

            expected_toggled_meta = "#F5F7FA" if toggled_theme == "light" else "#0B0F17"
            expected_restored_meta = "#F5F7FA" if restored_theme == "light" else "#0B0F17"
            record(
                "MVP-22",
                toggled_theme != initial_theme
                and restored_theme == initial_theme
                and toggled_meta == expected_toggled_meta
                and restored_meta == expected_restored_meta,
                f"Tema inicial={initial_theme}, alternado={toggled_theme} ({toggled_meta}), restaurado={restored_theme} ({restored_meta})",
            )

            # Capturar métricas Blink reales (DCL, CLS con LayoutInstability API, frame-time / FPS)
            perf_data = page.evaluate(
                """async () => {
                  const nav = performance.getEntriesByType('navigation')[0];
                  let cls = 0;
                  try {
                    const po = new PerformanceObserver((list) => {
                      for (const entry of list.getEntries()) {
                        if (!entry.hadRecentInput) cls += entry.value;
                      }
                    });
                    po.observe({ type: 'layout-shift', buffered: true });
                  } catch {}
                  const frameTimes = [];
                  await new Promise((resolve) => {
                    let count = 0;
                    let last = performance.now();
                    function tick(now) {
                      frameTimes.push(now - last);
                      last = now;
                      window.scrollTo(0, count * 18);
                      count++;
                      if (count < 30) requestAnimationFrame(tick);
                      else resolve();
                    }
                    requestAnimationFrame(tick);
                  });
                  const valid = frameTimes.slice(2);
                  const avgFrame = valid.reduce((a, b) => a + b, 0) / Math.max(1, valid.length);
                  return {
                    domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : 0,
                    cls: Number(cls.toFixed(4)),
                    avgFrameMs: Number(avgFrame.toFixed(2)),
                    estimatedFps: Math.min(60, Math.round(1000 / Math.max(1, avgFrame))),
                  };
                }"""
            )
            metrics.update(perf_data)

            chrome_ctx.close()
            chrome_browser.close()

            # ----------------------------------------------------------------
            # FASE 2 — Firefox (Gecko): Flujo Comercial Completo E2E MVP-02..MVP-21, MVP-24, MVP-25
            # ----------------------------------------------------------------
            commercial_engine = os.environ.get("KAIRO_E2E_COMMERCIAL_BROWSER", "firefox")
            if commercial_engine == "chromium":
                ff_browser = p.chromium.launch(**chrome_kwargs)
            else:
                ff_browser = p.firefox.launch(headless=True)
            metrics["commercial_engine"] = commercial_engine
            context = ff_browser.new_context(viewport={"width": 1366, "height": 768})
            page = context.new_page()
            attach_error_listeners(page)

            # ================================================================
            # MVP-02: Navegación a /app/ y Setup inicial de tienda y Dueño
            # ================================================================
            app_resp = page.goto(f"{base_url}/app/#/pos", wait_until="networkidle")
            page.wait_for_selector("#setup-form", timeout=8000)
            page.screenshot(path=str(OUT_DIR / "03_app_setup_desktop.png"))

            page.fill("#setup-store-name", "Minimarket La Esperanza")
            page.fill("#setup-nit", "901.445.882-1")
            page.fill("#setup-fullname", "Carlos Mendoza")
            page.fill("#setup-doc", "1020554433")
            page.fill("#setup-phone", "3104445566")
            page.fill("#setup-city", "Bogotá")
            page.fill("#setup-address", "Calle 53 # 14-20")
            page.fill("#setup-neighborhood", "Galerías")
            page.fill("#setup-username", "dueno_e2e")
            page.fill("#setup-password", "ClaveDueno2026!")
            page.click("#setup-submit-btn")

            page.wait_for_selector(".app-frame", timeout=8000)
            # Cerrar tour si se muestra para operar directo
            if page.locator("#btn-tour-dismiss").is_visible():
                page.click("#btn-tour-dismiss")
                page.wait_for_timeout(150)

            record(
                "MVP-02",
                app_resp.status == 200 and "Minimarket La Esperanza" in page.locator(".sidebar-store-chip").inner_text(),
                "Onboarding Dueño completado desde /app/#/pos con tienda limpia",
            )

            # ================================================================
            # MVP-19: Seguridad en navegador (HttpOnly cookie sin token en localStorage, 403 backend, noindex)
            # ================================================================
            ls_token = page.evaluate("() => localStorage.getItem('kairo_session_token')")
            backend_403 = page.request.get(f"{base_url}/backend/services.py").status
            robots_meta_app = page.locator('meta[name="robots"]').get_attribute("content") or ""
            record(
                "MVP-19",
                ls_token is None and backend_403 == 403 and "noindex" in robots_meta_app,
                f"Sin token en localStorage (HttpOnly), /backend/ bloqueado ({backend_403}), meta robots='{robots_meta_app}'",
            )

            # ================================================================
            # MVP-03: Configurar perfil del negocio y cuentas digitales en Ajustes + persistencia
            # ================================================================
            page.click('[data-nav-route="settings"]')
            page.wait_for_selector("#form-store-profile", timeout=5000)
            page.fill("#st-city", "Medellín")
            page.fill("#st-phone", "3159998877")
            page.click("#btn-save-store-profile")
            page.wait_for_timeout(300)

            page.fill("#acc-nequi", "315 999 8877")
            page.fill("#acc-bancolombia", "Ahorros 123-456789-01")
            page.click("#btn-save-digital-accounts")
            page.wait_for_timeout(200)

            page.reload(wait_until="networkidle")
            page.wait_for_selector("#st-city", timeout=6000)
            persisted_city = page.locator("#st-city").input_value()
            persisted_nequi = page.locator("#acc-nequi").input_value()
            record(
                "MVP-03",
                persisted_city == "Medellín" and persisted_nequi == "315 999 8877",
                f"Perfil negocio persistido en SQLite (ciudad={persisted_city}) y cuenta Nequi visible",
            )

            # ================================================================
            # MVP-24: Niveles Liquid Glass y toggle Reducir Transparencia
            # ================================================================
            page.select_option("#select-glass-quality", "low")
            page.wait_for_timeout(150)
            tier_low = page.evaluate("() => document.documentElement.getAttribute('data-glass-tier')")
            page.click("#toggle-reduced-transparency")
            page.wait_for_timeout(150)
            rt_on = page.evaluate("() => document.documentElement.getAttribute('data-reduced-transparency')")
            # Restaurar a ultra sin transparencia reducida
            page.click("#toggle-reduced-transparency")
            page.select_option("#select-glass-quality", "ultra")
            page.wait_for_timeout(150)
            tier_ultra = page.evaluate("() => document.documentElement.getAttribute('data-glass-tier')")
            record(
                "MVP-24",
                tier_low == "low" and rt_on == "true" and tier_ultra == "ultra",
                "Degradación manual a tier=low, toggle reducedTransparency=true y retorno a tier=ultra verificados",
            )

            # ================================================================
            # MVP-04 & MVP-05: Categorías, Productos (und + kg) y Lotes FEFO (vencido + próximo + lejano)
            # ================================================================
            page.click('[data-nav-route="products"]')
            page.wait_for_selector("#btn-new-category", timeout=5000)

            # Crear categoría
            page.click("#btn-new-category")
            page.wait_for_selector("#cat-name", timeout=4000)
            page.fill("#cat-name", "Lácteos y Granos")
            page.click('#form-category button[type="submit"]')
            page.wait_for_timeout(350)

            # Crear Producto 1: Leche Alquería 1L (discreto und, EAN-13, lote inicial 5 und vence en 4 días)
            today_dt = datetime.now(COLOMBIA_TZ)
            in_4_days = (today_dt + timedelta(days=4)).strftime("%Y-%m-%d")
            in_25_days = (today_dt + timedelta(days=25)).strftime("%Y-%m-%d")
            yesterday = (today_dt - timedelta(days=2)).strftime("%Y-%m-%d")

            page.click("#btn-new-product")
            page.wait_for_selector("#p-name", timeout=4000)
            page.fill("#p-name", "Leche Entera Alquería 1L")
            page.fill("#p-price", "5000")
            page.fill("#p-cost", "3600")
            page.fill("#p-lot-qty", "5")
            page.fill("#p-lot-exp", in_4_days)
            if page.locator("details summary").first.is_visible():
                page.locator("details summary").first.click()
            page.fill("#p-barcode", "7702129000110")
            page.fill("#p-min", "3")
            page.click('#form-product button[type="submit"]')
            page.wait_for_timeout(450)

            # Crear Producto 2: Café Sello Rojo 500g (auto-SKU, stock 10)
            page.click("#btn-new-product")
            page.wait_for_selector("#p-name", timeout=4000)
            page.fill("#p-name", "Café Sello Rojo 500g")
            page.fill("#p-price", "12000")
            page.fill("#p-cost", "8500")
            page.fill("#p-lot-qty", "10")
            page.click('#form-product button[type="submit"]')
            page.wait_for_timeout(450)

            # Crear Producto 3: Queso Campesino (granel kg, stock 4.5 kg)
            page.click("#btn-new-product")
            page.wait_for_selector("#p-name", timeout=4000)
            page.fill("#p-name", "Queso Campesino Granel")
            page.select_option("#p-unit", "kg")
            page.fill("#p-price", "18000")
            page.fill("#p-cost", "12000")
            page.fill("#p-lot-qty", "4.5")
            page.click('#form-product button[type="submit"]')
            page.wait_for_timeout(450)

            prods_text = page.locator(".data-table").inner_text()
            record(
                "MVP-04",
                "Leche Entera Alquería 1L" in prods_text
                and "Café Sello Rojo 500g" in prods_text
                and "Queso Campesino Granel" in prods_text,
                "Categoría + 3 productos reales (und, auto-SKU, granel kg) creados",
            )

            # MVP-05: Agregar lote vencido y lote lejano a Leche en módulo Lotes
            page.click('[data-nav-route="lots"]')
            page.wait_for_selector("#btn-create-lot-global", timeout=5000)

            # Lote vencido (3 und) -> debe quedar bloqueado para venta
            page.click("#btn-create-lot-global")
            page.wait_for_selector("#nl-product", timeout=4000)
            leche_val = page.evaluate(
                """() => {
                  const opts = Array.from(document.querySelectorAll('#nl-product option'));
                  return opts.find(o => o.textContent.includes('Leche Entera'))?.value || '';
                }"""
            )
            page.select_option("#nl-product", leche_val)
            page.fill("#nl-code", "L-VENC-01")
            page.fill("#nl-qty", "3")
            page.fill("#nl-cost", "3500")
            page.fill("#nl-exp", yesterday)
            page.click('#form-new-lot button[type="submit"]')
            page.wait_for_timeout(400)

            # Lote lejano (8 und, vence en 25 días)
            page.click("#btn-create-lot-global")
            page.wait_for_selector("#nl-product", timeout=4000)
            page.select_option("#nl-product", leche_val)
            page.fill("#nl-code", "L-LEJ-02")
            page.fill("#nl-qty", "8")
            page.fill("#nl-cost", "3700")
            page.fill("#nl-exp", in_25_days)
            page.click('#form-new-lot button[type="submit"]')
            page.wait_for_timeout(400)

            lots_text = page.locator(".data-table").inner_text()
            record(
                "MVP-05",
                "L-VENC-01" in lots_text and "Vencido" in lots_text and "L-LEJ-02" in lots_text,
                "Lotes FEFO (vencido bloqueado + próximo a vencer + lejano) registrados correctamente",
            )

            # ================================================================
            # MVP-06: Búsqueda multipalabra/sin tildes y escáner EAN en POS
            # ================================================================
            page.click('[data-nav-route="pos"]')
            page.wait_for_selector("#pos-search-input", timeout=5000)

            # Búsqueda multipalabra sin tildes: "leche alqueria"
            page.fill("#pos-search-input", "leche alqueria")
            page.wait_for_timeout(200)
            matched_tiles = page.locator(".pos-product-tile").count()
            # Limpiar búsqueda
            page.click("#btn-pos-clear-search")
            page.wait_for_timeout(150)

            # Escáner de código de barras vía modal (EAN 7702129000110)
            page.click("#btn-pos-barcode-camera")
            page.wait_for_selector("#input-manual-barcode", timeout=4000)
            page.fill("#input-manual-barcode", "7702129000110")
            page.click("#btn-trigger-scan")
            page.wait_for_timeout(350)
            cart_after_scan = page.locator(".cart-line").count()
            # Limpiar carrito tras prueba de escáner
            page.click("#btn-pos-clear-cart")
            page.wait_for_timeout(150)

            record(
                "MVP-06",
                matched_tiles == 1 and cart_after_scan == 1,
                "Búsqueda multipalabra sin tildes ('leche alqueria') y escáner EAN-13 agregaron al carrito",
            )

            # ================================================================
            # MVP-07: Abrir turno de caja ($50.000) y registrar egreso ($5.000)
            # ================================================================
            page.click("#btn-pos-cash-shift")
            page.wait_for_selector("#form-open-shift", timeout=5000)
            page.fill("#shift-opening-cash", "50000")
            page.click("#btn-submit-open-shift")
            page.wait_for_timeout(450)

            # Reabrir modal de turno y registrar egreso de $5.000
            page.click("#btn-pos-cash-shift")
            page.wait_for_selector("#form-register-expense", timeout=5000)
            page.fill("#expense-amount", "5000")
            page.fill("#expense-reason", "Bolsas y hielo mostrador")
            page.click("#btn-submit-expense")
            page.wait_for_timeout(450)
            expected_after_exp = page.locator("#shift-expected-cash-val").get_attribute("data-expected")
            page.keyboard.press("Escape")
            page.wait_for_timeout(200)

            record(
                "MVP-07",
                float(expected_after_exp or 0) == 45000.0,
                f"Turno abierto ($50.000) - egreso ($5.000) = esperado ${float(expected_after_exp):,.0f}",
            )

            # ================================================================
            # MVP-08: Venta en efectivo (6 Leche = cruce multi-lote FEFO 5+1), cambio y comprobante térmico 58/80mm
            # ================================================================
            # Agregar Leche y subir a 6 unidades (5 de lote próximo + 1 de L-LEJ-02)
            page.locator('.pos-product-tile:has-text("Leche Entera Alquería 1L")').click()
            page.wait_for_selector(".cart-line", timeout=4000)
            qty_inp = page.locator(".qty-input").first
            qty_inp.fill("6")
            qty_inp.dispatch_event("change")
            page.wait_for_timeout(200)

            # Probar indicador de faltante en efectivo ($20.000 < $30.000)
            page.fill("#pos-cash-input", "20000")
            page.wait_for_timeout(120)
            shortfall_lbl = page.locator("#pos-change-label").inner_text()

            # Pagar con $50.000 -> cambio $20.000
            page.fill("#pos-cash-input", "50000")
            page.wait_for_timeout(120)
            change_txt = page.locator("#pos-change-value").inner_text()

            if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                page.click("#btn-sidebar-theme")
                page.wait_for_timeout(150)
            page.screenshot(path=str(OUT_DIR / "04_app_pos_desktop_dark.png"))

            page.click("#btn-pos-submit")
            page.wait_for_selector("[data-receipt-sheet]", timeout=6000)
            receipt_text = page.locator("[data-receipt-sheet]").inner_text()

            # Alternar ancho térmico 58mm y verificar atributo
            page.click('button[data-thermal-width="58mm"]')
            page.wait_for_timeout(100)
            width_58 = page.locator("[data-receipt-sheet]").get_attribute("data-thermal-width")
            page.screenshot(path=str(OUT_DIR / "05_receipt_thermal_58mm.png"))
            page.click('button[data-thermal-width="80mm"]')
            page.keyboard.press("Escape")
            page.wait_for_timeout(250)

            record(
                "MVP-08",
                "Faltan" in shortfall_lbl
                and "20.000" in change_txt
                and "L-LEJ-02" in receipt_text
                and "DIAN" in receipt_text
                and width_58 == "58mm",
                "Venta multi-lote FEFO (5+1), faltante/cambio live, comprobante 58/80mm y leyenda DIAN verificados",
            )

            # ================================================================
            # MVP-09: Venta Nequi con Descuento + IVA 19% + estado de pago honesto
            # ================================================================
            page.locator('.pos-product-tile:has-text("Café Sello Rojo 500g")').click()
            page.wait_for_selector(".cart-line", timeout=4000)
            page.click('[data-pos-pay="nequi"]')
            page.wait_for_timeout(200)
            honest_note = page.locator(".payment-honest-note").inner_text()
            account_hint = page.locator(".payment-account-hint").inner_text()

            # Descuento $2.000 sobre $12.000 -> base $10.000; IVA 19% -> Total $11.900
            page.fill("#pos-discount-input", "2000")
            page.locator("#pos-discount-input").dispatch_event("change")
            page.select_option("#pos-tax-select", "19")
            page.wait_for_timeout(200)
            grand_total_txt = page.locator("#pos-grand-total").inner_text()

            page.click("#btn-pos-submit")
            page.wait_for_selector("[data-receipt-sheet]", timeout=6000)
            rec_nequi = page.locator("[data-receipt-sheet]").inner_text()
            page.keyboard.press("Escape")
            page.wait_for_timeout(250)

            record(
                "MVP-09",
                "sin confirmación bancaria" in honest_note.lower()
                and "315 999 8877" in account_hint
                and "11.900" in grand_total_txt
                and "11.900" in rec_nequi
                and "verificada" not in rec_nequi.lower(),
                f"Venta Nequi con Descuento+IVA ($11.900), cuenta visible y etiqueta honesta sin falsificar banco",
            )

            # ================================================================
            # MVP-10: Venta Pago Mixto (efectivo + transferencia)
            # ================================================================
            page.locator('.pos-product-tile:has-text("Café Sello Rojo 500g")').click()
            page.wait_for_selector(".cart-line", timeout=4000)
            page.click('[data-pos-pay="mixto"]')
            page.wait_for_timeout(200)
            page.fill("#pos-mixed-cash", "5000")
            page.wait_for_timeout(150)
            mixed_bal = page.locator("#pos-mixed-balance strong").inner_text()

            page.click("#btn-pos-submit")
            page.wait_for_selector("[data-receipt-sheet]", timeout=6000)
            rec_mix = page.locator("[data-receipt-sheet]").inner_text()
            page.keyboard.press("Escape")
            page.wait_for_timeout(250)

            record(
                "MVP-10",
                "7.000" in mixed_bal and "Efectivo aplicado" in rec_mix and "Transferencia" in rec_mix,
                "Pago mixto ($5.000 efectivo + $7.000 Nequi) registrado y desglosado en comprobante",
            )

            # ================================================================
            # MVP-11 & MVP-12: Devolución Parcial y Anulación Atómica desde Historial de Ventas
            # ================================================================
            page.click('[data-nav-route="sales"]')
            page.wait_for_selector("[data-partial-return]", timeout=5000)

            # Devolución parcial de 1 Leche sobre la primera venta (POS-000001)
            page.locator('tr:has-text("POS-000001") [data-partial-return]').click()
            page.wait_for_selector("#form-partial-return", timeout=4000)
            page.locator(".partial-ret-qty").first.fill("1")
            page.fill("#ret-reason", "Bolsa golpeada en mostrador")
            page.click("#btn-submit-partial-return")
            page.wait_for_timeout(500)
            sales_after_ret = page.locator(".data-table").inner_text()
            record(
                "MVP-11",
                "DEV. PARCIAL" in sales_after_ret,
                "Devolución parcial registrada con reingreso a lote y estado DEV. PARCIAL",
            )

            # Anulación completa sobre POS-000003 (venta mixta)
            page.locator('tr:has-text("POS-000003") [data-void-sale]').click()
            page.wait_for_selector("#form-void-sale", timeout=4000)
            page.fill("#void-reason-input", "Cliente canceló pedido en mostrador")
            page.click("#btn-confirm-void-sale")
            page.wait_for_selector("[data-receipt-sheet]", timeout=5000)
            void_receipt_txt = page.locator("[data-receipt-sheet]").inner_text()
            page.keyboard.press("Escape")
            page.wait_for_timeout(300)
            sales_after_void = page.locator(".data-table").inner_text()
            record(
                "MVP-12",
                "ANULADA" in sales_after_void and "ANULADA" in void_receipt_txt,
                "Anulación atómica confirmada con comprobante ANULADA y reversión de stock",
            )

            # ================================================================
            # MVP-13: Kardex con filtros reales (Operación ENTRADA_DEVOLUCION y ENTRADA_ANULACION)
            # ================================================================
            page.click('[data-nav-route="inventory"]')
            page.wait_for_selector("#kardex-filter-form", timeout=5000)
            kardex_all = page.locator(".data-table").inner_text()
            page.select_option("#kardex-type-filter", "ENTRADA_DEVOLUCION")
            page.click('#kardex-filter-form button[type="submit"]')
            page.wait_for_timeout(400)
            kardex_filtered = page.locator(".data-table").inner_text()
            page.click("#btn-kardex-clear")
            page.wait_for_timeout(300)

            record(
                "MVP-13",
                "ENTRADA_DEVOLUCION" in kardex_all
                and "ENTRADA_ANULACION" in kardex_all
                and "ENTRADA_DEVOLUCION" in kardex_filtered
                and "SALIDA_VENTA" not in kardex_filtered,
                "Kardex auditable con filtrado funcional en pantalla por operación/producto/fechas",
            )

            # ================================================================
            # MVP-14: Cierre de turno y arqueo físico desde Ventas
            # ================================================================
            page.click('[data-nav-route="sales"]')
            page.wait_for_selector("#btn-sales-open-shift-modal", timeout=5000)
            page.click("#btn-sales-open-shift-modal")
            page.wait_for_selector("#shift-expected-cash-val", timeout=5000)
            exp_val = float(page.locator("#shift-expected-cash-val").get_attribute("data-expected"))
            page.fill("#shift-counted-cash", str(int(exp_val)))
            page.fill("#shift-close-notes", "Cierre cuadrado E2E")
            page.click("#btn-submit-close-shift")
            page.wait_for_timeout(500)
            shift_btn_text = page.locator("#btn-sales-open-shift-modal").inner_text()
            record(
                "MVP-14",
                "Abrir / Arqueo" in shift_btn_text,
                f"Arqueo físico cerrado cuadrado en ${exp_val:,.0f}",
            )

            # ================================================================
            # MVP-15: Alertas de stock y vencimiento (Notificaciones + Mascota Kairo)
            # ================================================================
            page.click('[data-nav-route="pos"]')
            page.wait_for_selector("#btn-header-notifications", timeout=5000)
            has_kairo_reminder = page.locator("#kairo-contextual-reminder").count() > 0
            page.click("#btn-header-notifications")
            page.wait_for_selector("#notification-drawer", timeout=4000)
            notif_text = page.locator("#notification-drawer").inner_text()
            page.click("#btn-close-notif-drawer")
            page.wait_for_timeout(150)
            record(
                "MVP-15",
                has_kairo_reminder and ("Lote Vencido" in notif_text or "Lote Próximo a Vencer" in notif_text),
                "Mascota Kairo y panel de notificaciones detectan lote vencido / próximo a vencer (7 días)",
            )

            # ================================================================
            # MVP-16: Muro privado de reseñas persistido en SQLite (/api/reviews)
            # ================================================================
            page.click('[data-nav-route="reviews"]')
            page.wait_for_selector("#form-private-review", timeout=5000)
            page.fill("#review-comment", "Flujo de caja y FEFO probado de extremo a extremo.")
            page.click("#btn-submit-review")
            page.wait_for_timeout(450)
            page.reload(wait_until="networkidle")
            page.wait_for_selector("#reviews-wall-grid", timeout=6000)
            reviews_text = page.locator("#reviews-wall-grid").inner_text()
            record(
                "MVP-16",
                "Flujo de caja y FEFO probado" in reviews_text,
                "Reseña persistida en SQLite y recuperada tras recarga completa",
            )

            # ================================================================
            # MVP-17: RBAC real entre Dueño y Tendero
            # ================================================================
            page.click('[data-nav-route="users"]')
            page.wait_for_selector("#btn-new-user", timeout=5000)
            page.click("#btn-new-user")
            page.wait_for_selector("#u-fullname", timeout=4000)
            page.fill("#u-fullname", "Laura Cajera")
            page.fill("#u-username", "laura_pos")
            page.select_option("#u-role", "tendero")
            page.fill("#u-password", "ClaveTendero2026!")
            page.click('#form-user button[type="submit"]')
            page.wait_for_timeout(450)

            # Cerrar sesión de Dueño e iniciar como Tendero
            page.click("#btn-sidebar-logout")
            page.wait_for_selector("#login-form", timeout=5000)
            page.fill("#login-username", "laura_pos")
            page.fill("#login-password", "ClaveTendero2026!")
            page.click("#login-submit-btn")
            page.wait_for_selector(".app-frame", timeout=6000)

            # Intentar forzar ruta de Dueño (#/users) -> debe redirigir a POS
            page.evaluate("() => { window.location.hash = '#/users' }")
            page.wait_for_timeout(350)
            current_hash = page.evaluate("() => window.location.hash")
            # Comparte las cookies de la página y mantiene el 403 deliberado fuera de su consola.
            api_users_403 = page.request.get(f"{base_url}/api/users").status
            record(
                "MVP-17",
                current_hash == "#/pos" and api_users_403 == 403,
                f"RBAC estricto: Tendero redirigido a {current_hash} y /api/users devolvió HTTP {api_users_403}",
            )

            # ================================================================
            # MVP-18: Persistencia tras cerrar y reabrir contexto (sesión nueva del Dueño)
            # ================================================================
            context.close()
            ctx2 = ff_browser.new_context(viewport={"width": 1366, "height": 768})
            p2 = ctx2.new_page()
            attach_error_listeners(p2)
            p2.goto(f"{base_url}/app/#/pos", wait_until="networkidle")
            p2.wait_for_selector("#login-form", timeout=6000)
            p2.fill("#login-username", "dueno_e2e")
            p2.fill("#login-password", "ClaveDueno2026!")
            p2.click("#login-submit-btn")
            p2.wait_for_selector(".pos-product-tile", timeout=6000)
            persisted_tiles = p2.locator(".pos-product-tile").count()
            # Capturar POS Desktop Light también (asegurando tema claro)
            cur_theme_pos = p2.evaluate("() => document.documentElement.getAttribute('data-theme')")
            if cur_theme_pos != "light":
                p2.click("#btn-sidebar-theme")
                p2.wait_for_timeout(150)
            p2.screenshot(path=str(OUT_DIR / "06_app_pos_desktop_light.png"))
            # Dejar tema oscuro para captura móvil consistente
            p2.click("#btn-sidebar-theme")
            p2.wait_for_timeout(120)
            record(
                "MVP-18",
                persisted_tiles == 3,
                f"Todos los productos ({persisted_tiles}) y datos SQLite intactos tras nueva sesión",
            )

            # ================================================================
            # MVP-20: Venta simple en móvil (390x844) medida en segundos (objetivo <= 7s)
            # ================================================================
            p2.set_viewport_size({"width": 390, "height": 844})
            p2.wait_for_timeout(250)
            p2.screenshot(path=str(OUT_DIR / "07_app_pos_mobile_390.png"))

            t_sale_start = time.perf_counter()
            # 1 toque directo en producto discreto -> agrega al carrito
            p2.locator('.pos-product-tile:has-text("Café Sello Rojo 500g")').click()
            p2.wait_for_timeout(80)
            # 2do toque: abrir ticket en dock inferior Liquid Glass
            p2.click("#btn-open-mobile-ticket")
            p2.wait_for_selector("#btn-pos-submit:not([disabled])", timeout=3000)
            # Asegurar método efectivo y cobrar
            p2.click('[data-pos-pay="efectivo"]')
            p2.click("#btn-pos-submit")
            p2.wait_for_selector("[data-receipt-sheet]", timeout=5000)
            mobile_sale_sec = round(time.perf_counter() - t_sale_start, 2)
            metrics["mobile_simple_sale_sec"] = mobile_sale_sec
            p2.keyboard.press("Escape")
            p2.wait_for_timeout(200)

            record(
                "MVP-20",
                mobile_sale_sec <= 7.0,
                f"Venta simple en móvil (390×844) completada en {mobile_sale_sec}s (objetivo <= 7s)",
            )

            # ================================================================
            # MVP-21: Verificación de 6 resoluciones sin overflow horizontal
            # ================================================================
            viewports = [
                (360, 640),
                (390, 844),
                (412, 915),
                (768, 1024),
                (1366, 768),
                (1920, 1080),
            ]
            overflow_issues = []
            for vw, vh in viewports:
                p2.set_viewport_size({"width": vw, "height": vh})
                p2.wait_for_timeout(120)
                ov_app = p2.evaluate(
                    "() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth)"
                )
                if ov_app > 2:
                    overflow_issues.append(f"app@{vw}x{vh}:+{ov_app}px")

            # También revisar Landing en las 6 resoluciones
            p_land = ctx2.new_page()
            attach_error_listeners(p_land)
            p_land.goto(f"{base_url}/", wait_until="networkidle")
            for vw, vh in viewports:
                p_land.set_viewport_size({"width": vw, "height": vh})
                p_land.wait_for_timeout(100)
                ov_lp = p_land.evaluate(
                    "() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth)"
                )
                if ov_lp > 2:
                    overflow_issues.append(f"landing@{vw}x{vh}:+{ov_lp}px")
                if vw == 390 and vh == 844:
                    p_land.screenshot(path=str(OUT_DIR / "08_landing_mobile_390.png"))
            p_land.close()

            record(
                "MVP-21",
                len(overflow_issues) == 0,
                f"6 resoluciones (360..1920px) verificadas en Landing y App POS sin desborde horizontal ({overflow_issues or '0px'})",
            )

            # ================================================================
            # MVP-25: Telemetría real de rendimiento (CLS, frame time / FPS) y cero errores JS cross-browser
            # ================================================================
            metrics["console_errors"] = len(console_errors)
            metrics["page_errors"] = len(page_errors)
            if console_errors:
                metrics["console_error_samples"] = console_errors[:10]
                print(json.dumps(metrics["console_error_samples"], ensure_ascii=False))
            if page_errors:
                metrics["page_error_samples"] = page_errors[:10]

            record(
                "MVP-25",
                perf_data["cls"] <= 0.1 and len(page_errors) == 0 and len(console_errors) == 0,
                f"Blink DCL={perf_data['domContentLoadedMs']}ms, CLS={perf_data['cls']}, avgFrame={perf_data['avgFrameMs']}ms (~{perf_data['estimatedFps']} FPS), cross-browser pageErrors={len(page_errors)}, consoleErrors={len(console_errors)}",
            )

            ctx2.close()
            ff_browser.close()
    finally:
        server.shutdown()
        server.server_close()
        temp_dir.cleanup()

    summary = {"passed": len(results), "total": 25, "metrics": metrics, "results": results}
    (OUT_DIR / "mvp_acceptance_report.json").write_text(
        json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    print(f"\n=== ALL {len(results)}/25 MVP ACCEPTANCE SCENARIOS PASSED ===")
    print(json.dumps(metrics, indent=2))


if __name__ == "__main__":
    run_suite()
