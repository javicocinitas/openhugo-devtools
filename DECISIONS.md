# DECISIONS — registro de decisiones técnicas (ADR ligero)

## 2026-12-15 — Vista emmet sin paréntesis redundantes: sólo en el hermano con hijos que no es el último (v0.11.1)
- **Decisión:** `serializeSequence` (src/structure.js) envuelve un hermano en `(...)` únicamente cuando su serialización contiene `>` (tiene descendencia) **y** no es el último del grupo (o se colapsa con `*N`). Todo lo demás va suelto.
- **Motivo:** en Emmet el `+` se engancha al último tag creado, no al nivel del grupo: `div>h2+p` ya es "h2 y p dentro del div", así que ahí los paréntesis sobraban. El único caso en que el `+` se cuela dentro es tras un hermano con hijos que no es el último: `section>div>c+p` mete el `p` dentro del `div`, ahí sí hacen falta (`section>(div>c)+p`). Verificado con el expansor real caso a caso (A–H): las formas sin paréntesis expanden al mismo HTML que las equivalentes con paréntesis. Round-trip: `section>div>h2=tit_porque+p=eligelo` escrito a mano se vuelve a leer exactamente igual al seleccionar.
- **Consecuencia:** v0.11.1. Tests: 72 (round-trip con/sin paréntesis en los dos casos: hermano con y sin descendencia). La entrada del usuario se acepta igual con o sin paréntesis: sólo cambia la serialización de salida, nunca el parseo de entrada.

## 2026-12-15 — Panel v0.11.0: 360×600 oscuro, cabecera con acciones directas + dropdown "⋯ info", fuera la pestaña Textos y el data-dv visible
- **Decisión:** el panel pasa a 360px de ancho × 600px de alto (`max-height: calc(100vh - 32px)`) con paleta oscura integral (`color-scheme: dark`). La cabecera muestra solo la ref del elemento como `tag#id` — el `data-dv` deja de mostrarse en la UI (y en el tooltip de hover) y pasa a ser purely interno: viaja en el payload al puente y en el JSON de Copiar ref — y tres botones pequeños: **✎** (abre `/content?path=…` con el `.md` de la página), **⧉** (Copiar ref) y **⋯** (dropdown "info" con el layout destino y el `.md` asociado). Se elimina la pestaña Textos: quedan Estilo y Estructura. Las cajas de edición crecen con el alto del panel.
- **Motivo:** el usuario usa el panel a menudo; la cabecera con layout + ref larga ocupaba ancho sin aportar en cada glance. Las acciones frecuentes (editar el .md, copiar la ref para pegar en la IA) deben estar a un clic; la información contextual (¿en qué layout cae esta edición? ¿qué .md corresponde?) basta con un clic en ⋯. El `data-dv` es identidad para el puente, no información de UI. El tema claro resultaba ilegible sobre páginas claras en sesiones largas; el oscuro es consistente y descansa la vista.
- **Consecuencia:** v0.11.0. Tests: 71. El botón flotante (círculo 24px) y el overlay de inspección no cambian. `GET /visual-inspector.js` sigue con `no-store`, así que basta recargar la página (⇧⌘R si el navegador insiste).
- **Matiz (mismo día, afinado con el usuario):** las cajas de código (clases y emmet) pasan a transparentes — mismo fondo que el panel, sin borde; sin caja no tiene sentido el anillo de foco, así que el `:focus` del emmet pierde el box-shadow y el foco se marca solo con el caret. Conservan solo un padding-top de 8px para despegarse del selector. El padding horizontal del panel se multiplica ×1.5 (16 → 24px) para compensar. Alto del panel: 600 → 500px. Botones de cabecera con texto en vez de iconos, en el orden **Ref, MD, ...**, a continuación de la ref y con `padding-right` en la fila para que no choquen con la × de cerrar.

## 2026-12-15 — Fuera el atajo de abrir/cerrar panel (⌥</⌃⇧D); queda ⌥E/botón para el modo inspección (v0.10.6)
- **Decisión:** se elimina el atajo de abrir/cerrar el panel (⌥<, su alias ⌃⇧D, `togglePanel`, `lastTarget` y el overlay `__viDebug`). El flujo definitivo es: **⌥E (Alt+E, detectado por `e.code === 'KeyE'` porque en Mac con ⌥ `e.key` llega como ´) o el botón flotante alternan el modo inspección; Esc cierra el panel** (y reanuda la inspección si estaba activa). El panel se abre solo al clicar un elemento con la inspección activa.
- **Motivo:** tras depurar en el Chrome real del usuario (iMac), ⌥E le funciona bien para entrar/salir de la inspección; el atajo de panel le resultó confuso ("no sé en qué contexto me sirve"). Menos atajos = menos confusión. La lección de depuración quedó anotada: con la consola de DevTools enfocada los atajos no llegan a la página (hay que clicar la página), y con Option pulsado `e.key` es un carácter compuesto según el layout → siempre `e.code`.
- **Consecuencia:** v0.10.6. Tests: 71.

