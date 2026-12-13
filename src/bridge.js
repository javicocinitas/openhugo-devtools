/**
 * bridge.js — openhugo-devtools
 *
 * Puente local entre el Inspector Visual y los archivos de Hugo.
 * Endpoints: POST /save          { filePath, selector, index, newClasses, matchCount? }
 *            POST /delete        { filePath, selector, index }
 *            POST /insert-html   { filePath, selector, index, html, position? }
 *            POST /save-markdown { filePath, markdown }   (sólo .md dentro de content/, valida frontmatter)
 *            POST /undo-markdown  → restaura la última versión previa de un .md
 *            POST /emmet         { abbreviation }         → HTML expandido (snippets propios vía config)
 *            GET /content-list · GET /content-file?path=… · GET /content (editor) · GET /health
 *
 * Estrategia QUIRÚRGICA: localiza el elemento con cheerio + sourceCodeLocationInfo
 * (offsets de parse5) y reemplaza SOLO el atributo class en el texto original.
 *
 * Fallbacks:
 *  - Si el selector exacto no existe (p. ej. article:nth-child(3) dentro de un
 *    {{ range }} que en el archivo es una sola plantilla), se reintenta
 *    colapsando los :nth-child(n>1).
 *  - Si el archivo indicado no lo contiene, se busca en TODO layouts/**
 *    (partials incluidos) y se edita el primer archivo que lo tenga.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');
const { expandEmmet } = require('./emmet.js');
const { listContentFiles, validateMarkdown } = require('./content.js');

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

/**
 * Variantes del selector para localizar la PLANTILLA cuando el DOM tiene
 * repeticiones por {{ range }}: primero el exacto, luego sin nth-child>1,
 * luego todo nth-child → (1).
 */
function selectorVariants(selector) {
  const variants = [selector];
  const noBigNth = selector.replace(/:nth-child\(([2-9]\d*)\)/g, '');
  if (noBigNth !== selector) variants.push(noBigNth);
  const allFirst = selector.replace(/:nth-child\(\d+\)/g, ':nth-child(1)');
  if (allFirst !== selector && !variants.includes(allFirst)) variants.push(allFirst);
  const noNth = selector.replace(/:nth-child\(\d+\)/g, '');
  if (!variants.includes(noNth)) variants.push(noNth);
  // El camino puede cruzar archivos (main/partials en baseof.html, contenido en la
  // página): probar también recortando padres por la izquierda ("div > section > div"
  // → "section > div" → "div"), de más específico a menos.
  const parts = selector.split(' > ');
  for (let i = 1; i < parts.length; i++) {
    const v = parts.slice(i).join(' > ');
    if (!variants.includes(v)) variants.push(v);
  }
  return variants;
}

