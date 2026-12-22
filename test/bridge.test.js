const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBridge } = require('../src/bridge.js');

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devtools-test-'));
  fs.mkdirSync(path.join(dir, 'layouts', '_default'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'layouts', 'partials'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'layouts', '_default', 'baseof.html'),
    '<!DOCTYPE html>\n<html>\n<body class="bg-white">\n{{ if hugo.IsServer }}x{{ end }}\n<main class="container-max">hola</main>\n</body>\n</html>\n'
  );
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<section class="py-16"><h1 class="text-3xl">Hola</h1></section>\n'
  );
  return dir;
}

async function startBridge(dir) {
  const server = await createBridge({ layoutsDir: path.join(dir, 'layouts'), port: 0, host: '127.0.0.1' });
  const port = server.address().port;
  return { server, base: `http://127.0.0.1:${port}` };
}

async function postSave(base, payload) {
  const res = await fetch(base + '/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  return { status: res.status, body: await res.json() };
}

test('health responde ok', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/health');
  const body = await res.json();
  assert.strictEqual(body.ok, true);
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('save actualiza el atributo class, fija data-dv automático al guardar y preserva {{ }}', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const file = path.join(dir, 'layouts', '_default', 'baseof.html');
  const original = fs.readFileSync(file, 'utf8');

  const r = await postSave(base, {
    filePath: 'layouts/_default/baseof.html',
    selector: 'main',
    index: 0,
    newClasses: 'container-max nuevo'
  });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.ok, true);
  assert.strictEqual(r.body.assignedDv, '1'); // v0.10.0: el id se fija solo al guardar

  const after = fs.readFileSync(file, 'utf8');
  assert.ok(/<main[^>]*data-dv="1"[^>]*class="container-max nuevo"/.test(after), 'data-dv + class en el mismo tag');
  assert.ok(after.includes('{{ if hugo.IsServer }}')); // plantillas intactas
  const countTpl = (s) => (stripHugoComments(s).match(/\{\{/g) || []).length;
  assert.strictEqual(countTpl(after), countTpl(original)); // el marcador dv-next no cuenta como plantilla
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('save en body (regex) funciona y fija data-dv en el tag raíz', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const r = await postSave(base, {
    filePath: 'layouts/_default/baseof.html',
    selector: 'body',
    index: 0,
    newClasses: 'bg-sky-50'
  });
  assert.strictEqual(r.body.ok, true);
  const after = fs.readFileSync(path.join(dir, 'layouts/_default/baseof.html'), 'utf8');
  assert.strictEqual(r.body.assignedDv, '1'); // v0.10.0: también se fija en el tag raíz
  assert.ok(/<body[^>]*data-dv="1"[^>]*class="bg-sky-50"|<body[^>]*class="bg-sky-50"[^>]*data-dv="1"/.test(after));
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('selector inválido devuelve 404 y no tumba el server', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const r = await postSave(base, {
    filePath: 'layouts/index.html',
    selector: 'div:py-28',
    index: 0,
    newClasses: 'x'
  });
  assert.strictEqual(r.status, 404);
  assert.strictEqual(r.body.ok, false);
  const health = await (await fetch(base + '/health')).json();
  assert.strictEqual(health.ok, true);
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('path traversal bloqueado', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const r = await postSave(base, {
    filePath: '../package.json',
    selector: 'main',
    index: 0,
    newClasses: 'x'
  });
  assert.strictEqual(r.status, 404);
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('fallback: selector con nth-child(3) dentro de plantilla única (range) edita la plantilla', async () => {
  const dir = makeProject();
  // simula un {{ range }}: en el archivo SOLO hay una plantilla article
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n{{ range .Pages }}\n<article class="card"><div class="card-body">x</div></article>\n{{ end }}\n'
  );
  const { server, base } = await startBridge(dir);
  // en el DOM habría 3 artículos; el selector apunta al tercero
  const r = await postSave(base, {
    filePath: 'layouts/index.html',
    selector: 'main > article:nth-child(3) > div',
    index: 0,
    matchCount: 3,
    newClasses: 'card-body editado'
  });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.ok, true);
  assert.strictEqual(r.body.matchCount, 3);
  const after = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.ok(after.includes('class="card-body editado"'));
  assert.ok(after.includes('{{ range .Pages }}')); // plantilla intacta
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('issue #1: /save sin dv cuyo match sólo existe en un partial NO referenciado → 409 needsDv, archivo intacto', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'partials', 'card.html'),
    '<article class="card"><div class="card-body">x</div></article>\n'
  );
  const { server, base } = await startBridge(dir);
  const r = await postSave(base, {
    filePath: 'layouts/index.html',           // index.html no referencia card.html
    selector: 'article > div',
    index: 0,
    newClasses: 'card-body global'
  });
  assert.strictEqual(r.status, 409); // antes: 200 escribiendo en el archivo equivocado
  assert.strictEqual(r.body.needsDv, true);
  assert.ok(r.body.error.includes('data-dv'));
  const after = fs.readFileSync(path.join(dir, 'layouts', 'partials', 'card.html'), 'utf8');
  assert.ok(!after.includes('card-body global'), 'el partial no se tocó');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('issue #1: home por partials — sin dv, /structure y /save caen en el partial REFERENCIADO (en orden de uso), no en otro', async () => {
  const dir = makeProject();
  // index.html sólo compone partials (como osteo): hero antes que contacto
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n{{ partial "hero.html" . }}\n{{ partial "contacto.html" . }}\n{{ end }}\n'
  );
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'hero.html'), '<section class="hero"><h1>Hero</h1></section>\n');
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'contacto.html'), '<section class="faq" data-dv="57"><h2>FAQ</h2></section>\n');
  const { server, base } = await startBridge(dir);

  // /structure con selector posicional → hero.html (antes devolvía contacto.html, el alfabéticamente anterior)
  const st = await post(base, '/structure', { filePath: 'layouts/index.html', selector: 'section:nth-child(1)', index: 0 });
  assert.strictEqual(st.status, 200);
  assert.strictEqual(st.body.file, 'partials/hero.html');
  assert.ok(st.body.abbreviation.includes('h1=hero'), 'el texto hardcodeado se sirve como variable (h1=hero)');
  assert.strictEqual(st.body.fallbackGlobal, false);

  // /save sin dv → escribe en hero.html y asigna dv GLOBAL (contacto ya tiene el 57)
  const r = await postSave(base, { filePath: 'layouts/index.html', selector: 'section:nth-child(1) > h1', index: 0, newClasses: 'text-4xl' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.file, 'partials/hero.html');
  assert.strictEqual(r.body.assignedDv, '58', 'el dv autoasignado no pisa el 57 de otro partial (unicidad global)');
  const hero = fs.readFileSync(path.join(dir, 'layouts', 'partials', 'hero.html'), 'utf8');
  assert.ok(hero.includes('data-dv="58"') && hero.includes('class="text-4xl"'));
  const contacto = fs.readFileSync(path.join(dir, 'layouts', 'partials', 'contacto.html'), 'utf8');
  assert.ok(!contacto.includes('text-4xl'), 'contacto.html intacto');

  // /locate (lectura) también prefiere la página: h2 sólo existe en contacto.html (referenciado)
  const loc = await post(base, '/locate', { filePath: 'layouts/index.html', selector: 'h2', index: 0 });
  assert.strictEqual(loc.status, 200);
  assert.strictEqual(loc.body.file, 'partials/contacto.html'); // está referenciado → dentro de la página
  assert.strictEqual(loc.body.fallbackGlobal, false);

  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('issue #1: pageLayoutCandidates — layout + partials transitivos en orden + baseof, con anti-traversal', () => {
  const { pageLayoutCandidates, partialsReferencedIn } = require('../src/bridge.js');
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n{{ partial "hero.html" . }}\n{{ partial "../fuera.html" . }}\n{{ end }}\n'
  );
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'hero.html'), '<section>{{ partial "card.html" . }}</section>\n');
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'card.html'), '<article>x</article>\n');
  const cands = pageLayoutCandidates(path.join(dir, 'layouts'), path.join(dir, 'layouts', 'index.html')).map(f => path.relative(dir, f));
  assert.deepStrictEqual(cands, [
    'layouts/index.html',
    'layouts/partials/hero.html',
    'layouts/partials/card.html',
    'layouts/_default/baseof.html'
  ], 'orden de uso, trans organisiertivo, baseof al final, ../fuera.html fuera (anti-traversal)');
  assert.deepStrictEqual(partialsReferencedIn('{{ partial "a.html" . }}{{ partialCached "b" . }}{{ template "c" . }}'), ['a.html', 'b', 'c']);
});

