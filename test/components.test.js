const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  createBridge,
  parseComponentTokens,
  listComponents,
  upsertComponent,
  removeComponent,
  bracesBalanced,
  countClassUsageInHtml
} = require('../src/bridge.js');

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devtools-comp-'));
  fs.mkdirSync(path.join(dir, 'layouts', '_default'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'assets', 'css'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'assets', 'css', 'main.css'),
    '@import "tailwindcss";\n\nbody {\n  @apply bg-white;\n}\n'
  );
  fs.writeFileSync(
    path.join(dir, 'layouts', '_default', 'baseof.html'),
    '<!DOCTYPE html>\n<html>\n<body class="bg-white">\n<main class="container-max">hola</main>\n</body>\n</html>\n'
  );
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<section class="py-16"><h1 class="text-3xl">Hola</h1><a class="boton" href="#">uno</a><a class="boton" href="#">dos</a></section>\n'
  );
  return dir;
}

async function startBridge(dir) {
  const server = await createBridge({ layoutsDir: path.join(dir, 'layouts'), port: 0, host: '127.0.0.1' });
  const port = server.address().port;
  return { server, base: `http://127.0.0.1:${port}` };
}

async function post(base, pathName, payload) {
  const res = await fetch(base + pathName, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  return { status: res.status, body: await res.json() };
}

function close(server) {
  server.closeAllConnections && server.closeAllConnections();
  server.close();
}

/* ------------------------------------------------------------------ */
/* Unidad: parseComponentTokens                                        */
/* ------------------------------------------------------------------ */

test('parseComponentTokens: nombre(clases) → upsert y colapsa en el layout', () => {
  const r = parseComponentTokens('flex boton(px-6 py-2 rounded-full) mt-4');
  assert.ifError(r.error);
  assert.deepStrictEqual(r.layoutTokens, ['flex', 'boton', 'mt-4']);
  assert.deepStrictEqual(r.ops, [{ name: 'boton', action: 'upsert', classes: 'px-6 py-2 rounded-full' }]);
});

test('parseComponentTokens: nombre(…), nombre() y nombre(...) sólo colapsan', () => {
  for (const s of ['boton(…)', 'boton()', 'boton( ... )', 'a boton(…)']) {
    const r = parseComponentTokens(s);
    assert.ifError(r.error, s);
    assert.strictEqual(r.ops[0].action, 'collapsed', s);
    assert.ok(r.layoutTokens.includes('boton'), s);
  }
});

test('parseComponentTokens: eliminar/borrar/delete → delete y la clase sale del layout', () => {
  for (const w of ['eliminar', 'borrar', 'delete', 'ELIMINAR']) {
    const r = parseComponentTokens(`flex boton(${w})`);
    assert.ifError(r.error, w);
    assert.deepStrictEqual(r.ops, [{ name: 'boton', action: 'delete' }]);
    assert.deepStrictEqual(r.layoutTokens, ['flex']);
  }
});

test('parseComponentTokens: errores — variantes dentro, duplicado, paréntesis sueltos, caracteres prohibidos', () => {
  assert.ok(parseComponentTokens('hover:boton(px-4)').error);
  assert.ok(parseComponentTokens('boton(a) boton(b)').error);
  assert.ok(parseComponentTokens('boton(px-6').error);
  assert.ok(parseComponentTokens('foo) (bar').error);
  assert.ok(parseComponentTokens('boton(px-6"x)').error);
  assert.ok(parseComponentTokens('boton(a;b)').error);
  assert.ok(parseComponentTokens('boton(a{b})').error);
  assert.ok(parseComponentTokens('boton({{ .Title }})').error);
});

/* ------------------------------------------------------------------ */
/* Unidad: CSS de componentes                                         */
/* ------------------------------------------------------------------ */

test('upsert/list/remove de @utility: crea, lee (@apply), actualiza y borra', () => {
  let css = '@import "tailwindcss";\n\nbody {\n  @apply bg-white;\n}\n';
  assert.deepStrictEqual(listComponents(css), []);

  let r = upsertComponent(css, 'boton', 'px-6 py-2 rounded-full');
  assert.strictEqual(r.created, true);
  assert.ok(bracesBalanced(r.css));
  assert.ok(r.css.includes('@utility boton {'));
  assert.ok(r.css.includes('@apply px-6 py-2 rounded-full;'));
  assert.deepStrictEqual(listComponents(r.css), [{ name: 'boton', classes: 'px-6 py-2 rounded-full' }]);

  r = upsertComponent(r.css, 'boton', 'py-4');
  assert.strictEqual(r.created, false);
  assert.deepStrictEqual(listComponents(r.css), [{ name: 'boton', classes: 'py-4' }]);
  assert.ok(!r.css.includes('px-6'), 'el cuerpo viejo se reemplaza entero');

  r = upsertComponent(r.css, 'tarjeta', 'bg-white shadow');
  assert.strictEqual(listComponents(r.css).length, 2);

  const del = removeComponent(r.css, 'boton');
  assert.strictEqual(del.found, true);
  assert.deepStrictEqual(listComponents(del.css).map(c => c.name), ['tarjeta']);
  assert.ok(bracesBalanced(del.css));
  assert.strictEqual(removeComponent(del.css, 'boton').found, false);
});

test('countClassUsageInHtml: cuenta tokens enteros de class, no subcadenas', () => {
  const html = '<a class="boton px-4">1</a><a class="boton">2</a><a class="botoncito">3</a><div class="x boton y">4</div>';
  assert.strictEqual(countClassUsageInHtml(html, 'boton'), 3);
});

/* ------------------------------------------------------------------ */
/* Integración: GET /components + POST /save con sintaxis nombre(...)  */
/* ------------------------------------------------------------------ */

test('GET /components lista los @utility con clases y uso; vacío si no hay', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  let res = await fetch(base + '/components');
  let j = await res.json();
  assert.strictEqual(j.ok, true);
  assert.strictEqual(j.cssFile, 'assets/css/main.css');
  assert.strictEqual(j.cssExists, true);
  assert.deepStrictEqual(j.components, []);

  // crear un componente a mano en el CSS para ver el uso contado
  const cssFile = path.join(dir, 'assets', 'css', 'main.css');
  fs.writeFileSync(cssFile, fs.readFileSync(cssFile, 'utf8') + '\n@utility boton {\n  @apply px-6 py-2;\n}\n');
  res = await fetch(base + '/components');
  j = await res.json();
  assert.deepStrictEqual(j.components, [{ name: 'boton', classes: 'px-6 py-2', usage: 2 }]); // los dos <a class="boton">
  close(server);
});

