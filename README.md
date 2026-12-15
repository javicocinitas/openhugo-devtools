# openhugo-devtools

Inspector visual quirúrgico para proyectos **Hugo** (pensado para trabajar con agentes de código tipo OpenCode): editas clases Tailwind **en vivo** en el navegador y las guardas directamente en tus archivos `layouts/`, sin romper las plantillas Hugo `{{ ... }}`.

> Solo para desarrollo. Nunca expongas el puerto del puente fuera de localhost.

## Arquitectura (3 bloques)

```
Navegador ──clic en elemento──▶ visual-inspector.js (Shadow DOM)
                                        │ POST /save         { filePath, dv?, selector, index, newClasses }
                                         │                     → si el elemento no tiene data-dv (y no está en {{ range }}),
                                         │                       se le fija automáticamente al guardar (assignedDv en la respuesta)
                                        │ POST /assign-id    { filePath, dv?, selector, index } → fija data-dv="N" (endpoint manual; el panel ya no lo usa)
                                        │ POST /insert-html  { filePath, dv?, selector, index, html, position }
                                        │ POST /delete       { filePath, dv?, selector, index }
                                        │ POST /save-markdown { filePath, markdown }   (content/**/*.md)
                                        │ POST /emmet         { abbreviation } → HTML expandido (soporta =variable)
                                         │ POST /structure     { filePath, dv?, selector, index } → emmet de la sección del elemento
                                         │ POST /structure-apply { filePath, dv?, selector, index, rootDv?, abbreviation, contentFile? }
                                         │                   → reemplaza la sección en el layout y crea las variables nuevas en el .md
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

Atajos de teclado: **`Alt+E`** (⌥E en Mac) activa/desactiva el modo inspección · **`Alt+<`** (⌥< en Mac, dos teclas de la mano izquierda) o **`Ctrl+Shift+D`** (⌃⇧D, alias sin Option) **abren/cerran el panel** — si el último elemento seleccionado sigue en la página, el panel reaparece sobre él; si no, entra en modo inspección; **al cerrar el panel con el atajo se entra en modo inspección** (resaltado activo para elegir otro elemento) · **`Esc`** cierra el panel.

> Ojo: mientras la consola de DevTools tenga el foco, los atajos van a la consola y **no llegan a la página** — haz clic en la página antes de pulsarlos. Para depurar qué llega con el teclado real: en consola `window.__viDebug = true` y cada `keydown` se muestra en un overlay arriba a la izquierda, además del log `[visual-inspector] atajo? …`.

## Panel: tres pestañas

- **Estilo** (se abre siempre al seleccionar un elemento): editor de clases (fondo blanco, sin borde, semibold 14px, clases en una línea coloreadas por categoría) + Deshacer/Copiar/**Guardar** (escribe en el `layouts/` correspondiente).
- **Estructura**: mapa Emmet de la sección del elemento seleccionado + editor (ver abajo).
- **✎ Textos**: abre el editor de `content/` con el `.md` de la página actual.

Cabecera fija en las tres pestañas: archivo (`layouts/index.html`), referencia corta del elemento (`section[data-dv=3]`, `h1#hero[data-dv=1]`) y un botón pequeño sin icono: **Copiar ref**, que copia un JSON con `{ url, filePath, dv, selector, index, matchCount, contentFile, outerHTML }` — pégalo en cualquier IA para que localice el elemento sin acceder al puente. Si el camino del elemento cruza archivos (p. ej. `main` en `baseof.html` y el resto en la página), el puente prueba el selector recortando padres por la izquierda.

## Identificación de elementos: `data-dv="N"`

Cada elemento puede llevar `data-dv="N"`: N numérico, **único por archivo** y **monotónico** (el siguiente es `max(marcador, max data-dv + 1)`; el marcador es el comentario Hugo `{{/* openhugo-devtools:dv-next=N */}}` — en plantillas `{{ define }}` va dentro del bloque, justo tras la primera línea; en el resto, al final del archivo —, así que borrar un elemento nunca hace que se reutilice su número). **Nunca** pongas el marcador como comentario HTML `<!-- ... -->`: el texto literal fuera de un `{{ define }}` hace que Hugo ya no envuelva la página con `baseof.html` y queda en blanco. Es la forma principal y estable de referenciar un elemento (a prueba de cambios de clases y de inserciones/borrados por encima).

- Si el payload trae `dv`, el puente localiza **sólo** por `[data-dv="N"]` (en el archivo pedido y luego en todo `layouts/**`) y **nunca** cae al selector posicional: una ref obsoleta devuelve 404 en vez de editar otro elemento por error. Sin `dv`, se usa el selector `tag:nth-child(n)` como fallback.
- **El id se fija solo cuando importa: al guardar.** Al hacer `POST /save` sobre un elemento sin `data-dv` —y fuera de `{{ range }}`—, el puente le asigna el siguiente libre **en la misma escritura** que las clases (splice compuesto `data-dv` + `class` + marcador `dv-next` actualizado) y la respuesta trae `assignedDv`; el panel actualiza la ref al instante. Si el elemento ya tenía `data-dv` (aunque el payload no lo trajera), no se duplica. `POST /assign-id` queda como **endpoint manual** (curl) para fijar un id sin tocar las clases; `POST /insert-html` asigna `data-dv` automático a la raíz del bloque nuevo (`assignedDv` en la respuesta).
- Guardas: `data-dv` duplicado en un archivo → 400 (también al auto-asignar en `/save`). Elemento dentro de `{{ range }}/{{ if }}/{{ with }}` → no lleva `data-dv` estático (se repetiría en el DOM): `/assign-id` devuelve 409, y en `/save` ahí sólo se guardan las clases (`assignedDv: null`, `inRange: true`).
- **Elementos dentro de `{{ range }}` (plantillas compartidas):** el panel consulta `POST /locate` al seleccionar y muestra un aviso ámbar ("dentro de {{ range }}…"), y el JSON de **Copiar ref** incluye `inRange: true` (nunca llevará `data-dv` ahí). Regla de trabajo: los textos/url/clases por instancia viven en el `.md` de `content/` (edítalos con la pestaña ✎ Textos); cambiar la plantilla en el layout afecta a **todos** los elementos del bucle (al guardar clases sobre una plantilla compartida, el toast lo avisa).
- Auditar: `grep -o 'data-dv="[0-9]*"' layouts/**/*.html` y `grep -o 'dv-next=[0-9]*' layouts/**/*.html` (el marcador es comentario Hugo, no se renderiza).

