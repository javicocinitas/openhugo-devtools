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

test('save actualiza solo el atributo class y preserva {{ }}', async () => {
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

  const after = fs.readFileSync(file, 'utf8');
  assert.ok(after.includes('<main class="container-max nuevo">'));
  assert.ok(after.includes('{{ if hugo.IsServer }}')); // plantillas intactas
  assert.strictEqual((after.match(/\{\{/g) || []).length, (original.match(/\{\{/g) || []).length);
  server.closeAllConnections && server.closeAllConnections(); server.close();
});

test('save en body (regex) funciona', async () => {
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
  assert.ok(after.includes('<body class="bg-sky-50">'));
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

test('búsqueda global: encuentra el selector en un partial aunque filePath apunte a otro archivo', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'partials', 'card.html'),
    '<article class="card"><div class="card-body">x</div></article>\n'
  );
  const { server, base } = await startBridge(dir);
  const r = await postSave(base, {
    filePath: 'layouts/index.html',           // archivo "equivocado" a propósito
    selector: 'article.card > div.card-body',
    index: 0,
    newClasses: 'card-body global'
  });
  assert.strictEqual(r.body.ok, true);
  assert.strictEqual(r.body.file, 'partials/card.html'); // edited el partial real
  const after = fs.readFileSync(path.join(dir, 'layouts', 'partials', 'card.html'), 'utf8');
  assert.ok(after.includes('class="card-body global"'));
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
  assert.ok(after.includes('<p class="mt-4">nuevo</p></section>'));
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

test('POST /emmet rechaza vacío, abreviatura inválida y HTML con {{ }}', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);

  const empty = await post(base, '/emmet', { abbreviation: '   ' });
  assert.strictEqual(empty.status, 400);

  const invalid = await post(base, '/emmet', { abbreviation: '>>><' });
  assert.strictEqual(invalid.status, 400);
  assert.ok(invalid.body.error.includes('inválida'));

  const tpl = await post(base, '/emmet', { abbreviation: 'a{ {{ .Title }} }' });
  assert.strictEqual(tpl.status, 400);
  assert.ok(tpl.body.error.includes('{{'));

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

test('GET /visual-inspector.js sirve el panel con pestañas y botón copiar ref', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  assert.strictEqual(res.status, 200);
  const text = await res.text();
  assert.ok(text.includes('vi-tab'), 'contiene .vi-tab');
  assert.ok(text.includes('vi-copy-ref'), 'contiene botón copiar ref');
  assert.ok(text.includes('>Copiar ref<'), 'botón sin icono');
  assert.ok(!text.includes('vi-count'), 'sin aviso de cambio múltiple (falso positivo)');
  assert.ok(text.includes('data-tab="estilo"') && text.includes('data-tab="bloque"') && text.includes('data-tab="textos"'), 'las tres pestañas');
  server.closeAllConnections && server.closeAllConnections(); server.close();
});