## 2026-12-15 — Al cerrar el panel con el atajo se entra en modo inspección (v0.10.5)
- **Decisión:** `togglePanel()`, al cerrar el panel, llama a `enableInspector()` si la inspección no estaba activa. Así el flujo con el atajo es: ⌥</⌃⇧D abre el panel (sobre el último elemento si existe) → ⌥</⌃⇧D lo cierra **y deja el modo inspección ON** (cursor cruz + resaltado hover) para clicar directamente otro elemento → ⌥</⌃⇧D vuelve a abrir el panel sobre él.
- **Motivo:** el usuario, tras abrir el panel con ⌃⇧D, no veía el resaltado (la inspección quedaba pausada con el panel abierto y no se reanudaba al cerrar si nunca se había activado). Verificado en navegador real: hover resalta (overlay 937px) antes y después de cerrar el panel con el atajo.
- **Consecuencia:** v0.10.5. Tests: 71.

## 2026-12-15 — Alias ⌃⇧D (Ctrl+Shift+D) para el panel, sin Option (v0.10.4)
- **Decisión:** además de ⌥<, el panel también responde a **Ctrl+Shift+D** (`code 'KeyD'`, ctrl+shift, sin alt/meta). En Chrome de macOS ⌃⇧D no está asignado y no depende de Option (cuyos caracteres compuestos varían por layout y pueden no llegar como se espera).
- **Motivo:** el usuario (Chrome en iMac) seguía sin ver el atajo; la causa principal resultó ser el **foco en la consola de DevTools** (las teclas se escribían ahí — se veía el carácter en la consola — y no llegaban a la página). El alias sin Option cubre además el caso de que ⌥< no llegue en su configuración. Regla para el usuario: clic en la página antes de pulsar; `window.__viDebug = true` para ver cada tecla en pantalla.
- **Consecuencia:** v0.10.4. Tests: 71.

## 2026-12-15 — Atajos sólo por e.code físico + overlay de depuración __viDebug (v0.10.3)
- **Decisión:** los atajos (⌥E, ⌥<) se detectan **únicamente por `e.code` + modificadores**, nunca por `e.key` cuando Option está pulsado: en macOS `e.key` con ⌥ es un carácter compuesto que depende del layout (ISO ⌥< → «; ANSI ⌥⇧, → ≤; ⌥E → ´ dead key), así que comparar `e.key === '<'` fallaba según teclado. Ahora: ⌥E = `altKey && code==='KeyE'`; ⌥< = `altKey && (code==='IntlBackslash' && !shiftKey)` (ISO) o `(code==='Comma' && shiftKey)` (ANSI, < = ⇧,). Además `window.__viDebug = true` en consola muestra cada keydown en un overlay para diagnosticar con teclado físico real.
- **Motivo:** el usuario (Chrome en iMac) reportaba que el botón funcionaba pero los atajos no; con el botón no hay teclado de por medio. La causa probable: e.key compuesto + posible JS cacheado + foco en DevTools.
- **Consecuencia:** v0.10.3. Tests: 71.

## 2026-12-15 — Listener de atajos en window+capture; verificado en navegador real (v0.10.2)
- **Decisión:** el `keydown` de los atajos (⌥E, ⌥<, Esc) pasa de `document` a **`window` con `capture: true`**, para que llegue aunque otro script de la página haga `stopPropagation` en un nodo intermedio.
- **Motivo:** al depurar "el atajo no funciona" en el Mac del usuario, las causas reales fueron otras (paquete no instalado en el proyecto → `devtools: command not found`; faltaba la inyección en `baseof.html`; posible caché del JS servido), pero el listener en window+capture es estrictamente más robusto y se verificado en Chromium real: ⌥< togglea inspección/panel y reabre el panel sobre el último elemento (`lastTarget` + `isConnected`).
- **Consecuencia:** v0.10.2. Tests: 71.

## 2026-12-15 — Fix del atajo ⌥< en Mac: detección por e.code y no-store en el JS servido (v0.10.1)
- **Decisión:** el atajo ⌥< se detecta por **`e.code` físico** (`IntlBackslash` en teclado ISO; en ANSI `<` es ⇧, y llega como `e.key === '<'` con `shiftKey`, así que ya no se exige `!shiftKey`, sólo se excluye `e.key === '>'`) y por `e.key` (`'<'` o el compuesto `'«'`). ⌥E pasa a detectarse también por `e.code === 'KeyE'`, porque en Mac con Option `e.key` llega como carácter compuesto (´, «…) y el check antiguo por `e.key === 'e'` podía no disparar. Además `GET /visual-inspector.js` manda **`Cache-Control: no-store`** (antes no: el navegador podía cachear el JS viejo y el atajo nuevo nunca llegaba; tras actualizar hay que hacer un hard reload ⇧⌘R una vez). Al pulsar ⌥E/⌥< se loguea el evento en consola (`[visual-inspector] atajo?`) para depurar.
- **Motivo:** el usuario reportó que ⌥< no funcionaba en su Mac; las dos causas (key compuesto con Option + caché del script servido) son casos reales en macOS.
- **Consecuencia:** v0.10.1. Tests: 71.