test('issue #1: /locate con match sólo fuera de la página → 200 con fallbackGlobal=true (lectura no bloquea)', async () => {
  const dir = makeProject();
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'suelto.html'), '<aside class="x">suelto</aside>\n');
  const { server, base } = await startBridge(dir);
  const loc = await post(base, '/locate', { filePath: 'layouts/index.html', selector: 'aside', index: 0 });
  assert.strictEqual(loc.status, 200);
  assert.strictEqual(loc.body.fallbackGlobal, true);
  assert.strictEqual(loc.body.file, 'partials/suelto.html');
  // pero /delete (escritura) sobre ese mismo selector → 409 needsDv
  const del = await post(base, '/delete', { filePath: 'layouts/index.html', selector: 'aside', index: 0 });
  assert.strictEqual(del.status, 409);
  assert.strictEqual(del.body.needsDv, true);
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('sirve el cliente visual-inspector.js', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  assert.strictEqual(res.status, 200);
  const text = await res.text();
  assert.ok(text.includes('visual-inspector'));
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

/* ------------------------------------------------------------------ */
/* /delete, /save-markdown e /insert-html                              */
/* ------------------------------------------------------------------ */

async function post(base, pathName, payload) {
  const res = await fetch(base + pathName, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  return { status: res.status, body: await res.json() };
}

test('POST /delete elimina el elemento y preserva {{ }}', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<section class="py-16"><h1>Hola</h1><p class="borrable">adiós</p></section>\n'
  );
  const { server, base } = await startBridge(dir);
  const r = await post(base, '/delete', {
    filePath: 'layouts/index.html',
    selector: 'section > p',
    index: 0
  });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.ok, true);
  const after = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.ok(!after.includes('borrable'));
  assert.ok(after.includes('{{ define "main" }}'));
  assert.ok(after.includes('<h1>Hola</h1>'));
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /delete permite borrar un nodo con {{ .Content }} (plantillas balanceadas)', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<section class="hero"><h1>{{ .Title }}</h1></section>\n<section class="prose">{{ .Content }}</section>\n'
  );
  const { server, base } = await startBridge(dir);
  const r = await post(base, '/delete', {
    filePath: 'layouts/index.html',
    selector: 'section:nth-child(2)',
    index: 0
  });
  assert.strictEqual(r.status, 200);
  const after = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.ok(!after.includes('{{ .Content }}'));
  assert.ok(after.includes('{{ define "main" }}'));
  assert.ok(after.includes('{{ .Title }}'));
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /delete aborta si el nodo deja plantillas de bloque desbalanceadas', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<section class="caja">{{ if .X }}<p>hola</p></section>{{ end }}\n'
  );
  const { server, base } = await startBridge(dir);
  const before = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  const r = await post(base, '/delete', {
    filePath: 'layouts/index.html',
    selector: 'section',
    index: 0
  });
  assert.strictEqual(r.status, 500);
  assert.strictEqual(r.body.ok, false);
  assert.ok(r.body.error.includes('desbalanceadas'));
  const after = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.strictEqual(after, before); // intacto
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /save-markdown crea/actualiza un .md de content y bloquea traversal', async () => {
  const dir = makeProject();
  fs.mkdirSync(path.join(dir, 'content', 'blog'), { recursive: true });
  const { server, base } = await startBridge(dir);
  const r = await post(base, '/save-markdown', {
    filePath: 'content/blog/nuevo.md',
    markdown: '+++\ntitle = "Nuevo"\n+++\n\nHola\n'
  });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.created, true);
  assert.ok(fs.existsSync(path.join(dir, 'content', 'blog', 'nuevo.md')));
  const r2 = await post(base, '/save-markdown', { filePath: '../package.json', markdown: 'x' });
  assert.strictEqual(r2.status, 400);
  const r3 = await post(base, '/save-markdown', { filePath: 'content/x.html', markdown: 'x' });
  assert.strictEqual(r3.status, 400);
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /insert-html inserta dentro del elemento (append) y rechaza {{ }}', async () => {
  const dir = makeProject();
  fs.writeFileSync(path.join(dir, 'layouts', 'index.html'), '{{ define "main" }}\n<section class="py-16"><h1>Hola</h1></section>\n');
  const { server, base } = await startBridge(dir);
  const r = await post(base, '/insert-html', {
    filePath: 'layouts/index.html',
    selector: 'section',
    index: 0,
    html: '<p class="mt-4">nuevo</p>',
    position: 'append'
  });
  assert.strictEqual(r.status, 200);
  const after = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.ok(after.includes('<p class="mt-4" data-dv="1">nuevo</p></section>'), 'el bloque nuevo lleva data-dv automático');
  // el marcador es comentario HUGO (nunca HTML: rompería el baseof de las plantillas define)
  assert.ok(after.includes('{{/* openhugo-devtools:dv-next=2 */}}'), 'el marcador dv-next avanza como comentario Hugo');
  assert.ok(!after.includes('<!-- openhugo-devtools:dv-next'), 'nunca como comentario HTML');
  // en plantillas {{ define }} el marcador va DENTRO del bloque, tras la primera línea
  assert.ok(after.indexOf('dv-next=2') > after.indexOf('{{ define "main" }}') && after.indexOf('dv-next=2') < after.indexOf('<section'), 'marcador dentro del bloque define');
  assert.ok(after.includes('{{ define "main" }}'));
  const bad = await post(base, '/insert-html', {
    filePath: 'layouts/index.html', selector: 'section', index: 0, html: '<p>{{ .Title }}</p>'
  });
  assert.strictEqual(bad.status, 400);
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

