/**
 * bridge.js — openhugo-devtools
 *
 * Puente local entre el Inspector Visual y los archivos de Hugo.
 * Endpoints: POST /save          { filePath, selector, index, newClasses, matchCount?, dv?, appendToTemplateClass? }
 *            v0.14.1 (loop-plantilla): matchCount>1 ⇒ se guarda en la plantilla del {{ range }}
 *            (respuesta trae loop:{expr,index,count}); appendToTemplateClass=true añade clases
 *            fijas junto a class="{{ … }}" (aplican a todo el bucle).
 *                                  → si el elemento no tiene data-dv (y no está en {{ range }}),
 *                                    se le fija automáticamente al guardar (assignedDv en la respuesta)
 *            POST /assign-id     { filePath, selector, index, dv? } → fija data-dv="N" en el layout
 *                                  (endpoint manual; el panel ya no lo usa: el dv se fija solo al guardar)
 *            POST /locate        { filePath, selector, index, dv?, matchCount? } → { file, inRange, loop?, … } (sólo lectura;
 *                                  inRange=true si el elemento está dentro de {{ range }}/{{ if }}/{{ with }};
 *                                  v0.14.1: loop={expr,index,count} si matchCount>1 y se resolvió a la plantilla del bucle)
 *            POST /delete        { filePath, selector, index, dv? }
 *            POST /insert-html   { filePath, selector, index, html, position?, dv? }
 *            POST /save-markdown { filePath, markdown }   (sólo .md dentro de content/, valida frontmatter)
 *            POST /undo-markdown  → restaura la última versión previa de un .md
 *            POST /emmet         { abbreviation }         → HTML expandido (snippets propios vía config;
 *                                                              soporta =variable → {{ .Params.… }} y alias)
 *            POST /structure     { filePath, selector, index, dv? } → emmet enriquecido de la SECCIÓN
 *                                                              del elemento (sin data-dv visible)
 *            POST /structure-apply { filePath, selector, index, dv?, rootDv?, abbreviation, contentFile? }
 *                                                            → reemplaza la sección en el layout, asigna
 *                                                              data-dv a raíces nuevas (tras ---) y crea las
 *                                                              variables nuevas en el .md de content/
 *            GET /content-list · GET /content-file?path=… · GET /content (editor) · GET /health
 *            GET /components      → [{ name, classes, usage }] leídos de los @utility del CSS
 *                                  de componentes (components.css en devtools.config.json,
 *                                  por defecto assets/css/main.css)
 *
 * CLASES COMPONENTE (v0.12.0): dentro de newClasses de /save se admite la
 * sintaxis `nombre(clases)` → crea/actualiza `@utility nombre { @apply …; }`
 * en el CSS de componentes y deja en el layout sólo `nombre`. Formas:
 *   nombre(px-6 py-2)      crea/actualiza el componente; layout: class="… nombre"
 *   nombre() / nombre(…)   sólo colapsa (el CSS no se toca)
 *   nombre(eliminar)       borra el @utility del CSS y quita la clase del elemento
 * La respuesta de /save trae `components` [{ name, action, classes?, usage }],
 * `savedClasses` (lo escrito en el class) y `cssFile`. Si falla la operación de
 * CSS no se escribe el layout (y viceversa: el layout sólo se escribe tras el CSS).
 *
 * Estrategia QUIRÚRGICA: localiza el elemento con cheerio + sourceCodeLocationInfo
 * (offsets de parse5) y reemplaza SOLO el atributo class en el texto original.
 *
 * Identificación estable (data-dv): cada elemento puede llevar data-dv="N",
 * N numérico único POR ARCHIVO y monotónico (max+1, nunca reutilizado). Si el
 * payload trae dv, se localiza SIEMPRE por data-dv (en el archivo pedido y
 * luego en todo layouts/**) y NUNCA se hace fallback al selector posicional: una
 * ref con dv que ya no existe da 404 alto y claro. Sin dv, se usa el selector
 * tag:nth-child(n) como hasta ahora.
 *
 * Fallbacks del selector:
 *  - Si el selector exacto no existe (p. ej. article:nth-child(3) dentro de un
 *    {{ range }} que en el archivo es una sola plantilla), se reintenta
 *    colapsando los :nth-child(n>1).
 *  - Si el archivo indicado no lo contiene, se busca en TODO layouts/**
 *    (partials incluidos) y se edita el primer archivo que lo tenga.
 *
 * Guardas data-dv: duplicado en un archivo → 400; elemento dentro de
 * {{ range }}/{{ if }}/{{ with }} → no se le asigna id estático (se repetiría
 * en el DOM), se marca inRange=true.
 */

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const cheerio = require('cheerio');
const { expandEmmet } = require('./emmet.js');
const { listContentFiles, validateMarkdown } = require('./content.js');
const {
  DEFAULT_VAR_ALIASES,
  preprocessAbbreviation,
  postprocessHtml,
  findSectionRoot,
  serializeRoot,
  countClasses,
  splitSections,
  matchDvIntoFragment,
  tplCounts,
  templatesBalanced,
  dotExprInsideBlock,
  insertVarsIntoMarkdown
} = require('./structure.js');
const {
  serializeRootHtml,
  expandInlineEmmet,
  matchDvSplice
} = require('./structure-html.js');
const {
  parseComponentTokens,
  findUtilityBlocks,
  listComponents,
  upsertComponent,
  removeComponent,
  bracesBalanced,
  countClassUsageInHtml,
  detectTailwindVersion,
  supportsApplyInUtility
} = require('./components.js');

/** Info de la versión de Tailwind del proyecto (para avisar si @apply en @utility no compila, issue #3). */
function tailwindInfo(layoutsDir) {
  const version = detectTailwindVersion(path.dirname(layoutsDir));
  return { version, applyInUtility: supportsApplyInUtility(version) };
}

const TAILWIND_WARN = 'ATENCIÓN: tailwind v%s detectado — `@apply` dentro de `@utility` necesita Tailwind v4 (>= 4.0.0-alpha.20). Actualiza tailwindcss o define el componente a mano con propiedades CSS directas; si no, el componente no saldrá en el build de producción (npm run build).';

const HOST = '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');

/* ------------------------------------------------------------------ */
/* Utilidades                                                         */
/* ------------------------------------------------------------------ */

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function resolveLayoutFile(filePath, layoutsDir) {
  let rel = filePath.replace(/^[/\\]+/, '');
  if (rel.startsWith('layouts/')) rel = rel.slice('layouts/'.length);

  const candidate = path.resolve(layoutsDir, rel);
  const relative = path.relative(layoutsDir, candidate);

  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return null;
  }
  return candidate;
}

/** Lista recursiva de archivos .html dentro de layoutsDir */
function listLayoutFiles(layoutsDir) {
  const out = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.html')) out.push(full);
    }
  })(layoutsDir);
  return out.sort();
}

/** Nombres de partials referenciados: {{ partial "x" … }}, {{ partialCached "x" … }}, {{ template "x" … }} */
function partialsReferencedIn(html) {
  const names = [];
  const re = /\{\{-?\s*(?:partial|partialCached|template)\s+"([^"]+)"/g;
  let m;
  while ((m = re.exec(String(html))) !== null) names.push(m[1]);
  return names;
}

/**
 * v0.13.9 (issue #1): archivos de la PÁGINA pedida, en orden de uso — el layout mismo,
 * sus partials ({{ partial "…" }}, transitivo con límite de profundidad y guard de
 * ciclos) y baseof.html. Con home compuesta por partials (index.html sólo con
 * {{ partial … }}), un selector posicional sin data-dv debe caer en uno de aquí
 * ANTES que en cualquier otro archivo de layouts/** (antes caía en el partial
 * alfabéticamente anterior y /save escribía en el archivo equivocado).
 */
function pageLayoutCandidates(layoutsDir, absPath) {
  const seen = new Set();
  const out = [];
  const addFile = (f) => {
    if (!f || seen.has(f) || !fs.existsSync(f)) return;
    seen.add(f);
    out.push(f);
  };
  const baseof = path.join(layoutsDir, '_default', 'baseof.html');
  // BFS de partials desde `start` (transitivo ≤5 niveles, anti-traversal)
  const bfs = (start) => {
    const queue = [start];
    for (let depth = 0; queue.length && depth < 5; depth++) {
      const f = queue.shift();
      let html;
      try { html = fs.readFileSync(f, 'utf8'); } catch { continue; }
      for (const name of partialsReferencedIn(html)) {
        let rel = name.endsWith('.html') ? name : name + '.html';
        const p = path.resolve(layoutsDir, 'partials', rel);
        if (path.relative(layoutsDir, p).startsWith('..')) continue; // anti-traversal
        if (!seen.has(p)) { addFile(p); queue.push(p); }
      }
    }
  };
  addFile(absPath);
  bfs(absPath);
  // v0.16.0 (rama estructura-fiable): baseof también se expande (header/footer se
  // llaman desde ahí); baseof queda al FINAL como hasta ahora, sus partials antes.
  if (fs.existsSync(baseof) && !seen.has(baseof)) {
    bfs(baseof);
    addFile(baseof);
  }
  return out;
}

/**
 * Siguiente data-dv libre con unicidad GLOBAL en layouts/** (issue #1, propuesta 3):
 * max del nextDvId (marcador + max dv) de TODOS los archivos. Así el auto-assign de
 * /save nunca elige un número que ya exista en otro partial (antes la unicidad era
 * sólo por archivo y el locate por dv quedaba ambiguo entre partials).
 */
function nextDvIdGlobal(layoutsDir) {
  let next = 1;
  for (const f of listLayoutFiles(layoutsDir)) {
    let html;
    try { html = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const n = parseInt(nextDvId(html), 10);
    if (Number.isFinite(n) && n > next) next = n;
  }
  return String(next);
}

/** Marca el dv-next del archivo al menos en chosen+1 (para no reutilizar el id global). */
function withDvNextMarkerAtLeast(html, chosen) {
  const n = Math.max(parseInt(nextDvId(html), 10), parseInt(chosen, 10) + 1);
  return withDvNextMarker(html, n);
}

/** Ruta del CSS de componentes relativa a la raíz del proyecto (para mensajes/respuestas). */
function cssRelPath(layoutsDir, componentsCss) {
  return path.relative(path.dirname(layoutsDir), componentsCss).split(path.sep).join('/');
}

/**
 * Cuántos elementos de layouts/** llevan `name` como token entero de class.
 * override: { file, html } para contar con el contenido NUEVO del archivo que
 * se acaba de editar (en lugar de releerlo de disco).
 */
function countClassUsage(layoutsDir, name, override) {
  let count = 0;
  for (const file of listLayoutFiles(layoutsDir)) {
    let html;
    if (override && override.file === file) html = override.html;
    else {
      try { html = fs.readFileSync(file, 'utf8'); } catch { continue; }
    }
    count += countClassUsageInHtml(html, name);
  }
  return count;
}

/**
 * Variantes del selector para localizar la PLANTILLA cuando el DOM tiene
 * repeticiones por {{ range }}: primero el exacto, luego sin nth-child>1,
 * luego todo nth-child → (1).
 */
function selectorVariants(selector) {
  // Bases por tratamiento de los :nth-child (v0.14.1: también se recortan padres de
  // CADA base, no sólo del original — si no, "div > a:nth-child(2)" nunca prueba "a").
  const bases = [selector];
  const noBigNth = selector.replace(/:nth-child\(([2-9]\d*)\)/g, '');
  if (noBigNth !== selector) bases.push(noBigNth);
  const allFirst = selector.replace(/:nth-child\(\d+\)/g, ':nth-child(1)');
  if (allFirst !== selector && !bases.includes(allFirst)) bases.push(allFirst);
  const noNth = selector.replace(/:nth-child\(\d+\)/g, '');
  if (!bases.includes(noNth)) bases.push(noNth);
  const variants = [];
  for (const base of bases) {
    if (!variants.includes(base)) variants.push(base);
    // El camino puede cruzar archivos (main/partials en baseof.html, contenido en la
    // página): probar también recortando padres por la izquierda ("div > section > div"
    // → "section > div" → "div"), de más específico a menos.
    const parts = base.split(' > ');
    for (let i = 1; i < parts.length; i++) {
      const v = parts.slice(i).join(' > ');
      if (!variants.includes(v)) variants.push(v);
    }
  }
  return variants;
}

/**
 * Rangos [start, end) de TODO constructo {{ … }} del archivo (plantillas y también
 * comentarios Hugo, que parse5 puede confundir con HTML si llevan tags dentro).
 * Sirve para detectar nodos que parse5 ha "visto" DENTRO de un string (p. ej. el
 * <svg> de un printf, de un comentario Hugo o de `{{ $svg.Content | safeHTML }}`
 * servido desde assets/): esos nodos no están escritos literalmente en el layout
 * y no se pueden editar con splice (issue #5).
 */
function templateRanges(html) {
  const ranges = [];
  // comentarios Hugo PRIMERO (pueden llevar {{ … }} dentro, p. ej. la cabecera de
  // icono.html: un <svg> dentro del comentario tampoco es editable)
  const cRe = /\{\{-?\s*\/\*[\s\S]*?\*\/\s*-?\s*\}\}/g;
  let m;
  while ((m = cRe.exec(html)) !== null) ranges.push([m.index, m.index + m[0].length]);
  const tRe = /\{\{-?[\s\S]*?-?\}\}/g;
  while ((m = tRe.exec(html)) !== null) {
    const s = m.index, e = m.index + m[0].length;
    if (ranges.some(([a, b]) => s >= a && e <= b)) continue; // dentro de un comentario Hugo
    ranges.push([s, e]);
  }
  return ranges.sort((a, b) => a[0] - b[0]);
}

const offsetInRanges = (ranges, off) => ranges.some(([a, b]) => off >= a && off < b);

const FROM_TEMPLATE_HINT = 'El nodo no está escrito literalmente en el layout (viene de una plantilla {{ … }}, p. ej. un <svg> servido desde assets/ vía partial con resources.Get). Edita el asset a mano (assets/icons/….svg) o selecciona el contenedor con data-dv (el svg hereda tamaño/color por currentColor).';

/**
 * Localiza el nodo en un HTML dado probando variantes del selector.
 * opts.onlyInRange (v0.14.1): sólo acepta matches dentro de {{ range }}/{{ if }}/{{ with }}
 * (isInRange) o en un archivo cuyo llamador está en un bucle (opts.fileRangeExpr, partial
 * invocado dentro de {{ range }}). Devuelve además inRangeEffective y loopExpr.
 */
function locateInHtml(html, selector, index, opts) {
  opts = opts || {};
  const $ = cheerio.load(html, { xmlMode: false, decodeEntities: false, sourceCodeLocationInfo: true }, false);
  const tRanges = templateRanges(html);
  let rejected = null;
  // v0.14.1: opts.variant fuerza una única variante (findLoopTarget itera variantes en
  // el bucle externo para que la más específica gane en cualquier archivo antes que
  // los recortes de padres caigan en otro partial con el mismo tag dentro de un range).
  const variants = opts.variant ? [opts.variant] : selectorVariants(selector);
  for (const variant of variants) {
    let $t;
    try { $t = $(variant).eq(index); } catch { continue; }
    if ($t.length > 0) {
      const node = $t.get(0);
      if (node.sourceCodeLocation && node.sourceCodeLocation.startTag) {
        const off = node.sourceCodeLocation.startTag.startOffset;
        // v0.13.8 (issue #5): match dentro de {{ … }} → no es HTML real del layout; se rechaza
        if (offsetInRanges(tRanges, off)) {
          if (!rejected) rejected = { usedSelector: variant };
          continue;
        }
        const inRange = isInRange(html, off);
        const inRangeEffective = inRange || !!opts.fileRangeExpr;
        if (opts.onlyInRange && !inRangeEffective) continue; // v0.14.1: se busca la plantilla del bucle
        return {
          node,
          usedSelector: variant,
          inRange,
          inRangeEffective,
          loopExpr: enclosingRangeExpr(html, off) || opts.fileRangeExpr || null
        };
      }
    }
  }
  return rejected ? { rejected: true, usedSelector: rejected.usedSelector } : null;
}

/**
 * v0.14.6: cuántos matches de `variant` caen dentro de un bloque {{ range }}/{{ with }}
 * del archivo (= matches por item de la plantilla del bucle). Con k se reparte el índice
 * global del DOM (g) en índice de item (floor(g/k)) y posición dentro de la plantilla
 * (g % k): el :nth-child del DOM no existe en el código, pero la posición relativa dentro
 * del item sí distingue hermanos idénticos de la plantilla (dos <div> en el article).
 */
/**
 * v0.15.0: matches de `variant` dentro de un bloque {{ range }}/{{ with }} del archivo,
 * en orden, con su índice intra-plantilla (0..k-1), tag y las {{ … }} que contiene el nodo.
 * Sirven de "anchors" semánticos: dentro de un bucle la identidad estable de un nodo es su
 * contenido (p. ej. {{ .bio }}), no su posición.
 */
function listVariantInRange(html, variant) {
  const out = [];
  try {
    const $ = cheerio.load(html, { xmlMode: false, decodeEntities: false, sourceCodeLocationInfo: true }, false);
    const tRanges = templateRanges(html);
    $(variant).each((_, node) => {
      const loc = node.sourceCodeLocation;
      const startTag = loc && loc.startTag;
      if (!startTag) return;
      if (offsetInRanges(tRanges, startTag.startOffset)) return; // dentro de {{ … }}: no es HTML real
      if (!isInRange(html, startTag.startOffset)) return;
      const end = (loc.endOffset != null) ? loc.endOffset : (loc.endTag ? loc.endTag.endOffset : startTag.endOffset);
      const seg = html.slice(startTag.startOffset, Math.max(end, startTag.endOffset));
      const tpls = [...seg.matchAll(/\{\{-?[\s\S]*?-?\}\}/g)].map(m => m[0].replace(/\s+/g, ' ').trim());
      out.push({ intra: out.length, tag: (node.tagName || '').toLowerCase(), tpls, node });
    });
  } catch { /* selector inválido: lista vacía */ }
  return out;
}

function countVariantInRange(html, variant) {
  return listVariantInRange(html, variant).length;
}

/**
 * v0.14.1 (rama loop-plantilla): busca la plantilla de un bucle en TODA la página con
 * prioridad por especificidad del selector — primero se prueba la variante completa
 * (con/sin nth-child colapsados) en todos los archivos, y sólo después los recortes de
 * padres. Así un selector con data-dv de ancestros ancla al archivo correcto aunque otro
 * partial (orden anterior) tenga el mismo tag dentro de su propio {{ range }}.
 * Devuelve { file, html, found } o null.
 */
function locateLoopInPage(layoutsDir, pageCandidates, selector, index, rangeCallers) {
  const htmls = new Map();
  for (const file of pageCandidates) {
    try { htmls.set(file, fs.readFileSync(file, 'utf8')); } catch { /* sin leer */ }
  }
  // v0.14.3: si el selector trae [data-dv=…] en algún ancestro, las variantes que tiren
  // esos ATRIBUTOS (el nth del dv se ignora: es posicional del DOM, no del archivo) sólo
  // se prueban en partials llamados dentro de un bucle (fileRangeExpr): ahí el tag vive
  // en otro archivo y no puede anclarse por el dv del llamador (caso boton-cta en el hero).
  const dvAttrs = [...new Set([...String(selector).matchAll(/\[data-dv=[^\]]+\]/g)].map(m => m[0]))];
  for (const variant of selectorVariants(selector)) {
    const keepDv = !dvAttrs.length || dvAttrs.every(d => variant.includes(d));
    const hits = [];
    for (const file of pageCandidates) {
      const html = htmls.get(file);
      if (!html) continue;
      const callerExpr = rangeCallers.get(file) || null;
      if (!keepDv && !callerExpr) continue;
      const found = locateInHtml(html, variant, index, { onlyInRange: true, fileRangeExpr: callerExpr, variant });
      if (found && found.rejected) continue;
      if (found && found.node) hits.push({ file, html, found });
    }
    // v0.14.1: una misma variante que matchea dentro de bucles de VARIOS archivos sin
    // data-dv de ancestro es AMBIGUA — no elegir el primero (podría ser el bucle malo).
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) return { ambiguous: hits.map(h => h.file) };
  }
  return null;
}