## 2026-12-15 — El data-dv se fija solo al guardar (POST /save auto-asigna); fuera el botón "Fijar id" (v0.10.0)
- **Decisión:** el botón **Fijar id** desaparece del panel. El `data-dv` sólo importa cuando hay un cambio que guardar (una ref estable para la IA y para ediciones posteriores por dv), así que `POST /save`, al localizar un elemento sin `data-dv` y fuera de `{{ range }}/{{ if }}/{{ with }}`, le asigna el siguiente libre **en la misma escritura** que las clases: splice compuesto (`spliceDvAndClassAttr`, de derecha a izquierda sobre el texto original para no invalidar los offsets de parse5; `spliceDvAttrRoot` + `spliceRootTag` para `body`/`html`) + marcador `dv-next` actualizado con `withDvNextMarker`. La respuesta trae `assignedDv` y `dv`; el panel actualiza `currentDv`, el atributo del DOM y la etiqueta. Si el elemento ya tenía `data-dv` (payload sin dv), no se duplica. En plantillas compartidas (`inRange`) nunca se asigna: sólo se guardan las clases. `POST /assign-id` se conserva como endpoint manual (curl, tests) — ya no hay botón que lo llame.
- **Motivo:** el botón manual era un paso extra que sólo tenía sentido en el momento de guardar; si no guardas nada, el elemento sin etiquetar no perjudica (el selector posicional sigue funcionando como fallback). Automatizarlo en el save elimina el paso y garantiza que todo elemento editado quede con ref estable.
- **Consecuencia:** v0.10.0. Guardas: duplicado en el archivo → 400 con archivo intacto (auditoría antes de asignar); la guarda de plantillas ignora el marcador porque es comentario Hugo (`stripHugoComments`). Tests: 70.

## 2026-12-15 — Atajo ⌥< (Alt+<) abre/cierra el panel; se reabre sobre el último elemento (v0.10.0)
- **Decisión:** nuevo atajo **Alt+<** (en Mac ⌥<, dos teclas de la mano izquierda en teclado ISO). Al pulsarlo con el panel abierto → se cierra (avisa si había edición pendiente en Estructura); cerrado → si el último elemento seleccionado (`lastTarget`) sigue en el DOM (`isConnected`), el panel reaparece sobre él vía `openInspector(lastTarget)`; si no, entra en modo inspección. `Alt+E` (modo inspección) y `Esc` (cerrar) sin cambios. Detalle técnico: en Mac con Option pulsado `e.key` de la tecla `<` llega como «, así que se detecta por `e.code === 'IntlBackslash'` (tecla física del ISO) además de `e.key === '<'`.
- **Motivo:** el usuario trabaja en Mac y quiere abrir/cerrar el panel con una mano, sin mirar. ⌘+letra izquierda está todo ocupado (Z/X/C/V/A/S…), ⌃+letra choca con los bindings emacs en campos de texto, y ⌥E ya es el atajo de inspección existente (en Mac Alt = Option). ⌥< está libre en Chrome/Safari/Firefox de macOS; el único coste es que en campos de texto no se escribe el carácter « con ⌥< (se intercepta con preventDefault; irrelevante en dev).
- **Consecuencia:** v0.10.0. `lastTarget` no se limpia al cerrar el panel (sólo se comprueba `isConnected` al reabrir, por si Hugo reconstruyó el DOM).