/** Localiza el nodo en un HTML dado probando variantes del selector. */
function locateInHtml(html, selector, index) {
  const $ = cheerio.load(html, { xmlMode: false, decodeEntities: false, sourceCodeLocationInfo: true }, false);
  for (const variant of selectorVariants(selector)) {
    let $t;
    try { $t = $(variant).eq(index); } catch { continue; }
    if ($t.length > 0) {
      const node = $t.get(0);
      if (node.sourceCodeLocation && node.sourceCodeLocation.startTag) {
        return { node, usedSelector: variant };
      }
    }
  }
  return null;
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
/* ------------------------------------------------------------------ */

async function handleSave(req, res, layoutsDir) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido' });
  }

  const { filePath, selector, index, newClasses } = body;
  const matchCount = Number(body.matchCount || 1);

  if (!filePath || typeof selector !== 'string' || index === undefined || typeof newClasses !== 'string') {
    return sendJson(res, 400, { ok: false, error: 'Faltan campos: filePath, selector, index, newClasses' });
  }

  const absPath = resolveLayoutFile(filePath, layoutsDir);
  if (!absPath || !fs.existsSync(absPath)) {
    return sendJson(res, 404, { ok: false, error: `Archivo de layout no encontrado: ${filePath}` });
  }

  // "main > ..." solo si el archivo destino es un layout de contenido
  const cleanSelector = selector.replace(/^main(:nth-child\(\d+\))?\s*>\s*/, '');

  const safeClasses = newClasses.trim().replace(/"/g, '&quot;');
  const classAttr = 'class="' + safeClasses + '"';
  const countTemplates = (s) => (s.match(/\{\{/g) || []).length;

  // 1) archivo pedido primero, luego el resto de layouts/ (partials incluidos)
  const candidates = [absPath, ...listLayoutFiles(layoutsDir).filter(f => f !== absPath)];

  for (const file of candidates) {
    let html;
    try { html = fs.readFileSync(file, 'utf8'); } catch { continue; }

    let output = null;
    let usedSelector = null;

    if (cleanSelector === 'body' || cleanSelector === 'html') {
      output = spliceRootTag(html, cleanSelector, classAttr);
      if (output !== null) usedSelector = cleanSelector;
    } else {
      const found = locateInHtml(html, cleanSelector, index);
      if (found) {
        output = spliceClassAttr(html, found.node, classAttr);
        usedSelector = found.usedSelector;
      }
    }

    if (output === null) continue;

    // Guardas: las plantillas Hugo no deben tocarse
    if (countTemplates(output) !== countTemplates(html)) {
      return sendJson(res, 500, { ok: false, error: 'Abortado: cambiaría las plantillas Hugo. Archivo no modificado.' });
    }

    try {
      fs.writeFileSync(file, output, 'utf8');
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: `No se pudo escribir el archivo: ${err.message}` });
    }

    return sendJson(res, 200, {
      ok: true,
      file: path.relative(layoutsDir, file).split(path.sep).join('/'),
      requestedFile: filePath,
      selector: usedSelector,
      matchCount,
      newClasses,
      message: matchCount > 1
        ? `Clase actualizada (afecta a ${matchCount} elementos de la página)`
        : 'Clase actualizada y guardada en disco'
    });
  }

  return sendJson(res, 404, {
    ok: false,
    error: `No se encontró el elemento: ${selector}[${index}] en ningún layout`
  });
}

/* ------------------------------------------------------------------ */
/* Localización compartida (archivo pedido primero, luego layouts/**)  */
/* ------------------------------------------------------------------ */