/**
 * v0.14.1 (rama loop-plantilla): localiza la PLANTILLA de un bucle — el match del
 * selector que quede dentro de un {{ range }}/{{ with }} de la página, o en un partial
 * invocado dentro de uno. Devuelve { file, html, node, usedSelector, inRange:true,
 * loop:{ expr, index, count } } o null si no hay ninguna plantilla de bucle.
 */
function findLoopTarget(layoutsDir, absPath, selector, index, matchCount, loopIndex, intraOverride) {
  const pageCandidates = pageLayoutCandidates(layoutsDir, absPath);
  const callers = partialRangeCallers(layoutsDir, pageCandidates);
  const hit = locateLoopInPage(layoutsDir, pageCandidates, selector, index, callers);
  if (!hit) return null;
  if (hit.ambiguous) return { loopAmbiguous: hit.ambiguous }; // varios bucles matchean la misma variante
  // v0.14.6: índice global del DOM (g = loopIndex) → (item, posición dentro de la plantilla).
  // k = matches de la variante sin nth dentro del {{ range }} del archivo (= por item).
  // v0.15.0: intraOverride (el panel lo manda cuando el usuario elige un anchor a mano)
  // prima sobre g % k; se devuelve loop.anchors con los {{ … }} de cada nodo del item.
  const g = Number.isInteger(loopIndex) ? loopIndex : (Number.isInteger(index) ? index : 0);
  const noNthVariant = hit.found.usedSelector.replace(/:nth-child\(\d+\)/g, '');
  const inRangeList = listVariantInRange(hit.html, noNthVariant);
  const k = inRangeList.length;
  let node = hit.found.node;
  let itemIndex = g;
  let itemCount = matchCount;
  let intra = 0;
  if (k > 1) {
    intra = Number.isInteger(intraOverride)
      ? Math.min(Math.max(intraOverride, 0), k - 1)
      : ((g % k) + k) % k;
    itemIndex = Math.floor(g / k);
    itemCount = Math.max(1, Math.round(matchCount / k));
    let refind = locateInHtml(hit.html, hit.found.usedSelector, intra, {
      onlyInRange: true,
      fileRangeExpr: callers.get(hit.file) || null,
      variant: hit.found.usedSelector
    });
    if ((!refind || !refind.node) && noNthVariant !== hit.found.usedSelector) {
      refind = locateInHtml(hit.html, noNthVariant, intra, {
        onlyInRange: true,
        fileRangeExpr: callers.get(hit.file) || null,
        variant: noNthVariant
      });
    }
    if (refind && refind.node) node = refind.node;
  }
  const loop = { expr: hit.found.loopExpr, index: itemIndex, count: itemCount };
  if (k > 1) {
    // v0.15.0: dentro del bucle con hermanos idénticos, exponer el intra elegido y los
    // anchors semánticos ({{ … }}) de cada nodo del item para que el panel los muestre
    loop.intra = intra;
    loop.anchors = inRangeList.map(a => ({ intra: a.intra, tag: a.tag, tpls: a.tpls }));
  }
  return {
    file: hit.file,
    html: hit.html,
    node,
    usedSelector: hit.found.usedSelector,
    inRange: true,
    loop
  };
}

/* ------------------------------------------------------------------ */
/* Identificación estable por data-dv (id numérico único por archivo) */
/* ------------------------------------------------------------------ */

const DV_ATTR = 'data-dv';
// Marcador persistente por archivo: el siguiente id libre NUNCA se reutiliza,
// aunque se borre el elemento que tenía el número más alto. Vive como COMENTARIO
// HUGO {{/* ... */}} (nunca se renderiza) y es auditable con grep.
// OJO: como comentario HTML <!-- --> rompía las plantillas {{ define }}: el texto
// literal fuera del bloque define hace que Hugo ya no envuelva con baseof.html y
// la página queda en blanco. Por eso siempre comentario Hugo, nunca HTML.
const DV_NEXT_RE = /\{\{-?\s*\/\*\s*openhugo-devtools:dv-next=(\d+)\s*\*\/\s*-?\s*\}\}/;
// Marcador antiguo (comentario HTML) — sólo se lee para migrar; nunca se escribe.
const DV_NEXT_LEGACY_RE = /<!--\s*openhugo-devtools:dv-next=(\d+)\s*-->/;

/** Quita los comentarios Hugo antes de contar aperturas {{ }} (la guarda de plantillas). */
function stripHugoComments(s) {
  return s.replace(/\{\{-?\s*\/\*[\s\S]*?\*\/\s*-?\s*\}\}/g, '');
}

/** Todos los valores de data-dv presentes en el HTML, en orden de aparición. */
function dvValues(html) {
  const re = /data-dv\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  const out = [];
  let m;
  while ((m = re.exec(html)) !== null) out.push(m[1] !== undefined ? m[1] : m[2]);
  return out;
}

/**
 * Siguiente id libre: max(marcador dv-next, max data-dv existente + 1).
 * Nunca reutiliza un número de un elemento borrado (el marcador sobrevive al borrado).
 */
function nextDvId(html) {
  let next = 1;
  const marker = html.match(DV_NEXT_RE) || html.match(DV_NEXT_LEGACY_RE);
  if (marker) next = parseInt(marker[1], 10);
  for (const v of dvValues(html)) {
    const n = parseInt(v, 10);
    if (Number.isFinite(n) && n >= next) next = n + 1;
  }
  return String(next);
}

/**
 * Escribe/actualiza el marcador dv-next como comentario Hugo (nunca se renderiza).
 * Colocación: si el archivo empieza con {{ define ... }}, el marcador va DENTRO
 * del bloque (justo tras esa primera línea) — el texto literal fuera del bloque
 * rompería el envoltorio baseof. Si no, va al final del archivo.
 * Un marcador antiguo en comentario HTML se elimina (migración).
 */
function withDvNextMarker(html, next) {
  const marker = `{{/* openhugo-devtools:dv-next=${next} */}}`;
  html = html.replace(/<!--\s*openhugo-devtools:dv-next=\d+\s*-->\s*/g, ''); // legacy fuera
  if (DV_NEXT_RE.test(html)) return html.replace(DV_NEXT_RE, marker);
  const defineLine = html.match(/^(\s*\{\{-?\s*define\b[^\n]*\n)/);
  if (defineLine) {
    const at = defineLine[1].length;
    return html.slice(0, at) + marker + '\n' + html.slice(at);
  }
  return html.replace(/\s*$/, '') + '\n' + marker + '\n';
}

/** Devuelve el primer data-dv que aparezca más de una vez en el archivo, o null. */
function duplicateDv(html) {
  const counts = Object.create(null);
  for (const v of dvValues(html)) counts[v] = (counts[v] || 0) + 1;
  return Object.keys(counts).find(k => counts[k] > 1) || null;
}

/** Un dv válido es corto y seguro para montar selectores CSS: [A-Za-z0-9_-]{1,64}. */
function isDvValid(dv) {
  return /^[A-Za-z0-9_-]{1,64}$/.test(String(dv));
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * ¿Hay aperturas de bloque Hugo ({{ range }}/{{ if }}/{{ with }}) sin su {{ end }}
 * antes de startOffset? Sirve para marcar inRange y para NO asignar data-dv
 * estático a elementos que se repiten en el DOM renderizado.
 */
function isInRange(html, startOffset) {
  const prefix = html.slice(0, startOffset);
  const openers = (prefix.match(/\{\{-?\s*(range|if|with)\b/g) || []).length;
  const closers = (prefix.match(/\{\{-?\s*end\s*-?\}\}/g) || []).length;
  return openers > closers;
}

/**
 * v0.14.1 (rama loop-plantilla): expresión del {{ range … }}/{{ with … }} más interno
 * que envuelve a `offset` (null si no hay ninguno abierto). Sirve para etiquetar la
 * plantilla compartida de un bucle (p. ej. "$hero.botones" de {{ range $hero.botones }}).
 */
function enclosingRangeExpr(html, offset) {
  const re = /\{\{-?\s*(range|with|if|block|define)\b([\s\S]*?)-?\}\}|\{\{-?\s*end\s*-?\}\}/g;
  const stack = [];
  let m;
  while ((m = re.exec(html)) !== null) {
    if (m.index >= offset) break;
    if (m[1]) stack.push({ kw: m[1], expr: (m[2] || '').trim() });
    else stack.pop();
  }
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i].kw === 'range' || stack[i].kw === 'with') return stack[i].expr;
  }
  return null;
}

/**
 * v0.14.1: mapa partial → expr del {{ range }}/{{ with }} que lo invoca. Un partial
 * llamado dentro de un bucle (p. ej. boton-cta.html dentro de {{ range $hero.botones }})
 * hereda "inRange": sus nodos se repiten en el DOM aunque dentro del partial no haya
 * ningún bloque abierto.
 */
function partialRangeCallers(layoutsDir, candidateFiles) {
  const map = new Map();
  const re = /\{\{-?\s*(?:partial|partialCached|template)\s+"([^"]+)"/g;
  for (const f of candidateFiles) {
    let html;
    try { html = fs.readFileSync(f, 'utf8'); } catch { continue; }
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(html)) !== null) {
      const expr = enclosingRangeExpr(html, m.index);
      if (!expr) continue;
      let rel = m[1].endsWith('.html') ? m[1] : m[1] + '.html';
      const p = path.resolve(layoutsDir, 'partials', rel);
      const relToRoot = path.relative(layoutsDir, p);
      if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) continue; // anti-traversal
      if (!map.has(p)) map.set(p, expr);
    }
  }
  return map;
}

/**
 * v0.14.1 (rama loop-plantilla): añade clases FIJAS a un atributo class que es plantilla
 * Hugo: class="{{ $b.clase }}" + "px-4" → class="{{ $b.clase }} px-4". Las llaves no
 * se tocan (la guarda de plantillas cuenta {{ intacto). Devuelve el atributo nuevo o
 * null si no se puede.
 */
function appendToTemplateClassAttr(origAttrText, extraClasses) {
  const m = String(origAttrText || '').match(/^(\s*class\s*=\s*)(["'])([\s\S]*)\2\s*$/);
  if (!m) return null;
  if (!m[3].includes('{{')) return null; // sólo sirve para class con plantilla Hugo
  const extra = String(extraClasses || '').replace(/"/g, '&quot;').trim();
  if (!extra) return null;
  const sep = m[3].trim() ? ' ' : '';
  return m[1] + m[2] + m[3] + sep + extra + m[2];
}

/** Localiza el binario `hugo` en el PATH (o null). */
function whichHugo() {
  const exts = process.platform === 'win32' ? String(process.env.PATHEXT || '.EXE').split(';') : [''];
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, 'hugo' + ext.toLowerCase());
      try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* siguiente */ }
    }
  }
  return null;
}

const HUGO_CONFIG_FILES = ['hugo.toml', 'hugo.yaml', 'hugo.yml', 'config.toml', 'config.yaml'];

/**
 * v0.13.14 (issue #7): render check — compila el proyecto a un dir temporal.
 * Devuelve { ok:true } o { ok:false, error } con la primera línea de error de Hugo.
 */
function hugoRenderCheck(projectRoot, hugoBin) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'openhugo-render-'));
  try {
    // v0.18.0 (rama estructura-avisos): SIN --quiet — con --quiet Hugo no imprime el
    // error real y sólo se ve "hugo terminó con código 1". Sin --quiet imprime
    // "ERROR error building site: "archivo:línea": ... undefined variable "$x""
    const r = spawnSync(hugoBin, ['--destination', tmp], { cwd: projectRoot, encoding: 'utf8', timeout: 30000 });
    if (r.error) return { ok: false, error: 'no se pudo ejecutar hugo: ' + r.error.message };
    if (r.status !== 0) {
      const log = String(r.stderr || '') + '\n' + String(r.stdout || '');
      const line = log.split('\n').map(l => l.trim()).find(l => /error|failed|panic/i.test(l))
        || ('hugo terminó con código ' + r.status);
      return { ok: false, error: line };
    }
    return { ok: true };
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* tmp */ }
  }
}

/** Localiza un nodo por data-dv con cheerio+offsets. null si no está; { ambiguous } si hay varios. */
function locateByDvId(html, dv) {
  const $ = cheerio.load(html, { xmlMode: false, decodeEntities: false, sourceCodeLocationInfo: true }, false);
  let $t;
  try { $t = $(`[${DV_ATTR}="${dv}"]`); } catch { return null; }
  if ($t.length === 0) return null;
  if ($t.length > 1) return { ambiguous: $t.length };
  const node = $t.get(0);
  if (node.sourceCodeLocation && node.sourceCodeLocation.startTag) return { node };
  return null;
}

/**
 * Localización por data-dv dentro de UN archivo:
 * - { dup } si hay algún data-dv duplicado en el archivo (hay que corregirlo antes)
 * - { rootTag } para <body>/<html> con ese dv (regex; parse5 no crea esos nodos en modo fragmento)
 * - { node, usedDv, inRange } si lo encuentra
 * - null si no está
 */
function locateByDvInFile(html, dv) {
  const dup = duplicateDv(html);
  if (dup) return { dup };
  for (const tag of ['body', 'html']) {
    const re = new RegExp('<' + tag + '\\b[^>]*' + DV_ATTR + '\\s*=\\s*["\']' + escapeRegExp(dv) + '["\']', 'i');
    if (re.test(html)) return { rootTag: tag, usedDv: dv, inRange: false };
  }
  const found = locateByDvId(html, dv);
  if (!found) return null;
  if (found.ambiguous) return { ambiguous: found.ambiguous };
  const loc = found.node.sourceCodeLocation;
  const startOffset = loc.startTag ? loc.startTag.startOffset : (loc.startOffset || 0);
  return { node: found.node, usedDv: dv, inRange: isInRange(html, startOffset) };
}

/** Splice del atributo data-dv en el start tag del nodo (lo inserta o lo reemplaza). */
function spliceDvAttr(html, node, dv) {
  const loc = node.sourceCodeLocation;
  if (!loc || !loc.startTag) return null;
  const attr = `${DV_ATTR}="${dv}"`;
  const attrLoc = loc.attrs && loc.attrs[DV_ATTR];
  if (attrLoc) {
    return html.slice(0, attrLoc.startOffset) + attr + html.slice(attrLoc.endOffset);
  }
  const insertAt = loc.startTag.startOffset + 1 + node.tagName.length;
  return html.slice(0, insertAt) + ' ' + attr + html.slice(insertAt);
}