## 2026-12-14 — Estructura Emmet en vista limpia (sin clases): el apply re-inyecta class y data-dv por matching (v0.9.0)
- **Decisión:** la pestaña Estructura muestra el emmet **sin `.clases`** por defecto (toggle "clases" para verlas, con el conteo en el tooltip). Al aplicar, los nodos que machean con el original — raíz por `rootDv`, hijos por tag + id + contenido + posición — heredan `data-dv` y `class` (la class solo si el nodo nuevo no trae la suya); las clases escritas a mano o de snippets (`sec`) se respetan. `#id` sí se muestra (semántica, no estilo) y también `class="{{ .clase }}"` (contenido dinámico).
- **Motivo:** separar edición de estructura (qué elementos, orden, anidado, `=variables`) de edición de estilos (pestaña Estilo, por `data-dv`). Con clases Tailwind la estructura era ilegible. El apply no depende de las clases: el matching puntúa por id y contenido, no por class.
- **Decisión (mismo día, afinado con el usuario):** la vista es **limpia de verdad: cero llaves `{}`**. Todo el contenido va con `=` pegado al tag: `=nombre` (ident simple no keyword) → `{{ .Params.nombre }}` + clave en el .md; `=expr` → `{{ expr }}` literal. El `$` de las variables locales (`{{ $hero := … }}`, detectadas en el layout) se quita en la vista (`=hero.etiqueta`) y se restaura al expandir. El texto hardcodeado del layout no se muestra: se convierte en `=slug` y al aplicar migra al .md con el texto como valor inicial (`literalVars`); meter `{texto}` a mano → 400. Las llaves en la entrada → 400 siempre. La estructura se sirve **plana, una línea** (el usuario prefiere sin indent; el pre-procesador aplasta igualmente los saltos que se peguen, porque emmet no los admite). `=banda.titulo` (raíz no local) es variable anidada del .md: `{{ .Params.banda.titulo }}` + `banda.titulo = "…"` en el frontmatter. Dentro de `{{ range }}` los `.Params.x`/`.Title` no pasan a `=var` del .md (`rangeCheck` por offset). El textarea pasa a peso normal (sin semibold).
- **Consecuencia:** v0.9.0. Riesgo aceptado: reordenar hermanos idénticos sin id puede reasignarles dv/class entre ellos (invisible en la web; solo afecta a refs copiadas antiguas). La pestaña queda minimal (sin leyendas ni ayudas) y el textarea adopta el estilo de la caja de Estilo. Tests: 61.

## 2026-12-14 — La pestaña ＋ Bloque se reconvierte en "Estructura (Emmet)": mapa + editor de la sección (v0.8.0)
- **Decisión:** en vez de "insertar bloque nuevo", la pestaña lee la sección del elemento seleccionado (ancestro `<section>`/`<article>` o con `data-dv`; si no, el propio elemento) como abreviatura Emmet enriquecida (`POST /structure`) y la reescribe al editarla (`POST /structure-apply`: splice del rango del nodo raíz, el resto del archivo byte-idéntico). `---` en línea aparte separa secciones nuevas (raíces con `data-dv` nuevo + marcador). Variables con sintaxis natural: `=nombre` → `{{ .Params.nombre }}` (contenido, atributo `a[href==url]` o texto mixto `p{Hola =nombre}`); alias por defecto `title`→`.Title`, `content`→`.Content`, ampliables vía `emmet.vars`. Las variables nuevas se autoinsertan en el frontmatter del `.md` (`nombre = 'nombre'`, tras la apertura y antes de tablas `[params.…]`, validación smol-toml, atómico con el layout; .md nuevo → `draft = true`). El `data-dv` nunca se muestra: se conserva por matching estructural (tag+id+clases+posición). El resto de `{{ }}` se muestra literal y se preserva byte-idéntico.
- **Motivo:** el valor está en editar la estructura real de la web con la misma herramienta determinista (tú escribes emmet, el puente traduce y aplica con guardas), y en atar html ↔ .md: `=variable` define a la vez la plantilla del layout y la clave del frontmatter, con valor inicial para renderizar ya. Emmet no convierte HTML→abreviatura, así que hay serializador propio con los escapes necesarios (probados con Hugo real): `\:` en clases Tailwind, `\{ \} \$` en texto (`$` es numeración en emmet), hermanos entre paréntesis para no desordenar el anidado, y textos intercalados con hijos (`{{ range }}<a>{{ end }}` se serializa como `div{...range...}>(a{...}){...end...}`).
- **Consecuencia:** v0.8.0. `POST /insert-html` se conserva expuesto (base determinista), aunque la UI ya no lo usa. Verificado con `hugo build` real sobre el proyecto: el layout resultante compila y la sección nueva renderiza con la variable creada en el .md. Texto hardcodeado (`{Ver}`) → aviso (`hardcodedText`), no bloqueo. Tests: 57 en total.