test('POST /save con boton(clases) crea el @utility en el CSS y deja class="… boton" en el layout', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const layoutFile = path.join(dir, 'layouts', 'index.html');
  const cssFile = path.join(dir, 'assets', 'css', 'main.css');

  const r = await post(base, '/save', {
    filePath: 'layouts/index.html',
    selector: 'section > h1',
    index: 0,
    newClasses: 'text-4xl boton(px-6 py-2 rounded-full bg-brand-600)'
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.ok, true);
  assert.strictEqual(r.body.savedClasses, 'text-4xl boton');
  assert.strictEqual(r.body.components.length, 1);
  assert.strictEqual(r.body.components[0].name, 'boton');
  assert.strictEqual(r.body.components[0].action, 'created');
  assert.strictEqual(r.body.components[0].usage, 3); // h1 + los dos <a class="boton">
  assert.strictEqual(r.body.cssFile, 'assets/css/main.css');

  const layout = fs.readFileSync(layoutFile, 'utf8');
  assert.ok(/<h1[^>]*class="text-4xl boton"/.test(layout), 'layout: ' + layout);
  assert.ok(!layout.includes('boton('), 'en el layout nunca queda la sintaxis con paréntesis');
  assert.ok(layout.includes('{{ define "main" }}'), 'plantillas intactas');

  const css = fs.readFileSync(cssFile, 'utf8');
  assert.ok(css.includes('@utility boton {'));
  assert.ok(css.includes('@apply px-6 py-2 rounded-full bg-brand-600;'));
  assert.ok(css.includes('@apply bg-white;'), 'el resto del CSS intacto');
  close(server);
});