/** Igual que spliceDvAttr pero para <body>/<html> (regex, como spliceRootTag). */
function spliceDvAttrRoot(html, tag, dv) {
  const tagRe = new RegExp('<(' + tag + ')\\b[^>]*>', 'i');
  const m = html.match(tagRe);
  if (!m) return null;
  const tagStr = m[0];
  const attrRe = /data-dv\s*=\s*("[^"]*"|'[^']*')/i;
  const attr = `${DV_ATTR}="${dv}"`;
  const newTag = attrRe.test(tagStr)
    ? tagStr.replace(attrRe, attr)
    : tagStr.replace(/>$/, ' ' + attr + '>');
  return html.slice(0, m.index) + newTag + html.slice(m.index + tagStr.length);
}

/**
 * Asigna data-dv a los nodos raíz de un fragmento HTML nuevo que no lo tengan.
 * Devuelve { html, assigned: [...] }. Si ningún nodo raíz necesita id, devuelve
 * el fragmento intacto (sin re-serializar con cheerio).
 */
function assignDvToFragment(fragment, firstId) {
  const $f = cheerio.load(fragment, { xmlMode: false, decodeEntities: false }, false);
  const roots = $f.root().children().toArray().filter(el => el.type === 'tag');
  const existing = dvValues(fragment);
  let next = parseInt(firstId, 10);
  for (const v of existing) {
    const n = parseInt(v, 10);
    if (Number.isFinite(n) && n >= next) next = n + 1;
  }
  const missing = roots.filter(el => !el.attribs[DV_ATTR]);
  if (missing.length === 0) return { html: fragment, assigned: existing };
  const assigned = [...existing];
  for (const el of missing) {
    $f(el).attr(DV_ATTR, String(next));
    assigned.push(String(next));
    next++;
  }
  return { html: $f.html(), assigned };
}

/**
 * v0.16.0 (rama estructura-fiable): asigna data-dv a TODOS los tags del archivo que
 * no lo tengan y estén fuera de {{ range }}/{{ if }}/{{ with }} (no se repetirían en
 * el DOM) y fuera de cualquier {{ … }} (strings: assets servidos vía partial, printf…).
 * Devuelve { html, assigned: [{ dv, tag, line }] } SIN escribir. Los ids salen de
 * firstDvGlobal con unicidad global (nextDvIdGlobal) y el marcador avanza.
 */
function assignAllDvInHtml(html, firstDvGlobal) {
  const $ = cheerio.load(html, { xmlMode: false, decodeEntities: false, sourceCodeLocationInfo: true }, false);
  const tRanges = templateRanges(html);
  const used = new Set(dvValues(html));
  let next = parseInt(firstDvGlobal, 10);
  if (!Number.isFinite(next)) next = 1;
  const claim = () => {
    while (used.has(String(next))) next++;
    const v = String(next);
    used.add(v);
    next++;
    return v;
  };
  const nodes = $.root().find('*').toArray().filter(el => el.type === 'tag');
  const edits = [];
  const assigned = [];
  for (const el of nodes) {
    if (el.attribs && el.attribs[DV_ATTR]) continue;
    const loc = el.sourceCodeLocation;
    if (!loc || !loc.startTag) continue;
    const off = loc.startTag.startOffset;
    if (offsetInRanges(tRanges, off)) continue; // dentro de {{ … }}
    if (isInRange(html, off)) continue;           // dentro de range/if/with
    const dv = claim();
    const insertAt = off + 1 + el.tagName.length;
    edits.push({ from: insertAt, to: insertAt, text: ` ${DV_ATTR}="${dv}"` });
    assigned.push({ dv, tag: (el.tagName || '').toLowerCase(), line: html.slice(0, off).split('\n').length });
  }
  edits.sort((a, b) => b.from - a.from);
  let out = html;
  for (const e of edits) out = out.slice(0, e.from) + e.text + out.slice(e.to);
  if (assigned.length) {
    out = withDvNextMarkerAtLeast(out, String(Math.max(...assigned.map(a => Number(a.dv)))));
  }
  return { html: out, assigned };
}

/** Caso especial <body>/<html>: regex sobre el texto (parse5 no crea nodo en modo fragmento). */
function spliceRootTag(html, tag, classAttr) {
  const tagRe = new RegExp('<(' + tag + ')\\b[^>]*>', 'i');
  const m = html.match(tagRe);
  if (!m) return null;
  const tagStr = m[0];
  const classRe = /class\s*=\s*("[^"]*"|'[^']*')/i;
  const newTag = classRe.test(tagStr)
    ? tagStr.replace(classRe, classAttr)
    : tagStr.replace(/>$/, ' ' + classAttr + '>');
  return html.slice(0, m.index) + newTag + html.slice(m.index + tagStr.length);
}

const CLASS_TPL_HINT = 'La clase de este elemento viene de una variable Hugo (class="{{ … }}"). No se puede editar desde el inspector: cámbiala en el .md de la página (content/…) o en la plantilla del {{ range }}.';

/** Texto crudo del atributo class del nodo ('' si no tiene). */
function classAttrText(html, node) {
  const loc = node && node.sourceCodeLocation;
  const a = loc && loc.attrs && loc.attrs.class;
  return a ? html.slice(a.startOffset, a.endOffset) : '';
}

