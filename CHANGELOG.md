# Changelog

Formato: [Keep a Changelog](https://keepachangelog.com/), versionado semántico.

## [0.3.0] - 2026-12-13

### Eliminado
- **Asistente IA del panel (Mistral)**: fuera `POST /ai`, la sección "✨ IA" del inspector, el bloque `ai` de `devtools.config.example.json` y el flag `ai` de `GET /health`. Motivo: generaba HTML estructural con errores de anidado/plantillas no asumibles en webs profesionales, y exponía un proxy con API key. Los endpoints de aplicación que usaba se **conservan** como base de herramientas deterministas (Emmet para bloques nuevos, editor de `content/` para textos): `POST /save`, `/delete`, `/insert-html`, `/save-markdown`.
- Test del endpoint `/ai` eliminado (13 tests en total).

## [0.2.0] - 2026-12-12

### Corregido
- `POST /delete` ya no usa la guarda estricta `count({{)`: permite borrar nodos que contengan `{{ .Content }}` o bucles completos, y bloquea solo si al eliminarlos quedarían plantillas de bloque desbalanceadas (`{{ if }}`/`{{ range }}` sin `{{ end }}`), con mensaje de error explicativo. Tests nuevos para ambos casos.

### Añadido
- **Asistente IA en el panel (Mistral vía proxy)**: `POST /ai` recibe la instrucción del usuario + el elemento seleccionado (archivo/selector/índice) + el `.md` de contenido asociado, y llama a `https://api.mistral.ai/v1/chat/completions` pidiendo una propuesta en JSON (`insert`/`delete`/`classes`/`markdown`/`reply`). La API key se lee solo en el puente desde `devtools.config.json` (`ai.apiKey`, en `.gitignore`) o `MISTRAL_API_KEY`; nunca viaja al cliente. Modelo por defecto `mistral-medium-latest`, configurable.
- Nuevos endpoints para aplicar propuestas con las guardas de siempre (splice por offsets + `count({{)` idéntico + anti-traversal):
  - `POST /insert-html` — inserta HTML en un layout (`position`: before/after/prepend/append); rechaza HTML con `{{ }}`.
  - `POST /delete` — elimina el elemento localizado (rango startOffset..endOffset).
  - `POST /save-markdown` — crea/actualiza un `.md` dentro de `content/`.
- Panel: sección "✨ IA" — muestra el target (layout + selector + md asociado), envía la instrucción, muestra la propuesta JSON y permite **Previsualizar en vivo → Aplicar → Descartar**.
- `GET /health` incluye `ai: true/false` según haya key configurada.
- `devtools.config.example.json` documenta el bloque `ai`.
- Tests: 5 nuevos (13 en total): delete con/plantilla, save-markdown (creación + traversal), insert-html, /ai sin key → 503.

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
