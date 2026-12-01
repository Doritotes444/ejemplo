# Registro Honesto de Uso de Skills, Herramientas y Comandos — Kairo

Este documento reporta con total transparencia qué capacidades estaban realmente disponibles en el entorno y cuáles comandos externos mencionados en el protocolo NO estaban instalados.

---

## 1. Herramientas y Subagentes Utilizados Efectivamente

| Herramienta / Capacidad | Uso Real en Este Proyecto | Resultado |
| :--- | :--- | :--- |
| **Subagente `research` (3 instancias paralelas en Fase 0)** | Auditoría forense simultánea de: (1) Seguridad/Backend SQLite, (2) POS/Flujos/Inventario/Pagos, (3) Diseño/Móvil/SEO/Landing | Identificó todos los hallazgos P0/P1/P2 documentados en `AUDIT.md` |
| **Skill interno `web-app-development`** | Referencia de principios de diseño UI/UX, jerarquía tipográfica y responsividad | Aplicado en el sistema de diseño `css/theme.css`, `css/app.css` y `css/landing.css` |
| **Playwright (Chromium + Firefox) + Pillow (`PIL.ImageChops`)** | Automatización E2E `MVP-01..MVP-25`, auditoría de 6 viewports, medición real de `CLS`/FPS y prueba matemática de diferencia óptica de píxeles Liquid Glass vs Blur Plano | 25/25 escenarios en PASS + 11 capturas PNG inspeccionadas visualmente |
| **Python `unittest` + `node --check` + `node test_frontend_logic.mjs`** | Regresión automatizada de backend SQLite ACID, seguridad HTTP, sintaxis ES Modules y lógica de negocio frontend | 14/14 backend PASS, lógica frontend PASS, 100% sintaxis JS PASS |
| **Inspección Visual Multimodal (`view_file` sobre capturas PNG)** | Revisión directa de las 11 capturas (landing dark/light/móvil, setup, POS dark/light/móvil, comprobante térmico 58mm, comparativa óptica Liquid Glass vs Blur vs Sólido) | Detectó y permitió corregir 4 defectos visuales reales (posición de toast, opacidad modal, desborde móvil +12px y alineación de botones del comparador) |

---

## 2. Comandos Externos del Protocolo NO Instalados en Este Entorno

Los siguientes comandos slash de terceros referenciados en el inventario del propietario **NO estaban instalados ni conectados** como plugins/CLIs en esta VM, por lo que **NO se simularon ni se reportaron como ejecutados**:

- Gestión/operaciones externos: `/openproject`, `/chatwoot`, `/appflowy`, `/planka`, `/redmine`, `/taiga`, `/plane`
- Diseño/auditoría/observabilidad externos: `/penpot`, `/matomo`, `/umami`, `/sentry`, `/grafana`, `/prometheus`, `/sonarqube`, `/lighthouse`, `/owasp-zap`, `/trivy`, `/k6`
- Integraciones externas específicas: pasarelas bancarias reales (Wompi/Bold/PSE), proveedor DIAN, servidores externos de despliegue.

**Mitigación honesta aplicada:** En lugar de depender de herramientas inexistentes, se ejecutó verificación real equivalente usando herramientas nativas presentes en la VM (Python `unittest`, integración HTTP real en vivo, Playwright Chromium + Firefox, medición directa `PerformanceObserver` de Web Vitals `CLS`/`DCL`/FPS, auditoría estática y revisión visual de capturas).