/** v0.13.10 (issue #2): si el class del nodo es una plantilla {{ … }}, 500 con aviso claro (antes: genérico "cambiaría las plantillas Hugo"). */
function classTemplateGuard(html, node) {
  if (node && /\{\{/.test(classAttrText(html, node))) {
    return {
      error: 'Abortado: el atributo class de este elemento es una plantilla Hugo (class="{{ … }}"). Archivo no modificado.',
      hint: CLASS_TPL_HINT
    };
  }
  return null;
}

/** Aplica el splice del atributo class sobre el texto original usando offsets. */
function spliceClassAttr(html, node, classAttr) {
  const loc = node.sourceCodeLocation;
  const classLoc = loc.attrs && loc.attrs.class;
  if (classLoc) {
    return html.slice(0, classLoc.startOffset) + classAttr + html.slice(classLoc.endOffset);
  }
  const insertAt = loc.startTag.startOffset + 1 + node.tagName.length;
  return html.slice(0, insertAt) + ' ' + classAttr + html.slice(insertAt);
}

/**
 * Splice conjunto de data-dv + class en el start tag del nodo, sobre el texto
 * ORIGINAL y aplicando de derecha a izquierda (los offsets de parse5 son del
 * original; el splice de mayor offset no desplaza al de menor).
 * Sirve para fijar el id automáticamente al guardar clases (v0.10.0).
 */
function spliceDvAndClassAttr(html, node, dv, classAttr) {
  const loc = node.sourceCodeLocation;
  if (!loc || !loc.startTag) return null;
  const insertAt = loc.startTag.startOffset + 1 + node.tagName.length;
  const dvAttr = `${DV_ATTR}="${dv}"`;
  const classLoc = loc.attrs && loc.attrs.class;
  if (classLoc) {
    // class existe: reemplazarlo primero (offset mayor) y luego insertar data-dv
    const out = html.slice(0, classLoc.startOffset) + classAttr + html.slice(classLoc.endOffset);
    return out.slice(0, insertAt) + ' ' + dvAttr + out.slice(insertAt);
  }
  // ninguno existe: insertar ambos en la misma posición, data-dv primero
  return html.slice(0, insertAt) + ' ' + dvAttr + ' ' + classAttr + html.slice(insertAt);
}

/* ------------------------------------------------------------------ */
/* Contenido (archivos .md de content/)                               */
/* ------------------------------------------------------------------ */

/** Resuelve un filePath tipo "content/blog/x.md" dentro de contentDir. Bloquea traversal. */
function resolveContentFile(filePath, contentDir) {
  let rel = String(filePath || '').replace(/^[/\\]+/, '');
  if (rel.startsWith('content/')) rel = rel.slice('content/'.length);
  if (!rel.endsWith('.md')) return { error: 'Solo se pueden editar archivos .md de content/' };
  const candidate = path.resolve(contentDir, rel);
  const relative = path.relative(contentDir, candidate);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return { error: 'Path fuera de content/' };
  return { abs: candidate, rel: 'content/' + relative.split(path.sep).join('/') };
}

/** Elimina el nodo completo (startOffset..endOffset) del texto original. */
function deleteNode(html, node) {
  const loc = node.sourceCodeLocation;
  if (!loc || loc.startOffset == null || loc.endOffset == null) return null;
  return html.slice(0, loc.startOffset) + html.slice(loc.endOffset);
}

/**
 * Inserta un fragmento HTML alrededor/dentro del nodo usando offsets.
 * position: 'before' | 'after' | 'prepend' (dentro, al inicio) | 'append' (dentro, al final).
 */
function insertHtmlAt(html, node, fragment, position = 'append') {
  const loc = node.sourceCodeLocation;
  if (!loc || !loc.startTag) return null;
  let at, text;
  if (position === 'before') {
    at = loc.startOffset != null ? loc.startOffset : loc.startTag.startOffset;
    text = fragment + '\n';
  } else if (position === 'after') {
    at = loc.endOffset != null ? loc.endOffset : (loc.endTag ? loc.endTag.endOffset : loc.startTag.endOffset);
    text = '\n' + fragment;
  } else if (position === 'prepend') {
    at = loc.startTag.endOffset;
    text = fragment + '\n';
  } else { // append: dentro del elemento, antes del cierre
    at = loc.endTag ? loc.endTag.startOffset : loc.startTag.endOffset;
    text = '\n' + fragment;
  }
  if (at == null) return null;
  return html.slice(0, at) + text + html.slice(at);
}

/* ------------------------------------------------------------------ */
/* Endpoint POST /save                                                */
/*                                                                    */
/* Si el elemento no tiene data-dv y no está dentro de {{ range }},  */
/* al guardar se le fija automáticamente el siguiente id libre        */
/* (splice compuesto data-dv + class + marcador dv-next, una sola   */
/* escritura) y la respuesta trae assignedDv. Dentro de plantillas     */
/* compartidas sólo se guardan las clases (inRange: true).             */
/* ------------------------------------------------------------------ */

async function handleSave(req, res, layoutsDir, componentsCss) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido' });
  }

  const { filePath, selector, index, newClasses, dv } = body;
  const hasDv = dv !== undefined && dv !== null && String(dv).trim() !== '';
  const idx = Number.isInteger(index) ? index : 0;
  const matchCount = Number(body.matchCount || 1);
  // v0.14.1 (rama loop-plantilla): matchCount>1 en el DOM ⇒ probablemente hay un bucle;
  // se busca la plantilla del {{ range }}. v0.14.3: sólo si se encuentra (loopActive) se
  // restringe la escritura a ella; si no hay bucle se sigue el flujo normal (elemento
  // literal con hermanos: el :nth-child sí existe en el código).
  const loopHint = !hasDv && matchCount > 1;
  // v0.14.1: appendToTemplateClass=true permite añadir clases FIJAS junto a class="{{ … }}"
  // (p. ej. class="{{ $b.clase }}" → class="{{ $b.clase }} px-4"): aplican a todo el bucle.
  const appendTpl = body.appendToTemplateClass === true;

  if (!filePath || (!hasDv && typeof selector !== 'string') || typeof newClasses !== 'string') {
    return sendJson(res, 400, { ok: false, error: 'Faltan campos: filePath, (dv o selector), newClasses' });
  }
  if (hasDv && !isDvValid(dv)) {
    return sendJson(res, 400, { ok: false, error: 'data-dv inválido (solo [A-Za-z0-9_-], máx. 64 caracteres)' });
  }

  const absPath = resolveLayoutFile(filePath, layoutsDir);
  if (!absPath || !fs.existsSync(absPath)) {
    return sendJson(res, 404, { ok: false, error: `Archivo de layout no encontrado: ${filePath}` });
  }

  // "main > ..." solo si el archivo destino es un layout de contenido
  const cleanSelector = typeof selector === 'string'
    ? selector.replace(/^main(:nth-child\(\d+\))?\s*>\s*/, '')
    : '';

  // Clases componente (v0.12.0): `nombre(clases)` dentro de newClasses crea/actualiza
  // el @utility en el CSS de componentes y en el layout sólo queda `nombre`.
  // nombre(…)/nombre() = colapsar; nombre(eliminar|borrar|delete) = borrar el @utility
  // y quitar la clase del elemento. Si el parseo falla → 400 y no se toca nada.
  const parsed = parseComponentTokens(newClasses);
  if (parsed.error) {
    return sendJson(res, 400, { ok: false, error: parsed.error });
  }
  const layoutClasses = parsed.layoutTokens.join(' ');
  const compOps = parsed.ops;
  const classAttr = 'class="' + layoutClasses.replace(/"/g, '&quot;') + '"';
  // Los comentarios Hugo {{/* */}} no cuentan como plantillas (el marcador dv-next los usa)
  const countTemplates = (s) => (stripHugoComments(s).match(/\{\{/g) || []).length;

  // v0.14.1: si el class del nodo es plantilla {{ … }} y appendTpl=true, se añaden las
  // clases FIJAS tras la plantilla (class="{{ $b.clase }} px-4") en vez de abortar; las
  // llaves no se tocan, así que la guarda de plantillas pasa intacta.
  const effectiveClassAttr = (html, node) => {
    const guard = classTemplateGuard(html, node); // v0.13.10 (issue #2)
    if (!guard) return { attr: classAttr, guard: null, appended: false };
    if (!appendTpl) return { attr: null, guard };
    const app = appendToTemplateClassAttr(classAttrText(html, node), layoutClasses);
    if (!app) return { attr: null, guard };
    return { attr: app, guard: null, appended: true };
  };

  // 1) v0.13.9 (issue #1): sin dv, la ESCRITURA busca sólo en la página (layout pedido +
  //    sus partials + baseof); si el match sólo existe fuera → 409 needsDv (abajo).
  //    Con dv se sigue buscando en todo layouts/** (locate por dv, sin fallback a selector).
  const allFiles = listLayoutFiles(layoutsDir);
  const pageCandidates = hasDv ? [absPath] : pageLayoutCandidates(layoutsDir, absPath);
  let sawTemplate = null; // v0.13.8 (issue #5): match sólo dentro de {{ … }} (assets vía partial)
  // v0.14.1: partials llamados dentro de un {{ range }} heredan inRange (caso boton-cta en el hero)
  const rangeCallers = loopHint ? partialRangeCallers(layoutsDir, pageCandidates) : null;
  // v0.14.1: pre-búsqueda de la plantilla del bucle con prioridad por especificidad del
  // selector (variante más específica primero en TODOS los archivos de la página)
  const loopPre = loopHint ? locateLoopInPage(layoutsDir, pageCandidates, cleanSelector, idx, rangeCallers) : null;
  if (loopHint && loopPre && loopPre.ambiguous) {
    // v0.14.1: el selector sin data-dv de ancestro matchea en varios bucles → 409, nunca "el primero"
    const files = loopPre.ambiguous.map(f => path.relative(layoutsDir, f).split(path.sep).join('/'));
    return sendJson(res, 409, {
      ok: false,
      loopAmbiguous: true,
      files,
      error: `El selector "${cleanSelector}" matchea dentro de varios bucles (${files.join(', ')}) y no lleva data-dv de ancestro para desempatar. Recarga la página (el inspector incluye [data-dv] en el selector) o etiqueta el contenedor del bucle con data-dv="N". Nada modificado.`
    });
  }
  // v0.14.3: sólo hay "modo bucle" si de verdad se encontró la plantilla (loopPre.file)
  const loopActive = !!(loopHint && loopPre && loopPre.file);
  let candidates = hasDv
    ? [absPath, ...allFiles.filter(f => f !== absPath)]
    : (loopActive ? [loopPre.file] : pageCandidates);
  // v0.16.0 (rama estructura-fiable): si el selector trae [data-dv="N"] de ancestro,
  // anclar el ARCHIVO a ese dv (único global) — las variantes recortadas del selector
  // escribían en otro partial (p. ej. un div del footer aterrizaba en hero.html).
  if (!hasDv && !loopActive) {
    const anc = dvAncestorOf(cleanSelector);
    if (anc) {
      const anchored = locateUnderAncestorDv(layoutsDir, absPath, cleanSelector, anc, idx, true);
      if (anchored && anchored.error) {
        return sendJson(res, anchored.status, { ok: false, error: anchored.error, ...(anchored.needsDv ? { needsDv: true } : {}) });
      }
      if (anchored && anchored.file) candidates = [anchored.file];
    }
  }
  let loopInfo = null; // v0.14.1: { expr, index, count } cuando el guardado cae en la plantilla del bucle
  // v0.14.6: índice global del DOM (g) → item (floor(g/k)) + posición dentro de la plantilla (g%k)
  const loopG = Number.isInteger(body.loopIndex) ? body.loopIndex : idx;
  let loopItemIndex = loopG;
  let loopItemCount = matchCount;

  for (const file of candidates) {
    let html;
    try { html = fs.readFileSync(file, 'utf8'); } catch { continue; }

    let output = null;
    let usedSelector = null;
    let usedDv = null;
    let inRange = false;
    let assignedDv = null; // data-dv fijado automáticamente al guardar (v0.10.0)
    let appendedToTemplateClass = false; // v0.14.1

    if (hasDv) {
      // Con dv NUNCA se hace fallback al selector: una ref obsoleta debe dar 404,
      // no editar por error otro elemento que ocupe la posición antigua.
      const loc = locateByDvInFile(html, String(dv));
      if (loc && loc.dup) {
        return sendJson(res, 400, {
          ok: false,
          error: `${DV_ATTR}="${loc.dup}" está duplicado en ${path.relative(layoutsDir, file)}. Corrígelo antes de seguir.`
        });
      }
      if (loc && loc.ambiguous) {
        return sendJson(res, 400, {
          ok: false,
          error: `${DV_ATTR}="${dv}" aparece ${loc.ambiguous} veces en ${path.relative(layoutsDir, file)}.`
        });
      }
      if (!loc) continue; // se sigue buscando el dv en el resto de layouts
      usedDv = loc.usedDv || String(dv);
      inRange = !!loc.inRange;
      if (loc.rootTag) {
        output = spliceRootTag(html, loc.rootTag, classAttr);
        usedSelector = loc.rootTag;
      } else {
        const eff = effectiveClassAttr(html, loc.node); // v0.13.10 (issue #2) + v0.14.1 appendToTemplateClass
        if (eff.guard) return sendJson(res, 500, { ok: false, ...eff.guard });
        if (eff.appended) appendedToTemplateClass = true;
        output = spliceClassAttr(html, loc.node, eff.attr);
      }
    } else if (cleanSelector === 'body' || cleanSelector === 'html') {
      output = spliceRootTag(html, cleanSelector, classAttr);
      if (output !== null) {
        usedSelector = cleanSelector;
        // El id solo importa cuando hay algo que guardar: si el tag raíz no tiene
        // data-dv, al guardar se le fija automáticamente (igual que en los nodos).
        const rootDvMatch = html.match(new RegExp('<' + cleanSelector + '\\b[^>]*' + DV_ATTR + '\\s*=\\s*["\']([^"\']*)["\']', 'i'));
        if (rootDvMatch) {
          usedDv = rootDvMatch[1];
        } else {
          const dup = duplicateDv(html);
          if (dup) {
            return sendJson(res, 400, {
              ok: false,
              error: `${DV_ATTR}="${dup}" está duplicado en ${path.relative(layoutsDir, file)}. Corrígelo antes de seguir.`
            });
          }
          const chosen = nextDvIdGlobal(layoutsDir); // v0.13.9 (issue #1): unicidad global en layouts/**
          output = spliceDvAttrRoot(output, cleanSelector, chosen);
          if (output === null) continue;
          output = withDvNextMarkerAtLeast(output, chosen);
          usedDv = chosen;
          assignedDv = chosen;
        }
      }
    } else {
      // v0.14.3: con loopActive (matchCount>1 y plantilla de bucle encontrada) sólo se
      // acepta el match dentro del bucle (onlyInRange), con la variante que ya resolvió
      // locateLoopInPage. Si no hay bucle, flujo normal con el :nth-child real.
      let found = loopActive
        ? locateInHtml(html, cleanSelector, idx, { onlyInRange: true, fileRangeExpr: rangeCallers.get(file) || null, variant: loopPre.found.usedSelector })
        : locateInHtml(html, cleanSelector, idx);
      // v0.14.6: con bucle activo, idx pillaría siempre el primer hermano idéntico de la
      // plantilla (caso real: dos <div> en el article de fisios → se iba al de la imagen).
      // El índice real dentro de la plantilla es g % k, con k = matches de la variante
      // dentro del {{ range }} del archivo (= matches por item).
      if (loopActive && found && found.node) {
        // k sobre la variante sin nth (matches por item); refind con la ganadora y, si no
        // matchea con intra, con la sin nth.
        const noNthVariant = found.usedSelector.replace(/:nth-child\(\d+\)/g, '');
        const k = countVariantInRange(html, noNthVariant);
        if (k > 1) {
          // v0.15.0: intraIndex (elegido a mano en el panel) prima sobre g % k
          const intra = Number.isInteger(body.intraIndex)
            ? Math.min(Math.max(body.intraIndex, 0), k - 1)
            : ((loopG % k) + k) % k;
          let refind = locateInHtml(html, cleanSelector, intra, { onlyInRange: true, fileRangeExpr: rangeCallers.get(file) || null, variant: loopPre.found.usedSelector });
          if ((!refind || !refind.node) && noNthVariant !== loopPre.found.usedSelector) {
            refind = locateInHtml(html, cleanSelector, intra, { onlyInRange: true, fileRangeExpr: rangeCallers.get(file) || null, variant: noNthVariant });
          }
          if (refind && refind.node) found = refind;
          loopItemIndex = Math.floor(loopG / k);
          loopItemCount = Math.max(1, Math.round(matchCount / k));
        }
      }
      if (found && found.rejected) {
        // v0.13.8: dentro de {{ … }} no es HTML real → no se escribe ahí
        if (!sawTemplate) sawTemplate = { file, usedSelector: found.usedSelector };
        continue;
      }
      if (found) {
        const loc = found.node.sourceCodeLocation;
        const startOffset = loc.startTag ? loc.startTag.startOffset : (loc.startOffset || 0);
        inRange = loopActive ? !!found.inRangeEffective : isInRange(html, startOffset);
        if (loopActive) loopInfo = { expr: found.loopExpr, index: loopItemIndex, count: loopItemCount }; // v0.14.6: item/count reales, no el índice global del DOM
        usedSelector = found.usedSelector;
        const eff = effectiveClassAttr(html, found.node); // v0.13.10 (issue #2) + v0.14.1 appendToTemplateClass
        if (eff.guard) return sendJson(res, 500, { ok: false, ...eff.guard });
        if (eff.appended) appendedToTemplateClass = true;
        const existingDv = found.node.attribs && found.node.attribs[DV_ATTR];
        if (existingDv) {
          // Ya tenía data-dv en el layout (el payload no lo traía): sólo class
          usedDv = existingDv;
          output = spliceClassAttr(html, found.node, eff.attr);
        } else if (!inRange) {
          // Sin data-dv y fuera de plantilla compartida: al guardar se fija solo,
          // en la misma escritura que las clases (splice compuesto + marcador).
          const dup = duplicateDv(html);
          if (dup) {
            return sendJson(res, 400, {
              ok: false,
              error: `${DV_ATTR}="${dup}" está duplicado en ${path.relative(layoutsDir, file)}. Corrígelo antes de seguir.`
            });
          }
          const chosen = nextDvIdGlobal(layoutsDir); // v0.13.9 (issue #1): unicidad global en layouts/**
          output = spliceDvAndClassAttr(html, found.node, chosen, eff.attr);
          if (output === null) continue;
          output = withDvNextMarkerAtLeast(output, chosen);
          usedDv = chosen;
          assignedDv = chosen;
        } else {
          // Dentro de {{ range }}/{{ if }}/{{ with }}: plantilla compartida, nunca
          // data-dv estático (se repetiría en el DOM). sólo se guardan las clases.
          output = spliceClassAttr(html, found.node, eff.attr);
        }
      }
    }

    if (output === null) continue;

    // Guardas: las plantillas Hugo no deben tocarse
    if (countTemplates(output) !== countTemplates(html)) {
      return sendJson(res, 500, { ok: false, error: 'Abortado: cambiaría las plantillas Hugo. Archivo no modificado.' });
    }

    // Operaciones de componentes sobre el CSS ANTES de escribir el layout:
    // si alguna falla, no se modifica ningún archivo (layout ni CSS).
    const realOps = compOps.filter(o => o.action === 'upsert' || o.action === 'delete');
    let componentResults = null;
    if (realOps.length) {
      let cssText = '';
      try { cssText = fs.readFileSync(componentsCss, 'utf8'); } catch { cssText = ''; }
      const results = [];
      for (const op of realOps) {
        if (op.action === 'upsert') {
          const existed = listComponents(cssText).some(c => c.name === op.name);
          const r = upsertComponent(cssText, op.name, op.classes);
          if (!bracesBalanced(r.css)) {
            return sendJson(res, 500, { ok: false, error: 'Abortado: el CSS de componentes quedaría desbalanceado. Nada modificado.' });
          }
          cssText = r.css;
          results.push({ name: op.name, action: existed ? 'updated' : 'created', classes: op.classes });
        } else { // delete
          const r = removeComponent(cssText, op.name);
          if (!r.found) {
            return sendJson(res, 404, {
              ok: false,
              error: `No existe el componente "${op.name}" en ${cssRelPath(layoutsDir, componentsCss)} — nada que borrar. Nada modificado.`
            });
          }
          cssText = r.css;
          results.push({ name: op.name, action: 'deleted' });
        }
      }
      try {
        fs.mkdirSync(path.dirname(componentsCss), { recursive: true });
        fs.writeFileSync(componentsCss, cssText, 'utf8');
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: `No se pudo escribir el CSS de componentes (${cssRelPath(layoutsDir, componentsCss)}): ${err.message}. Layout no modificado.` });
      }
      componentResults = results;
    }

    try {
      fs.writeFileSync(file, output, 'utf8');
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: `No se pudo escribir el archivo: ${err.message}` });
    }

    // v0.13.11 (issue #3): si hay operaciones de componente y el Tailwind instalado no
    // soporta @apply en @utility (< v4), avisar en la respuesta (el build de producción
    // no generaría la clase)
    let warning = null;
    if (realOps.length) {
      const tw = tailwindInfo(layoutsDir);
      if (tw.applyInUtility === false) warning = TAILWIND_WARN.replace('%s', tw.version || '?');
    }

    // Info de componentes para el panel: acción efectiva + cuántos elementos usan
    // el nombre DESPUÉS de esta escritura (cuenta con el output nuevo del archivo)
    const componentsInfo = compOps.map(o => {
      const applied = componentResults && componentResults.find(r => r.name === o.name);
      return {
        name: o.name,
        action: applied ? applied.action : o.action, // upsert→created/updated, delete, collapsed
        ...(o.classes ? { classes: o.classes } : {}),
        usage: countClassUsage(layoutsDir, o.name, { file, html: output })
      };
    });

    return sendJson(res, 200, {
      ok: true,
      file: path.relative(layoutsDir, file).split(path.sep).join('/'),
      requestedFile: filePath,
      selector: usedSelector,
      dv: usedDv,
      assignedDv, // data-dv fijado automáticamente en esta escritura (null si ya lo tenía o está en range)
      inRange,
      loop: loopInfo, // v0.14.1: { expr, index, count } si el guardado cayó en la plantilla del bucle
      appendedToTemplateClass, // v0.14.1: clases fijas añadidas junto a class="{{ … }}"
      matchCount,
      newClasses,
      savedClasses: layoutClasses, // lo que quedó escrito en el atributo class del layout
      components: componentsInfo, // v0.12.0: operaciones de clases componente
      cssFile: cssRelPath(layoutsDir, componentsCss),
      ...(warning ? { warning } : {}), // v0.13.11 (issue #3)
      message: loopInfo
        ? `Plantilla de {{ range ${loopInfo.expr || '…'} }} actualizada (afecta a los ${loopInfo.count} elementos del bucle)`
        : matchCount > 1
          ? `Clase actualizada (afecta a ${matchCount} elementos de la página)`
          : 'Clase actualizada y guardada en disco'
    });
  }

  if (!hasDv && sawTemplate) {
    // v0.13.8 (issue #5): el selector sólo existe dentro de una plantilla {{ … }} (p. ej.
    // svg servido desde assets/ vía partial): escritura bloqueada con aviso claro
    const rel = path.relative(layoutsDir, sawTemplate.file).split(path.sep).join('/');
    return sendJson(res, 409, {
      ok: false,
      fromTemplate: true,
      error: `El elemento "${sawTemplate.usedSelector}" sólo existe dentro de una plantilla {{ … }} en ${rel}: no está escrito literalmente en ningún layout. Archivo no modificado.`,
      hint: FROM_TEMPLATE_HINT
    });
  }

  if (!hasDv) {
    // v0.13.9 (issue #1): escritura sin dv fuera de la página → 409 needsDv (o fromTemplate
    // si el match global también cae en {{ … }}), NUNCA escribir en otro archivo
    let sawTemplateGlobal = null;
    for (const file of allFiles) {
      if (pageCandidates.includes(file)) continue;
      let html;
      try { html = fs.readFileSync(file, 'utf8'); } catch { continue; }
      const found = locateInHtml(html, cleanSelector, idx);
      if (!found) continue;
      if (found.rejected) {
        if (!sawTemplateGlobal) sawTemplateGlobal = { file, usedSelector: found.usedSelector };
        continue;
      }
      const rel = path.relative(layoutsDir, file).split(path.sep).join('/');
      return sendJson(res, 409, {
        ok: false,
        needsDv: true,
        error: `El selector "${cleanSelector}"[${idx}] sólo existe en ${rel}, que no es ${filePath} ni uno de sus partials. Etiqueta el elemento con data-dv="N" en ${rel} y reintenta: sin data-dv el puente no escribe fuera de la página (podría pisar otro archivo). Archivo no modificado.`
      });
    }
    if (sawTemplateGlobal) {
      const rel = path.relative(layoutsDir, sawTemplateGlobal.file).split(path.sep).join('/');
      return sendJson(res, 409, {
        ok: false,
        fromTemplate: true,
        error: `El elemento "${sawTemplateGlobal.usedSelector}" sólo existe dentro de una plantilla {{ … }} en ${rel}: no está escrito literalmente en ningún layout. Archivo no modificado.`,
        hint: FROM_TEMPLATE_HINT
      });
    }
  }

  if (hasDv) {
    return sendJson(res, 404, {
      ok: false,
      error: `${DV_ATTR}="${dv}" no encontrado en ningún layout (¿elemento borrado o movido? La referencia antigua ya no vale)`
    });
  }

  return sendJson(res, 404, {
    ok: false,
    error: `No se encontró el elemento: ${selector}[${idx}] en ningún layout`
  });
}

/* ------------------------------------------------------------------ */
/* Endpoint GET /components (v0.12.0)                                 */
/*                                                                    */
/* Lista los @utility del CSS de componentes con sus clases (@apply)   */
/* y cuántos elementos de layouts/** usan cada nombre. El panel usa    */
/* esto para pintar los componentes colapsados como nombre(…) y para  */
/* desplegarlos al hacer clic.                                         */
/* ------------------------------------------------------------------ */

function handleComponents(req, res, layoutsDir, componentsCss) {
  let cssText = '';
  let cssExists = true;
  try {
    cssText = fs.readFileSync(componentsCss, 'utf8');
  } catch {
    cssExists = false; // sin CSS todavía: lista vacía (los saves lo crearán)
  }
  const components = listComponents(cssText).map(c => ({
    name: c.name,
    classes: c.classes,
    usage: countClassUsage(layoutsDir, c.name)
  }));
  sendJson(res, 200, {
    ok: true,
    cssFile: cssRelPath(layoutsDir, componentsCss),
    cssExists,
    components,
    tailwind: tailwindInfo(layoutsDir) // v0.13.11 (issue #3): versión instalada y si soporta @apply en @utility
  });
}

/* ------------------------------------------------------------------ */
/* Localización compartida (archivo pedido primero, luego layouts/**)  */
/* ------------------------------------------------------------------ */

/**
 * v0.16.0 (rama estructura-fiable): si el selector trae un segmento con
 * [data-dv="N"] (ancestro etiquetado), devuelve { dv, segIdx } del segmento más
 * cercano al elemento (el último con data-dv). Ese dv ancla SIEMPRE el archivo.
 */
function dvAncestorOf(selector) {
  const parts = String(selector || '').split(' > ');
  for (let i = parts.length - 1; i >= 0; i--) {
    const m = parts[i].match(/data-dv\s*=\s*"([^"]+)"/);
    if (m) return { dv: m[1], segIdx: i, parts };
  }
  return null;
}

/**
 * v0.16.0 (rama estructura-fiable): localiza el elemento DENTRO del ancestro
 * data-dv="dv" (unicidad global → un solo archivo). El resto del selector
 * (partes tras el segmento con dv) se prueba con sus variantes SOLO dentro del
 * subárbol del ancestro — nunca se tiran segmentos con data-dv, que antes hacían
 * caer el match en otro partial (p. ej. guardaba en hero.html lo del footer).
 * Devuelve un target como findLayoutTarget, o { error, status }.
 */
