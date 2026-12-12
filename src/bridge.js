/**
 * editor-bridge.js — Puente local entre el Inspector Visual y los archivos de Hugo.
 *
 * Servidor HTTP puro en Node.js (sin Express) en el puerto 3000.
 * Endpoint POST /save: recibe { filePath, selector, index, newClasses }.
 *
 * Estrategia QUIRÚRGICA: localiza el elemento con cheerio + sourceCodeLocationInfo
 * (offsets de parse5) y reemplaza SOLO el atributo class dentro del texto
 * original. El resto del archivo queda byte-idéntico: las plantillas Hugo
 * {{ ... }} nunca se tocan.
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
    'Access-Control-Allow-Methods': 'POST, OPTIONS'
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

/**
 * Resuelve la ruta del archivo destino de forma segura (dentro de layouts/).
 * Acepta "layouts/index.html" o "index.html".
 */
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

  if (!filePath || typeof selector !== 'string' || index === undefined || typeof newClasses !== 'string') {
    return sendJson(res, 400, { ok: false, error: 'Faltan campos: filePath, selector, index, newClasses' });
  }

  const absPath = resolveLayoutFile(filePath, layoutsDir);
  if (!absPath || !fs.existsSync(absPath)) {
    return sendJson(res, 404, { ok: false, error: `Archivo de layout no encontrado: ${filePath}` });
  }

  let html;
  try {
    html = fs.readFileSync(absPath, 'utf8');
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: `No se pudo leer el archivo: ${err.message}` });
  }

  // Si el selector empieza con "main" (viene de baseof.html), quitar ese segmento
  // cuando el archivo destino es un layout de contenido.
  const cleanSelector = selector.replace(/^main(:nth-child\(\d+\))?\s*>\s*/, '');

  const safeClasses = newClasses.trim().replace(/"/g, '&quot;');
  const classAttr = 'class="' + safeClasses + '"';

  let output;

  if (cleanSelector === 'body' || cleanSelector === 'html') {
    // Caso especial: en modo fragmento parse5 no crea nodo <body>/<html>.
    // Localizar el tag raíz con regex y reemplazar/insertar su class en el texto.
    const tagRe = new RegExp('<(' + cleanSelector + ')\\b[^>]*>', 'i');
    const m = html.match(tagRe);
    if (!m) {
      return sendJson(res, 404, { ok: false, error: `No se encontró <${cleanSelector}> en ${filePath}` });
    }
    const tagStr = m[0];
    const classRe = /class\s*=\s*("[^"]*"|'[^']*')/i;
    let newTag;
    if (classRe.test(tagStr)) {
      newTag = tagStr.replace(classRe, classAttr);
    } else {
      newTag = tagStr.replace(/>$/, ' ' + classAttr + '>');
    }
    output = html.slice(0, m.index) + newTag + html.slice(m.index + tagStr.length);
  } else {
    let $;
    try {
      // modo fragmento + sourceCodeLocationInfo (offsets de parse5)
      $ = cheerio.load(html, { xmlMode: false, decodeEntities: false, sourceCodeLocationInfo: true }, false);
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: `Error parseando con cheerio: ${err.message}` });
    }

    let $target;
    try {
      $target = $(cleanSelector).eq(index);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: `Selector inválido: ${err.message}` });
    }

    if ($target.length === 0) {
      return sendJson(res, 404, {
        ok: false,
        error: `No se encontró el elemento: ${selector}[${index}]`
      });
    }

    const node = $target.get(0);
    const loc = node.sourceCodeLocation;

    if (!loc || !loc.startTag) {
      return sendJson(res, 500, { ok: false, error: 'No se obtuvo la posición del elemento en el archivo' });
    }

    // Reemplazo quirúrgico del atributo class dentro del TEXTO ORIGINAL
    const classLoc = loc.attrs && loc.attrs.class;
    if (classLoc) {
      output = html.slice(0, classLoc.startOffset) + classAttr + html.slice(classLoc.endOffset);
    } else {
      const insertAt = loc.startTag.startOffset + 1 + node.tagName.length;
      output = html.slice(0, insertAt) + ' ' + classAttr + html.slice(insertAt);
    }
  }

  // Guardas de seguridad (con splice no deberían fallar nunca)
  const countTemplates = (s) => (s.match(/\{\{/g) || []).length;
  if (countTemplates(output) !== countTemplates(html)) {
    return sendJson(res, 500, { ok: false, error: 'Abortado: cambiaría las plantillas Hugo. Archivo no modificado.' });
  }

  try {
    fs.writeFileSync(absPath, output, 'utf8');
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: `No se pudo escribir el archivo: ${err.message}` });
  }

  return sendJson(res, 200, {
    ok: true,
    file: filePath,
    selector,
    index,
    newClasses,
    message: 'Clase actualizada y guardada en disco'
  });
}

/* ------------------------------------------------------------------ */
/* Servidor HTTP (exportable para tests)                               */
/* ------------------------------------------------------------------ */

function createBridge({ layoutsDir, port = 3000, host = HOST }) {
  const LAYOUTS_DIR = layoutsDir;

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
      await handleSave(req, res, LAYOUTS_DIR);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, { ok: true, service: 'openhugo-devtools-bridge', port });
    }

    // Servir el cliente del inspector (para inyectarlo en dev desde baseof)
    if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === '/visual-inspector.js') {
      const file = path.join(PUBLIC_DIR, 'visual-inspector.js');
      try {
        const content = fs.readFileSync(file);
        res.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Content-Length': content.length
        });
        res.end(content);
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
      console.log(`[devtools-bridge] Directorio de layouts: ${LAYOUTS_DIR}`);
      resolve(server);
    });
  });
}

module.exports = { createBridge };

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
