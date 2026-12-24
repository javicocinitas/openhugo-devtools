# openhugo-devtools

Inspector visual quirúrgico para proyectos **Hugo** (pensado para trabajar con agentes de código tipo OpenCode): editas clases Tailwind **en vivo** en el navegador y las guardas directamente en tus archivos `layouts/`, sin romper las plantillas Hugo `{{ ... }}`.

> Solo para desarrollo. Nunca expongas el puerto del puente fuera de localhost.

## Arquitectura (3 bloques)

```
Navegador ──clic en elemento──▶ visual-inspector.js (Shadow DOM)
                                        │ POST /save         { filePath, dv?, selector, index, newClasses }
                                          │   (newClasses admite clases componente `nombre(clases)` → @utility en el CSS)
                                         │                     → si el elemento no tiene data-dv (y no está en {{ range }}),
                                         │                       se le fija automáticamente al guardar (assignedDv en la respuesta)
                                        │ POST /assign-id    { filePath, dv?, selector, index } → fija data-dv="N" (endpoint manual; el panel ya no lo usa)
                                         │ POST /assign-all   { filePath, dryRun? } → etiqueta de golpe TODOS los elementos sin data-dv
                                         │   de la página (layout+partials+baseof) o del archivo, fuera de {{ range }}/{{ if }} y
                                         │   de strings {{ … }} (v0.16.0; botón «Etiquetar página sin data-dv» en el menú ⋯ info)
                                        │ POST /insert-html  { filePath, dv?, selector, index, html, position }
                                        │ POST /delete       { filePath, dv?, selector, index }
                                        │ POST /save-markdown { filePath, markdown }   (content/**/*.md)
                                          │ GET /components      → [{ name, classes, usage }] de los @utility del CSS de
                                          │                       componentes (components.css, default assets/css/main.css)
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

1. **Cliente** (`src/public/visual-inspector.js`): se inyecta solo en dev, encapsulado en Shadow DOM. Botón flotante (círculo 24 px; verde = modo inspección). Panel oscuro de 360×600 con cabecera de acciones (✎ editor .md, ⧉ copiar ref, ⋯ info), editor de clases con resaltado por color y previsualización en vivo.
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

Luego abre `http://localhost:1313`, pulsa el botón flotante (círculo negro, centrado a la derecha) y haz clic en cualquier elemento para abrir el panel. El botón es opcional: con `{"ui":{"floatButton":false}}` en `devtools.config.json` no se crea (el puente lo sirve en `GET /ui-config`) y la inspección se activa sólo con **⌥E / Alt+E** (v0.20.0).

Atajos de teclado: **`Alt+E`** (⌥E en Mac) **activa/desactiva el modo inspección**, igual que el botón flotante · **`Esc`** cierra el panel si está abierto · **con el panel abierto, `↑` sube al elemento padre y `↓` vuelve al hijo** (v0.14.4, hasta `<body>`, que también se puede seleccionar y estilar — cae en `layouts/_default/baseof.html`; v0.14.5: al llegar al elemento clicado, `↓` sigue bajando al primer hijo; dentro de los editores del panel se navega con `⌥+↑`/`⌥+↓`, las flechas solas mueven el caret). Ojo: mientras la consola de DevTools tenga el foco, los atajos van a la consola y no lleguen a la página — haz clic en la página antes de pulsarlos.

## Panel: 360×600 con tema oscuro, dos pestañas y cabecera de acciones

