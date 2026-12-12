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
  server.close();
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
  server.close();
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
  server.close();
});

test('selector inválido devuelve 400 y no tumba el server', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const r = await postSave(base, {
    filePath: 'layouts/index.html',
    selector: 'div:py-28',
    index: 0,
    newClasses: 'x'
  });
  assert.strictEqual(r.status, 400);
  const health = await (await fetch(base + '/health')).json();
  assert.strictEqual(health.ok, true);
  server.close();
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
  server.close();
});

test('sirve el cliente visual-inspector.js', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  assert.strictEqual(res.status, 200);
  const text = await res.text();
  assert.ok(text.includes('visual-inspector'));
  server.close();
});