test('POST /save con boton(nuevas) actualiza el @utility (afecta a todos) y boton(…) sólo colapsa', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const cssFile = path.join(dir, 'assets', 'css', 'main.css');
  fs.writeFileSync(cssFile, fs.readFileSync(cssFile, 'utf8') + '\n@utility boton {\n  @apply px-6 py-2;\n}\n');

  // actualizar el componente desde el h1 (tiene dv tras el primer save)
  let r = await post(base, '/save', {
    filePath: 'layouts/index.html', selector: 'section > h1', index: 0,
    newClasses: 'text-3xl boton(py-4 font-bold)'
  });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.components[0].action, 'updated');
  let css = fs.readFileSync(cssFile, 'utf8');
  assert.ok(css.includes('@apply py-4 font-bold;'));
  assert.ok(!css.includes('px-6'), 'las clases viejas del componente se reemplazan');

  // colapsar sin tocar el CSS: boton(…)
  const cssBefore = fs.readFileSync(cssFile, 'utf8');
  r = await post(base, '/save', {
    filePath: 'layouts/index.html', dv: r.body.dv || undefined, selector: 'section > h1', index: 0,
    newClasses: 'text-3xl boton(…)'
  });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.components[0].action, 'collapsed');
  assert.strictEqual(r.body.savedClasses, 'text-3xl boton');
  assert.strictEqual(fs.readFileSync(cssFile, 'utf8'), cssBefore, 'el CSS no se toca al colapsar');
  close(server);
});

test('POST /save con boton(eliminar) borra el @utility del CSS y quita la clase; avisa de usos restantes', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const layoutFile = path.join(dir, 'layouts', 'index.html');
  const cssFile = path.join(dir, 'assets', 'css', 'main.css');
  fs.writeFileSync(cssFile, fs.readFileSync(cssFile, 'utf8') + '\n@utility boton {\n  @apply px-6 py-2;\n}\n');

  const r = await post(base, '/save', {
    filePath: 'layouts/index.html',
    selector: 'section > h1',
    index: 0,
    newClasses: 'text-3xl boton(eliminar)'
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.components[0].action, 'deleted');
  assert.strictEqual(r.body.components[0].usage, 2); // los dos <a class="boton"> siguen teniendo la clase
  assert.strictEqual(r.body.savedClasses, 'text-3xl');

  const css = fs.readFileSync(cssFile, 'utf8');
  assert.ok(!css.includes('@utility boton'), 'el @utility se borró del CSS');
  assert.ok(css.includes('@apply bg-white;'), 'resto del CSS intacto');
  const layout = fs.readFileSync(layoutFile, 'utf8');
  assert.ok(/<h1[^>]*class="text-3xl"/.test(layout), 'la clase boton se quitó del h1: ' + layout);
  assert.ok((layout.match(/class="boton"/g) || []).length === 2, 'los otros dos usos permanecen');
  close(server);
});

test('POST /save: errores de componente → 400/404 y NINGÚN archivo modificado', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const layoutFile = path.join(dir, 'layouts', 'index.html');
  const cssFile = path.join(dir, 'assets', 'css', 'main.css');
  const layoutBefore = fs.readFileSync(layoutFile, 'utf8');
  const cssBefore = fs.readFileSync(cssFile, 'utf8');

  let r = await post(base, '/save', {
    filePath: 'layouts/index.html', selector: 'section > h1', index: 0,
    newClasses: 'boton(px-6' // paréntesis sin cerrar
  });
  assert.strictEqual(r.status, 400);
  assert.ok(r.body.error);

  r = await post(base, '/save', {
    filePath: 'layouts/index.html', selector: 'section > h1', index: 0,
    newClasses: 'hover:boton(px-4)' // variante dentro del paréntesis
  });
  assert.strictEqual(r.status, 400);

  // borrar un componente que no existe → 404 y nada tocado
  r = await post(base, '/save', {
    filePath: 'layouts/index.html', selector: 'section > h1', index: 0,
    newClasses: 'tarjeta(eliminar)'
  });
  assert.strictEqual(r.status, 404);

  // elemento no encontrado con sintaxis de componente → 404 y el CSS intacto
  r = await post(base, '/save', {
    filePath: 'layouts/index.html', selector: 'nav', index: 0,
    newClasses: 'boton(px-4)'
  });
  assert.strictEqual(r.status, 404);

  assert.strictEqual(fs.readFileSync(layoutFile, 'utf8'), layoutBefore, 'layout intacto tras errores');
  assert.strictEqual(fs.readFileSync(cssFile, 'utf8'), cssBefore, 'CSS intacto tras errores');
  close(server);
});