- **Estilo** (se abre siempre al seleccionar un elemento): editor de clases (fondo editor oscuro, semibold 14px, clases en una línea coloreadas por categoría) + Deshacer/Copiar/**Guardar** (escribe en el `layouts/` correspondiente). Las **clases componente** (`nombre(clases)`, ver abajo) se muestran colapsadas como `nombre(…)`: un clic encima las despliega para editarlas.
  - **Autocompletado con `Tab`** (v0.13.0, sin dropdowns): `Tab` completa el token del caret con las clases que ya existen en la web (del CSS compilado de la página), los componentes y las variantes (`sm:`, `hover:`…); `Tab` repetido cicla (`Shift+Tab` vuelve) y el caret queda después de la clase completada, listo para seguir escribiendo. También funciona dentro de `nombre(…)` desplegado. Los handlers del editor van a prueba de errores: un fallo interno nunca rompe la escritura.
  - **Aviso de typos** (v0.13.0): las clases que no generan regla en el build se subrayan en rojo tenue y la pista bajo el editor sugiere la más parecida: `text-sky-5000 no existe — ¿quizás text-sky-500?`. Un token sólo se marca cuando está **terminado** (espacio antes y después, o caret fuera): mientras se escribe no aparece el subrayado.
- **Estructura**: mapa Emmet de la sección del elemento seleccionado + editor (ver abajo).

Cabecera fija: referencia corta del elemento (`section`, `h1#hero` — sin `data-dv`, que es identidad interna: viaja en el payload y en el JSON de Copiar ref pero no en la UI) y tres botones pequeños:

- **✎** — abre el editor de `content/` con el `.md` de la página actual (`http://localhost:3000/content?path=…`).
- **⧉ Copiar ref** — copia un JSON con `{ url, filePath, dv, selector, index, matchCount, contentFile, outerHTML }`; pégalo en cualquier IA para que localice el elemento sin acceder al puente. Si el camino del elemento cruza archivos (p. ej. `main` en `baseof.html` y el resto en la página), el puente prueba el selector recortando padres por la izquierda.
- **⋯ info** — dropdown con el archivo layout destino (`layouts/index.html`) y el `.md` asociado a la página.

## Identificación de elementos: `data-dv="N"`

Cada elemento puede llevar `data-dv="N"`: N numérico, **único por archivo** y **monotónico** (el siguiente es `max(marcador, max data-dv + 1)`; el marcador es el comentario Hugo `{{/* openhugo-devtools:dv-next=N */}}` — en plantillas `{{ define }}` va dentro del bloque, justo tras la primera línea; en el resto, al final del archivo —, así que borrar un elemento nunca hace que se reutilice su número). **Nunca** pongas el marcador como comentario HTML `<!-- ... -->`: el texto literal fuera de un `{{ define }}` hace que Hugo ya no envuelva la página con `baseof.html` y queda en blanco. Es la forma principal y estable de referenciar un elemento (a prueba de cambios de clases y de inserciones/borrados por encima).

- Si el payload trae `dv`, el puente localiza **sólo** por `[data-dv="N"]` (en el archivo pedido y luego en todo `layouts/**`) y **nunca** cae al selector posicional: una ref obsoleta devuelve 404 en vez de editar otro elemento por error. Sin `dv`, se usa el selector `tag:nth-child(n)` como fallback.
- **El id se fija solo cuando importa: al guardar.** Al hacer `POST /save` sobre un elemento sin `data-dv` —y fuera de `{{ range }}`—, el puente le asigna el siguiente libre **en la misma escritura** que las clases (splice compuesto `data-dv` + `class` + marcador `dv-next` actualizado) y la respuesta trae `assignedDv`; el panel actualiza la ref al instante. Si el elemento ya tenía `data-dv` (aunque el payload no lo trajera), no se duplica. `POST /assign-id` queda como **endpoint manual** (curl) para fijar un id sin tocar las clases; `POST /insert-html` asigna `data-dv` automático a la raíz del bloque nuevo (`assignedDv` en la respuesta).
- Guardas: `data-dv` duplicado en un archivo → 400 (también al auto-asignar en `/save`). Elemento dentro de `{{ range }}/{{ if }}/{{ with }}` → no lleva `data-dv` estático (se repetiría en el DOM): `/assign-id` devuelve 409, y en `/save` ahí sólo se guardan las clases (`assignedDv: null`, `inRange: true`).
- **v0.16.0 (estructura fiable):** (a) si el selector trae `[data-dv="N"]` de ancestro, el puente ancla siempre a ese nodo y busca el resto dentro de él — nunca escribe en otro partial por una variante recortada; (b) al aplicar Estructura, los nodos **nuevos** reciben `data-dv` solos (fuera de bloques `{{ … }}` abiertos) y los `data-dv` **pegados** desde fuera se quitan y reasignan (`strippedDvs`/`dvMoves` en la respuesta; el panel también los limpia al pegar); (c) `POST /assign-all` adopta de golpe los nodos puestos a mano en el editor sin etiquetar.
- **Elementos dentro de `{{ range }}` (plantillas compartidas):** el panel consulta `POST /locate` al seleccionar y muestra un aviso ámbar ("dentro de {{ range }}…"), y el JSON de **Copiar ref** incluye `inRange: true` (nunca llevará `data-dv` ahí). Regla de trabajo: los textos/url/clases por instancia viven en el `.md` de `content/` (edítalos con la pestaña ✎ Textos); cambiar la plantilla en el layout afecta a **todos** los elementos del bucle (al guardar clases sobre una plantilla compartida, el toast lo avisa). v0.14.6: si la plantilla tiene varios hermanos con el mismo tag (p. ej. dos `<div>` dentro del `<article>`), el inspector distingue cuál seleccionaste por su posición dentro del item (índice global del DOM repartido en item + posición en la plantilla), así las clases van al hermano correcto. v0.15.0: además, el aviso de bucle muestra un **select con los anchors semánticos** de la plantilla (cada nodo etiquetado con sus `{{ … }}`, p. ej. `div · {{ .bio }}`); elegir uno manda `intraIndex` y prima sobre la posición automática. Regla: dentro de un `{{ range }}`, los cambios de **estructura** (envolver/mover/borrar) se hacen en la pestaña **Estructura** sobre la plantilla; las clases de plantilla se dan clicando el nodo; los datos por instancia van al `.md`.
- Auditar: `grep -o 'data-dv="[0-9]*"' layouts/**/*.html` y `grep -o 'dv-next=[0-9]*' layouts/**/*.html` (el marcador es comentario Hugo, no se renderiza).

## Clases componente: `nombre(clases)`

Además de las clases sueltas de Tailwind, el editor de clases del panel admite **clases componente** con la sintaxis `nombre(clases)`. Al guardar, el puente crea (o actualiza) en el CSS de componentes — por defecto `assets/css/main.css`, configurable con `components.css` en `devtools.config.json` — un `@utility` de Tailwind v4:

```css
@utility boton {
  @apply px-6 py-2 rounded-full bg-brand-600 text-white font-semibold;
}
```

y en el `class` del layout sólo queda `boton`. Al ser un `@utility`, el cambio afecta automáticamente a **todos los elementos** que usan el componente, y en dev se previsualiza al instante (el `main.css` se inyecta en vivo con `tailwind-browser.js`).

| Escribes en el editor de clases | Al guardar pasa… |
|---|---|
| `boton(px-6 py-2 rounded-full)` en un elemento | crea `@utility boton` en el CSS + el `class` queda `boton` |
| clic en `boton(…)` (colapsado) | se despliega a `boton(px-6 py-2 …)` en el mismo editor, con el caret dentro |
| editas dentro del paréntesis + Guardar | actualiza el `@apply` del `@utility` → cambian todos los elementos con `boton` |
| `boton(…)` / `boton()` sin tocar | sólo colapsa a `boton`; el CSS no se modifica |
| `boton(eliminar)` (también `borrar`/`delete`) | borra el `@utility` del CSS y quita la clase del elemento; el toast avisa si otros elementos siguen llevando la clase (`usage`) |

- En el panel, los componentes conocidos (vía `GET /components`) se pintan colapsados como `nombre(…)` en naranja; un clic encima (o las flechas sobre él) los despliega. La preview en vivo sustituye `nombre(…)` → `nombre` y `nombre(clases)` → las clases sueltas.
- `POST /save` responde con `savedClasses` (lo escrito en el `class`), `components: [{ name, action: created|updated|deleted|collapsed, classes?, usage }]` y `cssFile`. Si falla la operación sobre el CSS, no se escribe el layout (y viceversa).
- Guardas: el nombre es `[A-Za-z][A-Za-z0-9_-]{0,63}` sin dos puntos (las variantes van fuera: `hover:boton` funciona como clase aparte, pero `hover:boton(...)` se rechaza), sin paréntesis anidados ni sueltos, sin `" ' < > & { } ; \` dentro del paréntesis, y un mismo nombre no puede aparecer dos veces en la misma lista (400). El CSS resultante se valida con llaves balanceadas.
- Los componentes viven en el CSS, no en los layouts: quitar `boton` de un elemento no borra el `@utility` (usa `boton(eliminar)` para eso).

