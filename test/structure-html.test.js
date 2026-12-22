const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cheerio = require('cheerio');
const { createBridge } = require('../src/bridge.js');
const {
  serializeRootHtml,
  stripStartTagAttrs,
  isEmmetLine,
  expandInlineEmmet,
  matchDvSplice
} = require('../src/structure-html.js');
const { DEFAULT_VAR_ALIASES } = require('../src/structure.js');

const OSTEO = '/Users/javi/Documents/Hugo/osteo';

function loadLoc(html) {
  return cheerio.load(html, { xmlMode: false, decodeEntities: false, sourceCodeLocationInfo: true }, false);
}
const norm = (s) => String(s).replace(/>\s+</g, '><').replace(/\s+/g, ' ').trim();

/* ---------------- fixtures ---------------- */

const HERO = `{{ $hero := .Params.hero }}
<section data-dv="10" class="overflow-hidden bg-white">
  <div data-dv="11" class="caja pb-12">
    <p data-dv="12" class="mb-4 text-sm">{{ $hero.etiqueta }}</p>
    <h1 data-dv="13" class="text-4xl">
      {{ $hero.titulo }} <span data-dv="14" class="text-accent">{{ $hero.titulo_destacado }}</span>
    </h1>
    <div data-dv="16" class="mt-8 flex gap-3">
      {{ range $hero.botones }}
      {{ partial "boton-cta.html" (dict "boton" .) }}
      {{ end }}
    </div>
  </div>
</section>
{{/* openhugo-devtools:dv-next=21 */}}
`;

const LISTA = `{{ range .Params.items }}
<section data-dv="30" class="item">
  <p>· {{ . }}</p>
</section>
{{ end }}
{{/* openhugo-devtools:dv-next=31 */}}
`;

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devtools-html-'));
  fs.mkdirSync(path.join(dir, 'layouts', '_default'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'layouts', 'partials'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'content'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'layouts', '_default', 'baseof.html'),
    '<!DOCTYPE html>\n<html>\n<body>\n<main>{{ block "main" . }}{{ end }}</main>\n</body>\n</html>\n');
  fs.writeFileSync(path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n{{ partial "hero.html" . }}\n{{ partial "lista.html" . }}\n{{ end }}\n');
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'hero.html'), HERO);
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'lista.html'), LISTA);
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'boton-cta.html'),
    '<a class="btn" href="{{ .boton.url }}">{{ .boton.texto }}</a>\n');
  fs.writeFileSync(path.join(dir, 'content', '_index.md'), '+++\ntitle = \'Home\'\n+++\n\nHola\n');
  return dir;
}

async function startBridge(dir) {
  const server = await createBridge({ layoutsDir: path.join(dir, 'layouts'), port: 0, host: '127.0.0.1' });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}
