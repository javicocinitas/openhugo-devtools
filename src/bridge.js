/**
 * bridge.js — openhugo-devtools
 *
 * Puente local entre el Inspector Visual y los archivos de Hugo.
 * POST /save: { filePath, selector, index, newClasses, matchCount? }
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

const HOST = '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');

const MISTRAL_DEFAULT_BASE = 'https://api.mistral.ai/v1';
const MISTRAL_DEFAULT_MODEL = 'mistral-medium-latest';
const AI_TIMEOUT_MS = 45000;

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

async function handleSaveMarkdown(req, res, contentDir) {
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

  const existed = fs.existsSync(target.abs);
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
    message: existed ? 'Markdown actualizado en disco' : 'Página nueva creada en content/'
  });
}

/* ------------------------------------------------------------------ */
/* Endpoint POST /ai — proxy a Mistral (la key nunca sale del puente)  */
/* ------------------------------------------------------------------ */

const AI_SYSTEM_PROMPT = [
  'Eres el asistente de edición de un sitio personal hecho con Hugo (estático, Tailwind CSS v4).',
  'Layouts en layouts/ (plantillas Hugo con {{ }}), contenido en content/ como Markdown con frontmatter TOML entre +++.',
  'El usuario selecciona un elemento en un inspector visual y te da una instrucción en español.',
  'Responde ÚNICAMENTE con un objeto JSON válido, sin texto fuera del JSON, con UNO de estos esquemas:',
  '- Insertar HTML en un layout: {"action":"insert","filePath":"layouts/...","selector":"...","index":0,"position":"after","html":"<...>"} (position: after|before|append|prepend)',
  '- Borrar el elemento seleccionado: {"action":"delete","filePath":"layouts/...","selector":"...","index":0}',
  '- Cambiar las clases de un elemento: {"action":"classes","filePath":"layouts/...","selector":"...","index":0,"newClasses":"..."}',
  '- Editar o crear un archivo Markdown de contenido: {"action":"markdown","filePath":"content/...","markdown":"..."} (contenido COMPLETO del archivo, frontmatter incluido)',
  '- Solo responder (no hay cambio que aplicar): {"action":"reply","message":"..."}',
  'Reglas: usa clases Tailwind v4 y las utilidades del proyecto (btn, btn-primary, btn-secondary, btn-ghost, btn-sm, btn-md, btn-lg, card, card-body, badge, badge-primary, badge-neutral, badge-accent, container-max, section-py).',
  'NUNCA incluyas plantillas Hugo {{ }} dentro del html insertado. filePath/selector deben ser exactamente los del contexto. Textos en español. HTML compacto.',
  'Al proponer "delete": el elemento puede contener {{ .Content }} o bucles {{ range }}…; el puente permite borrarlo si las plantillas de bloque quedan balanceadas. Si la instrucción pide quitar un texto que vive en el .md (frontmatter o cuerpo), usa "markdown" en vez de borrar el bloque del layout.'
].join('\n');

function aiUserPrompt(body, layoutExcerpt, contentMd) {
  const lines = [`INSTRUCCIÓN DEL USUARIO: ${body.instruction}`];
  if (body.filePath && body.selector !== undefined) {
    lines.push(`ELEMENTO SELECCIONADO: filePath=${body.filePath} selector=${body.selector} index=${body.index || 0}`);
  }
  if (layoutExcerpt) {
    lines.push('LAYOUT (extracto alrededor del elemento):', '```html', layoutExcerpt, '```');
  }
  if (contentMd) {
    lines.push(`CONTENIDO MARKDOWN (${body.contentFile}):`, '```md', contentMd, '```');
  }
  lines.push('Propuesta JSON:');
  return lines.join('\n');
}

/** Extracto del layout alrededor del nodo localizado (para no mandar el archivo entero). */
function layoutExcerptAround(target, radius = 2500) {
  const loc = target.node.sourceCodeLocation;
  const start = Math.max(0, (loc.startOffset != null ? loc.startOffset : loc.startTag.startOffset) - radius);
  const end = Math.min(target.html.length, (loc.endOffset != null ? loc.endOffset : loc.startTag.endOffset) + radius);
  return target.html.slice(start, end);
}

