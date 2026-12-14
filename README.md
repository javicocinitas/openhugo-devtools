# openhugo-devtools

Inspector visual quirúrgico para proyectos **Hugo** (pensado para trabajar con agentes de código tipo OpenCode): editas clases Tailwind **en vivo** en el navegador y las guardas directamente en tus archivos `layouts/`, sin romper las plantillas Hugo `{{ ... }}`.

> Solo para desarrollo. Nunca expongas el puerto del puente fuera de localhost.

## Arquitectura (3 bloques)

```
Navegador ──clic en elemento──▶ visual-inspector.js (Shadow DOM)
                                        │ POST /save         { filePath, dv?, selector, index, newClasses }
                                        │ POST /assign-id    { filePath, dv?, selector, index } → fija data-dv="N"
                                        │ POST /insert-html  { filePath, dv?, selector, index, html, position }
                                        │ POST /delete       { filePath, dv?, selector, index }
                                        │ POST /save-markdown { filePath, markdown }   (content/**/*.md)
                                        │ POST /emmet         { abbreviation } → HTML expandido
                                        │ GET /content-list · GET /content-file?path=… · GET /content (editor .md)
                                        │ POST /undo-markdown  (restaura la última versión de un .md)
                                        ▼
                              bridge.js (Node, :3000, CORS *)
                                        │ splice quirúrgico con offsets de parse5
                                        ▼
                              layouts/**/*.html  ──▶ hugo server rebuild + LiveReload
```

1. **Cliente** (`src/public/visual-inspector.js`): se inyecta solo en dev, encapsulado en Shadow DOM. Botón flotante (círculo 24 px; verde = modo inspección). Panel con archivo fuente, jerarquía, editor de clases con resaltado por color y previsualización en vivo.
2. **Puente** (`src/bridge.js`): `POST /save` localiza el elemento con cheerio + `sourceCodeLocationInfo` y reemplaza **solo el atributo `class`** en el texto original (splice por offsets). `body`/`html` se tratan por regex. Bloquea path traversal y verifica que `{{ }}` no cambie.
3. **Inyección en Hugo**: en `baseof.html`, dentro de `{{ if hugo.IsServer }}`:

```html
{{ if hugo.IsServer }}
<script id="hugo-dev-meta" type="application/json">
  {"currentLayout": "{{ if .IsHome }}layouts/index.html{{ else if eq .Kind "section" }}layouts/_default/list.html{{ else }}layouts/_default/single.html{{ end }}"}
</script>
<script src="http://localhost:3000/visual-inspector.js"></script>
{{ end }}
```

Para previsualizar clases **nuevas** al instante (modo navegador de Tailwind v4, solo en dev):

```html
{{ if hugo.IsServer }}
{{ $tw := resources.Get "css/tailwind.css" }}
<script src="{{ "js/tailwind-browser.js" | relURL }}"></script>
<style type="text/tailwindcss">{{ $tw.Content | replaceRE "(?m)^@source[^;]*;\\s*" "" | safeCSS }}</style>
{{ end }}
```

(`tailwind-browser.js` = `@tailwindcss/browser` servido en local.)

## Uso

```bash
# en tu proyecto Hugo:
npm i -D openhugo-devtools        # o file:../openhugo-devtools en local
npx devtools dev                   # bridge + hugo server + css watch (si hay tailwind)
# o solo el puente:
npx devtools bridge
```

Luego abre `http://localhost:1313`, pulsa el botón flotante (círculo negro, centrado a la derecha) y haz clic en cualquier elemento para abrir el panel.

## Panel: tres pestañas