test('GET /components tras un save refleja el componente creado con su uso', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  await post(base, '/save', {
    filePath: 'layouts/index.html', selector: 'section > h1', index: 0,
    newClasses: 'boton(px-6 py-2)'
  });
  const res = await fetch(base + '/components');
  const j = await res.json();
  assert.deepStrictEqual(j.components, [{ name: 'boton', classes: 'px-6 py-2', usage: 3 }]);
  close(server);
});

/* ------------------------------------------------------------------ */
/* v0.13.11 (issue #3): guarda de versión de Tailwind (@apply en @utility) */
/* ------------------------------------------------------------------ */

const { detectTailwindVersion, supportsApplyInUtility } = require('../src/components.js');

test('supportsApplyInUtility: @apply en @utility soportado desde 4.0.0-alpha.20 (fix #14144); cualquier v4 estable sí', () => {
  assert.strictEqual(supportsApplyInUtility('4.3.5'), true);
  assert.strictEqual(supportsApplyInUtility('4.0.0'), true);
  assert.strictEqual(supportsApplyInUtility('4.0.0-alpha.20'), true);
  assert.strictEqual(supportsApplyInUtility('4.0.0-alpha.19'), false);
  assert.strictEqual(supportsApplyInUtility('4.1.0'), true);
  assert.strictEqual(supportsApplyInUtility('5.0.0'), true);
  assert.strictEqual(supportsApplyInUtility('3.4.17'), false);
  assert.strictEqual(supportsApplyInUtility(null), null);
  assert.strictEqual(supportsApplyInUtility('raro'), null);
});

test('detectTailwindVersion lee node_modules/tailwindcss/package.json del proyecto', () => {
  const dir = makeProject();
  assert.strictEqual(detectTailwindVersion(dir), null, 'sin node_modules → null');
  fs.mkdirSync(path.join(dir, 'node_modules', 'tailwindcss'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', 'tailwindcss', 'package.json'), JSON.stringify({ version: '4.3.5' }));
  assert.strictEqual(detectTailwindVersion(dir), '4.3.5');
});

test('issue #3: GET /components incluye tailwind { version, applyInUtility }; /save avisa si la versión no compila @apply en @utility', async () => {
  const dir = makeProject();
  fs.mkdirSync(path.join(dir, 'node_modules', 'tailwindcss'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', 'tailwindcss', 'package.json'), JSON.stringify({ version: '3.4.17' }));
  const { server, base } = await startBridge(dir);

  const c = await fetch(base + '/components');
  const cj = await c.json();
  assert.deepStrictEqual(cj.tailwind, { version: '3.4.17', applyInUtility: false });

  // /save con componente y tailwind v3 → warning en la respuesta
  const r = await post(base, '/save', { filePath: 'layouts/index.html', selector: 'h1', index: 0, newClasses: 'text-3xl tarjeta(px-8 py-6)' });
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.warning && r.body.warning.includes('3.4.17'), 'warning con la versión: ' + r.body.warning);
  // el componente se creó igualmente (en dev con browser build funciona)
  assert.ok(r.body.components.some(c => c.name === 'tarjeta' && c.action === 'created'));
  close(server);

  // con tailwind v4 → sin warning
  fs.writeFileSync(path.join(dir, 'node_modules', 'tailwindcss', 'package.json'), JSON.stringify({ version: '4.3.5' }));
  const { server: s2, base: b2 } = await startBridge(dir);
  const r2 = await post(b2, '/save', { filePath: 'layouts/index.html', selector: 'h1', index: 0, newClasses: 'text-3xl tarjeta(px-8 py-6)' });
  assert.strictEqual(r2.status, 200);
  assert.strictEqual(r2.body.warning, undefined, 'con v4 no hay warning');
  const c2 = await (await fetch(b2 + '/components')).json();
  assert.deepStrictEqual(c2.tailwind, { version: '4.3.5', applyInUtility: true });
  close(s2);
});

test('issue #3: el cliente muestra el warning de /save como toast warn', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  const text = await res.text();
  assert.ok(text.includes('result.warning') && text.includes("'warn', 6000"), 'toast warn con el warning de versión');
  close(server);
});