async function handleAi(req, res, ctx) {
  let body;
  try {
    body = JSON.parse(await readBody(req, 1024 * 1024));
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido' });
  }

  const { instruction } = body;
  if (!instruction || typeof instruction !== 'string') {
    return sendJson(res, 400, { ok: false, error: 'Falta el campo: instruction' });
  }

  const ai = ctx.aiConfig || {};
  const apiKey = ai.apiKey || process.env.MISTRAL_API_KEY;
  if (!apiKey) {
    return sendJson(res, 503, {
      ok: false,
      error: 'Falta la API key de Mistral. Añádela en devtools.config.json como { "ai": { "apiKey": "..." } } o usa la variable de entorno MISTRAL_API_KEY.'
    });
  }
  const baseUrl = (ai.baseUrl || MISTRAL_DEFAULT_BASE).replace(/\/$/, '');
  const model = ai.model || MISTRAL_DEFAULT_MODEL;

  // Contexto: extracto del layout alrededor del elemento y, si se indica, el .md
  let layoutExcerpt = null;
  let targetInfo = null;
  if (body.filePath && typeof body.selector === 'string') {
    const t = findLayoutTarget(ctx.layoutsDir, body.filePath, body.selector, body.index || 0);
    if (!t.error) {
      layoutExcerpt = layoutExcerptAround(t);
      targetInfo = { filePath: body.filePath, selector: t.usedSelector, index: body.index || 0, file: path.relative(ctx.layoutsDir, t.file).split(path.sep).join('/') };
    }
  }
  let contentMd = null;
  if (body.contentFile) {
    const c = resolveContentFile(body.contentFile, ctx.contentDir);
    if (!c.error && fs.existsSync(c.abs)) {
      contentMd = fs.readFileSync(c.abs, 'utf8').slice(0, 6000);
    }
  }

  const messages = [
    { role: 'system', content: AI_SYSTEM_PROMPT },
    { role: 'user', content: aiUserPrompt(body, layoutExcerpt, contentMd) }
  ];

  let completion;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), AI_TIMEOUT_MS);
    const resp = await fetch(baseUrl + '/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + apiKey
      },
      body: JSON.stringify({
        model,
        messages,
        response_format: { type: 'json_object' },
        temperature: 0.2,
        max_tokens: 2500
      }),
      signal: ctrl.signal
    });
    clearTimeout(timer);
    const data = await resp.json();
    if (!resp.ok) {
      const msg = (data && data.error && data.error.message) || `HTTP ${resp.status}`;
      const friendly = resp.status === 401 ? `API key inválida o sin permisos (${msg})` : msg;
      return sendJson(res, 502, { ok: false, error: `Mistral devolvió un error: ${friendly}` });
    }
    completion = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  } catch (err) {
    return sendJson(res, 502, { ok: false, error: 'No se pudo llamar a Mistral: ' + err.message });
  }

  if (!completion) {
    return sendJson(res, 502, { ok: false, error: 'Mistral devolvió una respuesta vacía' });
  }

  let proposal;
  try {
    proposal = JSON.parse(completion.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim());
  } catch {
    return sendJson(res, 502, { ok: false, error: 'La respuesta de Mistral no era JSON válido', raw: completion.slice(0, 500) });
  }

  return sendJson(res, 200, {
    ok: true,
    model,
    proposal,
    target: targetInfo,
    contentFile: body.contentFile || null
  });
}

/* ------------------------------------------------------------------ */
/* Servidor HTTP (exportable para tests)                               */
/* ------------------------------------------------------------------ */

function createBridge({ layoutsDir, staticDir, contentDir, aiConfig, port = 3000, host = HOST }) {
  const staticDirAbs = staticDir || path.resolve(path.dirname(layoutsDir), 'static');
  const contentDirAbs = contentDir || path.resolve(path.dirname(layoutsDir), 'content');
  const ctx = { layoutsDir, staticDir: staticDirAbs, contentDir: contentDirAbs, aiConfig };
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
      await handleSaveMarkdown(req, res, contentDirAbs);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/ai') {
      await handleAi(req, res, ctx);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, { ok: true, service: 'openhugo-devtools-bridge', port, ai: Boolean((aiConfig && aiConfig.apiKey) || process.env.MISTRAL_API_KEY) });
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

module.exports = { createBridge, selectorVariants, locateInHtml, findLayoutTarget, deleteNode, insertHtmlAt, resolveContentFile };

if (require.main === module) {
  const projectRoot = process.cwd();
  const port = Number(process.env.DEVTOOLS_PORT || 3000);
  let aiConfig = {};
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'devtools.config.json'), 'utf8'));
    aiConfig = cfg.ai || {};
  } catch { /* sin config de IA */ }
  createBridge({
    layoutsDir: path.join(projectRoot, 'layouts'),
    staticDir: path.join(projectRoot, 'static'),
    contentDir: path.join(projectRoot, 'content'),
    aiConfig,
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