function locateUnderAncestorDv(layoutsDir, absPath, fullSelector, anc, index, forWrite) {
  const dv = anc.dv;
  const relSelector = anc.parts.slice(anc.segIdx + 1).join(' > ');
  const pageCandidates = pageLayoutCandidates(layoutsDir, absPath);
  const allFiles = listLayoutFiles(layoutsDir);
  const candidates = forWrite
    ? pageCandidates
    : [...pageCandidates, ...allFiles.filter(f => !pageCandidates.includes(f))];
  let sawAncestor = false;
  for (const file of candidates) {
    let html;
    try { html = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const dup = duplicateDv(html);
    if (dup) {
      return { error: `${DV_ATTR}="${dup}" está duplicado en ${path.relative(layoutsDir, file)}. Corrígelo antes de seguir.`, status: 400 };
    }
    // una sola instancia de cheerio: el nodo del ancestro y el find deben compartirla
    const $ = cheerio.load(html, { xmlMode: false, decodeEntities: false, sourceCodeLocationInfo: true }, false);
    let $a;
    try { $a = $(`[${DV_ATTR}="${dv}"]`); } catch { continue; }
    if ($a.length === 0) continue;
    if ($a.length > 1) {
      return { error: `${DV_ATTR}="${dv}" aparece ${$a.length} veces en ${path.relative(layoutsDir, file)}.`, status: 400 };
    }
    sawAncestor = true;
    const ancNode = $a.get(0);
    const tRanges = templateRanges(html);
    const variants = relSelector ? selectorVariants(relSelector) : [''];
    for (const variant of variants) {
      let $t;
      try { $t = variant ? $(ancNode).find(variant).eq(index) : $(ancNode); } catch { continue; }
      if ($t.length === 0) continue;
      const node = $t.get(0);
      const loc = node.sourceCodeLocation;
      if (!loc || !loc.startTag) continue;
      const off = loc.startTag.startOffset;
      if (offsetInRanges(tRanges, off)) continue; // dentro de {{ … }}: no es HTML real
      return {
        file,
        html,
        node,
        usedSelector: `[${DV_ATTR}="${dv}"]` + (variant ? ' > ' + variant : ''),
        usedDv: null,
        cleanSelector: fullSelector,
        inRange: isInRange(html, off),
        fallbackGlobal: !pageCandidates.includes(file),
        anchoredDv: dv
      };
    }
  }
  if (sawAncestor) {
    return {
      error: `El ancestro ${DV_ATTR}="${dv}" existe pero "${relSelector || '(el propio ancestro)'}"[${index}] no se encontró dentro de él. Si es un nodo nuevo sin etiquetar, asígnale data-dv (endpoint /assign-all etiqueta todo el archivo). Nada modificado.`,
      status: forWrite ? 409 : 404,
      needsDv: forWrite ? true : undefined,
      anchoredDv: dv
    };
  }
  return { error: `${DV_ATTR}="${dv}" (ancestro del selector) no encontrado en ningún layout.`, status: 404, anchoredDv: dv };
}

function findLayoutTarget(layoutsDir, filePath, selector, index, dv, forWrite, matchCount, loopIndex, intraIndex) {
  const absPath = resolveLayoutFile(filePath, layoutsDir);
  if (!absPath || !fs.existsSync(absPath)) {
    return { error: `Archivo de layout no encontrado: ${filePath}`, status: 404 };
  }
  const hasDv = dv !== undefined && dv !== null && String(dv).trim() !== '';
  if (hasDv && !isDvValid(dv)) {
    return { error: 'data-dv inválido (solo [A-Za-z0-9_-], máx. 64 caracteres)', status: 400 };
  }
  const cleanSelector = typeof selector === 'string'
    ? selector.replace(/^main(:nth-child\(\d+\))?\s*>\s*/, '')
    : '';
  if (!hasDv && !cleanSelector) {
    return { error: 'Indica selector o dv', status: 400 };
  }
  const idx = Number.isInteger(index) ? index : 0;
  // v0.14.1 (rama loop-plantilla): si el DOM tiene varios elementos con este selector
  // (matchCount>1), el código está dentro de un {{ range }} — se prefiere SIEMPRE la
  // plantilla del bucle (inRange) antes que cualquier otro match posicional.
  const loopHint = !hasDv && Number(matchCount) > 1
    && cleanSelector && cleanSelector !== 'body' && cleanSelector !== 'html';
  let loopAmbiguousFiles = null;
  if (loopHint) {
    const loopTarget = findLoopTarget(layoutsDir, absPath, cleanSelector, idx, Number(matchCount), loopIndex, intraIndex);
    if (loopTarget && loopTarget.loopAmbiguous) {
      loopAmbiguousFiles = loopTarget.loopAmbiguous.map(f => path.relative(layoutsDir, f).split(path.sep).join('/'));
      if (forWrite) {
        // nunca elegir "el primero": varios bucles matchean sin data-dv de ancestro → 409
        return {
          error: `El selector "${cleanSelector}" matchea dentro de varios bucles (${loopAmbiguousFiles.join(', ')}) y no lleva data-dv de ancestro para desempatar. Recarga la página (el inspector incluye [data-dv] en el selector) o etiqueta el contenedor del bucle con data-dv="N". Nada modificado.`,
          status: 409,
          loopAmbiguous: true,
          files: loopAmbiguousFiles
        };
      }
      // sólo lectura: se sigue con el flujo normal pero marcando la ambigüedad (el panel avisa)
    } else if (loopTarget) {
      return { ...loopTarget, cleanSelector, fallbackGlobal: false };
    }
    // v0.14.3: si matchCount>1 pero NO hay plantilla de bucle, NO es un 409: puede ser un
    // elemento literal con varios hermanos (el :nth-child existe en el código) → se sigue
    // el flujo normal, que ya resuelve por posición dentro de la página (y 409 needsDv
    // si sólo existe fuera). El 409 sólo queda para la ambigüedad entre bucles (arriba).
  }
  // v0.16.0 (rama estructura-fiable): si el selector trae [data-dv="N"] de ancestro,
  // anclar SIEMPRE a ese nodo y buscar el resto dentro de él — las variantes que
  // tiran el segmento con dv escribían en otro partial (p. ej. footer → hero).
  if (!hasDv) {
    const anc = dvAncestorOf(cleanSelector);
    if (anc) return locateUnderAncestorDv(layoutsDir, absPath, cleanSelector, anc, idx, forWrite);
  }
  // v0.13.9 (issue #1): candidatos = página primero (layout + sus partials + baseof);
  // en escrituras SIN dv, ONLY ahí — si el match sólo existe fuera de la página → 409 needsDv
  const pageCandidates = pageLayoutCandidates(layoutsDir, absPath);
  const allFiles = listLayoutFiles(layoutsDir);
  const candidates = (forWrite && !hasDv)
    ? pageCandidates
    : [...pageCandidates, ...allFiles.filter(f => !pageCandidates.includes(f))];
  let sawTemplate = null; // v0.13.8 (issue #5): match sólo dentro de {{ … }} (assets vía partial)
  for (const file of candidates) {
    let html;
    try { html = fs.readFileSync(file, 'utf8'); } catch { continue; }

    let loc = null;
    if (hasDv) {
      // Con dv no hay fallback al selector (una ref obsoleta debe fallar, no reengancharse)
      loc = locateByDvInFile(html, String(dv));
      if (loc && loc.dup) {
        return { error: `${DV_ATTR}="${loc.dup}" está duplicado en ${path.relative(layoutsDir, file)}. Corrígelo antes de seguir.`, status: 400 };
      }
      if (loc && loc.ambiguous) {
        return { error: `${DV_ATTR}="${dv}" aparece ${loc.ambiguous} veces en ${path.relative(layoutsDir, file)}.`, status: 400 };
      }
    } else if (cleanSelector === 'body' || cleanSelector === 'html') {
      loc = { rootTag: cleanSelector, inRange: false };
    } else {
      const found = locateInHtml(html, cleanSelector, idx);
      if (found && found.rejected) {
        if (!sawTemplate) sawTemplate = { file, usedSelector: found.usedSelector };
        continue;
      }
      if (found) {
        const l = found.node.sourceCodeLocation;
        const startOffset = l.startTag ? l.startTag.startOffset : (l.startOffset || 0);
        loc = { node: found.node, usedSelector: found.usedSelector, inRange: isInRange(html, startOffset) };
      }
    }

    if (loc) {
      return {
        file,
        html,
        node: loc.node || null,
        rootTag: loc.rootTag || null,
        usedSelector: loc.usedSelector || null,
        usedDv: loc.usedDv || null,
        cleanSelector,
        inRange: !!loc.inRange,
        fallbackGlobal: !pageCandidates.includes(file), // v0.13.9: el match cayó fuera de la página (sólo lecturas)
        loopSuspected: loopHint && !loopAmbiguousFiles, // v0.14.1: había matchCount>1 pero el match cayó fuera de todo bucle
        loopAmbiguous: loopAmbiguousFiles // v0.14.1: el selector matchea en varios bucles sin dv de ancestro
      };
    }
  }
  if (!hasDv && sawTemplate) {
    // v0.13.8 (issue #5): el selector sólo existe dentro de una plantilla {{ … }} (p. ej.
    // svg servido desde assets/ vía partial): no se puede editar con splice → 409 claro
    const rel = path.relative(layoutsDir, sawTemplate.file).split(path.sep).join('/');
    return {
      error: `El elemento "${sawTemplate.usedSelector}" sólo existe dentro de una plantilla {{ … }} en ${rel}: no está escrito literalmente en ningún layout. Nada modificado.`,
      status: 409,
      fromTemplate: true,
      file: sawTemplate.file,
      hint: FROM_TEMPLATE_HINT
    };
  }
  if (forWrite && !hasDv) {
    // v0.13.9 (issue #1): escritura sin dv — si el selector sólo existe FUERA de la
    // página (otro partial no referenciado), 409 pidiendo data-dv en vez de escribir
    // en el archivo equivocado. Un match dentro de {{ … }} fuera de la página → fromTemplate.
    let sawTemplateGlobal = null;
    for (const file of allFiles) {
      if (pageCandidates.includes(file)) continue;
      let html;
      try { html = fs.readFileSync(file, 'utf8'); } catch { continue; }
      const found = locateInHtml(html, cleanSelector, idx);
      if (!found) continue;
      if (found.rejected) { if (!sawTemplateGlobal) sawTemplateGlobal = { file, usedSelector: found.usedSelector }; continue; }
      const rel = path.relative(layoutsDir, file).split(path.sep).join('/');
      return {
        error: `El selector "${cleanSelector}"[${idx}] sólo existe en ${rel}, que no es ${filePath} ni uno de sus partials. Etiqueta el elemento con data-dv="N" en ${rel} y reintenta: sin data-dv el puente no escribe fuera de la página (podría pisar otro archivo). Nada modificado.`,
        status: 409,
        needsDv: true,
        file
      };
    }
    if (sawTemplateGlobal) {
      const rel = path.relative(layoutsDir, sawTemplateGlobal.file).split(path.sep).join('/');
      return {
        error: `El elemento "${sawTemplateGlobal.usedSelector}" sólo existe dentro de una plantilla {{ … }} en ${rel}: no está escrito literalmente en ningún layout. Nada modificado.`,
        status: 409,
        fromTemplate: true,
        file: sawTemplateGlobal.file,
        hint: FROM_TEMPLATE_HINT
      };
    }
  }
  if (hasDv) {
    return { error: `${DV_ATTR}="${dv}" no encontrado en ningún layout (¿elemento borrado o movido?)`, status: 404 };
  }
  return { error: `No se encontró el elemento: ${selector}[${idx}] en ningún layout`, status: 404 };
}

/** Campos extra de error: fromTemplate (issue #5), needsDv (issue #1) y loopTemplateNotFound (v0.14.1). */
function targetExtra(target) {
  const extra = {};
  if (target.fromTemplate) { extra.fromTemplate = true; extra.hint = target.hint; }
  if (target.needsDv) extra.needsDv = true;
  if (target.loopTemplateNotFound) extra.loopTemplateNotFound = true;
  if (target.loopAmbiguous) { extra.loopAmbiguous = true; if (target.files) extra.files = target.files; }
  return extra;
}

/** Escribe output en file si la guarda de plantillas lo permite. */
function writeGuarded(file, html, output) {
  // Los comentarios Hugo {{/* */}} no cuentan (el marcador dv-next los usa)
  const countTemplates = (s) => (stripHugoComments(s).match(/\{\{/g) || []).length;
  if (countTemplates(output) !== countTemplates(html)) {
    return { error: 'Abortado: cambiaría las plantillas Hugo. Archivo no modificado.', status: 500 };
  }
  try {
    fs.writeFileSync(file, output, 'utf8');
    return { ok: true };
  } catch (err) {
    return { error: `No se pudo escribir el archivo: ${err.message}`, status: 500 };
  }
}

/* ------------------------------------------------------------------ */
/* Endpoint POST /assign-id  { filePath, selector, index, dv? }         */
/*                                                                    */
/* Fija data-dv="N" en el elemento del layout (N = max+1 del archivo,  */
/* nunca reutilizado). Si el elemento ya tiene data-dv, devuelve el */
/* existente (already: true). Si está dentro de {{ range }}/{{ if }},   */
/* se rechaza con 409: un id estático se repetiría en el DOM.          */
/* ------------------------------------------------------------------ */

async function handleAssignId(req, res, layoutsDir) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido' });
  }

  const { filePath, selector, index, dv } = body;
  const hasDv = dv !== undefined && dv !== null && String(dv).trim() !== '';
  if (!filePath || (!hasDv && typeof selector !== 'string')) {
    return sendJson(res, 400, { ok: false, error: 'Faltan campos: filePath y (dv o selector)' });
  }
  if (hasDv && !isDvValid(dv)) {
    return sendJson(res, 400, { ok: false, error: 'data-dv inválido (solo [A-Za-z0-9_-], máx. 64 caracteres)' });
  }

  // v0.14.1: matchCount/loopIndex para preferir la plantilla del bucle si el DOM tiene varios
  const target = findLayoutTarget(layoutsDir, filePath, selector, index, hasDv ? String(dv) : null, true, Number(body.matchCount || 1), Number.isInteger(body.loopIndex) ? body.loopIndex : undefined, Number.isInteger(body.intraIndex) ? body.intraIndex : undefined);
  if (target.error) return sendJson(res, target.status, { ok: false, error: target.error, ...targetExtra(target) });

  const relFile = path.relative(layoutsDir, target.file).split(path.sep).join('/');

  // Auditoría primero: un data-dv duplicado en el archivo bloquea cualquier asignación
  const dup = duplicateDv(target.html);
  if (dup) {
    return sendJson(res, 400, { ok: false, error: `${DV_ATTR}="${dup}" duplicado en ${relFile}. Corrígelo antes de asignar nuevos.` });
  }

  // Raíz (body/html): por regex, como spliceRootTag
  if (target.rootTag) {
    const m = target.html.match(new RegExp('<' + target.rootTag + '\\b[^>]*' + DV_ATTR + '\\s*=\\s*["\']([^"\']*)["\']', 'i'));
    if (m) {
      return sendJson(res, 200, { ok: true, dv: m[1], already: true, file: relFile, message: `Ya tenía ${DV_ATTR}="${m[1]}"` });
    }
    const chosen = hasDv ? String(dv) : nextDvIdGlobal(layoutsDir); // v0.13.9: unicidad global
    if (hasDv && dvValues(target.html).includes(chosen)) {
      return sendJson(res, 409, { ok: false, error: `${DV_ATTR}="${chosen}" ya existe en ${relFile}` });
    }
    let output = spliceDvAttrRoot(target.html, target.rootTag, chosen);
    if (output === null) return sendJson(res, 500, { ok: false, error: 'No se pudo localizar el tag raíz' });
    output = withDvNextMarkerAtLeast(output, chosen); // v0.13.9: el marcador no retrocede bajo el id global
    const written = writeGuarded(target.file, target.html, output);
    if (!written.ok) return sendJson(res, written.status, { ok: false, error: written.error });
    return sendJson(res, 200, { ok: true, dv: chosen, file: relFile, message: `${DV_ATTR}="${chosen}" asignado a <${target.rootTag}> y guardado en disco` });
  }

  const node = target.node;
  const loc = node.sourceCodeLocation;
  if (!loc || !loc.startTag) {
    return sendJson(res, 500, { ok: false, error: 'No hay offsets utilizables para asignar el id' });
  }

  // Ya tenía data-dv → devolver el existente sin tocar el archivo
  if (node.attribs && node.attribs[DV_ATTR]) {
    return sendJson(res, 200, {
      ok: true,
      dv: node.attribs[DV_ATTR],
      already: true,
      file: relFile,
      inRange: target.inRange,
      message: `El elemento ya tenía ${DV_ATTR}="${node.attribs[DV_ATTR]}"`
    });
  }

  if (target.inRange) {
    return sendJson(res, 409, {
      ok: false,
      error: 'El elemento está dentro de {{ range }}/{{ if }}/{{ with }}: no se le puede asignar data-dv estático (se repetiría en el DOM al renderizar). Edita la plantilla compartida con el selector posicional.'
    });
  }

  let chosen;
  if (hasDv) {
    chosen = String(dv);
    if (dvValues(target.html).includes(chosen)) {
      return sendJson(res, 409, { ok: false, error: `${DV_ATTR}="${chosen}" ya existe en ${relFile}` });
    }
  } else {
    chosen = nextDvIdGlobal(layoutsDir); // v0.13.9: unicidad global
  }

  let output = spliceDvAttr(target.html, node, chosen);
  if (output === null) {
    return sendJson(res, 500, { ok: false, error: 'No se pudo escribir el atributo en el start tag' });
  }
  output = withDvNextMarkerAtLeast(output, chosen); // v0.13.9: el marcador no retrocede bajo el id global
  const written = writeGuarded(target.file, target.html, output);
  if (!written.ok) return sendJson(res, written.status, { ok: false, error: written.error });

  return sendJson(res, 200, {
    ok: true,
    dv: chosen,
    file: relFile,
    selector: target.usedSelector,
    message: `${DV_ATTR}="${chosen}" asignado y guardado en disco`
  });
}

/* ------------------------------------------------------------------ */
/* Endpoint POST /assign-all  { filePath, dryRun? }                    */
/*                                                                    */
/* v0.16.0 (rama estructura-fiable): etiqueta de golpe TODOS los        */
/* elementos del archivo (o de la PÁGINA completa — layout + partials  */
/* + baseof — si filePath es index/list/single) que no tengan data-dv,  */
/* estén fuera de {{ range }}/{{ if }}/{{ with }} y fuera de {{ … }}.    */
/* Pensado para adoptar nodos puestos a mano en VSCode: un clic y ya    */
/* son seleccionables/estilables por data-dv. dryRun devuelve diffs     */
/* sin escribir. Tras escribir hay render check con revert.            */
/* ------------------------------------------------------------------ */

async function handleAssignAll(req, res, layoutsDir) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido' });
  }
  const { filePath } = body;
  if (!filePath || typeof filePath !== 'string') {
    return sendJson(res, 400, { ok: false, error: 'Falta filePath' });
  }
  const absPath = resolveLayoutFile(filePath, layoutsDir);
  if (!absPath || !fs.existsSync(absPath)) {
    return sendJson(res, 404, { ok: false, error: `Archivo de layout no encontrado: ${filePath}` });
  }
  const isPage = /^(index\.html|_default[\\/](list|single)\.html)$/.test(path.relative(layoutsDir, absPath).split(path.sep).join('/'));
  const files = isPage ? pageLayoutCandidates(layoutsDir, absPath) : [absPath];

  // Auditoría previa: un dv duplicado en cualquier archivo bloquea
  for (const f of files) {
    let html;
    try { html = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const dup = duplicateDv(html);
    if (dup) {
      return sendJson(res, 400, { ok: false, error: `${DV_ATTR}="${dup}" duplicado en ${path.relative(layoutsDir, f).split(path.sep).join('/')}. Corrígelo antes de etiquetar.` });
    }
  }

  const firstDv = nextDvIdGlobal(layoutsDir); // unicidad global
  // v0.16.0: un partial llamado dentro de un {{ range }} (p. ej. boton-cta.html) se
  // repite en el DOM → NUNCA lleva data-dv; se omite entero.
  const rangeCallers = partialRangeCallers(layoutsDir, files);
  const skipped = [];
  const results = [];
  const originals = new Map();
  for (const f of files) {
    if (rangeCallers.has(f)) {
      skipped.push({ file: path.relative(layoutsDir, f).split(path.sep).join('/'), reason: 'llamado dentro de {{ range }}' });
      continue;
    }
    const html = fs.readFileSync(f, 'utf8');
    const { html: out, assigned } = assignAllDvInHtml(html, firstDv);
    originals.set(f, html);
    if (assigned.length) {
      results.push({
        file: path.relative(layoutsDir, f).split(path.sep).join('/'),
        assigned,
        diff: lineDiff(html, out)
      });
    }
  }

  if (body.dryRun === true) {
    return sendJson(res, 200, {
      ok: true,
      dryRun: true,
      count: results.reduce((a, r) => a + r.assigned.length, 0),
      results: results.map(r => ({ file: r.file, assigned: r.assigned, diff: r.diff })),
      skipped
    });
  }

  if (results.length === 0) {
    return sendJson(res, 200, { ok: true, count: 0, results: [], message: 'Todos los elementos ya tenían data-dv' });
  }

  // escribir de verdad (writeGuarded: las plantillas {{ }} deben quedar intactas)
  const writtenFiles = [];
  for (const r of results) {
    const file = path.join(layoutsDir, r.file);
    const html = originals.get(file);
    const { html: out } = assignAllDvInHtml(html, firstDv);
    const w = writeGuarded(file, html, out);
    if (!w.ok) {
      for (const [f, orig] of writtenFiles) { try { fs.writeFileSync(f, orig, 'utf8'); } catch { /* best effort */ } }
      return sendJson(res, w.status, { ok: false, error: w.error });
    }
    writtenFiles.push([file, html]);
  }

  // render check con revert de TODO si Hugo falla
  const projectRoot = path.dirname(layoutsDir);
  const hasHugoCfg = HUGO_CONFIG_FILES.some(f => fs.existsSync(path.join(projectRoot, f)));
  const hugoBin = whichHugo();
  if (hasHugoCfg && hugoBin) {
    const chk = hugoRenderCheck(projectRoot, hugoBin);
    if (!chk.ok) {
      for (const [f, orig] of writtenFiles) { try { fs.writeFileSync(f, orig, 'utf8'); } catch { /* best effort */ } }
      return sendJson(res, 500, {
        ok: false,
        error: 'Hugo no compila tras etiquetar (revertido automáticamente): ' + chk.error
      });
    }
  }

  return sendJson(res, 200, {
    ok: true,
    count: results.reduce((a, r) => a + r.assigned.length, 0),
    results: results.map(r => ({ file: r.file, assigned: r.assigned })),
    skipped,
    message: `data-dv asignado a ${results.reduce((a, r) => a + r.assigned.length, 0)} elemento(s)`
  });
}