function findLayoutTarget(layoutsDir, filePath, selector, index) {
  const absPath = resolveLayoutFile(filePath, layoutsDir);
  if (!absPath || !fs.existsSync(absPath)) {
    return { error: `Archivo de layout no encontrado: ${filePath}`, status: 404 };
  }
  const cleanSelector = selector.replace(/^main(:nth-child\(\d+\))?\s*>\s*/, '');
  const candidates = [absPath, ...listLayoutFiles(layoutsDir).filter(f => f !== absPath)];
  for (const file of candidates) {
    let html;
    try { html = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const found = locateInHtml(html, cleanSelector, index);
    if (found) {
      return { file, html, node: found.node, usedSelector: found.usedSelector, cleanSelector };
    }
  }
  return { error: `No se encontró el elemento: ${selector}[${index}] en ningún layout`, status: 404 };
}

/** Escribe output en file si la guarda de plantillas lo permite. */
function writeGuarded(file, html, output) {
  const countTemplates = (s) => (s.match(/\{\{/g) || []).length;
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
/* Endpoint POST /delete  { filePath, selector, index }                */
/* ------------------------------------------------------------------ */

async function handleDelete(req, res, layoutsDir) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido' });
  }

  const { filePath, selector, index } = body;
  if (!filePath || typeof selector !== 'string' || index === undefined) {
    return sendJson(res, 400, { ok: false, error: 'Faltan campos: filePath, selector, index' });
  }

  const target = findLayoutTarget(layoutsDir, filePath, selector, index);
  if (target.error) return sendJson(res, target.status, { ok: false, error: target.error });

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
    message: 'Elemento eliminado del layout y guardado en disco'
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

  const { filePath, selector, index, html } = body;
  const position = ['before', 'after', 'prepend', 'append'].includes(body.position) ? body.position : 'append';

  if (!filePath || typeof selector !== 'string' || index === undefined || typeof html !== 'string' || !html.trim()) {
    return sendJson(res, 400, { ok: false, error: 'Faltan campos: filePath, selector, index, html' });
  }
  if (/\{\{/.test(html)) {
    return sendJson(res, 400, { ok: false, error: 'El HTML insertado no puede contener plantillas Hugo {{ }}' });
  }

  const target = findLayoutTarget(layoutsDir, filePath, selector, index);
  if (target.error) return sendJson(res, target.status, { ok: false, error: target.error });

  const output = insertHtmlAt(target.html, target.node, html.trim(), position);
  if (output === null) {
    return sendJson(res, 500, { ok: false, error: 'No hay offsets utilizables para insertar en ese elemento' });
  }

  const written = writeGuarded(target.file, target.html, output);
  if (!written.ok) return sendJson(res, written.status, { ok: false, error: written.error });

  return sendJson(res, 200, {
    ok: true,
    file: path.relative(layoutsDir, target.file).split(path.sep).join('/'),
    selector: target.usedSelector,
    position,
    message: 'HTML insertado y guardado en disco'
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

async function handleEmmet(req, res, emmetSnippets) {
  let body;
  try {
    body = JSON.parse(await readBody(req, 16 * 1024));
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido' });
  }

  const abbr = typeof body.abbreviation === 'string' ? body.abbreviation.trim() : '';
  if (!abbr) {
    return sendJson(res, 400, { ok: false, error: 'Falta el campo: abbreviation' });
  }
  if (abbr.length > 2000) {
    return sendJson(res, 400, { ok: false, error: 'Abreviatura demasiado larga (máx. 2000 caracteres)' });
  }

  let html;
  try {
    html = expandEmmet(abbr, emmetSnippets);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: 'Abreviatura Emmet inválida: ' + String(err.message).split('\n')[0] });
  }
  if (!html || !html.trim()) {
    return sendJson(res, 400, { ok: false, error: 'La abreviatura no produjo HTML' });
  }
  // Misma guarda que /insert-html: el bloque nuevo no puede meter plantillas Hugo
  if (html.includes('{{')) {
    return sendJson(res, 400, { ok: false, error: 'El HTML generado contiene {{ }} (plantilla Hugo). Quita el texto entre llaves de la abreviatura.' });
  }

  return sendJson(res, 200, { ok: true, html });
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

function createBridge({ layoutsDir, staticDir, contentDir, emmetSnippets, port = 3000, host = HOST }) {
  const staticDirAbs = staticDir || path.resolve(path.dirname(layoutsDir), 'static');
  const contentDirAbs = contentDir || path.resolve(path.dirname(layoutsDir), 'content');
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
      await handleSave(req, res, layoutsDir);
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
      await handleEmmet(req, res, emmetSnippets);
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

    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, { ok: true, service: 'openhugo-devtools-bridge', port });
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === '/visual-inspector.js') {
      const file = path.join(PUBLIC_DIR, 'visual-inspector.js');
      try {
        const content = fs.readFileSync(file);
        res.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Content-Length': content.length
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

module.exports = { createBridge, selectorVariants, locateInHtml, findLayoutTarget, deleteNode, insertHtmlAt, resolveContentFile, expandEmmet, validateMarkdown, listContentFiles };

if (require.main === module) {
  const projectRoot = process.cwd();
  const port = Number(process.env.DEVTOOLS_PORT || 3000);
  let emmetSnippets = {};
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'devtools.config.json'), 'utf8'));
    emmetSnippets = (cfg.emmet && cfg.emmet.snippets) || {};
  } catch { /* sin config de emmet */ }
  createBridge({
    layoutsDir: path.join(projectRoot, 'layouts'),
    staticDir: path.join(projectRoot, 'static'),
    contentDir: path.join(projectRoot, 'content'),
    emmetSnippets,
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
