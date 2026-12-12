# Changelog

Formato: [Keep a Changelog](https://keepachangelog.com/), versionado semántico.

## [0.1.0] - 2026-12-12

### Añadido
- Puente HTTP (`src/bridge.js`) en puerto 3000 con CORS: `POST /save`, `GET /health`, `GET /visual-inspector.js`.
- Edición quirúrgica del atributo `class` vía splice con offsets de parse5 (`sourceCodeLocationInfo`): el resto del archivo queda byte-idéntico y las plantillas Hugo `{{ }}` nunca se tocan.
- Soporte de selectores `tag:nth-child(n)` (sin clases, para no romper css-select) y caso especial `body`/`html` por regex.
- Guardas de seguridad: bloquea path traversal y verifica que el número de `{{ }}` no cambie.
- Cliente `visual-inspector.js` en Shadow DOM: botón flotante (círculo 24px, verde en modo inspección), panel centrado, resaltado de clases por categoría, edición en vivo, botones Guardar/Deshacer/Copiar, placeholder IA.
- `cli.js`: `devtools dev` lanza bridge + `hugo server` + `css:watch` (si hay tailwind); `devtools bridge` solo el puente.
- Tests con `node:test` (`npm test`).

## [0.1.1] - 2026-12-12

### Corregido
- El endpoint `/visual-inspector.js` acepta también HEAD.

## [0.1.2] - 2026-12-12

### Mejorado
- Mensaje claro cuando el puerto del bridge está ocupado (EADDRINUSE) con cómo liberar el puerto o usar `DEVTTOOLS_PORT`.

## [0.1.3] - 2026-12-12

### Corregido
- `devtools dev` lanza Hugo con `--noHTTPCache` para que el navegador no cachee el CSS en desarrollo.

## [0.1.4] - 2026-12-12

### Añadido
- Fallback del selector: si el elemento no existe en el archivo (p. ej. `article:nth-child(3)` dentro de un `{{ range }}` con plantilla única), se reintenta colapsando los `:nth-child(n>1)` → se edita la plantilla compartida.
- Búsqueda global: si el archivo destino no contiene el selector, se busca en todo `layouts/**` (partials incluidos) y se edita el archivo real.
- El cliente envía `matchCount` y el panel avisa "afecta a N elementos" cuando la plantilla se comparte.
- Tests nuevos para ambos casos.
