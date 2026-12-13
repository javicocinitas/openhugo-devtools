# DECISIONS — registro de decisiones técnicas (ADR ligero)

## 2026-12-13 — Aviso de "cambio múltiple" eliminado por falsos positivos; detección real de bucle, pendiente
- **Decisión:** se quita el aviso "Cambio múltiple (N elementos)" (v0.6.4). Contaba `document.querySelectorAll(selector).length` en el DOM, que no distingue un `{{ range }}` de una mera repetición estructural del mismo camino de selectores → avisaba en elementos sueltos.
- **Pendiente (para más adelante):** la detección correcta vive en el PUENTE, que tiene el código: al localizar el nodo, recorrer el texto desde el inicio del archivo hasta `startOffset` y comprobar si hay aperturas de bloque `{{ range }}`/`{{ if }}`/`{{ with }}` sin su `{{ end }}` correspondiente → entonces el elemento está en una plantilla compartida y el aviso tiene sentido. El cliente mostraría ese flag (p. ej. `inRange: true` en la respuesta de localización o en el payload de Copiar ref).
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