## 2026-12-14 — Identificación estable por `data-dv="N"` (numérico por archivo, nunca reutilizado)
- **Decisión:** los elementos se identifican por el atributo `data-dv="N"` (N numérico, único por archivo, monotónico). La etiqueta del panel deja de usar la primera clase (`tag#id.primeraClase` → `tag#id[data-dv=N]`) y el payload de Copiar ref pasa a `{ url, filePath, dv, selector, index, matchCount, … }` con `dv` como identidad principal y el selector posicional como fallback sólo para elementos sin etiquetar.
- **Motivo:** la primera clase rompe al cambiar la maquetación (quitar `py-16` dejaba la ref inservible) y el selector `tag:nth-child(n)` rompe al insertar/borrar elementos por encima. Un id explícito sobrevive a ambos; al ser monotónico y no reutilizado, una ref a un elemento borrado da 404 en vez de reengancharse a otro.
- **Contador persistente:** el siguiente id es `max(marcador, max data-dv + 1)`, donde el marcador es un **comentario Hugo** `{{/* openhugo-devtools:dv-next=N */}}` (nunca se renderiza). Así borrar el elemento con el id más alto no provoca reutilización (el marcador sobrevive) y es auditable con grep. Sin marcador (archivo nuevo), se deriva de los `data-dv` existentes.
- **Colocación del marcador (bug cazado en pruebas con Hugo real):** en plantillas `{{ define "main" }}…{{ end }}` el marcador va **dentro** del bloque, justo tras la primera línea; en el resto (baseof, partials), al final del archivo. La primera versión lo escribía como comentario HTML `<!-- ... -->` al final: el texto literal fuera del `{{ define }}` hace que Hugo ya no envuelva la página con `baseof.html` y la home renderizaba vacía (2 bytes). Verificado con `hugo build` real: con comentario HTML → página en blanco; con comentario Hugo dentro del define → renderiza bien. La guarda de plantillas ahora cuenta `{{` ignorando los comentarios Hugo (`stripHugoComments`), así que el marcador no la dispara.
- **Por qué `data-dv` y no el `id` HTML:** el `id` real puede chocar con anchors (`#hero`) y con JS/CSS que lo usan; `data-dv` no colisiona nunca.
- **Resolución:** si el payload trae `dv`, el puente localiza **sólo** por `[data-dv="N"]` (archivo pedido, luego todo `layouts/**`; `body`/`html` por regex) y **nunca** cae al selector: ref obsoleta = 404. Sin `dv`, selector posicional como hasta ahora. `POST /assign-id` fija el id (botón "Fijar id" en el panel); `/insert-html` asigna id automático a la raíz del bloque nuevo.
- **Guardas:** `data-dv` duplicado en un archivo → 400 (auditoría, también en `/save` e `/insert-html`). Elemento dentro de `{{ range }}/{{ if }}/{{ with }}` sin cerrar (detectado con `isInRange` sobre el texto previo al `startOffset`) → no se le asigna id estático (se repetiría en el DOM al renderizar); `/assign-id` devuelve 409 y las respuestas llevan `inRange: true`. **Esto resuelve el pendiente de 2026-12-13** (detección real del bucle desde el puente).
- **Consecuencia:** v0.7.0. En producción quedan los atributos `data-dv` y el comentario marcador (inofensivos); si molestan, se pueden strippear con un pipeline de Hugo, pero no merece la pena. La convención para agentes (todo elemento nuevo en `layouts/` lleva el siguiente `data-dv` libre y se actualiza el marcador; nada de `data-dv` dentro de `{{ range }}`) queda escrita en el `AGENTS.md` del proyecto.

## 2026-12-14 — Los elementos dentro de {{ range }} se dejan SIN data-dv (diseño), pero el flujo lo avisa: /locate + inRange en panel y ref
- **Decisión:** se mantiene la regla de que ningún elemento dentro de `{{ range }}/{{ if }}/{{ with }}` lleve `data-dv` estático (se repetiría en el DOM al renderizar; HTML inválido y selectores ambiguos). La "solución" no es forzar ids en el bucle, sino explicitar el flujo: los datos por instancia (texto, url, clase de un botón como `a.btn` 'Ver proyectos' del hero) viven en el frontmatter del `.md` de `content/` y se editan con el editor de content (pestaña ✎ Textos); la plantilla del bucle es compartida y un cambio en ella afecta a los N elementos renderizados.
- **Motivo:** con un id estático duplicado, `getElementById`/`[data-dv]` devolverían el primero siempre y una ref no podría distinguir instancias. Con selector posicional + `inRange` el aviso es honesto.
- **Consecuencia (v0.7.0):** nuevo endpoint de sólo lectura `POST /locate { filePath, selector, index, dv? }` → `{ file, inRange, dv, selector }`. El panel lo consulta al seleccionar: si `inRange`, muestra aviso ámbar en la cabecera, oculta el botón **Fijar id** (siempre devolvería 409 ahí) y el toast de Guardar avisa de que afecta a todo el bucle. El JSON de **Copiar ref** incluye ahora `inRange: true/false` para que una IA externa sepa que ese elemento es plantilla compartida y no intente asignarle `data-dv`. Tests 39 en total.

## 2026-12-13 — Aviso de "cambio múltiple" eliminado por falsos positivos; detección real de bucle, pendiente
- **Decisión:** se quita el aviso "Cambio múltiple (N elementos)" (v0.6.4). Contaba `document.querySelectorAll(selector).length` en el DOM, que no distingue un `{{ range }}` de una mera repetición estructural del mismo camino de selectores → avisaba en elementos sueltos.
- **Pendiente (para más adelante) — RESUELTO en v0.7.0:** la detección correcta vive en el PUENTE, que tiene el código: al localizar el nodo, recorrer el texto desde el inicio del archivo hasta `startOffset` y comprobar si hay aperturas de bloque `{{ range }}`/`{{ if }}`/`{{ with }}` sin su `{{ end }}` correspondiente → entonces el elemento está en una plantilla compartida y el aviso tiene sentido. Implementado como `isInRange()` en `bridge.js`; el flag `inRange: true` viaja en las respuestas de `/save`, `/insert-html`, `/delete` y `/assign-id` (ver entrada 2026-12-14).
- **Consecuencia:** por ahora el panel no avisa de plantillas compartidas; el usuario ve el efecto al guardar (Hugo recarga y se aplican los cambios a todos los elementos del bucle). v0.6.4.