/* ------------------------------------------------------------------ */
/* Endpoint POST /locate  { filePath, selector, index, dv? }          */
/*                                                                    */
/* Consulta de sólo lectura: dónde cae el elemento y si está dentro  */
/* de {{ range }}/{{ if }}/{{ with }} (inRange). El panel lo usa al    */
/* seleccionar para avisar y para incluir inRange en la ref copiada.  */
/* ------------------------------------------------------------------ */

async function handleLocate(req, res, layoutsDir) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido' });
  }

  const { filePath, selector, index, dv } = body;
  const hasDv = dv !== undefined && dv !== null && String(dv).trim() !== '';
  if (!filePath || (!hasDv && typeof selector !== 'string')) {
    return sendJson(res, 400, { ok: false, error: 'Faltan campos: filePath y (dv o selector)' });
  }

  const matchCount = Number(body.matchCount || 1); // v0.14.1: cuántos elementos matchean el selector en el DOM
  const loopIndex = Number.isInteger(body.loopIndex) ? body.loopIndex : undefined; // v0.14.1
  const target = findLayoutTarget(layoutsDir, filePath, selector, index, hasDv ? String(dv) : null, false, matchCount, loopIndex, Number.isInteger(body.intraIndex) ? body.intraIndex : undefined);
  // v0.13.8 (issue #5): /locate es de sólo lectura — si el match cae dentro de {{ … }}
  // (assets vía partial) se avisa con fromTemplate en vez de devolver el archivo falso
  if (target.fromTemplate) {
    return sendJson(res, 200, {
      ok: true,
      fromTemplate: true,
      file: path.relative(layoutsDir, target.file).split(path.sep).join('/'),
      selector: target.usedSelector,
      hint: target.hint
    });
  }
  if (target.error) return sendJson(res, target.status, { ok: false, error: target.error, ...targetExtra(target) });

  return sendJson(res, 200, {
    ok: true,
    file: path.relative(layoutsDir, target.file).split(path.sep).join('/'),
    inRange: target.inRange,
    rootTag: !!target.rootTag,
    dv: target.usedDv,
    selector: target.usedSelector,
    fallbackGlobal: !!target.fallbackGlobal, // v0.13.9 (issue #1): el match cayó fuera de la página+sus partials
    loop: target.loop || null, // v0.14.1: { expr, index, count } si se resolvió a la plantilla del bucle
    loopSuspected: !!target.loopSuspected, // v0.14.1: matchCount>1 pero el match no está en ningún bucle
    loopAmbiguous: target.loopAmbiguous || null // v0.14.1: el selector matchea en varios bucles sin dv de ancestro
  });
}

/* ------------------------------------------------------------------ */
/* Endpoint POST /delete  { filePath, selector, index }                */
/* ------------------------------------------------------------------ */

async function handleDelete(req, res, layoutsDir) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido' });
  }

  const { filePath, selector, index, dv } = body;
  const hasDv = dv !== undefined && dv !== null && String(dv).trim() !== '';
  if (!filePath || (!hasDv && typeof selector !== 'string')) {
    return sendJson(res, 400, { ok: false, error: 'Faltan campos: filePath y (dv o selector)' });
  }

  // v0.14.1: matchCount/loopIndex para preferir la plantilla del bucle si el DOM tiene varios
  const target = findLayoutTarget(layoutsDir, filePath, selector, index, hasDv ? String(dv) : null, true, Number(body.matchCount || 1), Number.isInteger(body.loopIndex) ? body.loopIndex : undefined, Number.isInteger(body.intraIndex) ? body.intraIndex : undefined);
  if (target.error) return sendJson(res, target.status, { ok: false, error: target.error, ...targetExtra(target) });

  if (target.rootTag) {
    return sendJson(res, 400, { ok: false, error: `No se puede borrar <${target.rootTag}> con /delete` });
  }

  // Guarda específica de /delete: se puede borrar un nodo que contenga {{ ... }}
  // (p. ej. {{ .Content }}), pero NO si al quitarlo quedarían plantillas de bloque
  // desbalanceadas ({{ if }}/{{ range }} sin su {{ end }} dentro del nodo).
  const loc = target.node.sourceCodeLocation;
  if (!loc || loc.startOffset == null || loc.endOffset == null) {
    return sendJson(res, 500, { ok: false, error: 'No hay offsets para borrar ese elemento' });
  }
  const removed = target.html.slice(loc.startOffset, loc.endOffset);
  const openers = (removed.match(/\{\{\s*(if|range|with|block|define|partial)\b/g) || []).length;
  const closers = (removed.match(/\{\{\s*end\s*\}\}/g) || []).length;
  if (openers !== closers) {
    return sendJson(res, 500, {
      ok: false,
      error: 'Ese elemento contiene plantillas Hugo de bloque ({{ if }}/{{ range }}…) que quedarían desbalanceadas al borrarlo. No se ha tocado el archivo. Prueba a borrar el contenido interior o edita el .md asociado.'
    });
  }

  const output = deleteNode(target.html, target.node);
  try {
    fs.writeFileSync(target.file, output, 'utf8');
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: `No se pudo escribir el archivo: ${err.message}` });
  }

  return sendJson(res, 200, {
    ok: true,
    file: path.relative(layoutsDir, target.file).split(path.sep).join('/'),
    selector: target.usedSelector,
    dv: target.usedDv,
    message: 'Elemento eliminado del layout y guardado en disco (su data-dv queda libre: no se reutiliza)'
  });
}

/* ------------------------------------------------------------------ */
/* Endpoint POST /insert-html  { filePath, selector, index, html, position? } */
/* ------------------------------------------------------------------ */

async function handleInsertHtml(req, res, layoutsDir) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido' });
  }

  const { filePath, selector, index, html, dv } = body;
  const hasDv = dv !== undefined && dv !== null && String(dv).trim() !== '';
  const position = ['before', 'after', 'prepend', 'append'].includes(body.position) ? body.position : 'append';

  if (!filePath || (!hasDv && typeof selector !== 'string') || typeof html !== 'string' || !html.trim()) {
    return sendJson(res, 400, { ok: false, error: 'Faltan campos: filePath, (dv o selector), html' });
  }
  if (/\{\{/.test(html)) {
    return sendJson(res, 400, { ok: false, error: 'El HTML insertado no puede contener plantillas Hugo {{ }}' });
  }

  // v0.14.1: matchCount/loopIndex para preferir la plantilla del bucle si el DOM tiene varios
  const target = findLayoutTarget(layoutsDir, filePath, selector, index, hasDv ? String(dv) : null, true, Number(body.matchCount || 1), Number.isInteger(body.loopIndex) ? body.loopIndex : undefined, Number.isInteger(body.intraIndex) ? body.intraIndex : undefined);
  if (target.error) return sendJson(res, target.status, { ok: false, error: target.error, ...targetExtra(target) });

  // El bloque nuevo recibe data-dv automático (raíz del fragmento) para poder
  // referenciarlo después. Dentro de {{ range }} no se asigna (se repetiría en el DOM).
  let fragment = html.trim();
  const assignedDv = [];
  let dvWarning = null;
  if (target.inRange) {
    dvWarning = 'El destino está dentro de {{ range }}/{{ if }}: el bloque se inserta SIN data-dv (se repetiría en el DOM al renderizar).';
  } else {
    const dup = duplicateDv(target.html);
    if (dup) {
      return sendJson(res, 400, {
        ok: false,
        error: `${DV_ATTR}="${dup}" duplicado en ${path.relative(layoutsDir, target.file)}. Corrígelo antes de insertar.`
      });
    }
    const res = assignDvToFragment(fragment, nextDvIdGlobal(layoutsDir)); // v0.13.9: unicidad global
    fragment = res.html;
    assignedDv.push(...res.assigned);
  }

  let output;
  if (target.rootTag) {
    // body/html: insertar antes del cierre (regex, como spliceRootTag)
    const closeRe = new RegExp('</' + target.rootTag + '\\s*>', 'i');
    const m = target.html.match(closeRe);
    if (!m) {
      return sendJson(res, 500, { ok: false, error: `No se encontró </${target.rootTag}> para insertar` });
    }
    output = target.html.slice(0, m.index) + '\n' + fragment + '\n' + target.html.slice(m.index);
  } else {
    output = insertHtmlAt(target.html, target.node, fragment, position);
  }
  if (output === null) {
    return sendJson(res, 500, { ok: false, error: 'No hay offsets utilizables para insertar en ese elemento' });
  }

  // El marcador dv-next avanza aunque se borre después el bloque con el id más alto
  // (v0.13.9: al menos pasado el id global asignado, para no reutilizarlo)
  const maxAssigned = assignedDv.length ? String(Math.max(...assignedDv.map(Number))) : '0';
  output = withDvNextMarkerAtLeast(output, maxAssigned);

  const written = writeGuarded(target.file, target.html, output);
  if (!written.ok) return sendJson(res, written.status, { ok: false, error: written.error });

  return sendJson(res, 200, {
    ok: true,
    file: path.relative(layoutsDir, target.file).split(path.sep).join('/'),
    selector: target.usedSelector,
    dv: target.usedDv,
    assignedDv,
    inRange: target.inRange,
    warning: dvWarning,
    position,
    message: 'HTML insertado y guardado en disco' + (assignedDv.length ? ` (data-dv: ${assignedDv.join(', ')})` : '')
  });
}

/* ------------------------------------------------------------------ */
/* Endpoint POST /save-markdown  { filePath, markdown }                */
/* ------------------------------------------------------------------ */

async function handleSaveMarkdown(req, res, contentDir, backups) {
  let body;
  try {
    body = JSON.parse(await readBody(req, 2 * 1024 * 1024));
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido o demasiado grande' });
  }

  const { filePath, markdown } = body;
  if (!filePath || typeof markdown !== 'string') {
    return sendJson(res, 400, { ok: false, error: 'Faltan campos: filePath, markdown' });
  }

  const target = resolveContentFile(filePath, contentDir);
  if (target.error) return sendJson(res, 400, { ok: false, error: target.error });

  // Guarda: frontmatter TOML roto = no escribir (Hugo no compilaría)
  const validation = validateMarkdown(markdown);
  if (!validation.ok) return sendJson(res, 400, { ok: false, error: validation.error });

  // Backup de la versión anterior para poder deshacer (null = el archivo no existía → undo lo borra)
  const existed = fs.existsSync(target.abs);
  if (backups) {
    try {
      backups.set(target.rel, existed ? fs.readFileSync(target.abs, 'utf8') : null);
    } catch { /* sin backup posible */ }
  }

  try {
    fs.mkdirSync(path.dirname(target.abs), { recursive: true });
    fs.writeFileSync(target.abs, markdown, 'utf8');
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: `No se pudo escribir el archivo: ${err.message}` });
  }

  return sendJson(res, 200, {
    ok: true,
    file: target.rel,
    created: !existed,
    message: existed ? 'Markdown actualizado en disco' : 'Página nueva creada en content/',
    warning: validation.warning || null
  });
}

/* ------------------------------------------------------------------ */
/* GET /content-list · GET /content-file?path=… · POST /undo-markdown   */
/* ------------------------------------------------------------------ */

function handleContentList(req, res, contentDir) {
  let files;
  try {
    files = listContentFiles(contentDir);
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: 'No se pudo leer content/: ' + err.message });
  }
  return sendJson(res, 200, { ok: true, files });
}

function handleContentFile(req, res, contentDir, url) {
  const rel = url.searchParams.get('path') || '';
  const target = resolveContentFile(rel, contentDir);
  if (target.error) return sendJson(res, 400, { ok: false, error: target.error });
  if (!fs.existsSync(target.abs)) {
    return sendJson(res, 404, { ok: false, error: 'No existe: ' + target.rel });
  }
  let markdown;
  try {
    markdown = fs.readFileSync(target.abs, 'utf8');
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: err.message });
  }
  return sendJson(res, 200, { ok: true, path: target.rel, markdown });
}

/** Restaura la última versión previa guardada en memoria (un solo paso). */
function handleUndoMarkdown(req, res, contentDir, backups) {
  if (!backups || backups.size === 0) {
    return sendJson(res, 404, { ok: false, error: 'No hay ninguna edición previa que deshacer' });
  }
  const entries = [...backups.entries()];
  const [rel, prev] = entries[entries.length - 1];
  backups.delete(rel);
  const target = resolveContentFile(rel, contentDir);
  if (target.error) return sendJson(res, 400, { ok: false, error: target.error });
  try {
    if (prev === null) {
      if (fs.existsSync(target.abs)) fs.unlinkSync(target.abs);
    } else {
      fs.writeFileSync(target.abs, prev, 'utf8');
    }
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: 'No se pudo restaurar: ' + err.message });
  }
  return sendJson(res, 200, { ok: true, file: rel, message: 'Restaurada la versión anterior de ' + rel });
}

