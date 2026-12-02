# Liquid Glass en Kairo

El material usa una aproximación visual del bisel convexo. Un campo de distancia con signo describe el perímetro del rectángulo redondeado y un perfil senoidal modula el desplazamiento del fondo. Los canales R y G del mapa PNG codifican los desplazamientos horizontal y vertical. `feImage` y `feDisplacementMap` aplican el mapa en sRGB. El centro usa un desplazamiento neutro.

El mapa del dock y el de la vitrina se calculan con el ancho, alto y radio renderizados. Un `ResizeObserver` actualiza cada mapa cuando cambia la geometría. Reconstruir la vista durante una venta conserva el mapa mientras sus dimensiones coincidan. El dock y la vitrina operan con blur de 0 y sin dispersión por canal. El tinte y el borde responden al tema. Los iconos, etiquetas y totales se pintan encima del fondo desplazado.

| Nivel | Comportamiento del dock |
| --- | --- |
| Automático | Elige nivel según capacidad, ancho y preferencias del navegador |
| Ultra | Escala SVG 24 |
| Alto | Escala SVG 20 |
| Balanceado | Escala SVG 16 |
| Bajo, movimiento o transparencia reducidos | Superficie sólida |
| Navegador sin soporte para el filtro SVG de fondo | Superficie sólida |

La barra superior, tablas, catálogo, recibos, formularios y paneles de trabajo usan fondos sólidos. El comparador de la portada mantiene tres opciones explícitas para apreciar el desplazamiento, el desenfoque plano de referencia y el acabado sólido.

El indicador de la navegación móvil continúa desde su posición visible cuando cambia el destino durante una transición. La ruta cambia al pulsar. Los botones admiten foco por teclado, compresión durante la pulsación y áreas seguras del dispositivo.

## Evidencia

La comparación sobre el POS se hizo con dos capturas consecutivas del mismo dock, sobre un catálogo cargado en SQLite y con idéntico tinte, borde y texto. Únicamente se desactivó `backdrop-filter` en la segunda captura. La inspección se complementó con un conteo de píxeles por región. Consulta el registro de validación de la rama en [PROGRESS.md](PROGRESS.md).