## 2026-12-13 — El selector puede cruzar archivos (baseof ↔ página): se prueban variantes recortando padres por la izquierda
- **Decisión:** `selectorVariants` añade, tras las variantes `:nth-child`, recortes del selector por la izquierda (`div > section > div` → `section > div` → `div`), de más a menos específico, para localizar elementos cuyo camino cruza `baseof.html`/partials y la página.
- **Motivo:** con el envoltorio `main > div` en `baseof.html`, seleccionar un `div` dentro de una `section` daba 404 "no se encontró el elemento en ningún layout" porque ningún archivo contiene el selector completo.
- **Consecuencia:** el archivo destino se sigue eligiendo probando primero el archivo pedido y luego todo `layouts/**`; el recorte sólo se usa si el selector completo no aparece en ninguno. v0.6.2 (junto a los retoques del panel: sin jerarquía en la pestaña, textarea sin borde y de una línea, como estaba antes).

## 2026-12-13 — Panel: sin duplicaciones ni iconos; editor de clases con una clase por línea (REVERTIDO en 0.6.2: el usuario prefiere el editor de una línea como antes)
- **Decisión:** la cabecera muestra sólo el elemento corto y la pestaña Estilo sólo sus padres (sin repetir el elemento); el botón "Copiar ref" es pequeño y sin icono; el aviso de plantilla compartida es texto regular "Cambio múltiple (N elementos)"; sin emojis en toasts. El editor de clases usa fondo blanco, sin padding, semibold 14px y **una clase por línea** (el textarea trabaja con `\n` entre clases; `linesToClasses()` las une con espacios al aplicar/guardar, así el resaltado y el textarea siempre cuadran línea a línea).
- **Motivo:** el panel es herramienta personal de trabajo: menos ruido visual, más densidad de información legible; la jerarquía duplicada no aportaba nada.
- **Consecuencia:** v0.6.1. El valor guardado en disco sigue siendo clases separadas por espacios (formato Tailwind estándar).

## 2026-12-13 — Tres pestañas en el panel (foco por tarea) y referencia copiable como JSON para IA externa, sin exponer el puente
- **Decisión:** el panel se divide en tres pestañas (Estilo / ＋ Bloque / ✎ Textos); al seleccionar un elemento nuevo se abre siempre en Estilo. La cabecera fija muestra archivo + referencia corta del elemento (`tag#id.primeraClase`) y el botón ⧉ Copiar ref copia `{ url, filePath, selector, index, matchCount, contentFile, outerHTML (truncado a 1500 chars) }` vía `navigator.clipboard`. La jerarquía completa pasa a la pestaña Estilo.
- **Motivo:** una sola tarea visible a la vez reduce errores; y la referencia copiable permite usar una IA externa como asistente de localización (le pasas el JSON) **sin darle acceso al puente** (puerto 3000 con endpoints de escritura).
- **Consecuencia:** puente sin cambios; sólo `visual-inspector.js`. v0.6.0.

## 2026-12-13 — Cierre del experimento: no habrá generación automática (IA) en el flujo de edición; el valor está en las herramientas deterministas
- **Decisión:** tras probar el asistente IA del panel (v0.2.0) y retirarlo (v0.3.0), el flujo definitivo es 100% determinista: inspector de clases con splice quirúrgico, Emmet para bloques nuevos (v0.4.0) y editor de `content/` (v0.5.0). No volverá a entrar un LLM como capa que propone/escribe estructura o HTML en los layouts.
- **Motivo:** un LLM proponiendo cambios estructurales comete errores de anidado/plantillas que no son asumibles en webs profesionales, y cada propuesta hay que auditarla a mano; las herramientas deterministas ejecutan exactamente lo que el usuario escribe, con guardas (anti-traversal, `{{ }}` intactos, validación de frontmatter), y son auditables.
- **Consecuencia:** si en el futuro se quiere IA en este flujo, que sea sólo como chat aparte (responder, no escribir archivos), nunca como escritor. Tags: v0.3.0 / v0.4.0 / v0.5.0.