## Estructura (Emmet): mapa y editor de la web por secciones

En el panel, pestaña **Estructura**: al seleccionar un elemento se muestra la **sección** a la que pertenece — el ancestro más cercano `<section>`/`<article>`, o con `data-dv`; si no hay, el propio elemento — como **HTML plano con la indentación original del archivo** (v0.17.0: antes re-indentaba a 2 espacios y el diff salía todo en rojo; ahora sólo se muestran en el diff las líneas realmente editadas y el resto queda byte-idéntico). El editor lleva **resaltado de sintaxis** (v0.19.0): tags HTML en azul, atributos sky, valores verde, `{{ … }}` ámbar, `{{ range }}/{{ end }}…` violeta, comentarios gris; las cajas de código (editor, preview y diff) son de fondo sólido. Los `data-dv` **nunca aparecen** en el editor (son identidad interna: el puente los conserva al aplicar haciendo matching estructural entre el HTML viejo y el nuevo).

La vista va **limpia, sin clases**, por defecto (estructura pura: `tag#id` + jerarquía + `=var`); el toggle **clases** de abajo a la derecha las muestra (su tooltip dice cuántas hay). Al aplicar, las clases y los `data-dv` de los nodos que siguen siendo "los mismos" **se re-inyectan solos**; las clases que escribas a mano en el emmet (o las de un snippet como `sec`) se respetan tal cual. Para cambiar estilos de un elemento, usa la pestaña **Estilo** (por su `data-dv`, que se conserva).

