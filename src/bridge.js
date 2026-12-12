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
/* Servidor HTTP (exportable para tests)                               */
/* ------------------------------------------------------------------ */

function createBridge({ layoutsDir, port = 3000, host = HOST }) {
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

module.exports = { createBridge, selectorVariants, locateInHtml };

if (require.main === module) {
  const projectRoot = process.cwd();
  const port = Number(process.env.DEVTOOLS_PORT || 3000);
  createBridge({
    layoutsDir: path.join(projectRoot, 'layouts'),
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
