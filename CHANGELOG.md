# Changelog

Formato: [Keep a Changelog](https://keepachangelog.com/), versionado semántico.

## [0.20.1] - 2026-12-24 — Caja del diff opaca (rama `diff-opaco`)

### Corregido
- La fila de botones del diff (**Descartar / Aplicar de verdad**, `#vi-diff-actions`) tenía `background` transparente → se mezclaba con lo de detrás. Ahora fondo sólido `#0b1220` con borde superior separador.
- El diff y el preview pasan a `position: relative; z-index: 2`: el pre del resaltado del editor (absolute) se pintaba **encima** de la caja del diff y el texto del editor se veía a través. Ahora la caja tapa bien. El diff además lleva `margin-top: 8px` para separarse del editor.

### Tests
- Assert nuevo (vi-diff-actions opaco, vi-diff con z-index). **175 en verde.** E2E en Chromium real: `z-index: 2`, fondo `rgb(11,18,32)` en diff y botones; screenshot OK.

## [0.20.0] - 2026-12-24 — Botón flotante opcional (rama `sin-boton-flotante`): `{"ui":{"floatButton":false}}` en `devtools.config.json`

### Añadido
- **Nuevo endpoint `GET /ui-config`** → `{ floatButton }` (por defecto `true`), leyendo la sección `"ui"` de `devtools.config.json`.
- **El botón flotante del inspector es opcional:** el cliente consulta `/ui-config` al arrancar y sólo crea el botón si `floatButton !== false` (si el puente no responde, botón por defecto). Con `{"ui":{"floatButton":false}}` el modo inspección se activa **sólo con ⌥E / Alt+E**. Los handlers del botón tienen guard para `null`.

### Tests
- 2 nuevos en `test/sin-boton.test.js` (`/ui-config` por defecto y con flag `false`; cliente servido con la condición y los guards). **174 en verde.**
- E2E en Chromium real sobre osteo con `floatButton:false`: `/ui-config` → `false`, `botonEnDOM: false`, ⌥E → cursor `crosshair`, clic en elemento → panel abierto, 2º ⌥E → todo cerrado.

## [0.19.2] - 2026-12-24 — Fix del caret "loco" introducido en v0.19.0 (rama `ui-caret-fix`)

### Corregido
- **Regresión del caret en las cajas de código (Estilo y Estructura):** en v0.19.0 el `padding` se puso en `.vi-code-wrap`, pero el pre del highlight es `absolute inset:0` (cubre también ese padding) y el textarea va en flujo (empieza después) → texto pintado y caret real desalineados 10 px; al escribir el cursor parecía saltar. Fix: el wrap vuelve **sin padding** y el `padding: 8px 10px 6px` pasa a los propios hijos (pre + textarea), con **`scrollbar-gutter: stable`** en ambos para que la scrollbar tampoco desfase. Verificado en Chromium real: desfase 0 en ambas pestañas y, tras escribir 20/30 caracteres, el caret queda exactamente al final.

### Tests
- Assert nuevo en `test/estructura-color.test.js` (wrap sin `padding:`, `scrollbar-gutter: stable`, padding en los hijos). **172 en verde.**

## [0.19.1] - 2026-12-24 — Ajustes de UI del panel (rama `ui-ajustes`)

### Cambiado
- Tag HTML del resaltado de Estructura en **azul más claro** (`#bfdbfe`, antes `#60a5fa`): más contraste sobre el fondo `#0b1220`.
- **Sin borde en las cajas de texto**: `.vi-code-wrap`, `.vi-preview` y `.vi-diff` sólo con fondo sólido `#0b1220` (el borde ya no aportaba nada).
- **Scrollbar minimal** dentro del panel: 8 px con thumb `#334155` (hover `#475569`) y track transparente en WebKit; `scrollbar-width: thin` + `scrollbar-color` en Firefox. Antes salía la barra ancha gris por defecto.

### Tests
- Ajustados los de `test/estructura-color.test.js` (nuevo color del tag, cajas sin `border:`, scrollbar thin). **172 en verde.** E2E en Chromium real sobre osteo: `sx-tag` = `rgb(191,219,254)`, caja `0px none`, `scrollbarWidth: thin`.

## [0.19.0] - 2026-12-24 — Color en la pestaña Estructura (rama `estructura-color`): resaltado de sintaxis HTML + cajas de código opacas

### Añadido
- **Resaltado de sintaxis en el editor de Estructura** (HTML plano): pre de resaltado detrás del textarea transparente (misma técnica que la pestaña Estilo, con métricas idénticas y sync de scroll). Paleta sobre fondo oscuro: **tags HTML en azul** (`#60a5fa`), atributos en sky (`#7dd3fc`), valores de atributo en verde (`#86efac`), **`{{ … }}` variables en ámbar** (`#fbbf24`), **`{{ range }}/{{ end }}/{{ if }}/{{ with }}…` en violeta** (`#c084fc`), comentarios `{{/* … */}}`/`<!-- … -->` en gris itálico.

### Cambiado
- **Las cajas de código ya no son transparentes:** `.vi-code-wrap` (editor de Estilo y Estructura) pasa a fondo sólido `#0b1220` con borde `#334155`; `.vi-preview` y `.vi-diff` (la caja del diff que aparece al Aplicar) refuerzan el borde a `#475569` sobre su fondo opaco. Antes la caja transparente se mezclaba con el fondo de la web/panel.

### Tests
- 3 nuevos en `test/estructura-color.test.js` (el cliente servido trae el pre `vi-emmet-highlight`, la paleta `sx-*`, el sync de scroll y las cajas opacas; prioridad del tokenizador comentario > `{{ }}` > tag). **171 en verde.**
- E2E en Chromium real sobre osteo (rama servida desde node_modules en la prueba): sección problemas (dv=30) → pestaña Estructura → pre pintado con `sx-tag`/`sx-tpl`/`sx-block`/`sx-attr`/`sx-str`; Aplicar → diff con fondo opaco; dryRun no escribió nada.

## [0.18.0] - 2026-12-24 — Avisos claros (rama `estructura-avisos`): variables locales no definidas y error real de Hugo en el render check

### Añadido
- **`POST /structure-apply` avisa en `warnings` (ya en el dryRun, antes de escribir)** si el HTML nuevo usa variables locales `$x` que no se definen en el archivo destino: el aviso nombra la variable, el archivo (`partials/problemas.html`) y **dónde se define en la página** (`partials/hero.html`), con la solución (`{{ $x := … }}` al inicio del partial o `.Params` directo). Caso real de osteo: pegar un bloque con `{{ $ayuda.texto }}` en la sección problemas.

### Corregido
- **`hugoRenderCheck` ya no usa `--quiet`:** con `--quiet` Hugo no imprime nada y el 500 decía "hugo terminó con código 1"; ahora el error devuelto es el real de Hugo con **archivo:línea y causa** (p. ej. `layouts/partials/problemas.html:4:1: undefined variable "$ayuda"`), con el revert automático igual que antes.

### Tests
- 3 nuevos en `test/estructura-avisos.test.js` (warning de `$ayuda` con origen en hero.html + dryRun no escribe; variable definida en el mismo archivo → sin warning; render check con hugo real → 500 con error real y archivo revertido). **168 en verde.**
- E2E curl sobre osteo con la rama (puerto 3001): dryRun del bloque pegado en dv=30 → warning con `$ayuda`/`hero.html`; apply real → 500 con `problemas.html:4:1: undefined variable "$ayuda"` y `git diff` vacío (revert OK).

## [0.17.0] - 2026-12-24 — Estructura fiel (rama `estructura-fiel`): la vista conserva la indentación original y el diff sólo muestra lo editado

### Cambiado
- **La vista HTML plano de Estructura ya NO re-indenta a 2 espacios:** cada nodo se sirve con el whitespace original de su hueco en el archivo (`leadOf` en `serializeNode`). Antes, al editar una sola línea, el diff salía **todo en rojo/verde** y el apply reescribía la sección entera (miedo a aplicar + ruido en git). Ahora el diff muestra sólo las líneas realmente cambiadas y el resto del archivo queda **byte-idéntico** tras el apply. El apply sin tocar ya era byte-idéntico; ahora también lo es con ediciones mínimas.
- **`dotExprInsideBlock` ya no da falso positivo** con `{{ .campo }}` del item del bucle (p. ej. `{{ .pregunta }}` dentro del `{{ range }}` del FAQ salía como warning rojo en secciones como contacto). Dentro de `{{ range }}/{{ with }}` sólo avisa por `.Params`/`.Site`, que nunca existen en el item; `.Title`/`.Content` pueden ser legítimos (`{{ range .Pages }}`). El render check post-apply sigue siendo la guarda real.

### Tests
- 2 nuevos en `test/estructura-fiel.test.js` (indentación original conservada; E2E: envolver un `{{ partial }}` en un div con indentación irregular → diff sólo el wrap + marcador, resto byte-idéntico, `warnings: []`) + 1 ajustado en `structure.test.js` (nueva regla de `dotExprInsideBlock`). **165 en verde.**
- E2E curl sobre osteo con la rama (puerto 3001): `/structure` de dv=94 sirve la línea del pin con sus 8 espacios originales; dryRun envolviendo `icono_pin` en `<div class="wrap-pin">` → 200, `assignedDvs:["129"]`, `warnings:[]`, diff = sólo el wrap (3 `+` / 1 `−`) + marcador.

## [0.16.0] - 2026-12-23 — Estructura fiable (rama `estructura-fiable`): dv pegados se reasignan, nodos nuevos reciben dv, save anclado por ancestro, `/assign-all`

### Corregido (bugs cazados en osteo, reproducidos con curl antes de tocar nada)
- **Nodo nuevo "robaba" el data-dv al hermano con `{{ range }}`:** `matchDvSplice` emparejaba hermanos sólo por tag+id+texto plano; un `<div>` vacío insertado antes del `<div>` del bucle se llevaba su dv y el del range quedaba sin id. Ahora la puntuación mira las plantillas `{{ … }}` del contenido **profundo** del nodo (recursivo) y **descarta** candidatos cuando uno tiene `{{ … }}` y el otro no; las plantillas iguales puntúan +3, un dv entrante fuerza el match (+100), id +2, texto +1, atributo clave compartido +1.
- **Pegar HTML con `data-dv` ajeno creaba un duplicado global silencioso** (o 400 si ya existía en el archivo). Ahora el puente **quita y reasigna** esos dv solos (`strippedDvs` en la respuesta del dryRun/apply): nunca 400 por dv pegado, nunca duplicado global. Si el dv existe en la sección original y sólo hay una aparición en la nueva (el nodo se movió), se conserva.
- **`/save` con `[data-dv]` de ancestro podía escribir en otro partial:** las variantes recortadas del selector (`div[data-dv="101"] > div` → `div`) matcheaban antes en un partial anterior (hero.html) y la clase se iba al dv=11 del hero. Ahora, si el selector trae `data-dv` de ancestro, el puente ancla **siempre** a ese nodo (único global) y busca el resto sólo dentro de él (`locateUnderAncestorDv`); en `/save` los candidatos quedan fijados al archivo del ancestro. Sin match dentro → 409/404 con aviso, nunca fallback a otro archivo.
- **`pageLayoutCandidates` no expandía los partials de `baseof.html`:** header/footer (llamados desde baseof) no eran candidatos de la página; ahora se recorren en BFS (baseof queda al final, como antes).

### Añadido
- **Nodos nuevos reciben `data-dv` al aplicar Estructura** (`assignNew`, fuera de `{{ range }}/{{ if }}` y de bloques `{{ … }}` abiertos): poner un `<div>` nuevo en la pestaña Estructura ya deja el nodo etiquetado y estilizable después. La respuesta trae `assignedDvs`, `strippedDvs` y `dvMoves` (dv que aterrizaron en otro tag, p. ej. al reordenar).
- **`POST /assign-all { filePath, dryRun? }`:** etiqueta de golpe **todos** los elementos sin `data-dv` de la página (si `filePath` es `index.html`/`_default/list|single.html`: layout + partials + baseof) o del archivo pedido. Fuera de `{{ range }}/{{ if }}/{{ with }}`, fuera de strings `{{ … }}` y fuera de partials llamados dentro de un `{{ range }}` (esos quedan en `skipped` con motivo). Unicidad global, marcador `dv-next` que avanza, guarda de plantillas, `dryRun` con diffs, render check con revert si Hugo falla. Pensado para adoptar nodos puestos a mano en VSCode: un clic y ya son seleccionables.
- **Panel:** botón **«Etiquetar página sin data-dv»** en el menú ⋯ info; al **pegar** en el editor de Estructura se quitan los `data-dv` del portapapeles (el puente también los reasigna, pero la vista queda limpia); toasts al aplicar con `strippedDvs`/`dvMoves`.

### Tests
- 14 nuevos en `test/estructura-fiable.test.js` (unitarios de `matchDvSplice`: robo de dv, dv ajeno/duplicado, mover dentro de la sección, nodo nuevo dentro de `{{ if }}`; E2E del puente: save anclado por ancestro, apply con div nuevo + save posterior por dv, dv pegado, reordenar, `/assign-all` con dryRun/duplicados, `dvAncestorOf`, cliente servido). **163 en verde.**
- E2E curl sobre osteo con el puente de la rama (puerto 3001, sin tocar el dev): apply real mete `data-dv="128"` en el div nuevo y conserva el 104 del `{{ range }}`; save por dv y anclado por ancestro caen en `partials/footer.html` (antes en hero); `/assign-all` dryRun → 13 asignaciones y salta `boton-cta.html`/`icono.html` (llamados en `{{ range }}`).

## [0.15.0] - 2026-12-22 — Estructura segura: anchors semánticos en bucles + diff antes de aplicar

### Añadido
- **Anchors semánticos dentro de `{{ range }}`:** cuando la plantilla del bucle tiene varios hermanos idénticos (mismo selector base), la respuesta lleva `loop.anchors = [{ intra, tag, tpls: ["{{ .campo }}" …] }]` y `loop.intra`. El panel muestra un **select** en el aviso de bucle para elegir a mano qué nodo de la plantilla se edita (etiquetado con sus `{{ … }}`); se envía como `intraIndex` y **prima sobre el automático `g % k`** (v0.14.6). Dentro de un bucle, la identidad estable de un nodo es su contenido (`{{ .campo }}`), no su posición.
- **Diff antes de aplicar:** `POST /structure-apply` con `dryRun: true` calcula todo (mismas guardas: plantillas balanceadas, dv, .md validado) pero **no escribe nada** y devuelve `diff` (y `mdDiff`) línea a línea (`-`/`+`, LCS con 1 línea de contexto; `lineDiff` exportada). El panel muestra el diff coloreado con **Aplicar de verdad / Descartar**; con diff pendiente, Aplicar o ⌘S confirman la escritura real.
- **Regla de flujo documentada:** dentro de un `{{ range }}`, los cambios de estructura (envolver/mover/borrar nodos) se hacen en la pestaña **Estructura** sobre la plantilla del bucle (splice quirúrgico + diff + render check + revert, v0.13.14); las clases de plantilla se dan clicando el nodo (con anchors); los datos por instancia van al `.md`.

### Tests
- 3 nuevos: `lineDiff` (LCS + contexto), E2E dryRun (no escribe + diff correcto + apply real escribe), cliente servido (`dryRun`/`vi-diff`/`vi-loop-anchor`/`intraIndex`) y `findLoopTarget` con anchors + `intraOverride`. **149 en verde.**
- E2E curl sobre osteo: `/locate` del segundo div de fisios devuelve anchors (`{{ .imagen }}` / `{{ .nombre }}…{{ .bio }}`); `intraIndex=0` fuerza el primer div; dryRun devuelve diff y deja el archivo intacto.

## [0.14.6] - 2026-12-22 — Dentro de un `{{ range }}`, el índice global del DOM se reparte en item + posición dentro de la plantilla

### Corregido
- **Bug cazado en osteo (fisios):** la plantilla del bucle tiene dos `<div>` hermanos (el de la imagen y otro); al seleccionar el segundo en la web y guardar clases, `eq(index=0)` pillaba SIEMPRE el primer hermano → las clases se iban al div de la imagen. El `:nth-child` del DOM no existe en el código, pero la posición relativa dentro del item sí distingue hermanos idénticos de la plantilla.
- Con bucle activo, el índice global que manda el inspector (`loopIndex` = posición entre todos los matches del selector base en el DOM, `g`) se reparte con `k` = matches de la variante sin `:nth-child` dentro del `{{ range }}` del archivo (= matches por item): **posición en la plantilla = `g % k`** (ésta elige el nodo con `eq()`) e **item = `floor(g/k)`**, `count = matchCount/k`. `loop:{expr,index,count}` informa el item real («item 2 de 3», no «3 de 6»).
- Aplica en `findLoopTarget` (`/locate`, `/structure`, `/delete`…) y en el flujo propio de `/save`. Si k=1 (un match por item) no cambia nada; si la variante ganadora conserva un `:nth-child(1)`, se reintenta con la variante sin nth.

### Tests
- 2 nuevos en `test/loop-templates.test.js` (fixture tipo fisios con dos `<div>` hermanos en el `article` del range): unitario de `findLoopTarget` (g=3 → segundo div, g=2 → primero, caso con `:nth-child(1)` coherente) y E2E `/save` (las clases van al segundo `<div>`, el de la imagen intacto). **146 en verde.**
- E2E real sobre osteo con curl: ambos casos OK.

## [0.14.5] - 2026-12-22 — ↓ explora hacia abajo: al final del camino del clic baja al primer hijo

### Corregido
- **↓ en la hoja del stack:** antes ↓ sólo recorría la cadena de ancestros del elemento clicado; si se había clicado en un contenedor (p. ej. el `<section>`), ↓ no bajaba a los hijos (se quedaba repitiendo el último). Ahora, al llegar al final de `navStack`, ↓ hace `push` del **primer hijo elemento** (que no sea del host del inspector) y sigue bajando; ↑ vuelve al padre y ↓ repite ese hijo. En `<body>`, ↑ sigue sin subir (`<html>` fuera).

### Tests
- 1 aserción nueva en el test del cliente servido (`navStack.push(child)`). **144 en verde.**
- E2E en Chromium real sobre osteo: clic en `main > section` → ↑ hasta `body` → ↓ baja `main → section → div → h1…` explorando hijos.

## [0.14.4] - 2026-12-22 — Navegación padre/hijo con ↑/↓ y `<body>` seleccionable

### Añadido
- **Flechas ↑/↓ con el panel abierto:** ↑ selecciona el elemento padre y ↓ vuelve al hijo, sobre un stack de ancestros construido al clicar (`navStack = [body, …, elemento]`, sin entrar en el host del inspector). En `<body>` ya no se sube y en la hoja no se baja.
- **`<body>` seleccionable y resaltable** (antes el overlay lo ocultaba y el clic siempre caía en un hijo): se puede clicar, navegar hasta él con ↑ y estilarlo — el puente ya lo editaba por regex (`/save`, `/locate`) y cae en `layouts/_default/baseof.html`. `<html>` queda fuera de la UI a propósito.
- **Guarda de foco:** las flechas solas navegan sólo cuando el foco NO está dentro de un editor del panel (shadow DOM vía `getRootNode().activeElement`, igual que ⌘S); dentro del editor de clases/estructura, `⌥+↑`/`⌥+↓` navegan y las flechas solas siguen moviendo el caret. Con el panel cerrado no se secuestra nada (no hay preventDefault).
- Al navegar con flechas no se fuerza el foco al editor ni se cambia de pestaña (`fromNav` en `openInspector`).

### Tests
- 1 nuevo (cliente servido: `navStack`/`buildNavStack`/`ArrowUp`/`ArrowDown`/`fromNav`, overlay sólo excluye `<html>`, clic en `<html>` ignorado). **144 en verde.**

## [0.14.3] - 2026-12-21 — Fix de concepto: `matchCount` se cuenta sobre el selector base (sin `:nth-child`)

### Corregido
- **Bug de concepto cazado en osteo (img de fisios guardaba en problemas):** el cliente calculaba `matchCount` con `querySelectorAll(selectorEstricto)`, y el selector estricto lleva `article:nth-child(2)` → siempre daba **1**, así que el puente no entraba en modo bucle y el locate/save caía por posición en otro partial. Ahora el cliente cuenta sobre el **selector base** (todos los `:nth-child` quitados, conservando `[data-dv]`): un item de bucle da N, un elemento único anclado por dv da 1.
- **Segundo bug anidado:** el segmento con dv también llevaba nth posicional del DOM (`section[data-dv="120"]:nth-child(5)` — en el código es único) y el filtro de anclaje comparaba el segmento entero → la variante correcta quedaba descartada. Ahora el anclaje compara sólo el atributo `[data-dv="…"]`.
- **Sin plantilla de bucle ya no hay 409 `loopTemplateNotFound`:** si `matchCount>1` pero no hay `{{ range }}`, es un elemento literal con hermanos (el `:nth-child` sí existe en el código) → se sigue el flujo normal (resuelve por posición dentro de la página; 409 `needsDv` si sólo existe fuera). El 409 queda sólo para `loopAmbiguous` (varios bucles sin dv de ancestro).

### Tests
- **143 en verde** (1 nuevo: dv con `:nth-child` en el mismo segmento sigue anclando por dv).
- **E2E en navegador real (Chromium sobre osteo):** clic en la 2ª img de fisios → panel muestra "Plantilla compartida de `{{ range $f.miembros }}` — item 2 de 3 … (partials/fisios.html)"; guardado con clase de prueba → `git diff` toca sólo `fisios.html` (clase dentro del `{{ range }}`), revertido a mano después. `querySelectorAll` en el DOM real: estricto=1, base=3.

## [0.14.2] - 2026-12-21 — Anti-ambigüedad entre bucles (rama `loop-plantilla`, fix sobre v0.14.1)

### Corregido
- **Si un selector sin `data-dv` de ancestro matchea dentro de varios `{{ range }}` distintos, ya no se elige "el primero"** (podía ser el bucle equivocado, p. ej. guardar la clase de la imagen de `fisios.html` en `problemas.html`): `locateLoopInPage` recolecta los hits por variante y, si una misma variante matchea en varios archivos, devuelve `loopAmbiguous`. En escritura → **409 `loopAmbiguous`** con la lista de archivos y nada modificado; en lectura, `/locate` devuelve `loopAmbiguous` y el panel muestra aviso "AMBIGUO… recarga la página" (el inspector v0.14.1+ incluye `[data-dv]` de los ancestros en el selector, que desempatan). Con `data-dv` en el selector el comportamiento no cambia: ancla al partial correcto.
- El aviso del panel cubre también el 409 de `/save` (`loopAmbiguous` → banner en `vi-inrange`).

### Tests
- **142 en verde**: nuevo caso con dos bucles con el mismo tag (`lista.html`/`lista2.html`): sin dv → `loopAmbiguous`; con dv → el partial correcto; E2E `/save` ambiguo → 409 y archivos intactos.

## [0.14.1] - 2026-12-21 — Estilar items de un `{{ range }}` editando la plantilla del bucle (rama `loop-plantilla`)

### Añadido
- **Seleccionar cualquier item de un bucle resuelve a la plantilla del bucle.** `/locate`, `/save`, `/structure`, `/structure-apply`, `/delete`, `/insert-html` y `/assign-id` aceptan `matchCount` (+ `loopIndex`): si el DOM tiene más de un elemento con el selector, el puente prefiere SIEMPRE el match dentro de `{{ range }}/{{ with }}` (o en un partial invocado dentro de uno) antes que cualquier match posicional. La respuesta trae `loop: { expr, index, count }` (p. ej. `{{ range $hero.botones }}`, item 2 de 3). En escritura, si no hay plantilla de bucle en la página → **409 `loopTemplateNotFound`**: nunca se escribe en otro elemento por posición (antes el selector colapsado podía aterrizar en el partial equivocado, p. ej. el hero).
- **Prioridad por especificidad:** `locateLoopInPage` itera las variantes del selector de más a menos específicas en TODOS los archivos de la página (no archivo por archivo), y los `[data-dv=…]` de los ancestros anclan el archivo correcto aunque otro partial tenga el mismo tag dentro de su propio `{{ range }}` (problemas vs fisios). Las variantes que tiran un segmento con `data-dv` sólo se prueban en partials llamados dentro de un bucle (caso `boton-cta.html` en el hero).
- **`partialRangeCallers`:** un partial invocado dentro de `{{ range }}` hereda `inRange` (sus nodos se repiten en el DOM aunque dentro del partial no haya bloque abierto).
- **`appendToTemplateClass: true` en `/save`:** añade clases FIJAS junto a `class="{{ … }}"` (`class="{{ $b.clase }}"` → `class="{{ $b.clase }} px-4"`); las llaves no se tocan (la guarda de plantillas pasa) y el cambio aplica a TODO el bucle. Sin el flag, el 500 con hint de issue #2 se mantiene.
- **Selector estricto del inspector con `data-dv` de ancestros** (`section[data-dv="120"] > …`), para anclar al archivo correcto con partials.
- **Panel:** aviso fijo "Plantilla compartida de `{{ range expr }}` — item k de N: al guardar aplica a los N elementos"; la **preview en vivo se aplica a todos los items del bucle** (y se restaura al cerrar/deshacer); botones **Ver plantilla (Estructura)**, **Editar item en el .md** y **Añadir a la plantilla (todos)** (este último aparece cuando el `class` es `{{ … }}` y el save devolvió el 500 con hint).
- `selectorVariants` recorta padres también sobre las variantes colapsadas de `:nth-child` (antes `div > a:nth-child(2)` nunca probaba `a` plano).

### Tests
- 13 nuevos en `test/loop-templates.test.js` (**141 en total, en verde**): `enclosingRangeExpr`, `partialRangeCallers`, `appendToTemplateClassAttr`, `findLoopTarget` (incl. colisión mismo tag en dos partials con dv de ancestro), E2E del puente: locate/save en bucle (escribe en la plantilla sin data-dv, otro partial intacto), 409 `loopTemplateNotFound`, 500→append en `class="{{ … }}"`, `/structure` con `matchCount`.
- E2E manual con curl sobre osteo (rama vía copia local): locate de `article` de fisios/problemas y del botón del hero → archivo y `loop.expr` correctos; save en bucle → `git diff` toca sólo el partial del bucle; appendToTemplateClass → `class="{{ $b.clase }} w-full"`; 1313 → 200.

## [0.14.0] - 2026-12-18 — Pestaña Estructura en HTML plano (antes en rama `estructura-html`, ver PLAN-ESTRUCTURA.md)

### Cambiado
- **Pestaña Estructura en HTML plano (rama estructura-html).** `/structure` con `format:"html"`
  sirve la sección como HTML indentado construido con un **mini-parser propio sobre el texto
  crudo** (no el AST de parse5: hace foster-parenting dentro de `<table>` y los offsets de los
  text nodes quedan desfasados). Sin `data-dv` ni `class` en el texto (toggle "clases" las muestra;
  las class con `{{ … }}` siempre se conservan); los `{{ … }}` van como texto plano byte-idéntico.
- **Emmet sólo inline para bloques nuevos:** una línea suelta que no empieza con `<` y no
  contiene `{{` es abreviatura emmet; en el panel **Tab la expande in situ** vía `/emmet`; al
  aplicar, `/structure-apply` con `html` expande las líneas emmet que queden (con `=var` → clave
  en el `.md`) y hace splice del rango. El modo emmet de edición queda como fallback interno.
- **Apply sin tocar = byte-idéntico:** si el resultado es semánticamente idéntico a la sección
  original, se conserva el original (no se reescribe re-indentado).
- **Matching `data-dv`/`class` por splice** (`matchDvSplice`): si el startTag no se tocó se
  restaura el original byte-idéntico; si se tocó, los atributos se insertan tras el tag name.
  Raíces nuevas → `data-dv` global nuevo + marcador.
- Panel ancho (560 px) en la pestaña Estructura (360 en Estilo). Texto literal dentro de
  `{{ range }}` se sirve y se guarda tal cual (nunca migra a `.Params`; issue #7 no se repite).

### Tests
- 14 nuevos en `test/structure-html.test.js` (128 en total, en verde): serializador, emmet
  inline, matching, E2E del puente y **harness sobre las 9 secciones reales de osteo**
  (round-trip semánticamente idéntico 9/9). E2E manual con curl sobre osteo: apply sin tocar →
  `git diff` vacío y :1313 200; quitar el `<span>·</span>` dentro del range de equipo → `.md`
  intacto y 200; línea `sec` inline → `<section data-dv="126" …>` con marcador avanzado.

## [0.13.15] - 2026-12-18

### Corregido
- **Petición #10 mal interpretada en v0.13.14:** los editores quedaron en no-wrap con scroll horizontal. Corregido: vuelven al **wrap** (`white-space: pre-wrap`) pero la línea se rompe **solo entre clases/tokens** (`word-break: normal; overflow-wrap: break-word`): una clase nunca se parte por la mitad salvo que ella sola no quepa en la línea, y no hay scroll horizontal. Aplica al editor de clases (`.vi-highlight`/`.vi-textarea`), al de Estructura (`.vi-textarea-emmet`) y a la preview (`.vi-preview`).

### Tests
- 114 en verde (aserción del cliente actualizada: `pre-wrap` sin `break-all`, con `overflow-wrap: break-word` y sin `overflow: auto` en el editor de clases).

## [0.13.14] - 2026-12-18

### Corregido
- **Issue #7 (hallazgo en osteo): `/structure-apply` ya no rompe Hugo dentro de `{{ range }}`.** El texto literal dentro de un bloque (p. ej. el separador `·` de `equipo.html`) se migraba a `{{ .Params.texto }}` + clave en el `.md`, y dentro del `range` el dot es el item → `can't evaluate field Params` → home en 500. Ahora: (1) en la serialización, el texto literal dentro de `range`/`with` se sirve como string Hugo (`="·"` → `{{ "·" }}`), nunca como variable del `.md`; (2) si la sección está dentro de un `range`, el apply **no toca el `.md`** (`mdSkippedInRange: true` en la respuesta); (3) aviso temprano (`warnings`) si el resultado deja una expr con `.` dentro de `range`/`with` (nueva `dotExprInsideBlock`); (4) **render check post-apply**: si el proyecto tiene config de Hugo y `hugo` en el PATH, el puente compila a un dir temporal tras escribir y, si falla, **revierte layout y .md** y devuelve el error real de Hugo (500 con `hint`).

### Añadido
- **Petición #8 — toasts del panel:** los avisos `warn`/`error` quedan **fijos con botón ×** hasta cerrarlos (antes se auto-ocultaban a los 5 s y no daba tiempo a leerlos); `success`/info siguen auto-ocultándose (2 s por defecto, `ms` configurable; `ms: 0` fuerza fijo).
- **Petición #9 — ⌘S / Ctrl+S en el panel:** guarda la pestaña activa (Estilo → Guardar, Estructura → Aplicar) cuando el foco está dentro del panel (shadow DOM vía `getRootNode().activeElement`); fuera del panel no se secuestra el atajo. Tooltip en los botones.
- **Petición #10 — no-wrap en los editores:** el editor de clases, el de Estructura y la preview usan `white-space: pre` + scroll horizontal (antes `pre-wrap` partía las clases largas).

### Tests
- 114 en verde: `dotExprInsideBlock` (range/with sí, if suelto no, `$var` no, comentarios Hugo fuera), `serializeRoot` con texto literal dentro de range (`="·"`, `literalVars` vacío) y fuera (sigue migrando), E2E del issue #7 (apply dentro de range: `{{ "·" }}` en el layout, `.md` intacto, `mdSkippedInRange`), test del range actualizado (warnings + .md intacto), y test del cliente servido (vi-toast-x, sticky, KeyS, no-wrap).

## [0.13.13] - 2026-12-17

### Corregido
- **Fix de #4 cazado en E2E (navegador real sobre osteo):** el editor vive en shadow DOM, así que `document.activeElement` es el host y `setEditorValue` no restauraba el caret. Ahora el foco se comprueba con `textarea.getRootNode().activeElement === textarea`. Verificado en Chromium real: clic en `btn(…)` → caret dentro del paréntesis (antes del `)`), teclear `xyz` → `btn(xyz)` con el caret siguiéndolo (antes saltaba al final).

### Tests
- 110 en verde (1 aserción nueva en `test/class-editor.test.js`: `getRootNode()`/`root.activeElement` en el helper).

## [0.13.12] - 2026-12-17

### Corregido
- **Fix de #5 cazado en E2E (osteo):** los comentarios Hugo que llevan `{{ … }}` dentro (la cabecera de `partials/icono.html` incluye un `{{ partial … }}` en el comentario) rompían el cálculo de `templateRanges`, así que el `<svg>` del comentario seguía sin rechazarse. Ahora los comentarios Hugo se detectan primero (admitiendo espacios antes de `-}}`) y absorben cualquier `{{ … }}` interno. Además `stripHugoComments` (puente y `structure.js`) admite esos espacios, así que esos comentarios tampoco disparan el guard `count({{`.

### Tests
- 110 en verde (incluye el caso: comentario con `{{ }}` dentro → el `<svg>` del comentario queda cubierto y un elemento real fuera no).

## [0.13.11] - 2026-12-17

### Añadido
- **Guarda de versión de Tailwind para el modo componente (issue #3).** Verificado E2E con `@tailwindcss/cli` **v4.3.5** (el de osteo): `@utility nombre { @apply …; }` **sí compila en el build estático** (`.caja` aparece en `static/css/tailwind.css` tras `npm run build`); el soporte de `@apply` en `@utility` entró en v4.0.0-alpha.20 (upstream #14144). El puente lee `node_modules/tailwindcss/package.json` del proyecto: `GET /components` devuelve `tailwind: { version, applyInUtility }`, y `POST /save` con operaciones `nombre(…)` incluye `warning` si la versión instalada no soporta `@apply` en `@utility` (< 4.0.0-alpha.20) — el panel lo muestra como toast ámbar de 6 s ("actualiza tailwindcss o define el componente a mano con propiedades directas"). No se cambia la sintaxis generada.

### Tests
- 4 nuevos en `test/components.test.js` (110 en total, en verde): `supportsApplyInUtility` (4.3.5/4.0.0/4.1.0/5.x → true; 4.0.0-alpha.20 → true; alpha.19 → false; 3.4.17 → false; null → null), `detectTailwindVersion` con `node_modules` falso, `GET /components` con el campo `tailwind`, `/save` con warning en v3 y sin warning en v4, y toast `warn` en el cliente.

## [0.13.10] - 2026-12-17

### Corregido
- **El 500 al guardar sobre un `class="{{ … }}"` ahora se entiende (issue #2).** El puente detecta antes de escribir que el atributo class del elemento es una plantilla Hugo y devuelve `500 { error, hint }`: el `hint` explica que la clase viene de una variable Hugo y que hay que editarla en el `.md` de la página (`content/…`) o en la plantilla del `{{ range }}`. El panel muestra el error **como toast ámbar (`vi-toast.warn`) de 5 s** incluyendo el `hint` (antes: toast genérico de 2 s que parecía "no guardar" y se perdía la preview al recargar). El archivo queda intacto, como siempre. El error de `/structure-apply` también muestra `hint` si lo trae.

### Tests
- 2 nuevos (106 en total, en verde): `/save` sobre `class="{{ $b.clase }}"` → 500 con `hint` mencionando el `.md` y archivo intacto; el cliente servido tiene `.vi-toast.warn` y el toast de error de save/apply con `hint` a 5 s.

## [0.13.9] - 2026-12-17

### Cambiado
- **Localización con home compuesta por partials (issue #1).** Los candidatos sin `data-dv` ahora son **la página: el layout pedido + sus partials (`{{ partial "…" }}`, transitivos, en orden de uso) + `baseof.html`**, antes que cualquier otro archivo de `layouts/**`. Con `index.html` hecho sólo de `{{ partial … }}`, un selector posicional ya no aterriza en el partial alfabéticamente anterior: `/structure` y `/save` de `section:nth-child(1)` caen en el partial correcto (p. ej. `hero.html`, no `contacto.html`).
- **Escrituras sin `data-dv` fuera de la página → 409 `needsDv`** (antes escribían en el primer archivo que casara, a veces el equivocado, y el auto-assign de `data-dv` se hacía ahí). Mensaje con el archivo real y la instrucción de etiquetar con `data-dv`. Las lecturas (`/locate`, `/structure`) siguen pudiendo caer al global, pero marcan `fallbackGlobal: true` en la respuesta. Con `dv` no cambia nada (locate por dv, sin fallback).
- **Unicidad global de `data-dv`** en `layouts/**` al auto-asignar (`/save`, `/assign-id`, `/insert-html`, `/structure-apply`): el id elegido es el máximo global (marcadores incluidos) y el marcador `dv-next` del archivo nunca retrocede bajo él (`withDvNextMarkerAtLeast`).

### Tests
- 4 nuevos/actualizados en `test/bridge.test.js` (104 en total, en verde): home-por-partials (structure/save en el partial referenciado, dv autoasignado 58 sin pisar el 57 de otro partial, contacto intacto), 409 `needsDv` en partial no referenciado con archivo intacto, `pageLayoutCandidates` (orden, transitivo, baseof, anti-traversal), `/locate` con `fallbackGlobal` en lectura y 409 en escritura.

## [0.13.8] - 2026-12-17

### Corregido
- **Seleccionar un nodo servido desde `assets/` vía partial (p. ej. el `<svg>` de `partials/icono.html` con `resources.Get`) ya no aterriza en el partial ni se puede escribir ahí (issue #5).** Antes, parse5 "veía" el `<svg …>` dentro de los strings/comentarios `{{ … }}` del partial como un nodo real con offsets, así que `/locate` devolvía `partials/icono.html` y `/structure` servía un emmet corrupto con fragmentos del `printf`/`replaceRE`; un `/save` podía chocar con el guard de `{{ }}` (500) o peor. Ahora el puente calcula los rangos `{{ … }}` del archivo (`templateRanges`, comentarios Hugo incluidos) y **rechaza todo match cuyo startTag cae dentro**: `/locate` responde `200 { fromTemplate: true, hint, file }` (sólo lectura, el panel muestra el aviso: "edita el asset a mano o selecciona el contenedor con `data-dv`"), y las escrituras (`/save`, `/delete`, `/structure`, `/structure-apply`, `/assign-id`) devuelven **409 `fromTemplate`** con el aviso y **sin tocar ningún archivo**.

### Tests
- 3 nuevos en `test/bridge.test.js` (101 en total, en verde): `templateRanges`/`locateInHtml` (svg dentro de `{{ … }}` → `rejected`; `<div>` real entre plantillas → sí), end-to-end con un partial tipo `icono.html` real (`/locate` 200 `fromTemplate`, `/save`+`/structure`+`/delete` 409 y archivo intacto, elemento real del index sigue OK), y aviso `fromTemplate` en el cliente servido.

## [0.13.7] - 2026-12-17

### Corregido
- **Round-trip de la pestaña Estructura reparado (issue #6): lo que sirve `POST /structure` vuelve a re-expandirse tal cual al dar a Aplicar.** Causas raíz (reproducidas sobre los layouts reales de osteo, 6 secciones rotas → 0):
  - `preprocessAbbreviation` cortaba el `=expr` en `(`/`[`: ahora consume entrecomillados y `( ) [ ] { }` balanceados como parte del expr (`=partial "icono.html" (dict …)` ya no revienta emmet).
  - Varias `{{ … }}` seguidas en un mismo nodo de texto se servían fundidas en una sola plantilla rota; ahora se sirven como bloque crudo `={{ a }} {{ b }}` y se restauran verbatim.
  - Las clases con corchetes (`[&::-webkit-details-marker]:hidden`, `to-[#fbeee8]`) no admiten sintaxis `.cls` (emmet falla con `\[`): si alguna clase no es "dot-safe", todo el `class` se emite entrecomillado (`[class="…"]`), que emmet sí soporta.
  - Valores de atributo: literales van con `=` + entrecomillado con escapes de emmet (`\`, `"`, `\$`); plantillas puras que son variable del .md van como `==nombre` (el placeholder interno usa `=` simple porque emmet rechaza `==`); plantillas con espacios/pipes van entrecomilladas con las llaves (`href="{{ $b.url | safeURL }}"`); los mixtos (`aria-label="{{ $v.n }} de 5"`) sobreviven verbatim.
  - `POST /structure` valida ahora el round-trip re-expandiendo la abreviatura servida por segmentos y devuelve `roundTrip: { ok, error? }` (si falla, log en el puente y aviso en el panel); `POST /structure-apply` indica **qué sección** (`---`) rompe en el error 400.

### Tests
- 11 nuevos en `test/structure.test.js` (98 en total, en verde): round-trip de `=partial … (dict …)`, bloque crudo multi-`{{ }}`, clases con `[ ]`, atributo mixto con `$`, `href` con pipes, `href==url`, clases `.cls` con `\:`/`/`; guarda de llaves a mano; `/structure` devuelve `roundTrip.ok`; error de apply con nº de sección; aviso en el cliente. Verificado además con un harness read-only sobre los 7 sections reales de osteo: 14/14 round-trip ok.

## [0.13.6] - 2026-12-17

### Corregido
- **Caret estable al escribir dentro de `nombre(…)` en el editor de clases (issue #4).** Toda asignación programática del textarea pasaba a un helper `setEditorValue(v, caretPos)` que restaura `selectionStart/End` (clamp al largo nuevo): antes, cualquier reescritura interna mandaba el caret al final y al seguir escribiendo dentro de un componente desplegado el cursor "se descontrolaba". El handler `input` re-afirma además la selección tras los handlers internos, el despliegue con clic de `nombre(…)` exige el clic estrictamente dentro del token (`pos > m.index`) y coloca el caret **dentro del paréntesis** (antes del `)`), no al final del token. Tab, Deshacer, guardar y el re-colapsado tardío de `loadComponents()` usan el helper.

### Tests
- 1 nuevo en `test/class-editor.test.js` (87 en total, en verde): el JS servido tiene `setEditorValue` con preservación de selección, una única asignación directa de `textarea.value` (dentro del helper), el input restaura el caret, el despliegue usa `pos > m.index` y caret `expanded.length - 1`.

## [0.13.5] - 2026-12-16

### Cambiado
- **Botón flotante del inspector rediseñado como esfera.** 28×28 con gradiente radial y sombras (exterior + inset) para efecto 3D; negra en idle y **verde con gradiente** cuando el modo inspección está activo (antes: círculo plano 24×24 negro con punto blanco, verde plano al activar). Se retira el punto blanco interior.

### Tests
- 86 tests en verde (ninguno dependía del botón). Verificado E2E en navegador real sobre mistral-hugo: estado idle (esfera oscura) y estado inspección (esfera verde) con screenshots.

## [0.13.4] - 2026-12-16

### Cambiado
- **Umbral del panel compacto a 900px y anclado abajo.** En viewports **<900px** (antes <640px) el panel flotante pasa a 400px de alto y se ancla al **bottom** con el mismo margen de 24px que tiene a la derecha (`top: auto; bottom: 24px; transform: none`), en vez de quedar centrado verticalmente. En ≥900px no cambia: 360×500 centrado a la derecha con ancho seguro.

### Tests
- `test/bridge.test.js` verifica `max-width: 899px`, `bottom: 24px` y `height: 400px`. 86 tests en verde. Verificado E2E en navegador real sobre mistral-hugo: ≥900px flotante 360×500 centrado (viewport real 1000×700); <900px anclado abajo a 400px forzado con override (el navegador embebido no baja de ~1000px de viewport).

## [0.13.3] - 2026-12-16

### Cambiado
- **Panel flotante en todos los tamaños** (se retira el dock/hoja inferior introducidos en 0.14.0): ≥640px igual que siempre (360×500 centrado a la derecha), ahora con ancho seguro `min(360px, calc(100vw - 32px))` para que nunca se desborde de la ventana. **<640px: el panel pasa a 400px de alto** (antes 500) para dejar más web visible alrededor al trabajar en móvil.

### Tests
- `test/bridge.test.js`: el test del cliente servido verifica el ancho seguro del flotante y la media query `max-width: 639px` → `height: 400px`. 86 tests en verde. Verificado E2E en navegador real sobre mistral-hugo: flotante 360×500 a viewport ~1000px; alto 400px en <640px comprobado forzando la media query con un override (el navegador embebido no baja de ~1000px de viewport).

## [0.13.2] - 2026-12-16

### Corregido
- **El caret ya no se "engancha" tras completar con Tab.** Antes el caret quedaba dentro de la clase completada (delante del espacio), así que seguir escribiendo metía letras en esa clase (`text-sky-500x`). Ahora el caret va **después** del espacio: escribir continúa un token nuevo. El ciclo con Tab repetido se conserva (mira el token anterior) y ya no acumula espacios al ciclar; con un único match Tab es no-op.
- **El despliegue de `nombre(…)` pasa a ser sólo con clic y estrictamente dentro del token.** Antes las flechas del teclado (y el clic justo después del token) expandían el componente y teleportaban el caret. Ahora las flechas no mutan el texto.
- **Handlers del editor a prueba de errores**: `input`, `keydown`(Tab) y `click` van en try/catch — un error interno no puede romper la escritura del textarea. El re-escaneo de reglas CSS pasa a debounce de 300 ms.

### Tests
- Verificado E2E en navegador real: `text-sky`+Tab → `text-sky-500 ` con caret=13 (tras el espacio); escribir después → `text-sky-500 underline` (la clase no se corrompe); Tab×3 con un solo match → estable; `text-s`+Tab cicla (`text-sm ` → `text-start ` → `text-sky-500 ` → …) y Shift+Tab vuelve; clic fuera de `caja(…)` no despliega, flecha dentro no despliega, clic dentro sí. 86 tests en verde.

## [0.13.1] - 2026-12-16

### Corregido
- **Los typos ya no marcan una clase mientras se está escribiendo.** Un token sólo se subraya (`cls-invalid`) y sale en la pista «¿quizás …?» cuando está **terminado**: con espacio antes y espacio después, o con el caret fuera del token. Al escribir al final (sin espacio detrás) ya no aparece el subrayado prematuro; se valida en cuanto se deja un espacio o se mueve el caret. Las clases internas de un componente colapsado `nombre(…)` nunca se marcan (antes la elipsis `…` podía colarse en la pista).

### Tests
- `test/class-editor.test.js` cubre `tokenComplete`. Verificado E2E en navegador real: token incompleto al final sin espacio → sin marca; con espacio después → subrayado + «¿quizás text-sky-500?»; caret fuera del token → marcado; `caja(…)` nunca marcado; clase válida nueva (`underline`) sin espacio → sin marca. 86 tests en verde.

## [0.13.0] - 2026-12-16

### Añadido
- **Autocompletado con `Tab` en el editor de clases del panel, sin dropdowns.** `Tab` completa el token donde está el caret con las clases que ya existen en la web (leídas de las reglas CSS de la página: el CSS compilado linkado + las reglas vivas de `tailwind-browser`), los componentes (`boton`) y una lista fija de variantes (`sm md lg xl 2xl hover focus dark …`, que van delante con `:`). `Tab` repetido cicla entre varios matches; `Shift+Tab` va hacia atrás; sin matches no hace nada; con un único match ya aplicado no añade espacios. Funciona también **dentro de `nombre(…)` desplegado** (los paréntesis delimitan el token). Al completar una variante (`hov` → `hover:`) no se añade espacio, para seguir tecleando la base.
- **Aviso de clases mal escritas (typos) sin overlays.** Tras cada tecla (debounce 200 ms) el panel reescanea las reglas CSS y marca con **subrayado ondulado rojo** (`cls-invalid`) los tokens que no generan regla en el build. La línea de pista bajo el editor muestra `text-sky-5000 no existe — ¿quizás text-sky-500?` (la clase conocida más parecida por distancia de edición). Los componentes `nombre(…)` y los valores arbitrarios `w-[…]` se consideran válidos por sintaxis; las variantes se validan aparte (prefijo conocido + base existente).
- El set de clases conocidas se refresca al abrir el panel y tras cada edición (la preview en vivo puede generar clases nuevas en el build de navegador).

### Tests
- `test/class-editor.test.js`: el cliente servido incluye el handler de Tab, el escaneo de reglas CSS (`document.styleSheets` + `adoptedStyleSheets`), la lista de variantes, `cls-invalid`/`vi-typo-hint`/mensaje «¿quizás …?»/levenshtein, y **no** incluye dropdowns de autocompletado. Verificado E2E en navegador real sobre mistral-hugo: `text-sky`+Tab→`text-sky-500 `, `hov`+Tab→`hover:`, `bg-br`+Tab dentro de `boton(…)`→`bg-brand-50`, y `text-sky-5000`→subrayado + «¿quizás text-sky-500?». 86 tests en total, todos en verde.

## [0.12.0] - 2026-12-16

### Añadido
- **Clases componente `nombre(clases)` en el editor de clases del panel.** Escribes `boton(px-6 py-2 rounded-full bg-brand-600)` en las clases de cualquier elemento y, al guardar, el puente crea (o actualiza) `@utility boton { @apply px-6 py-2 …; }` en el CSS de componentes (por defecto `assets/css/main.css`, configurable con `components.css` en `devtools.config.json`) y en el `class` del layout sólo queda `boton`. Al ser un `@utility` de Tailwind v4, el cambio afecta automáticamente a **todos** los elementos que usan el componente, y se previsualiza al instante con el `tailwind-browser.js` de dev.
- **Colapsado `nombre(…)` en el panel:** los componentes conocidos (leídos con el nuevo `GET /components`) se muestran colapsados como `boton(…)` en el editor de clases. **Un clic encima (o las flechas del teclado sobre él) lo despliega** dentro del paréntesis (`boton(px-6 py-2 …)`) en el mismo editor, con el caret dentro; editas las clases y Guardar actualiza el `@apply` del `@utility`. Al guardar, el panel vuelve a pintar todo colapsado. La preview en vivo sustituye `boton(…)` por `boton` y `boton(clases)` por las clases sueltas, así se ve el resultado real al instante.
- **`nombre(eliminar)` / `nombre(borrar)` / `nombre(delete)` dentro del paréntesis:** al guardar borra el bloque `@utility` del CSS y quita la clase del elemento actual. La respuesta trae `usage` (cuántos elementos siguen llevando la clase) y el toast avisa si quedan elementos con la clase pero sin estilo.
- `nombre()` vacío o `nombre(…)` al guardar = sólo colapsar, el CSS no se toca.
- Nuevo endpoint **`GET /components`** → `{ ok, cssFile, cssExists, components: [{ name, classes, usage }] }` (lee los `@utility` y sus `@apply`, y cuenta usos en `layouts/**`).
- `POST /save` ahora acepta la sintaxis `nombre(...)` en `newClasses` y responde con campos nuevos: `savedClasses` (lo escrito en el `class` del layout), `components` (`[{ name, action: created|updated|deleted|collapsed, classes?, usage }]`) y `cssFile`. Guardas: nombre `[A-Za-z][A-Za-z0-9_-]{0,63}` sin dos puntos (las variantes van fuera: `hover:boton`), sin paréntesis anidados ni sueltos, sin `" ' < > & { } ; \` dentro del paréntesis, nombre duplicado en la misma lista → 400. El CSS se escribe **antes** que el layout: si falla la operación de componentes, no se modifica ningún archivo; si falla el layout, el CSS ya quedó actualizado (el componente en sí es válido igualmente). El CSS resultante se valida con llaves balanceadas.
- El resaltado del editor de clases colorea `nombre(` y `)` en naranja (`cls-component`), las clases internas por categoría como siempre, y la elipsis colapsada en gris itálica; hay una pista (`vi-comp-hint`) cuando el elemento seleccionado usa un componente.

### Tests
- 13 tests nuevos (`test/components.test.js`): parseo de la sintaxis (upsert/colapso/borrado/errores), upsert/list/remove de `@utility` con llaves balanceadas, conteo de usos, y end-to-end con el bridge real: crear/actualizar/colapsar/eliminar componente vía `/save` (layout y CSS correctos, `usage` contado, errores 400/404 sin tocar ningún archivo) y `GET /components`. 85 tests en total, todos en verde.

## [0.11.1] - 2026-12-15

### Corregido
- **Vista de la pestaña Estructura sin paréntesis redundantes**: el serializador HTML→emmet (`serializeSequence` en `src/structure.js`) envolvía cada hermano en `(...)` siempre. En Emmet el `+` se engancha al último tag creado, así que los paréntesis sólo son imprescindibles en un hermano **que tiene descendencia (`>`) y no es el último del grupo** (si no, el `+` siguiente se cuela dentro: `section>div>c+p` mete el `p` dentro del `div`). Ahora salen sueltos el resto: `section>div>h2=tit_porque+p=eligelo` (p dentro del div) y `section>(div>h2=tit_por)+(p=eligelo)` se quedan en `section>(div>h2=tit_por)+p=eligelo`. Round-trip perfecto: lo que escribes en el editor es lo que vuelves a leer al seleccionar. La expansión sigue produciendo exactamente el mismo HTML (tests de round-trip con/sin paréntesis).

### Tests
- Tests actualizados (72 en total): paréntesis sólo donde Emmet los exige, hermanos idénticos colapsados sin paréntesis (`ul>li*3`), y round-trip con/sin paréntesis. Verificado en vivo con `POST /structure` sobre `layouts/index.html` del proyecto.

## [0.11.0] - 2026-12-15

### Cambiado
- **Panel rediseñado: 360×500 con tema oscuro.** Ancho fijo 360px, alto 500px (`max-height: calc(100vh - 32px)` para no salirse de la ventana), paleta oscura integral (panel `#0f172a`, texto `#e2e8f0`, clases por categoría en tonos claros, `color-scheme: dark` para scrollbars/controles nativos). Las áreas de edición (clases y emmet) crecen con el alto del panel.
- **Cabecera limpia con botones de texto:** solo la referencia del elemento (`tag#id`, **sin** `[data-dv=N]` — el dv sigue en el payload del puente y en el JSON de Copiar ref, pero ya no se muestra en la UI ni en el tooltip de hover) seguida de tres botones con texto, en este orden: **Ref** (copia el JSON de referencia para una IA), **MD** (abre el editor del `.md` de la página actual en `/content?path=…`) y **...** (dropdown "info" con el layout destino `layouts/index.html` y el `.md` asociado). Van a continuación de la ref, con hueco a la derecha para la × de cerrar. Fuera el texto del layout de la cabecera.
- **Fuera la pestaña Textos:** el panel queda en dos pestañas (Estilo / Estructura); el editor de `content/` se abre con el botón ✎ de la cabecera.
- **Cajas de código transparentes:** las cajas de edición (clases en Estilo y emmet en Estructura) van transparentes — mismo fondo que el panel, sin borde; solo conservan un padding superior de 8px para despegarse del selector de la cabecera (el foco se ve por el caret). El padding horizontal del panel sube ×1.5 (16 → 24px).

### Tests
- Tests del cliente actualizados (2 pestañas, ids nuevos de cabecera `vi-open-md`/`vi-info`/`vi-info-menu`, 360×600 oscuro, `shortLabel` sin data-dv): 71 en total, todos en verde.

## [0.10.6] - 2026-12-15

### Eliminado
- **Atajo de abrir/cerrar el panel (⌥< y alias ⌃⇧D)**: tras probarlo en el navegador real del usuario no le veía utilidad ("abre/cierra el panel, no sé en qué contexto sirve"). Fuera `togglePanel()`, `lastTarget`, el handler ⌥</⌃⇧D y el overlay de depuración `__viDebug`. Queda el flujo simple: **⌥E (Alt+E) o el botón = modo inspección; Esc = cerrar el panel** (al cerrar, si la inspección estaba activa se reanuda, como siempre).

## [0.10.5] - 2026-12-15

### Mejorado
- **Al cerrar el panel con el atajo (⌥< o ⌃⇧D) se entra en modo inspección automáticamente** (`enableInspector()` si no estaba activo): el resaltado hover vuelve al instante para clicar otro elemento. Verificado en navegador real: ⌃⇧D → inspección ON → hover resalta → clic abre panel → ⌃⇧D cierra y reanuda inspección → hover resalta de nuevo → ⌃⇧D reabre el panel sobre el último elemento.

## [0.10.4] - 2026-12-15

### Añadido
- **Alias del panel sin Option: `Ctrl+Shift+D` (⌃⇧D)** — además de ⌥<, por si el navegador/teclado de Mac se lía con Option (⌃⇧D está libre en Chrome de macOS; dos teclas de la mano izquierda + D). Tooltip del botón actualizado.

### Docs
- README: atajos documentados (⌥E inspección · ⌥< o ⌃⇧D panel · Esc cerrar) y nota de depuración: con la consola de DevTools enfocada los atajos no llegan a la página (hay que hacer clic en la página); `window.__viDebug = true` muestra cada tecla en un overlay.

## [0.10.3] - 2026-12-15

### Corregido
- **Detección de ⌥</⌥E sólo por `e.code` físico**, sin usar `e.key` con Option pulsado: en Mac `e.key` llega como carácter compuesto según el layout (⌥< ISO → «, ⌥⇧, ANSI → ≤, ⌥E → ´) y antes podía no coincidir. Ahora: ⌥E = `code 'KeyE'`; ⌥< = `code 'IntlBackslash'` (ISO, sin shift) o `code 'Comma' + shiftKey` (ANSI, donde < es ⇧,).
- Nuevo **overlay de depuración**: en consola `window.__viDebug = true` y cada `keydown` se muestra arriba a la izquierda (key · code · modificadores) 1.2s — para ver en el navegador real qué llega con el teclado físico.

## [0.10.2] - 2026-12-15

### Corregido
- Listener de atajos en **`window` con `capture: true`** (antes en `document`): así ⌥E/⌥< llegan aunque otro handler de la página haga `stopPropagation` en un nodo intermedio.
- Verificado en navegador real (Chromium sobre `mistral-hugo` con hugo server + bridge): ⌥< entra en modo inspección, clic en un elemento abre el panel, ⌥< lo cierra y ⌥< lo **reabre sobre el mismo elemento** (`lastTarget`); el log `[visual-inspector] atajo?` confirma la detección (`key «`, `code IntlBackslash`, `alt true`). Auto-dv verificado en vivo: guardar clases sobre `<main>` escribió `data-dv="1"` + class + marcador `dv-next=2` en una sola escritura y el resto del archivo quedó byte-idéntico.

## [0.10.1] - 2026-12-15

### Corregido
- **El atajo ⌥< no se detectaba en Mac**: con Option pulsado, `e.key` de `<` llega como « y en teclado ANSI `<` es ⇧, (llega con `shiftKey`, que se excluía). Ahora se detecta por `e.code` físico (`IntlBackslash` en ISO) y por `e.key` `<`/`«`, sin exigir `!shiftKey` (sólo se excluye `e.key === '>'`). ⌥E también se detecta por `e.code === 'KeyE'` (en Mac ⌥E da `e.key` = ´). Al pulsar ⌥E/⌥< se loguea el evento en consola para depurar.
- `GET /visual-inspector.js` manda ahora **`Cache-Control: no-store`**: antes el navegador podía servir de caché el JS viejo (sin los atajos nuevos). Tras actualizar el paquete, un hard reload (⇧⌘R) garantiza cargar el JS nuevo.

### Tests
- 1 nuevo (71 en total): header `no-store` en `/visual-inspector.js`; el test del cliente cubre ahora `IntlBackslash`, `e.key === '«'` y `e.code === 'KeyE'`.

## [0.10.0] - 2026-12-15

### Añadido
- **Atajo `Alt+<` (⌥< en Mac) para abrir/cerrar el panel**: si el último elemento seleccionado sigue en el DOM, el panel reaparece sobre él (`lastTarget` + `isConnected`); si no, entra en modo inspección. Se detecta por `e.code === 'IntlBackslash'` (teclado ISO) porque con Option pulsado `e.key` llega como «. Al cerrar con edición pendiente en la pestaña Estructura, el toast avisa. Tooltip del botón: "Inspector (Alt+E) · Panel (Alt+<)". `Alt+E` y `Esc` sin cambios.
- **`POST /save` fija `data-dv` automáticamente al guardar**: si el elemento localizado no tiene `data-dv` y no está dentro de `{{ range }}/{{ if }}/{{ with }}`, el puente le asigna el siguiente libre en la MISMA escritura que las clases (splice compuesto `data-dv` + `class` sobre el texto original + marcador `dv-next` actualizado) y la respuesta trae `assignedDv` (y `dv`). En `body`/`html` también (vía regex). El panel lee `assignedDv` y actualiza la ref al instante.

### Cambiado
- **Fuera el botón "Fijar id" del panel**: el id sólo importa cuando hay algo que guardar, así que se fija solo en el `save`. `POST /assign-id` se conserva como endpoint manual (curl/tests); sus guardas siguen (409 en `{{ range }}`, 400 en duplicado).
- Guardas en el auto-assign de `/save`: `data-dv` duplicado en el archivo → 400 con el archivo intacto; si el elemento ya tenía `data-dv` aunque el payload no lo trajera, no se duplica y la respuesta lleva ese `dv`.

### Tests
- 6 nuevos (70 en total): auto-assign en `/save` (nodo y `body`, marcador, `assignedDv`, no reasignación con dv, marcador gana a max+1, `{{ range }}` guarda sólo clases, elemento con dv previo no duplica, duplicado → 400), y el test del cliente actualizado (sin `vi-assign-id`, con `assignedDv`, `IntlBackslash`, `togglePanel`, `lastTarget`). Los tests antiguos de `/save` base actualizados al nuevo comportamiento (dv automático).

## [0.9.0] - 2026-12-14

### Cambiado
- Pestaña **Estructura** en vista limpia: por defecto el emmet se sirve **sin clases**; el toggle "clases" (con el conteo en el tooltip) las muestra. `POST /structure` acepta `classes: true|false` (default false) y devuelve `classCount`.
- Al aplicar (`POST /structure-apply`), el matching con el subárbol original ahora hereda también **`class`** (solo si el nodo nuevo no trae la suya) además del `data-dv`, puntuando candidatos por tag + id + contenido + posición (la raíz sigue fijándose por `rootDv`). Las clases escritas a mano o de snippets (`sec`) se respetan. Verificado con `hugo build` real: apply con emmet limpio conserva clases, `data-dv` y plantillas `{{ }}` y compila.
- Panel: la pestaña Estructura queda sin leyendas ni textos de ayuda; el textarea usa el mismo estilo que la caja de Estilo (fondo blanco, sin borde, semibold 14px, mono, interlineado 1.7, más alto).
- La estructura se sirve **plana, una línea** (sin indentación; el pre-procesador aplasta igualmente cualquier salto que se pegue). Las plantillas generadas desde `=expr` se restauran byte-idénticas (placeholders internos). Dentro de un `{{ range }}` los `.Params.x`/`.Title` **no** se convierten a `=var` del .md (`rangeCheck` por offset).
- **Variables anidadas del .md**: `=banda.titulo` (raíz no local) → `{{ .Params.banda.titulo }}` y en el frontmatter se crea `banda.titulo = "…"` (clave punteada en la raíz, antes de tablas).
- El textarea de Estructura ya no es semibold (peso normal) y usa `overflow-wrap: break-word` (no parte palabras salvo que no quepan).

### Añadido
- Tests: 2 nuevos (59 en total): vista limpia por defecto / con clases, re-inyección de class+dv al aplicar, clases explícitas y de snippet respetadas, assertions del cliente (toggle, sin leyendas).

## [0.8.0] - 2026-12-14

### Cambiado
- La pestaña **＋ Bloque** del panel se reconvierte en **Estructura (Emmet)**: lector y editor de la estructura HTML por secciones. Al seleccionar un elemento, `POST /structure` devuelve la sección (ancestro `<section>`/`<article>` o con `data-dv`; si no, el propio elemento) como abreviatura Emmet enriquecida; `POST /structure-apply` la reemplaza en el layout (splice del rango del nodo raíz; el resto del archivo queda byte-idéntico). `POST /insert-html` se conserva expuesto, aunque la UI ya no lo usa.

### Añadido
- **Vista limpia, cero llaves**: el contenido de un elemento siempre va con `=` pegado al tag. `=nombre` (ident simple, no keyword) → `{{ .Params.nombre }}` + clave autoinsertada en el .md; `=expr` → `{{ expr }}` literal (`div=hero.etiqueta` → `{{ $hero.etiqueta }}`, `div=range hero.botones`, `=end`, `a[href=.url]`, `a[href==url]` para var en atributo). El `$` de las variables locales (`{{ $hero := … }}`) se quita en la vista y se restaura al expandir. Las llaves `{` `}` en la entrada → 400. Alias por defecto `title` → `.Title`, `content` → `.Content`; ampliables con `emmet.vars`. `POST /emmet` devuelve `vars` + `tpls`.
- **Texto hardcodeado → se migra solo al .md**: `<h2>Título</h2>` se muestra como `h2=titulo`; al aplicar el layout queda con `{{ .Params.titulo }}` y el .md recibe `titulo = "Título"` (valor inicial = el texto original, vía `literalVars`).
- **`---` en línea aparte** separa secciones nuevas (hermanos): sus raíces reciben `data-dv` automático (salvo dentro de `{{ range }}`) y el marcador `dv-next` avanza.
- **Autoinsert en el .md**: las variables nuevas se crean en el frontmatter del `.md` de la página con valor inicial = el nombre (`cta = 'cta'`), insertadas tras la apertura del frontmatter (antes de tablas `[params.…]`), validadas con `smol-toml` y escritas de forma atómica con el layout; si el `.md` no existe se crea con `draft = true`. La respuesta trae `insertedVars` y `unusedVars` (éstas nunca las borra el puente).
- **`data-dv` oculto en el editor**: el emmet visible no muestra `[data-dv=N]`; al aplicar se recuperan por matching estructural (tag+id+clases+posición) con el subárbol original.
- El resto de `{{ }}` (partials, `{{ range }}`, `{{ $var.x }}`, atributos con plantilla) se muestran literalmente y se preservan byte-idénticos: serializador propio con escapes emmet (`\:` en clases, `\{ \} \$` en texto, hermanos entre paréntesis para no desordenar el anidado, textos intercalados con hijos tipo `{{ range }}<a>{{ end }}`).
- Guardas de `/structure-apply`: archivo resultante con plantillas balanceadas + mismo delta de bloques dentro de la sección, `data-dv` duplicado → 400, `rootDv` obsoleto → 404 sin fallback, estructura vacía = borrar la sección (guarda de bloques balanceados), `inRange` → aviso y sin ids nuevos, `{{ }}` fuera de atributos → 400.
- Tests: 18 nuevos en `test/structure.test.js` (57 en total). Verificado con `hugo build` real: el layout resultante compila y la sección nueva renderiza con la variable creada en el .md.

## [0.7.0] - 2026-12-14

### Añadido
- **Identificación estable por `data-dv="N"`** (id numérico único por archivo, monotónico y nunca reutilizado) como forma principal de referenciar elementos, en vez de la primera clase CSS o el selector posicional:
  - Nuevo endpoint `POST /assign-id { filePath, selector, index, dv? }`: fija `data-dv="N"` en el elemento del layout (N = siguiente libre). Botón **Fijar id** en la cabecera del panel. Idempotente (si ya tiene id, lo devuelve).
  - `POST /save`, `/delete` e `/insert-html` aceptan `dv`: si viene, se localiza **sólo** por `data-dv` (archivo pedido y luego todo `layouts/**`) y **nunca** se hace fallback al selector posicional: una ref obsoleta da 404 alto y claro en vez de editar otro elemento. Sin `dv`, el selector `tag:nth-child(n)` sigue siendo el fallback.
  - `POST /insert-html` asigna `data-dv` automático a la raíz del bloque insertado y lo devuelve en `assignedDv`.
  - **Contador persistente por archivo** como comentario Hugo `{{/* openhugo-devtools:dv-next=N */}}` (nunca se renderiza; en plantillas `{{ define }}` va dentro del bloque, tras la primera línea; en el resto, al final). El siguiente id es `max(marcador, max data-dv + 1)`, así que borrar el elemento con el número más alto no provoca reutilización. Auditable con `grep -o 'dv-next=[0-9]*' layouts/**/*.html`. **Importante:** como comentario HTML `<!-- ... -->` rompía las plantillas `{{ define }}` (texto literal fuera del bloque → Hugo no envuelve con `baseof.html` → página en blanco); por eso siempre comentario Hugo. La guarda de plantillas cuenta `{{` ignorando comentarios Hugo.
  - Guardas: `data-dv` duplicado en un archivo → 400; elemento dentro de `{{ range }}/{{ if }}/{{ with }}` → no se asigna id estático (se repetiría en el DOM), `/assign-id` devuelve 409 y la respuesta lleva `inRange: true` (resuelve el pendiente de detectar el bucle desde el puente).
  - **Copiar ref** ahora copia `{ url, filePath, dv, selector, index, matchCount, contentFile, outerHTML }` (dv primero; selector como fallback). La etiqueta del panel pasa de `tag#id.primeraClase` a `tag#id[data-dv=N]`; el tooltip de inspección muestra el `data-dv`.
- Tests nuevos (36 en total): helpers (`nextDvId` con marcador, `duplicateDv`, `isInRange`, `assignDvToFragment`), `/assign-id` (monotónico, idempotente, 409 en range, 400 en duplicado), `/save` por dv (edita el correcto aunque cambie la posición; dv inexistente → 404 sin fallback), `/insert-html` con dv automático y no reutilización tras borrar, `/save` por dv en `body` (regex).

## [0.6.4] - 2026-12-13

### Eliminado
- El aviso "Cambio múltiple (N elementos)" del panel: daba **falsos positivos** porque contaba repeticiones del selector en el DOM renderizado, no si el elemento está dentro de un `{{ range }}` real. Quitado `vi-count`, el cálculo de `matchCount` en el cliente y el campo del payload de Copiar ref. Pendiente (ver DECISIONS): detectar de verdad el bucle desde el puente, leyendo si el nodo localizado está dentro de un `{{ range }}`.

## [0.6.3] - 2026-12-13

### Corregido
- **El botón flotante del inspector desaparecía**: un `console.log` de depuración aún referenciaba `hierEl` (variable eliminada en 0.6.2) → `ReferenceError` dentro de `buildUI()` → el botón nunca se creaba. Eliminada la referencia; verificado en navegador real (consola limpia, botón presente, panel abre con pestañas y copia de clases correcta).

## [0.6.2] - 2026-12-13

### Corregido
- `POST /save` (y `/delete`, `/insert-html`): si el selector cruza archivos (p. ej. `main > div` en `baseof.html` y `section > div` en la página), daba 404 "no se encontró el elemento en ningún layout" porque ningún archivo contiene el selector completo. Ahora `selectorVariants` prueba también recortando padres por la izquierda, de más a menos específico. Test nuevo (25 en total).

### Mejorado
- Panel: fuera la jerarquía de la pestaña Estilo (el elemento ya está en la cabecera); el editor de clases vuelve a **una línea con espacios** (como antes); caja del textarea **sin borde** (fondo blanco, semibold 14px se mantiene); aviso "Cambio múltiple (N elementos)" en texto regular.

## [0.6.1] - 2026-12-13

### Mejorado
- **Panel más limpio**: la jerarquía de la pestaña Estilo muestra sólo los padres (el elemento seleccionado ya está en la cabecera); botón "Copiar ref" pequeño y sin icono; aviso de plantilla compartida ahora es texto regular corto: "Cambio múltiple (N elementos)". Sin emojis en toasts ni avisos.
- **Editor de clases**: fondo blanco, sin padding, texto semibold a 14px y **una clase por línea** (el textarea edita con saltos de línea; al aplicar/guardar se vuelven a unir con espacios) — cada clase coloreada ocupa su propia línea.

## [0.6.0] - 2026-12-13

### Añadido
- **Tres pestañas en el panel** (Estilo / ＋ Bloque / ✎ Textos): foco por tarea. Al seleccionar un elemento nuevo el panel abre siempre en **Estilo**. Cabecera fija con archivo, referencia corta del elemento y aviso de plantilla compartida.
- **⧉ Copiar ref**: copia al portapapeles un JSON con `{ url, filePath, selector, index, matchCount, contentFile, outerHTML (truncado a 1500 chars) }` para que una IA externa localice el elemento sin acceder al puente (toast de confirmación).
- La jerarquía completa (`body › main › …`) pasa a la pestaña Estilo.
- Test nuevo (24 en total): el cliente servido contiene pestañas y botón copiar ref.

## [0.5.0] - 2026-12-13

### Añadido
- **Editor de content/ servido por el puente** en `http://localhost:3000/content` (`src/public/content-editor.html` + `content-editor.js`): lista de todos los `.md` con su `title` del frontmatter (`GET /content-list`), lectura (`GET /content-file?path=…`), edición completa del archivo, vista previa del cuerpo markdown (marked + DOMPurify servidos en `/vendor/*`), creación de archivos nuevos con `draft = true`, y `?path=content/...` para abrir uno directamente.
- `POST /save-markdown` ahora **valida el frontmatter TOML** (`+++`) con `smol-toml` antes de escribir: si está roto devuelve 400 con el error exacto y el archivo queda intacto. El frontmatter `---` (YAML) se guarda sin validar en el puente (Hugo dará el error al compilar).
- `POST /undo-markdown`: deshace la última edición (backup en memoria de un paso; si el archivo era nuevo, lo borra).
- Botón **✎ Textos (content/)** en el panel del inspector: abre el editor con el `.md` asociado a la URL actual.
- Nuevas dependencias: `smol-toml`, `marked`, `dompurify` (emmet ya entró en 0.4.0).
- Tests: 6 nuevos (23 en total): content-list (con y sin `content/`), content-file + traversal + 404, validación TOML (400 + archivo intacto), undo (restaurar / borrar nuevo / 404), página `/content` y vendor.

## [0.4.0] - 2026-12-13

### Añadido
- **Bloques nuevos con Emmet en el panel** (sustituto determinista del asistente IA retirado en 0.3.0): seleccionas un elemento de la página, escribes una abreviatura (`sec>h2+p`, `ul>li*3`…) y eliges la posición (después/antes/dentro al final/dentro al inicio; por defecto **después** del elemento seleccionado). **Previsualizar** expande e inserta el HTML en vivo (deshaciendo al cerrar); **Insertar** lo manda a `POST /insert-html` con las guardas de siempre (rechaza `{{ }}`, `count({{)` intacto, anti-traversal).
- Nuevo endpoint `POST /emmet { abbreviation } → { ok, html }`: la expansión ocurre en el puente con la librería `emmet` (nueva dependencia), no en el navegador. Rechaza abreviaturas vacías/inválidas (400) y HTML resultante con `{{ }}`.
- Snippets propios como abreviaturas Emmet: por defecto solo `sec` → `section.container-max.section-py` (no se sobreescribe el tag `section`, para que los snippets del proyecto puedan usar `<section>` sin heredar clases); el proyecto puede añadir los suyos en `devtools.config.json` bajo `"emmet": { "snippets": { ... } }`.
- Aviso en el panel cuando el elemento seleccionado está en una plantilla compartida (`{{ range }}`): el bloque se insertará en todos los elementos del bucle.
- Tests: 4 nuevos (17 en total): expansión básica, snippet por defecto + extra de config, rechazos (vacío/inválida/`{{ }}`), y cadena `/emmet` → `/insert-html`.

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