## 2026-12-13 — Editor de content servido por el puente; frontmatter TOML validado antes de escribir; undo en memoria de un paso
- **Decisión:** el editor de `.md` vive en `GET /content` servido por el puente (fuera del panel de 340px, para escribir con espacio); también se abre desde el panel con el `.md` de la página actual (`?path=…`). Antes de escribir, `POST /save-markdown` valida el frontmatter TOML (`+++`) con `smol-toml`: si está roto, 400 y el archivo intacto. El YAML (`---`) no se valida en el puente. `POST /undo-markdown` restaura sólo la última versión previa (en memoria; archivo nuevo → se borra).
- **Motivo:** un frontmatter roto rompe el build de Hugo y es difícil de rastrear desde la UI; validar antes de escribir muestra el error exacto en el editor. El undo en memoria evita llenar `content/` de `.bak` (el proyecto ya tiene git para historia larga).
- **Consecuencia:** todas las rutas de content pasan por `resolveContentFile` (sólo `.md` dentro de `content/`, sin traversal). La vista previa usa marked+DOMPurify servidos en `/vendor/` con rutas fijas (sin path configurable). v0.5.0.

## 2026-12-13 — Emmet expande en el puente, no en el navegador; anclaje = elemento seleccionado, posición por defecto "after"
- **Decisión:** `POST /emmet` ejecuta la librería `emmet` en Node dentro del puente; el cliente solo previsualiza en vivo e inserta vía `/insert-html`. El punto de anclaje es el elemento seleccionado con el inspector (mismo filePath+selector+index que para editar clases) y la posición por defecto es `after` ("a continuación de este bloque"), con before/append/prepend como opciones. Los snippets propios son abreviaturas Emmet (no HTML): por defecto solo `sec` → `section.container-max.section-py` — no se sobreescribe el tag `section` porque emmet compone snippets en cadena y los snippets del proyecto podrían heredar clases sin querer —; ampliables vía `devtools.config.json` (`emmet.snippets`).
- **Motivo:** una sola copia de la dependencia (testeable con node:test), snippets del proyecto junto a la config, cero cambios en `baseof.html`, y expansión 100% determinista: el usuario escribe la estructura, la herramienta solo la traduce a HTML (sin generación automática que pueda romper la estructura, como pasaba con la IA).
- **Consecuencia:** el HTML expandido pasa por las mismas guardas que cualquier `/insert-html` (rechaza `{{ }}`, `count({{)` intacto, anti-traversal). v0.4.0.

## 2026-12-13 — Se retira el asistente IA del panel (revoca las 3 decisiones de IA de 2026-12-12)
- **Decisión:** desaparece `POST /ai`, la sección "✨ IA" del inspector y la config `ai.*` (v0.3.0). Los endpoints quirúrgicos que usaba — `/save`, `/delete`, `/insert-html`, `/save-markdown` — **se conservan** como base de herramientas deterministas: Emmet para construir bloques nuevos y un editor de `content/*.md` para los textos.
- **Motivo:** un LLM generando HTML estructural y aplicándolo por splice comete errores de anidado/plantillas que no son asumibles en webs profesionales; además exponía un proxy con API key en localhost. Lo determinista (tú escribes la abreviatura o el texto, la herramienta ejecuta con las guardas de siempre) sustituye a la generación automática.
- **Consecuencia:** las entradas de IA de 2026-12-12 quedan revocadas (marcadas abajo). La regla de contenido (textos en `content/`, layouts sin texto hardcodeado) se mantiene y pasa a cumplirse con el editor de content, no con la IA.

## 2026-12-12 — /delete usa guarda de "plantillas balanceadas", no de "count({{) igual"
- **Decisión:** al borrar un nodo se permite eliminar `{{ ... }}` que contenga (p. ej. `{{ .Content }}`); solo se bloquea si dentro del nodo hay aperturas de bloque (`{{ if }}`/`{{ range }}`/`{{ with }}`…) sin su `{{ end }}` correspondiente, porque eso rompería la plantilla.
- **Motivo:** la guarda estricta de `count({{)` impedía borrar secciones legítimas que imprimen contenido (la home con `{{ .Content }}` daba error al intentar "elimina esta sección").
- **Consecuencia:** `/save` y `/insert-html` mantienen la guarda estricta; `/delete` usa balance de bloques.

## 2026-12-12 — La IA nunca escribe directo: propone → el usuario previsualiza → aplica con guardas (REVOCADA 2026-12-13)
- **Decisión:** `POST /ai` solo devuelve una propuesta JSON; la escritura ocurre por los endpoints quirúrgicos existentes (`/insert-html`, `/delete`, `/save`, `/save-markdown`) solo tras confirmación del usuario, con previsualización en vivo opcional.
- **Motivo:** un LLM puede equivocarse en el HTML; el splice por offsets + la guarda `count({{)` + el anti-traversal garantizan que un error de la IA no corrompa los layouts. El humano queda en el bucle.
- **Consecuencia:** el flujo del panel es "Preguntar → Previsualizar → Aplicar/Descartar"; el puente jamá llama a Mistral con efecto lateral.

## 2026-12-12 — La API key de Mistral vive solo en el puente (proxy), nunca en el cliente (REVOCADA 2026-12-13)
- **Decisión:** la key se lee en `bridge.js` desde `devtools.config.json` (`ai.apiKey`, archivo en `.gitignore`) o la variable `MISTRAL_API_KEY`; el navegador solo manda la instrucción a `POST /ai`.
- **Motivo:** el JS del inspector se sirve por HTTP y es visible; una key en el cliente sería una key pública.
- **Consecuencia:** `devtools.config.json` está en `.gitignore` de proyecto y paquete; `GET /health` expone solo `ai: true/false`, nunca la key.