1. Edita la abreviatura: quitar/añadir elementos, cambiar clases…
2. `---` en una línea aparte = **sección nueva** (hermano); su raíz recibe `data-dv` nuevo y el marcador avanza.
3. **Previsualizar** reemplaza la sección en vivo en el DOM (se deshace al cerrar el panel o al editar).
4. **Aplicar** (v0.15.0, con diff antes de escribir): primero se envía `POST /structure-apply` con `dryRun: true` — el puente calcula el resultado con todas las guardas pero **no escribe** y devuelve `diff`/`mdDiff` (líneas `-`/`+`) — y el panel muestra el diff coloreado con botones **Aplicar de verdad / Descartar**. Sólo al confirmar se reenvía sin `dryRun` y se escribe: splice del rango de la sección (el resto del archivo queda byte-idéntico), plantillas balanceadas, `data-dv` sin duplicar, `rootDv` obsoleto → 404 sin fallback, anti-traversal, render check con revert (v0.13.14). Estructura vacía = borra la sección (guarda de bloques balanceados). **v0.16.0:** al aplicar, los nodos nuevos reciben `data-dv` automático (fuera de `{{ range }}/{{ if }}`), los `data-dv` pegados desde otro sitio se reasignan solos, y reordenar/mover nodos conserva los ids por matching de contenido (la respuesta trae `assignedDvs`, `strippedDvs` y `dvMoves` para verlo en el diff).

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
