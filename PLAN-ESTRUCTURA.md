# PLAN — Pestaña Estructura en HTML plano

Estado: **v0.14.0 taggeado y pusheado** (la rama `estructura-html` ya está mergeada en master).
Siguiente: v0.15 (IA medium en el panel como proponente, SVGs de assets/). Objetivo decidido
con el usuario (sesión de plan 2026-12-18): **la pestaña Estructura pasa a HTML plano editable**;
el emmet enriquecido se queda **solo para insertar bloques nuevos** (línea emmet inline, Tab la
expande in situ). Borrador original de esta sesión: `/Users/javi/.opencode/plan/PLAN-ESTRUCTURA.md`.

## Contexto y dolor acumulado (ver CHANGELOG.md y NOTAS-DEVTOOLS.md de osteo)

- Vista actual: emmet enriquecido "sin llaves" (`h1=titulo` → `{{ .Params.titulo }}` + clave en el
  `.md`, `---` separa secciones, `data-dv` oculto y re-inyectado por matching).
- Problemas vividos (issues #1–#7): round-trip emmet roto (#6, v0.13.7), auto-assign de `data-dv`
  en archivo equivocado con partials (#1, v0.13.9), 500 al guardar sobre `class="{{ … }}"` (#2,
  v0.13.10), texto literal dentro de `{{ range }}` migrado a `.Params` y home en 500 (#7, v0.13.14).
- En uso real con osteo el emmet de edición "siempre da errores": llaves/escapes por medio,
  borrados inesperados, y en loops el matching engancha el elemento equivocado (sin `data-dv`
  dentro de range todo es selector posicional). El emmet sí funciona bien para CREAR bloques.

## Decisiones cerradas (2026-12-18)

1. **Un solo editor: HTML plano.** `/structure` con `format:"html"` sirve la sección como HTML
   indentado (2 espacios) construido con los offsets del texto original (los `{{ … }}` van como
   texto plano, byte-idénticos). `/structure-apply` acepta `html` (además de `abbreviation`, que
   queda como fallback interno). Sin capa emmet al editar → no hay round-trip que romper.
2. **Estructura pura por defecto:** sin `class` (toggle "clases" las muestra; las class con
   `{{ … }}` se conservan siempre) y **sin `data-dv` en el texto**. El `data-dv` solo en tooltip
   al hover y en la cabecera del panel (ref para copiar a OpenCode). Al aplicar se re-inyecta por
   matching; si el startTag no se tocó, el resultado es byte-idéntico.
3. **Emmet inline para bloques nuevos:** una línea que no empieza con `<`, no está vacía y no
   contiene `{{` se trata como abreviatura emmet; **Tab la expande in situ** vía `POST /emmet`;
   al aplicar el puente expande las líneas emmet que queden (con `=var` → clave en el `.md`).
   La posición en el HTML marca dónde se inserta (before/after/hijo). Sin botones nuevos.
4. **Bloques `{{ … }}`:** en la vista son texto plano resaltado; se mueven como bloque completo;
   nunca se parte un `{{ }}`. Dentro de `{{ range }}/{{ if }}/{{ with }}` la vista avisa
   "plantilla compartida"; no se asignan `data-dv` nuevos ni se toca el `.md` (`mdSkippedInRange`).
5. **El texto literal se queda literal** en HTML plano (no migra solo al `.md`; eso era del
   emmet y causó el #7). Las únicas claves nuevas del `.md` salen de `=var` en líneas emmet.
6. **Guardas intactas:** splice por offsets (resto del archivo byte-idéntico), plantillas
   balanceadas, `data-dv` único global en `layouts/**`, anti-traversal, 409 `fromTemplate`,
   409 `needsDv`, rootDv obsoleto → 404 sin fallback, render check post-apply con revert
   (v0.13.14).
7. **Tamaño del editor (fase 2b):** el panel es 360×600 (bien para CSS, corto para HTML). En la
   pestaña Estructura se ensancha (≈520 px, redimensionable arrastrando el borde, persistencia en
   localStorage). Se valida probando en la rama.

## Fases

- **Fase 1 — puente (rama actual):** `src/structure-html.js` (serializador HTML plano con
  offsets, expansión de líneas emmet inline, matching dv/class por splice) + `format:"html"` en
  `/structure` y `html` en `/structure-apply`. Tests en `test/structure-html.test.js`.
- **Fase 2 — panel:** pestaña Estructura pide `format:"html"`, muestra el HTML plano, Tab
  expande línea emmet vía `/emmet`, Aplicar envía `{ html }`; ancho ampliado (7); preview en
  vivo, wrap entre tokens, ⌘S aplica.
- **Fase 3 — E2E sobre osteo** (apuntando a la rama vía `file:` local; tras cambiar la ref:
  `rm -rf node_modules/openhugo-devtools package-lock.json && npm install`): casos duros —
  hero (partial icono, clases con `[ ]`), equipo (`{{ range }}` + `·`: apply sin tocar →
  byte-idéntico y web 200; borrar el `<img data-dv="46">` → `.md` intacto), contacto (tabla),
  insertar `sec` inline (dv nuevo global + marcador).
- **Fase 4 — cierre:** tests golden sobre los layouts reales de osteo (round-trip HTML plano),
  suite completa en verde (`npm test`), merge a master, tag v0.14.0, actualizar
  README/DECISIONS/CHANGELOG, osteo vuelve al tag.

## Para v0.15 (aparcado, no bloquea)

- IA en el panel (medium) que **propone** diffs sobre layout + `.md` (+ `assets/` para SVGs) y
  el usuario aplica con un clic pasando por las guardas deterministas; nunca escribe directo.
  Matiza la revocación de 2026-12-13 (entonces no existían dv global, 409 needsDv ni render
  check+revert). API key solo en el puente (localhost). Large en OpenCode para tareas grandes.
- Edición de SVGs desde `assets/` (hoy 409 `fromTemplate`).

## Restricciones que NO se tocan

- Nunca escribir en `content/**` desde un apply de layout salvo `=var` explícito en emmet
  inline fuera de range; render check + revert si Hugo falla.
- `data-dv` único global, nunca dentro de `range`/`if`/`with`; marcador `dv-next` como comentario
  Hugo, nunca `<!-- -->`.
- Guardados quirúrgicos (splice por offsets) con backup; nada de reescribir el archivo entero.
- Tests en verde antes de taggear; E2E sobre osteo antes de merge/push.

## Proyectos de referencia

- Web real: `/Users/javi/Documents/Hugo/osteo` (`:1313` con el bridge en `:3000` vía `npm run dev`).
- Esta herramienta: este repo (v0.13.15 base, 114 tests).