- **Estilo** (se abre siempre al seleccionar un elemento): editor de clases (fondo blanco, sin borde, semibold 14px, clases en una línea coloreadas por categoría) + Deshacer/Copiar/**Guardar** (escribe en el `layouts/` correspondiente).
- **＋ Bloque**: Emmet para bloques nuevos (ver abajo).
- **✎ Textos**: abre el editor de `content/` con el `.md` de la página actual.

Cabecera fija en las tres pestañas: archivo (`layouts/index.html`), referencia corta del elemento (`section[data-dv=3]`, `h1#hero[data-dv=1]`) y dos botones pequeños sin icono: **Fijar id** (escribe `data-dv="N"` en el layout vía `POST /assign-id`; sólo aparece si el elemento aún no tiene id) y **Copiar ref**, que copia un JSON con `{ url, filePath, dv, selector, index, matchCount, contentFile, outerHTML }` — pégalo en cualquier IA para que localice el elemento sin acceder al puente. Si el camino del elemento cruza archivos (p. ej. `main` en `baseof.html` y el resto en la página), el puente prueba el selector recortando padres por la izquierda.

## Identificación de elementos: `data-dv="N"`

Cada elemento puede llevar `data-dv="N"`: N numérico, **único por archivo** y **monotónico** (el siguiente es `max(marcador, max data-dv + 1)`; el marcador es el comentario Hugo `{{/* openhugo-devtools:dv-next=N */}}` — en plantillas `{{ define }}` va dentro del bloque, justo tras la primera línea; en el resto, al final del archivo —, así que borrar un elemento nunca hace que se reutilice su número). **Nunca** pongas el marcador como comentario HTML `<!-- ... -->`: el texto literal fuera de un `{{ define }}` hace que Hugo ya no envuelva la página con `baseof.html` y queda en blanco. Es la forma principal y estable de referenciar un elemento (a prueba de cambios de clases y de inserciones/borrados por encima).

- Si el payload trae `dv`, el puente localiza **sólo** por `[data-dv="N"]` (en el archivo pedido y luego en todo `layouts/**`) y **nunca** cae al selector posicional: una ref obsoleta devuelve 404 en vez de editar otro elemento por error. Sin `dv`, se usa el selector `tag:nth-child(n)` como fallback.
- `POST /assign-id` fija el id (botón **Fijar id** en el panel); `POST /insert-html` asigna `data-dv` automático a la raíz del bloque nuevo (`assignedDv` en la respuesta).
- Guardas: `data-dv` duplicado en un archivo → 400. Elemento dentro de `{{ range }}/{{ if }}/{{ with }}` → no lleva `data-dv` estático (se repetiría en el DOM): `/assign-id` devuelve 409 y las respuestas incluyen `inRange: true`.
- **Elementos dentro de `{{ range }}` (plantillas compartidas):** el panel consulta `POST /locate` al seleccionar y muestra un aviso ámbar ("dentro de {{ range }}…"), oculta el botón **Fijar id** (nunca podrá asignarse ahí) y el JSON de **Copiar ref** incluye `inRange: true`. Regla de trabajo: los textos/url/clases por instancia viven en el `.md` de `content/` (edítalos con la pestaña ✎ Textos); cambiar la plantilla en el layout afecta a **todos** los elementos del bucle (al guardar clases sobre una plantilla compartida, el toast lo avisa).
- Auditar: `grep -o 'data-dv="[0-9]*"' layouts/**/*.html` y `grep -o 'dv-next=[0-9]*' layouts/**/*.html` (el marcador es comentario Hugo, no se renderiza).

## Bloques nuevos con Emmet

En el panel, sección **＋ Bloque nuevo (Emmet)**:

1. Selecciona en la página el elemento de referencia (clic en modo inspección).
2. Escribe la abreviatura (`sec>h2+p`, `ul>li*3`, `div.card>p`…).
3. Elige la posición: **después del elemento** (por defecto), antes, dentro al final o dentro al inicio.
4. **Previsualizar** inserta el HTML en vivo (se deshace al cerrar el panel o al cambiar la abreviatura); **Insertar** lo escribe en el layout vía `POST /insert-html` con las mismas guardas de siempre (rechaza `{{ }}`, plantillas intactas, sin path traversal).

La expansión ocurre en el puente (`POST /emmet`, librería `emmet` en Node), no en el navegador. Los **snippets propios** son abreviaturas Emmet: por defecto `sec` → `section.container-max.section-py` (el tag `section` no se sobreescribe, para que tus snippets puedan usar `<section>` libremente), y el proyecto puede añadir los suyos en `devtools.config.json`:

```json
{ "emmet": { "snippets": { "hero": "section.container-max.section-py>h1+p" } } }
```

Si el elemento seleccionado está dentro de un `{{ range }}`, el panel avisa: el bloque se insertará en la plantilla compartida (afecta a todos los elementos del bucle). Regla de contenido: el bloque nuevo no lleva texto hardcodeado; los textos se editan en el `.md` de `content/`.

## Editor de content/ (.md)

El puente sirve un editor standalone en **`http://localhost:3000/content`**. También se abre desde el panel con el botón **✎ Textos (content/)**, que abre directamente el `.md` de la página actual (`?path=content/...`).

- Lista todos los `.md` de `content/` con su `title` del frontmatter (`GET /content-list`), con filtro y botón **＋ Nuevo .md** (lo crea con `draft = true`).
- Edición completa del archivo (`GET /content-file?path=…`): frontmatter + cuerpo markdown.
- **Guardar** (`POST /save-markdown`, también Ctrl/Cmd+S): el puente **valida el frontmatter TOML** (`+++`) antes de escribir — si está roto devuelve 400 con el error y no toca el archivo. Tras guardar, Hugo recarga la web solo (LiveReload).
- **Deshacer última edición** (`POST /undo-markdown`): restaura la versión anterior guardada en memoria (un paso; si el archivo era nuevo, lo borra).
- **Vista previa** del cuerpo markdown (marked + DOMPurify servidos en `/vendor/`), sin tocar el frontmatter.

Todo dentro de `content/` y sólo `.md`: el anti-traversal aplica igual que en el resto de endpoints.

## Mapeo DOM → archivo

| Seleccionas | Archivo destino |
|---|---|
| `<body>`, `<main>` | `layouts/_default/baseof.html` |
| dentro de `<header>` / `<footer>` | `layouts/partials/header.html` / `footer.html` |
| contenido de página | `layouts/index.html`, `_default/list.html` o `_default/single.html` |

## Tests

```bash
npm test
```

## Ver

- [DECISIONS.md](DECISIONS.md) — por qué se tomó cada decisión técnica.
- [CHANGELOG.md](CHANGELOG.md) — versiones.