/* ------------------------------------------------------------------ */
/* Endpoint POST /emmet  { abbreviation } → HTML expandido              */
/* ------------------------------------------------------------------ */

async function handleEmmet(req, res, emmetSnippets, emmetVars) {
  let body;
  try {
    body = JSON.parse(await readBody(req, 64 * 1024));
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido' });
  }

  const abbr = typeof body.abbreviation === 'string' ? body.abbreviation.trim() : '';
  if (!abbr) {
    return sendJson(res, 400, { ok: false, error: 'Falta el campo: abbreviation' });
  }
  if (abbr.length > 8000) {
    return sendJson(res, 400, { ok: false, error: 'Abreviatura demasiado larga (máx. 8000 caracteres)' });
  }
  const aliases = { ...DEFAULT_VAR_ALIASES, ...(emmetVars || {}) };
  const localVars = Array.isArray(body.localVars) ? body.localVars.map(String) : [];

  let pre;
  try {
    pre = preprocessAbbreviation(abbr, localVars);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: String(err.message) });
  }

  let html;
  try {
    html = expandEmmet(pre.abbr, emmetSnippets);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: 'Abreviatura Emmet inválida: ' + String(err.message).split('\n')[0] });
  }
  if (!html || !html.trim()) {
    return sendJson(res, 400, { ok: false, error: 'La abreviatura no produjo HTML' });
  }
  html = postprocessHtml(html, aliases, pre.tpls, localVars);
  // emmet añade href="" a los <a> sin href: si la abreviatura no mencionaba href, se quita
  if (!/href/i.test(pre.abbr)) {
    html = html.replace(/<a\b([^>]*?)\shref=""(?=[^>]*>)/g, '<a$1');
  }

  return sendJson(res, 200, { ok: true, html, vars: pre.vars, tpls: pre.tpls });
}

/* ------------------------------------------------------------------ */
/* Endpoint POST /structure  { filePath, selector, index, dv? }        */
/*                                                                    */
/* Devuelve la SECCIÓN del elemento (ancestro section/article o con    */
/* data-dv) serializada a emmet enriquecido. El data-dv nunca aparece */
/* en el emmet visible (es identidad interna); sí en internalAbbreviation */
/* ------------------------------------------------------------------ */