/* ------------------------------------------------------------------ */
/* /emmet                                                              */
/* ------------------------------------------------------------------ */

test('POST /emmet expande abreviatura básica (ul>li*3 → 3 li)', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const r = await post(base, '/emmet', { abbreviation: 'ul>li*3' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.ok, true);
  assert.strictEqual((r.body.html.match(/<li>/g) || []).length, 3);
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /emmet aplica el snippet sec por defecto y los snippets extra de config', async () => {
  const dir = makeProject();
  const server = await createBridge({
    layoutsDir: path.join(dir, 'layouts'),
    port: 0,
    host: '127.0.0.1',
    emmetSnippets: { hero: 'section.hero>h1' }
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const r = await post(base, '/emmet', { abbreviation: 'sec>h2' });
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.html.includes('class="container-max section-py"'), 'snippet sec por defecto');
  assert.ok(r.body.html.includes('<h2>'));

  const r2 = await post(base, '/emmet', { abbreviation: 'hero' });
  assert.strictEqual(r2.status, 200);
  assert.ok(r2.body.html.includes('class="hero"'), 'snippet extra del proyecto');
  assert.ok(!r2.body.html.includes('container-max'), 'el snippet extra no hereda clases del default');

  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /emmet rechaza vacío/inválida/desbalanceada, y acepta {{ }} tal cual (literal)', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);

  const empty = await post(base, '/emmet', { abbreviation: '   ' });
  assert.strictEqual(empty.status, 400);

  const invalid = await post(base, '/emmet', { abbreviation: '>>><' });
  assert.strictEqual(invalid.status, 400);
  assert.ok(invalid.body.error.includes('inválida'));

  // plantilla con sintaxis =expr (sin llaves): se devuelve literal, byte-idéntica
  const tpl = await post(base, '/emmet', { abbreviation: 'a=.Title' });
  assert.strictEqual(tpl.status, 200);
  assert.ok(tpl.body.html.includes('{{ .Title }}'));

  // llaves { } en la entrada → 400 (la vista es limpia, cero llaves)
  const llaves = await post(base, '/emmet', { abbreviation: 'a{ {{ .Title }} }' });
  assert.strictEqual(llaves.status, 400);
  assert.ok(llaves.body.error.includes('llaves'));

  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /emmet → /insert-html encadenados: el bloque expandido queda en el layout', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<section class="py-16"><h1>Hola</h1></section>\n'
  );
  const { server, base } = await startBridge(dir);

  const e = await post(base, '/emmet', { abbreviation: 'sec>h2+p' });
  assert.strictEqual(e.status, 200);

  const r = await post(base, '/insert-html', {
    filePath: 'layouts/index.html',
    selector: 'section',
    index: 0,
    html: e.body.html,
    position: 'after'
  });
  assert.strictEqual(r.status, 200);
  const after = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.ok(after.includes('class="container-max section-py"'));
  assert.ok(after.includes('</section>\n<section class="container-max section-py">') || after.indexOf('container-max') > after.indexOf('<h1>Hola</h1>'));
  assert.ok(after.includes('{{ define "main" }}')); // plantilla intacta
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

/* ------------------------------------------------------------------ */
/* content: /content-list, /content-file, validación TOML, /undo-markdown */
/* ------------------------------------------------------------------ */

test('GET /content-list lista los .md con su title del frontmatter', async () => {
  const dir = makeProject();
  fs.mkdirSync(path.join(dir, 'content', 'blog'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'content', '_index.md'), '+++\ntitle = "Inicio"\n+++\n\nHola\n');
  fs.writeFileSync(path.join(dir, 'content', 'blog', 'primer-post.md'), "+++\ntitle = 'Primer post'\n+++\n\nBody\n");
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/content-list');
  const body = await res.json();
  assert.strictEqual(res.status, 200);
  assert.strictEqual(body.ok, true);
  const byPath = Object.fromEntries(body.files.map(f => [f.path, f.title]));
  assert.strictEqual(byPath['content/_index.md'], 'Inicio');
  assert.strictEqual(byPath['content/blog/primer-post.md'], 'Primer post');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('GET /content-list sin content/ devuelve lista vacía (200)', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/content-list');
  const body = await res.json();
  assert.strictEqual(body.ok, true);
  assert.deepStrictEqual(body.files, []);
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('GET /content-file lee un .md y bloquea traversal y extensiones que no sean .md', async () => {
  const dir = makeProject();
  fs.mkdirSync(path.join(dir, 'content'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'content', 'x.md'), '+++\ntitle = "X"\n+++\n\nHola\n');
  const { server, base } = await startBridge(dir);
  const ok = await fetch(base + '/content-file?path=' + encodeURIComponent('content/x.md'));
  const okBody = await ok.json();
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(okBody.path, 'content/x.md');
  assert.ok(okBody.markdown.includes('Hola'));
  const bad1 = await fetch(base + '/content-file?path=' + encodeURIComponent('../package.json'));
  assert.strictEqual(bad1.status, 400);
  const bad2 = await fetch(base + '/content-file?path=' + encodeURIComponent('content/x.html'));
  assert.strictEqual(bad2.status, 400);
  const missing = await fetch(base + '/content-file?path=' + encodeURIComponent('content/nope.md'));
  assert.strictEqual(missing.status, 404);
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /save-markdown valida el frontmatter TOML: inválido → 400 y archivo intacto', async () => {
  const dir = makeProject();
  fs.mkdirSync(path.join(dir, 'content', 'blog'), { recursive: true });
  const file = path.join(dir, 'content', 'blog', 'nuevo.md');
  const original = '+++\ntitle = "Original"\n+++\n\nHola\n';
  fs.writeFileSync(file, original);
  const { server, base } = await startBridge(dir);

  const bad = await post(base, '/save-markdown', {
    filePath: 'content/blog/nuevo.md',
    markdown: '+++\ntitle = "roto sin cerrar\n+++\n\nx\n'
  });
  assert.strictEqual(bad.status, 400);
  assert.ok(bad.body.error.includes('TOML'));
  assert.strictEqual(fs.readFileSync(file, 'utf8'), original); // intacto

  const good = await post(base, '/save-markdown', {
    filePath: 'content/blog/nuevo.md',
    markdown: '+++\ntitle = "Bien"\n[params.hero]\ntitulo = "x"\n+++\n\nx\n'
  });
  assert.strictEqual(good.status, 200);
  assert.ok(fs.readFileSync(file, 'utf8').includes('title = "Bien"'));
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /undo-markdown restaura la versión anterior (y borra el archivo si era nuevo)', async () => {
  const dir = makeProject();
  fs.mkdirSync(path.join(dir, 'content'), { recursive: true });
  const file = path.join(dir, 'content', 'a.md');
  fs.writeFileSync(file, 'version 1');
  const { server, base } = await startBridge(dir);

  const save = await post(base, '/save-markdown', { filePath: 'content/a.md', markdown: 'version 2' });
  assert.strictEqual(save.status, 200);
  const undo = await post(base, '/undo-markdown', {});
  assert.strictEqual(undo.status, 200);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'version 1');

  const nuevo = path.join(dir, 'content', 'nuevo.md');
  const create = await post(base, '/save-markdown', { filePath: 'content/nuevo.md', markdown: 'nuevo' });
  assert.strictEqual(create.status, 200);
  assert.strictEqual(create.body.created, true);
  const undo2 = await post(base, '/undo-markdown', {});
  assert.strictEqual(undo2.status, 200);
  assert.ok(!fs.existsSync(nuevo), 'el archivo nuevo se borra al deshacer');

  const undo3 = await post(base, '/undo-markdown', {});
  assert.strictEqual(undo3.status, 404);
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('GET /content sirve el editor y /vendor/marked.js y /vendor/dompurify.js sirven JS', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const page = await fetch(base + '/content');
  assert.strictEqual(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes('/content-editor.js'));
  const editorJs = await fetch(base + '/content-editor.js');
  assert.strictEqual(editorJs.status, 200);
  assert.ok((await editorJs.text()).includes('/save-markdown'));
  const marked = await fetch(base + '/vendor/marked.js');
  assert.strictEqual(marked.status, 200);
  assert.ok((await marked.text()).length > 10000);
  const purify = await fetch(base + '/vendor/dompurify.js');
  assert.strictEqual(purify.status, 200);
  assert.ok((await purify.text()).includes('DOMPurify'));
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('save localiza el elemento aunque el selector cruce archivos (main en baseof, section en index)', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', '_default', 'baseof.html'),
    '<!DOCTYPE html>\n<html>\n<body>\n<main class="container"><div class="wrap">{{ block "main" . }}{{ end }}</div></main>\n</body>\n</html>\n'
  );
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<section class="py-16"><div class="mx-auto px-4">Hola</div></section>\n'
  );
  const { server, base } = await startBridge(dir);
  // en el DOM el selector es main > div(wrap) > section > div; ningún archivo lo contiene entero
  const r = await postSave(base, {
    filePath: 'layouts/index.html',
    selector: 'main > div > section > div',
    index: 0,
    newClasses: 'mx-auto px-8'
  });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.ok, true);
  assert.strictEqual(r.body.file, 'index.html');
  const after = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.ok(after.includes('class="mx-auto px-8"'));
  const baseof = fs.readFileSync(path.join(dir, 'layouts', '_default', 'baseof.html'), 'utf8');
  assert.ok(baseof.includes('class="wrap"')); // baseof intacto
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('GET /visual-inspector.js sirve el panel v0.11: 2 pestañas, cabecera ✎ MD / ⧉ / ⋯ info, 360x500 oscuro flotante, ref sin data-dv', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  assert.strictEqual(res.status, 200);
  const text = await res.text();
  assert.ok(text.includes('vi-tab'), 'contiene .vi-tab');
  assert.ok(text.includes('vi-copy-ref'), 'contiene botón copiar ref');
  assert.ok(text.includes('vi-open-md'), 'botón ✎ editor .md en la cabecera');
  assert.ok(text.includes('vi-info-menu'), 'dropdown ⋯ info en la cabecera');
  assert.ok(text.includes('id="vi-info-file"') && text.includes('id="vi-info-md"'), 'filas layout y .md en el dropdown');
  assert.ok(!text.includes('vi-count'), 'sin aviso de cambio múltiple (falso positivo)');
  assert.ok(!text.includes('data-tab="textos"'), 'fuera la pestaña Textos (v0.11.0)');
  assert.ok(!text.includes('id="vi-file"'), 'fuera el layout de la cabecera (ahora va en el dropdown)');
  assert.ok(text.includes('data-tab="estilo"') && text.includes('data-tab="estructura"'), 'las dos pestañas');
  assert.ok(text.includes('width: min(360px, calc(100vw - 32px))') && text.includes('height: 500px'), 'panel flotante 360x500 con ancho seguro');
  assert.ok(text.includes('@media (max-width: 899px)') && text.includes('bottom: 24px') && text.includes('height: 400px'), 'en <900px el panel se ancla abajo (bottom:24px) y baja a 400px de alto');
  assert.ok(text.includes('>Ref<') && text.includes('>MD<') && text.includes('>...<'), 'botones de cabecera con texto: Ref, MD, ...');
  assert.ok(text.includes('background: #0f172a'), 'paleta oscura');
  assert.ok(!text.includes("label += '[data-dv='"), 'shortLabel ya no muestra el data-dv en la ref');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

/* ------------------------------------------------------------------ */
/* data-dv: identificación estable por id numérico por archivo       */
/* ------------------------------------------------------------------ */

const { nextDvId, duplicateDv, isInRange, assignDvToFragment, stripHugoComments } = require('../src/bridge.js');

test('helpers data-dv: nextDvId usa el marcador dv-next y nunca reutiliza tras borrar; duplicateDv detecta repetidos', () => {
  assert.strictEqual(nextDvId('<section></section>'), '1');
  assert.strictEqual(nextDvId('<section data-dv="3"></section><p data-dv="7">x</p>'), '8');
  assert.strictEqual(nextDvId('<p data-dv="abc">x</p>'), '1'); // no numérico → se ignora
  // el marcador sobrevive al borrado: si se borró el elemento con dv=9, el siguiente no es 9
  assert.strictEqual(nextDvId('<section data-dv="1"></section>\n{{/* openhugo-devtools:dv-next=10 */}}'), '10');
  // también se lee el marcador antiguo en comentario HTML (migración)
  assert.strictEqual(nextDvId('<section data-dv="1"></section>\n<!-- openhugo-devtools:dv-next=10 -->'), '10');
  assert.strictEqual(duplicateDv('<a data-dv="2"></a><b data-dv="2"></b>'), '2');
  assert.strictEqual(duplicateDv('<a data-dv="2"></a><b data-dv="3"></b>'), null);
});

test('helpers data-dv: isInRange detecta {{ range }}/{{ if }} abiertos antes del elemento', () => {
  const html = '{{ define "main" }}\n{{ range .Pages }}\n<article class="card">x</article>\n{{ end }}\n<section class="fuera">y</section>\n';
  assert.strictEqual(isInRange(html, html.indexOf('<article')), true);
  assert.strictEqual(isInRange(html, html.indexOf('<section class="fuera"')), false);
  assert.strictEqual(isInRange('{{ if .X }}<p>a</p>{{ end }}<p>b</p>', 40), false); // tras el end
});

test('assignDvToFragment asigna ids a la raíz del fragmento y no re-serializa si ya los tiene', () => {
  const r1 = assignDvToFragment('<section class="a"><p>x</p></section>', '4');
  assert.deepStrictEqual(r1.assigned, ['4']);
  assert.ok(r1.html.includes('data-dv="4"'));
  assert.ok(r1.html.includes('<p>x</p>'));
  const frag = '<div data-dv="9">x</div>';
  const r2 = assignDvToFragment(frag, '4');
  assert.strictEqual(r2.html, frag); // intacto, sin tocar
  assert.deepStrictEqual(r2.assigned, ['9']);
  const r3 = assignDvToFragment('<div>a</div><p>b</p>', '4');
  assert.deepStrictEqual(r3.assigned, ['4', '5']);
});

test('POST /assign-id fija data-dv="1", luego "2" (monotónico) y es idempotente', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<section class="py-16"><h1>Hola</h1></section>\n<div class="caja">x</div>\n'
  );
  const { server, base } = await startBridge(dir);

  const r1 = await post(base, '/assign-id', { filePath: 'layouts/index.html', selector: 'section', index: 0 });
  assert.strictEqual(r1.status, 200);
  assert.strictEqual(r1.body.dv, '1');

  const r2 = await post(base, '/assign-id', { filePath: 'layouts/index.html', selector: 'div', index: 0 });
  assert.strictEqual(r2.body.dv, '2');

  // idempotente: repetir sobre el mismo elemento devuelve el existente
  const r3 = await post(base, '/assign-id', { filePath: 'layouts/index.html', selector: 'section', index: 0 });
  assert.strictEqual(r3.status, 200);
  assert.strictEqual(r3.body.dv, '1');
  assert.strictEqual(r3.body.already, true);

  const after = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.ok(after.includes('<section data-dv="1" class="py-16">') || after.includes('<section class="py-16" data-dv="1">'));
  assert.ok(after.includes('data-dv="2"'));
  assert.ok(after.includes('{{ define "main" }}'));
  // marcador como comentario Hugo DENTRO del bloque define (nunca HTML, nunca fuera del bloque)
  assert.ok(after.includes('{{/* openhugo-devtools:dv-next=3 */}}'), 'marcador dv-next=3 como comentario Hugo');
  assert.ok(after.indexOf('dv-next=3') > after.indexOf('{{ define "main" }}'), 'dentro del bloque define');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('withDvNextMarker: dentro del bloque define en plantillas define, al final en el resto; migra el marcador HTML antiguo', () => {
  const { withDvNextMarker } = require('../src/bridge.js');
  const def = '{{ define "main" }}\n<section>x</section>\n{{ end }}\n';
  const outDef = withDvNextMarker(def, '5');
  assert.ok(outDef.startsWith('{{ define "main" }}\n{{/* openhugo-devtools:dv-next=5 */}}'), 'tras la línea define');
  assert.ok(outDef.includes('{{ end }}'));
  assert.ok(!outDef.includes('<!--'), 'sin comentario HTML');

  const plain = '<!DOCTYPE html>\n<html><body>x</body></html>\n';
  const outPlain = withDvNextMarker(plain, '7');
  assert.ok(outPlain.trimEnd().endsWith('{{/* openhugo-devtools:dv-next=7 */}}'), 'al final en archivo de cuerpo literal');

  const legacy = '{{ define "main" }}\n<section>x</section>\n{{ end }}\n<!-- openhugo-devtools:dv-next=9 -->\n';
  const outLegacy = withDvNextMarker(legacy, '10');
  assert.ok(!outLegacy.includes('<!--'), 'el marcador HTML antiguo se elimina');
  assert.ok(outLegacy.includes('{{/* openhugo-devtools:dv-next=10 */}}'), 'y se reescribe como comentario Hugo');

  // reemplazo in situ si ya existe
  const again = withDvNextMarker(outDef, '6');
  assert.ok(again.includes('dv-next=6') && !again.includes('dv-next=5'), 'actualiza el existente');
  assert.strictEqual((again.match(/dv-next=/g) || []).length, 1, 'un solo marcador');
});

test('POST /assign-id dentro de {{ range }} se rechaza (409) y no toca el archivo', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n{{ range .Pages }}\n<article class="card">x</article>\n{{ end }}\n'
  );
  const { server, base } = await startBridge(dir);
  const before = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  const r = await post(base, '/assign-id', { filePath: 'layouts/index.html', selector: 'article', index: 0 });
  assert.strictEqual(r.status, 409);
  assert.ok(r.body.error.includes('range'));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8'), before);
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /assign-id con data-dv duplicado en el archivo → 400 (auditoría)', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<section data-dv="2" class="a">x</section>\n<div data-dv="2" class="b">y</div>\n'
  );
  const { server, base } = await startBridge(dir);
  const r = await post(base, '/assign-id', { filePath: 'layouts/index.html', selector: 'section', index: 0 });
  assert.strictEqual(r.status, 400);
  assert.ok(r.body.error.includes('duplicado'));
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /save con dv edita el elemento correcto aunque la posición haya cambiado (sin fallback a selector)', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<section data-dv="1" class="py-16"><h1>Hola</h1></section>\n'
  );
  const { server, base } = await startBridge(dir);

  // Otro elemento se inserta ANTES: el selector posicional de section cambiaría
  let html = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  html = html.replace('{{ define "main" }}\n', '{{ define "main" }}\n<header class="nuevo">n</header>\n');
  fs.writeFileSync(path.join(dir, 'layouts', 'index.html'), html);

  // dv=1 con un selector posicional "fantasma" que ya no apuntaría a section: gana el dv
  const r = await post(base, '/save', {
    filePath: 'layouts/index.html',
    dv: '1',
    selector: 'header:nth-child(2)',
    index: 0,
    newClasses: 'py-32'
  });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.dv, '1');
  const after = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.ok(after.includes('<section data-dv="1" class="py-32">'));
  assert.ok(after.includes('<header class="nuevo">')); // el otro elemento, intacto

  // dv inexistente → 404 y NUNCA cae al selector (no edita otro elemento por error)
  const r2 = await post(base, '/save', {
    filePath: 'layouts/index.html',
    dv: '99',
    selector: 'section',
    index: 0,
    newClasses: 'pwned'
  });
  assert.strictEqual(r2.status, 404);
  const after2 = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.ok(!after2.includes('pwned'));
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /insert-html asigna data-dv automático al bloque nuevo y no reutiliza tras borrar', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<section data-dv="1" class="py-16"><h1>Hola</h1></section>\n'
  );
  const { server, base } = await startBridge(dir);

  const r1 = await post(base, '/insert-html', {
    filePath: 'layouts/index.html', dv: '1', selector: 'section', index: 0,
    html: '<section class="bloque-a">A</section>', position: 'after'
  });
  assert.strictEqual(r1.status, 200);
  assert.deepStrictEqual(r1.body.assignedDv, ['2']);

  // borrar el bloque con data-dv=2
  const rDel = await post(base, '/delete', { filePath: 'layouts/index.html', dv: '2', selector: 'section:nth-child(2)', index: 0 });
  assert.strictEqual(rDel.status, 200);

  // el siguiente insertado NO reutiliza el 2: coge el 3
  const r2 = await post(base, '/insert-html', {
    filePath: 'layouts/index.html', dv: '1', selector: 'section', index: 0,
    html: '<section class="bloque-b">B</section>', position: 'after'
  });
  assert.strictEqual(r2.status, 200);
  assert.deepStrictEqual(r2.body.assignedDv, ['3']);

  const after = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.ok(after.includes('<section class="bloque-b" data-dv="3">') || after.includes('<section data-dv="3" class="bloque-b">'));
  assert.ok(!after.includes('bloque-a'));
  assert.ok(after.includes('{{ define "main" }}'));
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /insert-html dentro de {{ range }} inserta sin data-dv y avisa', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n{{ range .Pages }}\n<article class="card">x</article>\n{{ end }}\n'
  );
  const { server, base } = await startBridge(dir);
  const r = await post(base, '/insert-html', {
    filePath: 'layouts/index.html',
    selector: 'article',
    index: 0,
    html: '<p class="extra">nuevo</p>',
    position: 'append'
  });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.inRange, true);
  assert.deepStrictEqual(r.body.assignedDv, []);
  assert.ok(r.body.warning && r.body.warning.includes('range'));
  const after = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.ok(after.includes('<p class="extra">nuevo</p>'));
  assert.ok(!after.includes('data-dv'));
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /save por dv en body (regex) funciona', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const r1 = await post(base, '/assign-id', { filePath: 'layouts/_default/baseof.html', selector: 'body', index: 0 });
  assert.strictEqual(r1.status, 200);
  assert.strictEqual(r1.body.dv, '1');
  const r2 = await post(base, '/save', { filePath: 'layouts/_default/baseof.html', dv: '1', selector: 'body', index: 0, newClasses: 'bg-slate-100' });
  assert.strictEqual(r2.status, 200);
  assert.strictEqual(r2.body.dv, '1');
  const after = fs.readFileSync(path.join(dir, 'layouts', '_default', 'baseof.html'), 'utf8');
  assert.ok(/<body[^>]*data-dv="1"[^>]*class="bg-slate-100"|<body[^>]*class="bg-slate-100"[^>]*data-dv="1"/.test(after));
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

