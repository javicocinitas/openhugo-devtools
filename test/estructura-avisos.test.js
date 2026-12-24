const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { createBridge } = require('../src/bridge.js');

/* Rama estructura-avisos (v0.18.0):
 *  1. El dryRun de /structure-apply avisa YA si el HTML nuevo usa variables locales
 *     $x que no se definen en el archivo destino (Hugo fallaría con "undefined
 *     variable" y el render check lo revertía después, sin decir la causa).
 *  2. hugoRenderCheck ya no usa --quiet: el error devuelto es el real de Hugo
 *     (archivo:línea + "undefined variable $x"), no "hugo terminó con código 1".
 */

const HERO = `{{ $ayuda := .Params.ayuda }}
<section data-dv="10"><p data-dv="12">{{ $ayuda.texto }}</p></section>
{{/* openhugo-devtools:dv-next=21 */}}
`;
const PROBLEMAS = `<section data-dv="30" class="py-14">
  <div data-dv="31">
    <div data-dv="32">
      {{ range .Params.problemas }}
      <article><h3>{{ .titulo }}</h3></article>
      {{ end }}
    </div>
  </div>
</section>
{{/* openhugo-devtools:dv-next=33 */}}
`;

function makeProject({ withHugoCfg = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devtools-avisos-'));
  fs.mkdirSync(path.join(dir, 'layouts', '_default'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'layouts', 'partials'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'content'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'layouts', '_default', 'baseof.html'),
    '<!DOCTYPE html>\n<html>\n<body>\n<main>{{ block "main" . }}{{ end }}</main>\n</body>\n</html>\n');
  fs.writeFileSync(path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n{{ partial "hero.html" . }}\n{{ partial "problemas.html" . }}\n{{ end }}\n');
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'hero.html'), HERO);
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'problemas.html'), PROBLEMAS);
  fs.writeFileSync(path.join(dir, 'content', '_index.md'), '+++\ntitle = \'Home\'\n+++\n');
  if (withHugoCfg) fs.writeFileSync(path.join(dir, 'hugo.toml'), 'baseURL = "http://localhost/"\n');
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
const close = (server) => { server.closeAllConnections && server.closeAllConnections(); server.close(); };

const PEGADO = `<section>
  <div>
    <div>
<p>{{ $ayuda.texto }}</p>
      {{ range .Params.problemas }}
      <article><h3>{{ .titulo }}</h3></article>
      {{ end }}
    </div>
  </div>
</section>
`;

test('dryRun avisa de $ayuda no definida en problemas.html (y dice que está en hero.html); no escribe nada', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const file = path.join(dir, 'layouts', 'partials', 'problemas.html');
  const antes = fs.readFileSync(file, 'utf8');
  const r = await post(base, '/structure-apply', { filePath: 'layouts/index.html', dv: '30', html: PEGADO, dryRun: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const w = (r.body.warnings || []).join('\n');
  assert.ok(w.includes('$ayuda'), 'el warning nombra la variable: ' + w);
  assert.ok(w.includes('hero.html'), 'dice dónde se define: ' + w);
  assert.ok(w.includes('problemas.html'), 'dice el archivo destino: ' + w);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), antes, 'dryRun no escribe');
  close(server);
});

test('variable local definida en el mismo archivo → sin warning', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const html = PROBLEMAS.replace('</section>', '  <p>{{ $cualquiera }}</p>\n</section>')
    .replace('<section data-dv="30"', '{{ $cualquiera := .Params.x }}\n<section data-dv="30"');
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'problemas.html'), html);
  const r = await post(base, '/structure-apply', { filePath: 'layouts/index.html', dv: '30', html: html.replace(/data-dv="\d+"/g, ''), dryRun: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.ok(!(r.body.warnings || []).some(w => w.includes('$cualquiera')), 'no avisa de la definida: ' + JSON.stringify(r.body.warnings));
  close(server);
});

const hasHugo = spawnSync('hugo', ['version'], { encoding: 'utf8' }).status === 0;

test('render check devuelve el error REAL de Hugo (undefined variable $ayuda, archivo:línea) y revierte', { skip: !hasHugo }, async () => {
  const dir = makeProject({ withHugoCfg: true });
  const { server, base } = await startBridge(dir);
  const file = path.join(dir, 'layouts', 'partials', 'problemas.html');
  const antes = fs.readFileSync(file, 'utf8');
  const r = await post(base, '/structure-apply', { filePath: 'layouts/index.html', dv: '30', html: PEGADO });
  assert.strictEqual(r.status, 500, JSON.stringify(r.body));
  assert.ok(/undefined variable|\$ayuda|problemas\.html/i.test(r.body.error), 'el error nombra la causa real: ' + r.body.error);
  assert.notStrictEqual(r.body.error, 'Hugo no compila tras el cambio (revertido automáticamente): hugo terminó con código 1');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), antes, 'revertido: el archivo queda intacto');
  close(server);
});