async function handleStructure(req, res, layoutsDir, emmetSnippets, emmetVars) {
  let body;
  try {
    body = JSON.parse(await readBody(req, 64 * 1024));
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido' });
  }

  const { filePath, selector, index, dv } = body;
  const hasDv = dv !== undefined && dv !== null && String(dv).trim() !== '';
  if (!filePath || (!hasDv && typeof selector !== 'string')) {
    return sendJson(res, 400, { ok: false, error: 'Faltan campos: filePath y (dv o selector)' });
  }

  const matchCount = Number(body.matchCount || 1); // v0.14.1: para preferir la plantilla del bucle
  const loopIndex = Number.isInteger(body.loopIndex) ? body.loopIndex : undefined; // v0.14.1
  const target = findLayoutTarget(layoutsDir, filePath, selector, index, hasDv ? String(dv) : null, false, matchCount, loopIndex, Number.isInteger(body.intraIndex) ? body.intraIndex : undefined);
  if (target.error) return sendJson(res, target.status, { ok: false, error: target.error, ...targetExtra(target) });

  if (target.rootTag) {
    return sendJson(res, 400, { ok: false, error: 'Selecciona un elemento dentro de la página (no body/html) para ver su estructura' });
  }

  const root = findSectionRoot(target.node);
  const loc = root.sourceCodeLocation;
  if (!loc || loc.startOffset == null || loc.endOffset == null) {
    return sendJson(res, 500, { ok: false, error: 'No hay offsets utilizables para la sección' });
  }

  const relFile = path.relative(layoutsDir, target.file).split(path.sep).join('/');
  const rootHtml = target.html.slice(loc.startOffset, loc.endOffset);
  const inRange = isInRange(target.html, loc.startOffset);
  const aliases = { ...DEFAULT_VAR_ALIASES, ...(emmetVars || {}) };
  // classes=false (default) → la estructura se sirve LIMPIA, sin .clases (se
  // re-inyectan solas al aplicar); classes=true → se ven las clases (toggle UI)
  const showClasses = body.classes === true;
  // rangeCheck: dentro de {{ range }}/.Params son del item → no convertir a =var
  const rangeCheck = (node) => {
    const l = node.sourceCodeLocation;
    const off = l && l.startTag ? l.startTag.startOffset : (l ? l.startOffset : 0);
    return isInRange(target.html, off);
  };
  // variables locales del layout ({{ $hero := … }}) para quitarles el $ en la vista
  const localVars = [...new Set([...target.html.matchAll(/\{\{-?\s*\$([A-Za-z_]\w*)\s*:=/g)].map(m => m[1]))];
  const ser = serializeRoot(root, aliases, { showClasses, rangeCheck, localVars });

  // v0.14.0 (rama estructura-html): format "html" sirve también la sección como HTML
  // plano indentado (sin data-dv ni class salvo classes=true; los {{ … }} van como texto).
  // El emmet queda como fallback (viewFormat "emmet").
  const viewFormat = body.format === 'html' ? 'html' : 'emmet';
  let htmlView = null;
  if (viewFormat === 'html') {
    htmlView = serializeRootHtml({ start: loc.startOffset, end: loc.endOffset }, target.html, { showClasses }).html;
  }

  // v0.13.7 (issue #6): validar el round-trip — la abreviatura servida debe re-expandirse
  // sola (preprocess + emmet por segmentos `---`). Sólo en vista emmet; en HTML plano no
  // hay capa emmet que re-expandir (v0.14.0).
  let roundTrip = { ok: true };
  if (viewFormat === 'emmet') {
    try {
      for (const seg of splitSections(ser.abbreviation)) {
        const pre = preprocessAbbreviation(seg, localVars);
        expandEmmet(pre.abbr, emmetSnippets);
      }
    } catch (err) {
      roundTrip = { ok: false, error: String(err.message).split('\n')[0] };
      console.error('[structure] round-trip roto en', relFile, 'dv=' + ((root.attribs || {})[DV_ATTR] || '?') + ':', roundTrip.error);
    }
  }

  return sendJson(res, 200, {
    ok: true,
    file: relFile,
    rootDv: (root.attribs && root.attribs[DV_ATTR]) || null,
    selector: target.usedSelector,
    dv: target.usedDv,
    inRange,
    loop: target.loop || null, // v0.14.1: { expr, index, count } si la sección está en la plantilla del bucle
    loopSuspected: !!target.loopSuspected,
    classes: showClasses,
    classCount: ser.classCount,
    abbreviation: ser.abbreviation,
    internalAbbreviation: ser.internalAbbreviation,
    hasHtmlComments: ser.hasHtmlComments,
    localVars,
    literalVars: ser.literalVars,
    roundTrip,
    viewFormat,
    htmlView,
    fallbackGlobal: !!target.fallbackGlobal, // v0.13.9 (issue #1)
    html: rootHtml
  });
}

/* ------------------------------------------------------------------ */
/**
 * v0.15.0: diff por líneas (LCS) entre dos textos, con 1 línea de contexto alrededor
 * de cada bloque cambiado ("  …" entre medias). Para el dryRun de /structure-apply.
 */
function lineDiff(a, b) {
  const A = String(a == null ? '' : a).split('\n');
  const B = String(b == null ? '' : b).split('\n');
  const n = A.length, m = B.length;
  if (n === 0 && m === 0) return '';
  if (A.join('\n') === B.join('\n')) return '';
  if ((n + 1) * (m + 1) > 4000000) {
    // guarda para textos enormes: diff trivial
    return A.map(l => '- ' + l).concat(B.map(l => '+ ' + l)).join('\n');
  }
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const raw = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { raw.push({ t: ' ', l: A[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { raw.push({ t: '-', l: A[i] }); i++; }
    else { raw.push({ t: '+', l: B[j] }); j++; }
  }
  while (i < n) { raw.push({ t: '-', l: A[i] }); i++; }
  while (j < m) { raw.push({ t: '+', l: B[j] }); j++; }
  // comprimir: fuera de los bloques cambiados, conservar sólo 1 línea de contexto
  const changed = raw.map(r => r.t !== ' ');
  const out = [];
  let prevKept = false;
  for (let idx = 0; idx < raw.length; idx++) {
    const isChange = changed[idx];
    const nearChange = changed[idx - 1] || changed[idx + 1];
    if (isChange || nearChange) {
      out.push(raw[idx].t + ' ' + raw[idx].l);
      prevKept = true;
    } else if (prevKept) {
      out.push('  …');
      prevKept = false;
    }
  }
  return out.join('\n');
}

/* Endpoint POST /structure-apply                                      */
/*                                                                    */
/* Reemplaza la sección del layout por el emmet editado (splice del     */
/* rango del nodo raíz; el resto del archivo queda byte-idéntico).     */
/* - `---` separa secciones nuevas: sus raíces reciben data-dv nuevo.   */
/* - `=nombre` → {{ .Params.nombre }} y la clave se crea en el .md      */
/*   (valor inicial = el propio nombre) si no existe.                   */
/* - Guardas: plantillas balanceadas, data-dv sin duplicar, dv obsoleto */
/*   → 404 sin fallback. Vacío = borrar la sección (guarda de bloques).  */
/* ------------------------------------------------------------------ */

async function handleStructureApply(req, res, layoutsDir, contentDir, emmetSnippets, emmetVars, backups) {
  let body;
  try {
    body = JSON.parse(await readBody(req, 256 * 1024));
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido o demasiado grande' });
  }

  const { filePath, selector, index, dv, rootDv, abbreviation, contentFile } = body;
  const useHtml = typeof body.html === 'string'; // v0.14.0 (rama estructura-html): vista HTML plano
  const hasDv = dv !== undefined && dv !== null && String(dv).trim() !== '';
  if (!filePath || (!hasDv && typeof selector !== 'string') || (!useHtml && typeof abbreviation !== 'string')) {
    return sendJson(res, 400, { ok: false, error: 'Faltan campos: filePath, (dv o selector) y (html o abbreviation)' });
  }

  const matchCount = Number(body.matchCount || 1); // v0.14.1: para preferir la plantilla del bucle
  const loopIndex = Number.isInteger(body.loopIndex) ? body.loopIndex : undefined; // v0.14.1
  const target = findLayoutTarget(layoutsDir, filePath, selector, index, hasDv ? String(dv) : null, true, matchCount, loopIndex, Number.isInteger(body.intraIndex) ? body.intraIndex : undefined);
  if (target.error) return sendJson(res, target.status, { ok: false, error: target.error, ...targetExtra(target) });

  if (target.rootTag) {
    return sendJson(res, 400, { ok: false, error: 'No se puede editar la estructura de body/html desde aquí' });
  }

  const relFile = path.relative(layoutsDir, target.file).split(path.sep).join('/');

  const dup = duplicateDv(target.html);
  if (dup) {
    return sendJson(res, 400, { ok: false, error: `${DV_ATTR}="${dup}" duplicado en ${relFile}. Corrígelo antes de aplicar.` });
  }

  // Localizar la raíz de la sección: por rootDv si viene (más estable), si no, subiendo desde el elemento
  let root = null;
  if (rootDv !== undefined && rootDv !== null && String(rootDv).trim() !== '') {
    if (!isDvValid(rootDv)) return sendJson(res, 400, { ok: false, error: 'rootDv inválido' });
    const loc2 = locateByDvInFile(target.html, String(rootDv));
    if (loc2 && loc2.dup) return sendJson(res, 400, { ok: false, error: `${DV_ATTR}="${loc2.dup}" duplicado en ${relFile}.` });
    if (!loc2 || !loc2.node) {
      return sendJson(res, 404, { ok: false, error: `La sección ${DV_ATTR}="${rootDv}" ya no existe en ${relFile} (¿borrada o movida?). Recarga la estructura.` });
    }
    root = loc2.node;
  } else {
    root = findSectionRoot(target.node);
  }

  const loc = root.sourceCodeLocation;
  if (!loc || loc.startOffset == null || loc.endOffset == null) {
    return sendJson(res, 500, { ok: false, error: 'No hay offsets utilizables para la sección' });
  }

  const rootHtml = target.html.slice(loc.startOffset, loc.endOffset);
  const inRange = isInRange(target.html, loc.startOffset);
  const aliases = { ...DEFAULT_VAR_ALIASES, ...(emmetVars || {}) };

  // v0.14.0: con html (vista HTML plano) no hay `---`; texto vacío = borrar la sección
  const segments = useHtml ? (body.html.trim() ? [body.html] : []) : splitSections(abbreviation || '');
  let output;
  const assignedDvs = [];
  const allVars = [];
  const warnings = [];
  let deleted = false;
  let strippedDvs = []; // v0.16.0: data-dv pegados quitados/reasignados (rama estructura-fiable)
  let dvMoves = [];     // v0.16.0: data-dv que aterrizaron en otro tag

  if (segments.length === 0) {
    // Estructura vacía = borrar la sección (misma guarda de bloques que /delete)
    const openers = (rootHtml.match(/\{\{\s*(if|range|with|block|define|partial)\b/g) || []).length;
    const closers = (rootHtml.match(/\{\{\s*end\s*\}\}/g) || []).length;
    if (openers !== closers) {
      return sendJson(res, 500, { ok: false, error: 'La sección contiene plantillas de bloque desbalanceadas; no se borra. Archivo no modificado.' });
    }
    output = target.html.slice(0, loc.startOffset) + target.html.slice(loc.endOffset);
    deleted = true;
  } else {
    const parts = [];
    // variables locales del layout ({{ $hero := … }}): quitan el $ en la vista
    // y se lo devuelven al expandir
    const localVars = [...new Set([...target.html.matchAll(/\{\{-?\s*\$([A-Za-z_]\w*)\s*:=/g)].map(m => m[1]))];
    if (useHtml) {
      // v0.14.0: vista HTML plano — las líneas sueltas que no son HTML ni {{ … }} son
      // abreviaturas emmet (bloques nuevos) y se expanden aquí (=var → clave en el .md).
      let expanded;
      try {
        expanded = expandInlineEmmet(body.html, localVars, aliases, emmetSnippets);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: String(err.message) });
      }
      parts.push(expanded.html);
      allVars.push(...expanded.vars);
    } else {
      for (let si = 0; si < segments.length; si++) {
        const seg = segments[si];
        const segTag = segments.length > 1 ? ` (sección ${si + 1} de ${segments.length})` : '';
        let pre;
        try {
          pre = preprocessAbbreviation(seg, localVars);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: String(err.message) + segTag });
        }
        let h;
        try {
          h = expandEmmet(pre.abbr, emmetSnippets);
        } catch (err) {
          // v0.13.7 (issue #6): el error dice QUÉ sección rompe, no un genérico
          return sendJson(res, 400, { ok: false, error: 'Abreviatura Emmet inválida' + segTag + ': ' + String(err.message).split('\n')[0] });
        }
        h = postprocessHtml(h, aliases, pre.tpls, localVars);
        if (!/href/i.test(pre.abbr)) h = h.replace(/<a\b([^>]*?)\shref=""(?=[^>]*>)/g, '<a$1');
        parts.push(h);
        allVars.push(...pre.vars);
      }
    }
    let newHtml = parts.join('\n');
    // data-dv: heredados por matching con el subárbol viejo + nuevos en TODOS los nodos nuevos
    // (v0.16.0, rama estructura-fiable: assignNew; los dv pegados ajenos se strippean y reasignan)
    const firstDvGlobal = nextDvIdGlobal(layoutsDir); // v0.13.9: unicidad global
    const matched = useHtml
      ? matchDvSplice(newHtml, rootHtml, firstDvGlobal, { assignNew: !inRange, assignNewRoots: !inRange, showClasses: body.classes === true })
      : matchDvIntoFragment(newHtml, rootHtml, firstDvGlobal, { assignNewRoots: !inRange });
    newHtml = matched.html;
    assignedDvs.push(...matched.assigned);
    strippedDvs = matched.strippedDvs || []; // v0.16.0
    dvMoves = matched.dvMoves || [];         // v0.16.0

    // v0.18.0 (rama estructura-avisos): avisar YA en el diff si el HTML nuevo usa
    // variables locales $x que no se definen en este archivo — Hugo fallaría al
    // renderizar ("undefined variable $x") y el render check lo revertiría después.
    {
      const definedLocals = new Set([...target.html.matchAll(/\{\{-?\s*\$([A-Za-z_]\w*)\s*:=/g)].map(m => m[1]));
      const usedLocals = new Set();
      for (const t of newHtml.matchAll(/\{\{-?[\s\S]*?-?\}\}/g)) {
        for (const v of t[0].matchAll(/\$([A-Za-z_]\w*)/g)) usedLocals.add(v[1]);
      }
      const definedElsewhere = new Map(); // var → archivo de la página donde se define
      // candidatos de la PÁGINA pedida (index → todos sus partials, p. ej. hero.html),
      // no sólo los del partial destino: las variables locales se definen al inicio de
      // cada partial y se comparten por la página
      const askedAbs = resolveLayoutFile(filePath, layoutsDir) || target.file;
      const searchFiles = new Set([...pageLayoutCandidates(layoutsDir, askedAbs), target.file]);
      for (const f of searchFiles) {
        if (f === target.file) continue;
        let h; try { h = fs.readFileSync(f, 'utf8'); } catch { continue; }
        for (const m of h.matchAll(/\{\{-?\s*\$([A-Za-z_]\w*)\s*:=/g)) {
          if (!definedElsewhere.has(m[1])) definedElsewhere.set(m[1], path.relative(layoutsDir, f).split(path.sep).join('/'));
        }
      }
      for (const v of usedLocals) {
        if (definedLocals.has(v)) continue;
        const where = definedElsewhere.get(v);
        warnings.push(`{{ $${v} }} se usa pero no se define en ${relFile}` + (where ? ` (se define en ${where})` : ' ni en ningún layout de la página') + ' — Hugo fallará al renderizar ("undefined variable"). Añade {{ $' + v + ' := … }} al inicio del partial o usa .Params directamente.');
      }
    }

    // v0.14.0 (modo html): si el resultado es semánticamente idéntico a la sección
    // original (apply sin tocar, sólo re-formateado), se conserva el original
    // byte-idéntico en vez de escribir el texto re-indentado.
    if (useHtml) {
      const normWs = (s) => String(s).replace(/>\s+</g, '><').replace(/\s+/g, ' ').trim();
      if (normWs(newHtml) === normWs(rootHtml)) newHtml = rootHtml;
    }

    output = target.html.slice(0, loc.startOffset) + newHtml + target.html.slice(loc.endOffset);

    // v0.13.14 (issue #7): aviso temprano si el resultado deja una expr con `.`
    // (.Params.x, .Title, alias) dentro de un bloque (range/with/if). NO se rechaza
    // en falso: hay casos legítimos (p. ej. {{ range .Pages }} + {{ .Title }}).
    // El render check tras escribir (abajo) es el que confirma de verdad si Hugo
    // compila, y revierte si no.
    const badDot = dotExprInsideBlock(output);
    if (badDot) {
      warnings.push(`{{ ${badDot} }} queda dentro de un bloque ({{ range }}/{{ with }}/{{ if }}): si el item no es una página, Hugo dará error al renderizar`);
    }

    // Guardas de plantillas: el archivo completo debe quedar balanceado y el
    // delta de la sección solo puede crecer en parejas {{ }} emparejadas (=var nuevas)
    if (!templatesBalanced(output)) {
      return sendJson(res, 500, { ok: false, error: 'El resultado dejaría las plantillas Hugo desbalanceadas. Archivo no modificado.' });
    }
    const dOld = tplCounts(rootHtml);
    const dNew = tplCounts(newHtml);
    if (dNew.blockDelta !== dOld.blockDelta || (dNew.open - dOld.open) !== (dNew.close - dOld.close)) {
      return sendJson(res, 500, { ok: false, error: 'Cambiaría el balance de plantillas de la sección. Archivo no modificado.' });
    }
    const dup2 = duplicateDv(output);
    if (dup2) {
      return sendJson(res, 400, { ok: false, error: `${DV_ATTR}="${dup2}" quedaría duplicado en ${relFile}. Archivo no modificado.` });
    }
    // v0.13.9: ids globales → el marcador no retrocede bajo ellos
    const maxAssigned2 = assignedDvs.length ? String(Math.max(...assignedDvs.map(Number))) : '0';
    output = withDvNextMarkerAtLeast(output, maxAssigned2);
  }

  // Autoinsert de variables en el .md (todo en memoria y validado ANTES de escribir nada)
  // v0.13.14 (issue #7): si la sección está dentro de {{ range }} NO se toca el .md:
  // las variables del .md no existen dentro del bucle (el dot es el item).
  let mdResult = null;
  let mdTarget = null;
  let mdPrevContent = null;
  const mdSkippedInRange = !!(contentFile && inRange);
  if (contentFile && !inRange) {
    const ct = resolveContentFile(contentFile, contentDir);
    if (ct.error) return sendJson(res, 400, { ok: false, error: ct.error });
    const existed = fs.existsSync(ct.abs);
    const cur = existed ? fs.readFileSync(ct.abs, 'utf8') : null;
    mdTarget = ct;
    mdPrevContent = cur;
    // literalVars: texto hardcodeado migrado a variable → valor inicial = el texto original
    const initialValues = (body.literalVars && typeof body.literalVars === 'object') ? body.literalVars : null;
    mdResult = insertVarsIntoMarkdown(cur, allVars, aliases, ct, initialValues);
    if (!mdResult.ok) return sendJson(res, 400, { ok: false, error: 'No se pudo actualizar el .md: ' + mdResult.error });
    const v = validateMarkdown(mdResult.md);
    if (!v.ok) return sendJson(res, 400, { ok: false, error: v.error });
  }

  // v0.15.0: dryRun — se calcula TODO (guardas incluidas: plantillas balanceadas, dv,
  // .md validado) pero NO se escribe nada; se devuelve el diff para que el panel lo
  // muestre antes de confirmar.
  if (body.dryRun === true) {
    return sendJson(res, 200, {
      ok: true,
      dryRun: true,
      file: relFile,
      deleted,
      assignedDvs,
      strippedDvs, // v0.16.0: data-dv pegados que se quitaron/reasignaron
      dvMoves,     // v0.16.0: data-dv que aterrizaron en otro tag (reordenaciones)
      insertedVars: mdResult ? mdResult.inserted : [],
      unusedVars: mdResult ? mdResult.unused : [],
      mdSkippedInRange,
      inRange,
      loop: target.loop || null,
      warnings,
      diff: lineDiff(target.html, output),
      mdDiff: mdResult ? lineDiff(mdPrevContent == null ? '' : mdPrevContent, mdResult.md) : null
    });
  }

  // Escribir: primero el layout, luego el .md (ya validado)
  const originalLayoutHtml = target.html;
  try {
    fs.writeFileSync(target.file, output, 'utf8');
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: `No se pudo escribir el layout: ${err.message}` });
  }
  let mdWritten = false;
  if (mdResult && (mdResult.inserted.length > 0 || mdResult.created)) {
    try {
      if (backups) {
        try { backups.set(mdResult.rel, mdResult.existed ? fs.readFileSync(mdResult.abs, 'utf8') : null); } catch { /* sin backup */ }
      }
      fs.mkdirSync(path.dirname(mdResult.abs), { recursive: true });
      fs.writeFileSync(mdResult.abs, mdResult.md, 'utf8');
      mdWritten = true;
    } catch (err) {
      // revertir el layout para no dejar la web rota a medias
      try { fs.writeFileSync(target.file, originalLayoutHtml, 'utf8'); } catch { /* mejor esfuerzo */ }
      return sendJson(res, 500, { ok: false, error: `La estructura se guardó en ${relFile} pero falló escribir ${mdResult.rel}: ${err.message}` });
    }
  }

  // v0.13.14 (issue #7): render check — si Hugo no compila lo recién escrito
  // (p. ej. {{ .Params.x }} dentro de un {{ range }} cuyo item no es página),
  // se revierte layout y .md y se devuelve el error real de Hugo.
  const projectRoot = path.dirname(layoutsDir);
  const hasHugoCfg = HUGO_CONFIG_FILES.some(f => fs.existsSync(path.join(projectRoot, f)));
  const hugoBin = whichHugo();
  if (hasHugoCfg && hugoBin) {
    const chk = hugoRenderCheck(projectRoot, hugoBin);
    if (!chk.ok) {
      try { fs.writeFileSync(target.file, originalLayoutHtml, 'utf8'); } catch { /* mejor esfuerzo */ }
      if (mdWritten && mdTarget) {
        try {
          if (mdPrevContent == null) fs.rmSync(mdTarget.abs, { force: true });
          else fs.writeFileSync(mdTarget.abs, mdPrevContent, 'utf8');
        } catch { /* mejor esfuerzo */ }
      }
      return sendJson(res, 500, {
        ok: false,
        error: 'Hugo no compila tras el cambio (revertido automáticamente): ' + chk.error,
        hint: 'El error de Hugo indica archivo y línea. Dentro de {{ range }}/{{ with }} usa la variable del bucle ($item…), no .Params.'
      });
    }
  }

  return sendJson(res, 200, {
    warnings,
    ok: true,
    file: relFile,
    rootDv: (root.attribs && root.attribs[DV_ATTR]) || (rootDv ? String(rootDv) : null),
    selector: target.usedSelector,
    dv: target.usedDv,
    deleted,
    assignedDvs,
    strippedDvs, // v0.16.0
    dvMoves,     // v0.16.0
    insertedVars: mdResult ? mdResult.inserted : [],
    unusedVars: mdResult ? mdResult.unused : [],
    contentFile: contentFile || null,
    mdSkippedInRange,
    inRange,
    loop: target.loop || null, // v0.14.1: { expr, index, count } si la sección editada es la plantilla del bucle
    message: deleted
      ? 'Sección eliminada del layout'
      : 'Estructura aplicada y guardada en disco'
  });
}

/* ------------------------------------------------------------------ */
/* Archivos estáticos servidos por el puente (editor de content)     */
/* ------------------------------------------------------------------ */

const VENDOR_FILES = {
  '/vendor/marked.js': { file: path.join(__dirname, '..', 'node_modules', 'marked', 'lib', 'marked.umd.js'), type: 'text/javascript; charset=utf-8' },
  '/vendor/dompurify.js': { file: path.join(__dirname, '..', 'node_modules', 'dompurify', 'dist', 'purify.min.js'), type: 'text/javascript; charset=utf-8' }
};

function serveFile(req, res, absPath, contentType) {
  let content;
  try {
    content = fs.readFileSync(absPath);
  } catch {
    return sendJson(res, 500, { ok: false, error: 'No se pudo servir: ' + path.basename(absPath) });
  }
  res.writeHead(200, {
    'Content-Type': contentType,
    'Access-Control-Allow-Origin': '*',
    'Content-Length': content.length,
    'Cache-Control': 'no-store'
  });
  res.end(req.method === 'HEAD' ? undefined : content);
}

/* ------------------------------------------------------------------ */
/* Servidor HTTP (exportable para tests)                               */
/* ------------------------------------------------------------------ */

function createBridge({ layoutsDir, staticDir, contentDir, emmetSnippets, emmetVars, componentsCss, uiCfg, port = 3000, host = HOST }) {
  const staticDirAbs = staticDir || path.resolve(path.dirname(layoutsDir), 'static');
  const contentDirAbs = contentDir || path.resolve(path.dirname(layoutsDir), 'content');
  // CSS de componentes (v0.12.0): por defecto assets/css/main.css junto a layouts/
  const componentsCssAbs = componentsCss || path.resolve(path.dirname(layoutsDir), 'assets', 'css', 'main.css');
  const backups = new Map(); // rel path → contenido previo (null = no existía) para /undo-markdown
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${host}:${port}`);

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Content-Length': 0
      });
      res.end();
      return;
    }

    if (req.method === 'POST' && url.pathname === '/save') {
      await handleSave(req, res, layoutsDir, componentsCssAbs);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/assign-id') {
      await handleAssignId(req, res, layoutsDir);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/assign-all') {
      await handleAssignAll(req, res, layoutsDir);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/locate') {
      await handleLocate(req, res, layoutsDir);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/delete') {
      await handleDelete(req, res, layoutsDir);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/insert-html') {
      await handleInsertHtml(req, res, layoutsDir);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/save-markdown') {
      await handleSaveMarkdown(req, res, contentDirAbs, backups);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/undo-markdown') {
      handleUndoMarkdown(req, res, contentDirAbs, backups);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/emmet') {
      await handleEmmet(req, res, emmetSnippets, emmetVars);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/structure') {
      await handleStructure(req, res, layoutsDir, emmetSnippets, emmetVars);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/structure-apply') {
      await handleStructureApply(req, res, layoutsDir, contentDirAbs, emmetSnippets, emmetVars, backups);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/content-list') {
      handleContentList(req, res, contentDirAbs);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/content-file') {
      handleContentFile(req, res, contentDirAbs, url);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/content') {
      return serveFile(req, res, path.join(PUBLIC_DIR, 'content-editor.html'), 'text/html; charset=utf-8');
    }

    if (req.method === 'GET' && url.pathname === '/content-editor.js') {
      return serveFile(req, res, path.join(PUBLIC_DIR, 'content-editor.js'), 'text/javascript; charset=utf-8');
    }

    if (req.method === 'GET' && VENDOR_FILES[url.pathname]) {
      const v = VENDOR_FILES[url.pathname];
      return serveFile(req, res, v.file, v.type);
    }

    if (req.method === 'GET' && url.pathname === '/components') {
      handleComponents(req, res, layoutsDir, componentsCssAbs);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, { ok: true, service: 'openhugo-devtools-bridge', port });
    }

    // v0.20.0 (rama sin-boton-flotante): config de UI para el cliente — p. ej.
    // devtools.config.json {"ui":{"floatButton":false}} quita el botón flotante
    // (el modo inspección queda sólo con ⌥E / Alt+E). Por defecto activo.
    if (req.method === 'GET' && url.pathname === '/ui-config') {
      const floatButton = !(uiCfg && uiCfg.floatButton === false);
      return sendJson(res, 200, { ok: true, floatButton });
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === '/visual-inspector.js') {
      const file = path.join(PUBLIC_DIR, 'visual-inspector.js');
      try {
        const content = fs.readFileSync(file);
        res.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Content-Length': content.length,
          'Cache-Control': 'no-store' // sin esto el navegador puede cachear el JS viejo y los atajos nuevos no llegan
        });
        res.end(req.method === 'HEAD' ? undefined : content);
      } catch (err) {
        sendJson(res, 500, { ok: false, error: 'Cliente no encontrado' });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Endpoint no encontrado' });
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, host, () => {
      console.log(`[devtools-bridge] Escuchando en http://${host}:${port}`);
      console.log(`[devtools-bridge] Directorio de layouts: ${layoutsDir}`);
      resolve(server);
    });
  });
}

module.exports = {
  createBridge,
  selectorVariants,
  locateInHtml,
  findLayoutTarget,
  deleteNode,
  insertHtmlAt,
  resolveContentFile,
  expandEmmet,
  validateMarkdown,
  listContentFiles,
  DV_ATTR,
  DV_NEXT_RE,
  DV_NEXT_LEGACY_RE,
  stripHugoComments,
  dvValues,
  nextDvId,
  withDvNextMarker,
  duplicateDv,
  isDvValid,
  isInRange,
  enclosingRangeExpr, // v0.14.1 (rama loop-plantilla)
  partialRangeCallers, // v0.14.1
  appendToTemplateClassAttr, // v0.14.1
  findLoopTarget, // v0.14.1
  locateLoopInPage, // v0.14.1
  countVariantInRange, // v0.14.6
  listVariantInRange, // v0.15.0
  lineDiff, // v0.15.0
  locateByDvId,
  locateByDvInFile,
  templateRanges,
  offsetInRanges,
  FROM_TEMPLATE_HINT,
  partialsReferencedIn,
  pageLayoutCandidates,
  nextDvIdGlobal,
  withDvNextMarkerAtLeast,
  assignAllDvInHtml, // v0.16.0 (rama estructura-fiable)
  dvAncestorOf,      // v0.16.0
  locateUnderAncestorDv, // v0.16.0
  spliceDvAttr,
  spliceDvAttrRoot,
  spliceDvAndClassAttr,
  assignDvToFragment,
  DEFAULT_VAR_ALIASES,
  preprocessAbbreviation,
  postprocessHtml,
  findSectionRoot,
  serializeRoot,
  countClasses,
  splitSections,
  matchDvIntoFragment,
  matchIntoFragment: matchDvIntoFragment,
  tplCounts,
  templatesBalanced,
  insertVarsIntoMarkdown,
  parseComponentTokens,
  findUtilityBlocks,
  listComponents,
  upsertComponent,
  removeComponent,
  bracesBalanced,
  countClassUsageInHtml
};

if (require.main === module) {
  const projectRoot = process.cwd();
  const port = Number(process.env.DEVTOOLS_PORT || 3000);
  let emmetSnippets = {};
  let emmetVars = {};
  let componentsCss; // v0.12.0: components.css en devtools.config.json (default assets/css/main.css)
  let uiCfg; // v0.20.0: sección "ui" de devtools.config.json (p. ej. floatButton: false)
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'devtools.config.json'), 'utf8'));
    emmetSnippets = (cfg.emmet && cfg.emmet.snippets) || {};
    emmetVars = (cfg.emmet && cfg.emmet.vars) || {};
    if (cfg.ui && typeof cfg.ui === 'object') uiCfg = cfg.ui;
    if (cfg.components && typeof cfg.components.css === 'string' && cfg.components.css.trim()) {
      componentsCss = path.resolve(projectRoot, cfg.components.css);
    }
  } catch { /* sin config */ }
  createBridge({
    layoutsDir: path.join(projectRoot, 'layouts'),
    staticDir: path.join(projectRoot, 'static'),
    contentDir: path.join(projectRoot, 'content'),
    emmetSnippets,
    emmetVars,
    componentsCss,
    uiCfg,
    port
  }).catch(err => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[devtools-bridge] Puerto ${port} ocupado. Hay otro proceso escuchando ahí.`);
      console.error('  Solución: mátalo con `lsof -ti :' + port + ' | xargs kill` o usa otro puerto: DEVTTOOLS_PORT=3001 devtools dev');
    } else {
      console.error('[devtools-bridge] Error del servidor:', err.message);
    }
    process.exit(1);
  });
}