/* ------------------------------------------------------------------ */
/* POST /save fija data-dv automáticamente al guardar (v0.10.0)          */
/* ------------------------------------------------------------------ */

test('POST /save sin dv fija data-dv automáticamente: class + dv + marcador en una escritura', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<section class="py-16"><h1>Hola</h1></section>\n'
  );
  const { server, base } = await startBridge(dir);

  const r = await postSave(base, { filePath: 'layouts/index.html', selector: 'section', index: 0, newClasses: 'py-32' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.ok, true);
  assert.strictEqual(r.body.assignedDv, '1');
  assert.strictEqual(r.body.dv, '1');

  const after = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.ok(/<section[^>]*data-dv="1"[^>]*class="py-32"|<section[^>]*class="py-32"[^>]*data-dv="1"/.test(after), 'data-dv + class en el mismo tag');
  assert.ok(after.includes('{{/* openhugo-devtools:dv-next=2 */}}'), 'marcador dv-next=2 como comentario Hugo');
  assert.ok(after.includes('{{ define "main" }}'), 'plantilla intacta');

  // segundo save ya con dv: no reasigna
  const r2 = await postSave(base, { filePath: 'layouts/index.html', dv: '1', selector: 'section', index: 0, newClasses: 'py-40' });
  assert.strictEqual(r2.status, 200);
  assert.strictEqual(r2.body.assignedDv, null);
  const after2 = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.ok(after2.includes('class="py-40"'));
  assert.strictEqual((after2.match(/data-dv="1"/g) || []).length, 1, 'un solo data-dv="1"');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /save sin dv asigna el siguiente libre (gana el marcador dv-next) y no reutiliza tras borrar', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<section data-dv="1" class="a">x</section>\n<div class="caja">y</div>\n{{/* openhugo-devtools:dv-next=5 */}}\n'
  );
  const { server, base } = await startBridge(dir);
  const r = await postSave(base, { filePath: 'layouts/index.html', selector: 'div', index: 0, newClasses: 'caja-nueva' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.assignedDv, '5'); // gana el marcador (5), no max+1 (2)
  const after = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.ok(after.includes('data-dv="5"'));
  assert.ok(after.includes('dv-next=6'));
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /save dentro de {{ range }} guarda sólo clases: sin data-dv nuevo, inRange=true, assignedDv=null', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n{{ range .Pages }}\n<article class="card">x</article>\n{{ end }}\n'
  );
  const { server, base } = await startBridge(dir);
  const r = await postSave(base, { filePath: 'layouts/index.html', selector: 'article', index: 0, newClasses: 'card nueva' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.inRange, true);
  assert.strictEqual(r.body.assignedDv, null);
  const after = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.ok(after.includes('class="card nueva"'));
  assert.ok(!after.includes('data-dv'), 'sin data-dv en plantilla compartida');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /save sin dv sobre elemento que YA tiene data-dv en el layout no duplica (devuelve el existente)', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<section data-dv="7" class="py-16">x</section>\n'
  );
  const { server, base } = await startBridge(dir);
  const r = await postSave(base, { filePath: 'layouts/index.html', selector: 'section', index: 0, newClasses: 'py-24' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.assignedDv, null);
  assert.strictEqual(r.body.dv, '7');
  const after = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.strictEqual((after.match(/data-dv=/g) || []).length, 1, 'un solo data-dv');
  assert.ok(after.includes('class="py-24"'));
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /save en body sin dv fija data-dv al tag raíz (regex) junto a la class', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const r = await postSave(base, { filePath: 'layouts/_default/baseof.html', selector: 'body', index: 0, newClasses: 'bg-sky-50' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.assignedDv, '1');
  const after = fs.readFileSync(path.join(dir, 'layouts', '_default', 'baseof.html'), 'utf8');
  assert.ok(/<body[^>]*data-dv="1"[^>]*class="bg-sky-50"|<body[^>]*class="bg-sky-50"[^>]*data-dv="1"/.test(after));
  assert.ok(after.includes('dv-next=2'));
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('POST /save sin dv con data-dv duplicado en el archivo → 400 y archivo intacto', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<section data-dv="2" class="a">x</section>\n<div data-dv="2" class="b">y</div>\n<p class="libre">z</p>\n'
  );
  const { server, base } = await startBridge(dir);
  const before = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  // el elemento objetivo (p) NO tiene dv: la auditoría de duplicados bloquea antes de asignar
  const r = await postSave(base, { filePath: 'layouts/index.html', selector: 'p', index: 0, newClasses: 'z' });
  assert.strictEqual(r.status, 400);
  assert.ok(r.body.error.includes('duplicado'));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8'), before);
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

/* ------------------------------------------------------------------ */
/* POST /locate (inRange)                                             */
/* ------------------------------------------------------------------ */

test('POST /locate marca inRange=true dentro de {{ range }} y false fuera; funciona con dv', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n{{ range .Pages }}\n<article class="card"><h2>{{ .Title }}</h2></article>\n{{ end }}\n<section data-dv="4" class="fuera"><p>x</p></section>\n'
  );
  const { server, base } = await startBridge(dir);

  const inRange = await post(base, '/locate', { filePath: 'layouts/index.html', selector: 'article > h2', index: 0 });
  assert.strictEqual(inRange.status, 200);
  assert.strictEqual(inRange.body.ok, true);
  assert.strictEqual(inRange.body.inRange, true);

  const fuera = await post(base, '/locate', { filePath: 'layouts/index.html', selector: 'section > p', index: 0 });
  assert.strictEqual(fuera.body.inRange, false);

  const byDv = await post(base, '/locate', { filePath: 'layouts/index.html', dv: '4', selector: 'section', index: 0 });
  assert.strictEqual(byDv.status, 200);
  assert.strictEqual(byDv.body.dv, '4');
  assert.strictEqual(byDv.body.inRange, false);

  const missing = await post(base, '/locate', { filePath: 'layouts/index.html', dv: '99', selector: 'section', index: 0 });
  assert.strictEqual(missing.status, 404); // dv obsoleto: 404, sin fallback
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('el cliente consulta /locate al seleccionar y mete inRange en la ref copiada', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  const text = await res.text();
  assert.ok(text.includes("'/locate'"), 'llama a POST /locate');
  assert.ok(text.includes('vi-inrange'), 'aviso de plantilla compartida en el panel');
  assert.ok(text.includes('inRange: currentInRange'), 'inRange en el payload de Copiar ref');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('el cliente ya no tiene botón Fijar id (el dv se fija solo al guardar) y trae el atajo ⌥< del panel', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  const text = await res.text();
  assert.ok(!text.includes('vi-assign-id'), 'sin botón Fijar id en el panel');
  assert.ok(text.includes('assignedDv'), 'el guardado lee assignedDv del puente');
  assert.ok(text.includes("e.code === 'KeyE'"), '⌥E (Alt+E) por e.code físico — en Mac con ⌥, e.key llega compuesto (´)');
  assert.ok(!text.includes('togglePanel') && !text.includes('IntlBackslash') && !text.includes('KeyD'),
    'sin atajo de abrir/cerrar panel (⌥</⌃⇧D fuera en v0.10.6: el usuario no le veía utilidad)');
  assert.ok(!text.includes("label += '[data-dv='"), 'v0.11.0: shortLabel ya NO muestra el data-dv en la ref (sigue en el payload y en Copiar ref)');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('GET /visual-inspector.js manda Cache-Control: no-store (el navegador no cachea el JS viejo)', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('cache-control'), 'no-store');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('GET /visual-inspector.js v0.14.4: ↑/↓ navegan padre/hijo (navStack) y <body> ya es seleccionable', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  const text = await res.text();
  assert.ok(text.includes('navStack') && text.includes('navIndex'), 'stack de ancestros para navegar con flechas');
  assert.ok(text.includes('buildNavStack'), 'el stack se construye hasta <body> sin entrar en el host del inspector');
  assert.ok(text.includes("e.code === 'ArrowUp'") && text.includes("e.code === 'ArrowDown'"), 'handler de flechas por e.code físico');
  assert.ok(text.includes('fromNav'), 'openInspector distingue navegación con flechas (↑/↓) del clic nuevo');
  assert.ok(text.includes("e.target === document.documentElement) return"), 'clic en <html> ignorado; <body> sí se puede clicar');
  assert.ok(text.includes('el === document.documentElement'), 'el overlay sólo excluye <html> (v0.14.4)');
  assert.ok(!text.includes('el === document.body || el === document.documentElement'), 'ya no se oculta <body> del resaltado (v0.14.4)');
  assert.ok(text.includes('navStack.push(child)'), 'v0.14.5: ↓ al final del stack baja al primer hijo elemento (explora hacia abajo)');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

/* ------------------------------------------------------------------ */
/* v0.13.8 (issue #5): nodos servidos desde assets/ vía partial ({{ … }}) */
/* ------------------------------------------------------------------ */

test('templateRanges: rangos {{ … }} excluyendo comentarios Hugo; locateInHtml rechaza matches dentro', () => {
  const { templateRanges, offsetInRanges, locateInHtml } = require('../src/bridge.js');
  const html = '{{/* openhugo-devtools:dv-next=5 */}}\n{{ if .X }}<div class="a">{{ end }}\n{{ printf `<svg viewBox="0 0 24 24"><path d="M1"/></svg>` | safeHTML }}\n';
  const r = templateRanges(html);
  assert.ok(offsetInRanges(r, html.indexOf('<svg')), 'el <svg> dentro del string printf está dentro de {{ … }}');
  assert.ok(offsetInRanges(r, html.indexOf('dv-next')), 'el comentario Hugo {{/* … */}} también es un rango {{ … }} (un <svg> dentro de él no es editable)');
  assert.ok(!offsetInRanges(r, html.indexOf('<div')), 'un <div> real entre plantillas NO está dentro de rango');
  // comentario Hugo con {{ }} DENTRO (cabecera tipo icono.html): el <svg> del comentario queda cubierto
  const html2 = '{{- /* Uso: {{ partial "icono.html" . }} — tag <svg> */ -}}\n<p>real</p>\n';
  const r2 = templateRanges(html2);
  assert.ok(offsetInRanges(r2, html2.indexOf('<svg')), 'un {{ … }} dentro de un comentario Hugo no rompe el rango del comentario');
  assert.ok(!offsetInRanges(r2, html2.indexOf('<p>')), 'el <p> real fuera del comentario NO está en rango');
  const found = locateInHtml(html, 'svg', 0);
  assert.ok(found && found.rejected === true, 'locateInHtml devuelve { rejected } para el svg del string');
  const okDiv = locateInHtml(html, 'div', 0);
  assert.ok(okDiv && okDiv.node && okDiv.node.tagName === 'div', 'el div real sí se localiza');
});

test('issue #5: locate devuelve fromTemplate+aviso y save/structure bloquean (409) sin tocar el partial', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'partials', 'icono.html'),
    '{{- /* Icono: la clase se inyecta en el tag <svg> */ -}}\n{{- with resources.Get (printf "icons/%s.svg" $nombre) -}}\n{{-   $svg := .Content -}}\n{{-   if $clase -}}{{- $svg = replaceRE "<svg" (printf "<svg class=\\"%s\\"" $clase) $svg -}}{{- end -}}\n{{-   $svg | safeHTML -}}\n{{- end -}}\n'
  );
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<header><span data-dv="1">{{ partial "icono.html" . }}</span></header>\n{{ end }}\n'
  );
  const { server, base } = await startBridge(dir);
  const icono = path.join(dir, 'layouts', 'partials', 'icono.html');
  const before = fs.readFileSync(icono, 'utf8');

  // /locate (sólo lectura): 200 con fromTemplate + hint + archivo donde cayó
  const loc = await post(base, '/locate', { filePath: 'layouts/index.html', selector: 'svg', index: 0 });
  assert.strictEqual(loc.status, 200);
  assert.strictEqual(loc.body.fromTemplate, true);
  assert.ok(loc.body.file.includes('icono.html'));
  assert.ok(loc.body.hint.includes('assets'));

  // /save: 409 fromTemplate, archivo intacto
  const r = await postSave(base, { filePath: 'layouts/index.html', selector: 'svg', index: 0, newClasses: 'fill-red-500' });
  assert.strictEqual(r.status, 409);
  assert.strictEqual(r.body.fromTemplate, true);
  assert.ok(r.body.error.includes('{{ … }}'));
  assert.strictEqual(fs.readFileSync(icono, 'utf8'), before, 'el partial no se tocó');

  // /structure y /delete: 409 fromTemplate también
  const st = await post(base, '/structure', { filePath: 'layouts/index.html', selector: 'svg', index: 0 });
  assert.strictEqual(st.status, 409);
  assert.strictEqual(st.body.fromTemplate, true);
  const del = await post(base, '/delete', { filePath: 'layouts/index.html', selector: 'svg', index: 0 });
  assert.strictEqual(del.status, 409);
  assert.strictEqual(del.body.fromTemplate, true);
  assert.strictEqual(fs.readFileSync(icono, 'utf8'), before);

  // un elemento real del layout sigue funcionando
  const ok = await post(base, '/locate', { filePath: 'layouts/index.html', selector: 'span', index: 0 });
  assert.strictEqual(ok.status, 200);
  assert.ok(!ok.body.fromTemplate);
  assert.ok(ok.body.file.includes('index.html'));

  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('issue #5: el cliente muestra el aviso fromTemplate al seleccionar el svg', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  const text = await res.text();
  assert.ok(text.includes('j.fromTemplate'), 'el handler de /locate distingue fromTemplate');
  assert.ok(text.includes('assets/'), 'el aviso menciona assets/');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

/* ------------------------------------------------------------------ */
/* v0.13.10 (issue #2): class="{{ … }}" → 500 con hint claro            */
/* ------------------------------------------------------------------ */

test('issue #2: /save sobre class="{{ … }}" → 500 con hint (editar la variable en el .md), archivo intacto', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'partials', 'boton.html'),
    '{{ $b := .boton }}\n<a href="{{ $b.url | safeURL }}" class="{{ $b.clase }}">x</a>\n'
  );
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n{{ range .Params.botones }}{{ partial "boton.html" (dict "boton" .) }}{{ end }}\n{{ end }}\n'
  );
  const { server, base } = await startBridge(dir);
  const f = path.join(dir, 'layouts', 'partials', 'boton.html');
  const before = fs.readFileSync(f, 'utf8');
  const r = await postSave(base, { filePath: 'layouts/index.html', selector: 'a', index: 0, newClasses: 'px-2' });
  assert.strictEqual(r.status, 500);
  assert.ok(r.body.error.includes('plantilla Hugo'), 'el error nombra la causa: ' + r.body.error);
  assert.ok(r.body.hint && r.body.hint.includes('.md'), 'el hint dice que se edita en el .md');
  assert.strictEqual(fs.readFileSync(f, 'utf8'), before, 'archivo intacto');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});