## 2026-12-12 — medium en el panel, large en el agente de código (REVOCADA 2026-12-13: sin IA en el panel, solo queda large en el agente)
- **Decisión:** modelo por defecto del panel `mistral-medium-latest` (configurable en `devtools.config.json`); OpenCode se queda con large para arquitectura.
- **Motivo:** en el panel se itera mucho (cada llamada = latencia + coste); medium responde rápido y barato. Las tareas grandes van al agente.
- **Consecuencia:** el modelo del panel se cambia editando un JSON, sin tocar código.

## 2026-12-12 — Layouts sin texto hardcodeado: los textos viven en content/ (frontmatter + cuerpo MD)
- **Decisión:** los layouts solo imprimen variables (`{{ .Params... }}`, `{{ .Content }}`, `{{ .Site... }}`); los textos editables van en los `.md` de `content/`.
- **Motivo:** separar contenido de presentación permite editar textos sin tocar plantillas, y prepara idiomas (un `content/` por lengua) y la edición de textos desde el panel (editor de content sobre los `.md`).
- **Consecuencia:** la home lee hero/secciones/botones del frontmatter de `content/_index.md` y imprime `{{ .Content }}`; el inspector enlaza cada URL con su `.md` (`guessContentFile`) para que el editor de content sepa qué archivo abrir.

Cada entrada: fecha, decisión, motivo, consecuencia.

## 2026-12-12 — Splice con offsets de parse5 en vez de re-serializar con cheerio
- **Decisión:** localizar el elemento con cheerio + `sourceCodeLocationInfo` y reemplazar solo los bytes del atributo `class` en el texto original.
- **Motivo:** `$.html()` envolvía los layouts en `<html><body>` y corrompía las plantillas `{{ }}` de Hugo (pantalla blanca). Con splice el resto del archivo queda byte-idéntico.
- **Consecuencia:** no hay guardas de serialización; la verificación pasa a ser `count({{) igual antes/después`.

## 2026-12-12 — Selector solo con `tag:nth-child(n)`, sin clases
- **Decisión:** el selector generado por el cliente nunca incluye clases.
- **Motivo:** clases como `md:py-28` hacen que css-select lance "Unknown pseudo-class" y tumbe el proceso. Con tag+nth-child el selector es único y seguro.
- **Consecuencia:** el puente envuelve la consulta en try/catch y devuelve 400 si el selector es inválido.

## 2026-12-12 — Overlay del modo inspección con `position: fixed`
- **Decisión:** contorno y tooltip usan `fixed` con coordenadas de `getBoundingClientRect()`.
- **Motivo:** con `absolute` + coordenadas de viewport se desacoplaban al hacer scroll y provocaban scroll horizontal.
- **Consecuencia:** hay que reubicar el contorno en el evento `scroll` para que siga al elemento.

## 2026-12-12 — `body`/`html` por regex, el resto por cheerio
- **Decisión:** en modo fragmento parse5 no crea nodo `<body>`; en modo documento no da offsets.
- **Motivo:** compatibilidad total sin re-serializar.
- **Consecuencia:** dos caminos de localización en el puente (regex para raíz, offsets para el resto).

## 2026-12-12 — Componentes como `@utility` de Tailwind v4, tokens en `@theme`
- **Decisión:** no mezclar CSS plano con Tailwind; los componentes (btn, card, badge…) son `@utility` que consumen `var(--token)`.
- **Motivo:** coherencia con la filosofía utility-first y un único sistema de tokens.
- **Consecuencia:** `@apply` dentro de `@utility` no se usa (v4 no lo soporta con custom utilities); las variantes de color (btn-primary…) son utilidades que se componen con la base (`class="btn btn-primary"`).

## 2026-12-12 — Previsualización en vivo con `@tailwindcss/browser` solo en dev
- **Decisión:** en `{{ if hugo.IsServer }}` se inyecta el browser build con el `@theme` inline; en producción solo el CSS compilado.
- **Motivo:** el watch solo compila clases presentes en archivos; en el inspector las clases nuevas no existen aún. El modo navegador las genera en vivo.
- **Consecuencia:** el cliente se sirve desde el puente (`/visual-inspector.js`) para no duplicar archivos.

## 2026-12-12 — Paquete aparte con versionado semántico
- **Decisión:** `_devtools` sale a repo propio `openhugo-devtools` con tags v0.x.y; los proyectos lo consumen como devDependency.
- **Motivo:** reutilizar la herramienta en otros proyectos sin copiar código suelto.
- **Consecuencia:** los cambios en la herramienta se versionan con tag; los proyectos actualizan con `npm update`.