## Estructura (Emmet): mapa y editor de la web por secciones

En el panel, pestaña **Estructura**: al seleccionar un elemento se muestra la **sección** a la que pertenece — el ancestro más cercano `<section>`/`<article>`, o con `data-dv`; si no hay, el propio elemento — expresada como abreviatura Emmet enriquecida. Los `data-dv` **nunca aparecen** en el editor (son identidad interna: el puente los conserva al aplicar haciendo matching estructural entre el HTML viejo y el nuevo).

La vista va **limpia, sin clases**, por defecto (estructura pura: `tag#id` + jerarquía + `=var`); el toggle **clases** de abajo a la derecha las muestra (su tooltip dice cuántas hay). Al aplicar, las clases y los `data-dv` de los nodos que siguen siendo "los mismos" **se re-inyectan solos**; las clases que escribas a mano en el emmet (o las de un snippet como `sec`) se respetan tal cual. Para cambiar estilos de un elemento, usa la pestaña **Estilo** (por su `data-dv`, que se conserva).

1. Edita la abreviatura: quitar/añadir elementos, cambiar clases…
2. `---` en una línea aparte = **sección nueva** (hermano); su raíz recibe `data-dv` nuevo y el marcador avanza.
3. **Previsualizar** reemplaza la sección en vivo en el DOM (se deshace al cerrar el panel o al editar).
4. **Aplicar** (`POST /structure-apply`) reemplaza el rango de la sección en el layout vía splice (el resto del archivo queda byte-idéntico) con las guardas de siempre: plantillas balanceadas, `data-dv` sin duplicar, `rootDv` obsoleto → 404 sin fallback, anti-traversal. Estructura vacía = borra la sección (guarda de bloques balanceados).

### Sintaxis limpia: contenido siempre con `=`, cero llaves

En el emmet de la pestaña Estructura **no hay llaves `{}` ni texto plano**: todo el contenido de un elemento va con `=` pegado al tag:

- `=nombre` (identificador simple) → `{{ .Params.nombre }}` y la clave se crea sola en el frontmatter del `.md` de la página. También vale anidado: `=banda.titulo` → `{{ .Params.banda.titulo }}` y en el .md se crea `banda.titulo = "…"` (en la raíz, antes de las tablas `[params.…]`).
- La vista es **plana, una línea** (sin indentación): `section>(div=hero.etiqueta)+(h1=titulo>(br)+(span=…))+…`
- `=expr` (cualquier otra cosa) → `{{ expr }}` literal, sin tocar el .md. Sirve para las plantillas que ya existen en el layout:
  - `div=hero.etiqueta` → `{{ $hero.etiqueta }}` (el `$` de las variables locales `{{ $hero := … }}` se quita en la vista y se restaura solo al expandir)
  - `div=range hero.botones` … `=end` → `{{ range $hero.botones }}` … `{{ end }}`
  - `a[href=.url]` → `href="{{ .url }}"` · `a[href==url]` → variable del .md en atributo (`href="{{ .Params.url }}"`)
- Alias por defecto: `=title` → `{{ .Title }}`, `=content` → `{{ .Content }}`; más alias en `devtools.config.json` → `emmet.vars`.
- **Texto hardcodeado**: no se admite en la estructura (`{Hola}` → 400). Si el layout ya lo tiene (`<h2>Título</h2>`), se muestra como `h2=titulo` y al aplicar **se migra solo al .md** con el texto original como valor (`titulo = "Título"`) y el layout queda con `{{ .Params.titulo }}`.
- Al aplicar, cada variable nueva se crea en el frontmatter del `.md` (valor inicial = el nombre, o el texto migrado), insertada tras la apertura y antes de tablas `[params.…]`, validada con `smol-toml` y escrita de forma atómica con el layout; si el `.md` no existe se crea con `draft = true`. La respuesta trae `insertedVars` y `unusedVars`.
- Dentro de un `{{ range }}` los `.Params.x`/`.Title` **no** se convierten a `=var` del .md (son del elemento del bucle): quedan como `=expr` literal.

La expansión ocurre en el puente (`POST /emmet`, librería `emmet` en Node), no en el navegador; también soporta `=variable` y devuelve `vars`. Los **snippets propios** siguen siendo abreviaturas Emmet: por defecto solo `sec` → `section.container-max.section-py` (el tag `section` no se sobreescribe), ampliables en `devtools.config.json`:

```json
{ "emmet": { "snippets": { "hero": "section.container-max.section-py>h1=titulo+p=subtitulo" },
             "vars": { "permalink": ".RelPermalink" } } }
```

Si la sección está dentro de un `{{ range }}` (`inRange: true`), el panel avisa ámbar: el cambio afecta a toda la plantilla compartida y no se asignan `data-dv` nuevos. Regla de contenido: el texto hardcodeado (`{Ver}`) se avisa con `hardcodedText` pero no se bloquea; los textos viven en el `.md` de `content/`.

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