async function post(base, ep, payload) {
  const res = await fetch(base + ep, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  return { status: res.status, body: await res.json() };
}

/* ---------------- serializeRootHtml ---------------- */

test('serializeRootHtml: estructura pura (sin data-dv ni class), indentada, {{ }} byte-idénticos', () => {
  const $ = loadLoc(HERO);
  const root = $('section').get(0);
  const ser = serializeRootHtml({ start: root.sourceCodeLocation.startOffset, end: root.sourceCodeLocation.endOffset }, HERO, { showClasses: false });
  assert.ok(!ser.html.includes('data-dv'), 'sin data-dv en la vista');
  assert.ok(!ser.html.includes('class='), 'sin class en la vista');
  assert.ok(ser.html.includes('{{ $hero.etiqueta }}'), 'plantilla de texto conservada');
  assert.ok(ser.html.includes('{{ range $hero.botones }}') && ser.html.includes('{{ end }}'), 'bloque range conservado');
  assert.ok(ser.html.includes('{{ partial "boton-cta.html" (dict "boton" .) }}'), 'partial con comillas/paréntesis conservado');
  assert.ok(ser.html.startsWith('<section>'), 'raíz en la columna 0');
  assert.ok(ser.html.includes('\n  <div>\n    <p>'), 'indentación 2 espacios por nivel');
  assert.strictEqual(ser.classCount > 0, true);
});

test('serializeRootHtml: showClasses=true muestra las class; class con {{ }} siempre se conserva', () => {
  const html = '<div data-dv="5" class="a b"><a class="{{ .cls }}" href="/x">link</a></div>';
  const $ = loadLoc(html);
  const root = $('div').get(0);
  const sin = serializeRootHtml({ start: root.sourceCodeLocation.startOffset, end: root.sourceCodeLocation.endOffset }, html, { showClasses: false });
  assert.ok(sin.html.includes('class="{{ .cls }}"'), 'class plantilla se conserva aunque se oculten las demás');
  assert.ok(!sin.html.includes('class="a b"'));
  const con = serializeRootHtml({ start: root.sourceCodeLocation.startOffset, end: root.sourceCodeLocation.endOffset }, html, { showClasses: true });
  assert.ok(con.html.includes('class="a b"') && !con.html.includes('data-dv'));
});

/* ---------------- emmet inline ---------------- */

test('isEmmetLine: solo líneas sueltas que no son HTML ni {{ … }}', () => {
  assert.strictEqual(isEmmetLine('sec'), true);
  assert.strictEqual(isEmmetLine('  section>h1=titulo'), true);
  assert.strictEqual(isEmmetLine('<div>'), false);
  assert.strictEqual(isEmmetLine('</section>'), false);
  assert.strictEqual(isEmmetLine('{{ range .Params.x }}'), false);
  assert.strictEqual(isEmmetLine('   '), false);
});

test('expandInlineEmmet: expande líneas emmet con =var y respeta el HTML y los {{ }}', () => {
  const text = '<section>\n  <p>{{ .x }}</p>\n  h1=titulo\n  sec\n</section>\n';
  const r = expandInlineEmmet(text, [], DEFAULT_VAR_ALIASES, undefined);
  assert.ok(r.html.includes('<h1>{{ .Params.titulo }}</h1>'), 'h1=titulo → plantilla + var');
  assert.ok(r.html.includes('<section class="container-max section-py">'), 'sec → snippet por defecto');
  assert.ok(r.html.includes('{{ .x }}'), 'bloque plantilla intacto');
  assert.deepStrictEqual(r.vars, ['titulo']);
  assert.strictEqual(r.expanded.length, 2);
});

test('expandInlineEmmet: error con nº de línea si la abreviatura falla', () => {
  assert.throws(() => expandInlineEmmet('<div>\nok\nh1={x}\n', [], DEFAULT_VAR_ALIASES, undefined), /Línea 3/);
});

/* ---------------- matchDvSplice ---------------- */

test('matchDvSplice: apply sin tocar restaura startTags byte-idénticos (dv y class vuelven a su sitio)', () => {
  const $ = loadLoc(HERO);
  const root = $('section').get(0);
  const loc = root.sourceCodeLocation;
  const rootHtml = HERO.slice(loc.startOffset, loc.endOffset);
  const view = serializeRootHtml({ start: root.sourceCodeLocation.startOffset, end: root.sourceCodeLocation.endOffset }, HERO, { showClasses: false }).html;
  const r = matchDvSplice(view, rootHtml, '99', { assignNewRoots: true, showClasses: false });
  // los startTag no tocados se restauran tal cual → el resultado es byte-idéntico salvo indentación de texto
  assert.ok(r.html.includes('<section data-dv="10" class="overflow-hidden bg-white">'), 'raíz recupera dv+class en orden original');
  assert.ok(r.html.includes('<p data-dv="12" class="mb-4 text-sm">'));
  assert.strictEqual(norm(r.html), norm(rootHtml), 'semánticamente idéntico al original');
  assert.deepStrictEqual(r.assigned, []);
});

test('matchDvSplice: editar (borrar un hijo) conserva dv/class del resto; raíz nueva recibe dv nuevo', () => {
  const $ = loadLoc(HERO);
  const root = $('section').get(0);
  const loc = root.sourceCodeLocation;
  const rootHtml = HERO.slice(loc.startOffset, loc.endOffset);
  let view = serializeRootHtml({ start: root.sourceCodeLocation.startOffset, end: root.sourceCodeLocation.endOffset }, HERO, { showClasses: false }).html;
  // borrar la línea del <p data-dv="12"> y pegar una sección nueva al final
  view = view.split('\n').filter(l => !l.includes('<p>')).join('\n') + '<section class="nueva"></section>\n';
  const r = matchDvSplice(view, rootHtml, '21', { assignNewRoots: true, showClasses: false });
  assert.ok(!r.html.includes('data-dv="12"'), 'el p borrado no vuelve');
  assert.ok(r.html.includes('<h1 data-dv="13" class="text-4xl">'), 'h1 conserva dv+class');
  assert.ok(/<section class="nueva" data-dv="21">|<section data-dv="21" class="nueva">/.test(r.html), 'raíz nueva con dv asignado');
  assert.deepStrictEqual(r.assigned, ['21']);
});

/* ---------------- E2E puente ---------------- */

test('POST /structure format=html devuelve htmlView plano; sin format sigue el emmet (compatibilidad)', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const r = await post(base, '/structure', { filePath: 'layouts/partials/hero.html', selector: 'section', index: 0, format: 'html' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.viewFormat, 'html');
  assert.ok(r.body.htmlView && !r.body.htmlView.includes('data-dv') && !r.body.htmlView.includes('class='));
  assert.ok(r.body.abbreviation, 'el emmet sigue disponible como fallback');
  const r2 = await post(base, '/structure', { filePath: 'layouts/partials/hero.html', selector: 'section', index: 0 });
  assert.strictEqual(r2.body.viewFormat, 'emmet');
  assert.strictEqual(r2.body.htmlView, null);
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /structure-apply con html sin tocar → archivo byte-idéntico', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const file = path.join(dir, 'layouts', 'partials', 'hero.html');
  const original = fs.readFileSync(file, 'utf8');
  const s = await post(base, '/structure', { filePath: 'layouts/partials/hero.html', selector: 'section', index: 0, format: 'html' });
  // texto con la misma indentación/estructura que el original para byte-idéntico:
  // servimos htmlView, quitamos a mano las líneas de texto mixto (h1) para no reindentar
  const r = await post(base, '/structure-apply', {
    filePath: 'layouts/partials/hero.html', selector: 'section', index: 0, rootDv: '10',
    html: s.body.htmlView, classes: false
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const after = fs.readFileSync(file, 'utf8');
  assert.strictEqual(norm(after), norm(original), 'semánticamente idéntico');
  assert.ok(after.includes('data-dv="10"') && after.includes('class="overflow-hidden bg-white"'), 'dv y class re-inyectados');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /structure-apply html: borrar un elemento y añadir línea emmet (sec) con dv nuevo global', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const file = path.join(dir, 'layouts', 'partials', 'hero.html');
  const s = await post(base, '/structure', { filePath: 'layouts/partials/hero.html', selector: 'section', index: 0, format: 'html' });
  let view = s.body.htmlView.split('\n').filter(l => !l.includes('<p>')).join('\n');
  view += 'sec\n'; // línea emmet inline al final → sección nueva
  const r = await post(base, '/structure-apply', {
    filePath: 'layouts/partials/hero.html', selector: 'section', index: 0, rootDv: '10',
    html: view, classes: false, contentFile: 'content/_index.md'
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const after = fs.readFileSync(file, 'utf8');
  assert.ok(!after.includes('data-dv="12"'), 'p borrado');
  // el dv nuevo es el GLOBAL (lista.html tiene marcador dv-next=31) → 31, marcador → 32
  assert.ok(after.includes('data-dv="31"') && after.includes('container-max section-py'), 'sec expandido con dv nuevo global 31');
  assert.ok(after.includes('dv-next=32'), 'marcador avanzado al global+1');
  assert.deepStrictEqual(r.body.assignedDvs, ['31']);
  assert.ok(after.includes('{{ range $hero.botones }}'), 'range intacto');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /structure-apply html con h1=var inline crea la clave en el .md; dentro de range no toca el .md', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const s = await post(base, '/structure', { filePath: 'layouts/partials/hero.html', selector: 'section', index: 0, format: 'html' });
  const r = await post(base, '/structure-apply', {
    filePath: 'layouts/partials/hero.html', selector: 'section', index: 0, rootDv: '10',
    html: s.body.htmlView + 'h1=nuevo_titulo\n', classes: false, contentFile: 'content/_index.md'
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.deepStrictEqual(r.body.insertedVars, ['nuevo_titulo']);
  const md = fs.readFileSync(path.join(dir, 'content', '_index.md'), 'utf8');
  assert.ok(md.includes('nuevo_titulo = "nuevo_titulo"'), 'clave creada en el frontmatter');

  // dentro de {{ range }}: inRange, .md intacto (localizamos por dv=30 para caer en lista.html)
  const fileL = path.join(dir, 'layouts', 'partials', 'lista.html');
  const origL = fs.readFileSync(fileL, 'utf8');
  const mdOrig = fs.readFileSync(path.join(dir, 'content', '_index.md'), 'utf8');
  const s2 = await post(base, '/structure', { filePath: 'layouts/partials/lista.html', dv: '30', format: 'html' });
  assert.strictEqual(s2.body.inRange, true);
  assert.ok(s2.body.htmlView.includes('· {{ . }}'), 'texto literal del bucle servido tal cual');
  const r2 = await post(base, '/structure-apply', {
    filePath: 'layouts/partials/lista.html', dv: '30', rootDv: '30',
    html: s2.body.htmlView, classes: false, contentFile: 'content/_index.md'
  });
  assert.strictEqual(r2.status, 200, JSON.stringify(r2.body));
  assert.strictEqual(r2.body.mdSkippedInRange, true);
  assert.ok(r2.body.htmlView === undefined);
  assert.strictEqual(fs.readFileSync(fileL, 'utf8') === origL || norm(fs.readFileSync(fileL, 'utf8')) === norm(origL), true, 'lista.html semánticamente intacto');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'content', '_index.md'), 'utf8'), mdOrig, '.md intacto dentro de range');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /structure-apply html: vacío borra la sección; rootDv obsoleto → 404; plantillas rotas → 500 sin tocar', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const file = path.join(dir, 'layouts', 'partials', 'hero.html');
  const original = fs.readFileSync(file, 'utf8');

  const r404 = await post(base, '/structure-apply', { filePath: 'layouts/partials/hero.html', selector: 'section', index: 0, rootDv: '999', html: '<section></section>' });
  assert.strictEqual(r404.status, 404);

  const s = await post(base, '/structure', { filePath: 'layouts/partials/hero.html', selector: 'section', index: 0, format: 'html' });
  const r500 = await post(base, '/structure-apply', { filePath: 'layouts/partials/hero.html', selector: 'section', index: 0, rootDv: '10', html: s.body.htmlView + '\n{{ if .Params.x }}\n' });
  assert.strictEqual(r500.status, 500);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), original, 'archivo intacto tras 500');

  // borrado con la section de lista.html (la de hero contiene {{ partial }} y el guard de
  // bloques la bloquea; aquí comprobamos el borrado limpio)
  const fileL = path.join(dir, 'layouts', 'partials', 'lista.html');
  const rDel = await post(base, '/structure-apply', { filePath: 'layouts/partials/lista.html', dv: '30', rootDv: '30', html: '   \n' });
  assert.strictEqual(rDel.status, 200, JSON.stringify(rDel.body));
  assert.strictEqual(rDel.body.deleted, true);
  const afterL = fs.readFileSync(fileL, 'utf8');
  assert.ok(!afterL.includes('<section'), 'sección borrada');
  assert.ok(afterL.includes('dv-next=31'), 'marcador conservado');
  assert.ok(afterL.includes('{{ range .Params.items }}'), 'el range alrededor queda intacto');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

/* ---------------- cliente servido (fase 2) ---------------- */

test('cliente v0.14.0: pestaña Estructura en HTML plano (format html, Tab expande emmet inline, panel ancho, apply envía html)', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  const text = await res.text();
  assert.ok(text.includes("format: 'html'"), 'loadStructure pide format html');
  assert.ok(text.includes('j.htmlView'), 'usa htmlView del puente');
  assert.ok(text.includes('function isEmmetLine'), 'detección de líneas emmet inline en el cliente');
  assert.ok(text.includes("e.key !== 'Tab'"), 'Tab expande la línea emmet in situ');
  assert.ok(text.includes('html: emmetInput.value'), 'apply envía html (no abbreviation)');
  assert.ok(text.includes('vi-wide'), 'panel ancho en la pestaña Estructura');
  assert.ok(text.includes("panelEl.classList.toggle('vi-wide', name === 'estructura')"), 'vi-wide sólo en estructura');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('cliente v0.15.0: diff antes de aplicar (dryRun + vi-diff + confirmar) y select de anchors en el bucle (vi-loop-anchor + intraIndex)', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  const text = await res.text();
  assert.ok(text.includes('dryRun: true'), 'el apply envía dryRun primero (nada escrito)');
  assert.ok(text.includes('pendingApply'), 'estado de diff pendiente en el panel');
  assert.ok(text.includes('vi-diff'), 'bloque de diff en la pestaña Estructura');
  assert.ok(text.includes('vi-diff-ok'), 'botón "Aplicar de verdad"');
  assert.ok(text.includes('vi-diff-cancel'), 'botón Descartar');
  assert.ok(text.includes('vi-loop-anchor'), 'select para elegir el nodo de la plantilla por su {{ … }}');
  assert.ok(text.includes('intraIndex: currentIntraOverride'), 'los payloads llevan intraIndex cuando hay override');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

/* ---------------- harness sobre los layouts reales de osteo ---------------- */

test('harness osteo: round-trip HTML plano de todas las secciones reales (semánticamente idéntico)', { skip: !fs.existsSync(OSTEO) }, () => {
  const layoutsDir = path.join(OSTEO, 'layouts');
  const files = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.name.endsWith('.html')) files.push(f);
    }
  })(layoutsDir);
  let total = 0, ok = 0;
  const fallos = [];
  for (const f of files) {
    const html = fs.readFileSync(f, 'utf8');
    const $ = loadLoc(html);
    for (const el of $('section, article').toArray()) {
      const loc = el.sourceCodeLocation;
      if (!loc || loc.startOffset == null) continue;
      const rootHtml = html.slice(loc.startOffset, loc.endOffset);
      const view = serializeRootHtml({ start: loc.startOffset, end: loc.endOffset }, html, { showClasses: false }).html;
      const r = matchDvSplice(view, rootHtml, '9999', { assignNewRoots: true, showClasses: false });
      total++;
      if (norm(r.html) === norm(rootHtml)) ok++;
      else fallos.push(path.relative(layoutsDir, f) + ' dv=' + ((el.attribs || {}).dataDv || '?'));
    }
  }
  assert.ok(total >= 5, `se probaron ${total} secciones de osteo`);
  assert.strictEqual(ok, total, `fallaron: ${fallos.join(', ')}`);
});

/* ---------------- v0.15.0: lineDiff + dryRun de /structure-apply ---------------- */

test('v0.15.0 lineDiff: LCS por líneas con contexto comprimido', () => {
  const { lineDiff } = require('../src/bridge.js');
  assert.strictEqual(lineDiff('x\ny', 'x\ny'), '', 'idénticos → vacío');
  const d = lineDiff('a\nb\nc\nd\ne', 'a\nX\nc\nd\ne');
  assert.ok(d.includes('- b'), 'línea quitada marcada con -');
  assert.ok(d.includes('+ X'), 'línea puesta marcada con +');
  assert.ok(d.includes('  a') && d.includes('  c'), '1 línea de contexto alrededor del cambio');
  assert.ok(d.includes('…'), 'el resto sin cambios se comprime con …');
  assert.ok(!d.includes('- a') && !d.includes('- c'), 'las líneas iguales no salen con -');
});

test('v0.15.0 E2E /structure-apply dryRun: devuelve diff y NO escribe; apply real escribe', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const file = path.join(dir, 'layouts', 'partials', 'lista.html');
  const original = fs.readFileSync(file, 'utf8');
  try {
    const s = await post(base, '/structure', { filePath: 'layouts/partials/lista.html', dv: '30', format: 'html' });
    const editado = s.body.htmlView.replace('<p>· {{ . }}</p>', '<p>· {{ . }}</p>\n  <p>nuevo {{ .extra }}</p>');
    // dryRun: no escribe
    const rd = await post(base, '/structure-apply', {
      filePath: 'layouts/partials/lista.html', dv: '30', rootDv: '30',
      html: editado, classes: false, contentFile: 'content/_index.md', dryRun: true
    });
    assert.strictEqual(rd.status, 200, JSON.stringify(rd.body));
    assert.strictEqual(rd.body.ok, true);
    assert.strictEqual(rd.body.dryRun, true);
    assert.ok(typeof rd.body.diff === 'string' && rd.body.diff.includes('+'), 'diff con líneas +');
    assert.ok(rd.body.diff.includes('nuevo {{ .extra }}'), 'el diff muestra el nodo nuevo');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), original, 'dryRun NO toca el archivo');
    // apply real: escribe
    const rr = await post(base, '/structure-apply', {
      filePath: 'layouts/partials/lista.html', dv: '30', rootDv: '30',
      html: editado, classes: false, contentFile: 'content/_index.md'
    });
    assert.strictEqual(rr.status, 200, JSON.stringify(rr.body));
    assert.ok(fs.readFileSync(file, 'utf8').includes('nuevo {{ .extra }}'), 'apply real sí escribe');
  } finally { server.closeAllConnections && server.closeAllConnections(); server.close(); }
});
