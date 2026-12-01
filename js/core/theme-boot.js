/* Anti-FOUC synchronous theme & visual quality bootstrap (CSP-safe external script) */
;(function () {
  try {
    var saved = localStorage.getItem('kairo_theme_preference')
    var theme =
      saved === 'light' || saved === 'dark'
        ? saved
        : window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches
          ? 'light'
          : 'dark'
    document.documentElement.setAttribute('data-theme', theme)

    var metaTheme = document.querySelector('meta[name="theme-color"]')
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'light' ? '#F5F7FA' : '#0B0F17')
    }

    var uiRaw = localStorage.getItem('kairo_ui_settings')
    if (uiRaw) {
      var ui = JSON.parse(uiRaw)
      if (ui && ui.compactDensity) {
        document.documentElement.setAttribute('data-density', 'compact')
      }
      if (ui && ui.reducedTransparency) {
        document.documentElement.setAttribute('data-reduced-transparency', 'true')
      }
      if (ui && ui.glassQuality) {
        document.documentElement.setAttribute('data-glass-tier', ui.glassQuality)
      }
    }
  } catch (e) {
    document.documentElement.setAttribute('data-theme', 'dark')
  }
})()
