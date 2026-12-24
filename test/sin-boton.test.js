const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBridge } = require('../src/bridge.js');

/* Rama sin-boton-flotante (v0.20.0): el botón flotante es opcional vía
 * devtools.config.json {"ui":{"floatButton":false}} — se sirve en GET /ui-config
 * y el cliente no lo crea (el modo inspección queda sólo con ⌥E/Alt+E).
 */

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devtools-sinbtn-'));
  fs.mkdirSync(path.join(dir, 'layouts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'layouts', 'index.html'), '<section><h1>Hola</h1></section>\n');
  return dir;
}

test('GET /ui-config: por defecto floatButton=true; con uiCfg.floatButton=false → false', async () => {
  const dir = makeProject();
  const s1 = await createBridge({ layoutsDir: path.join(dir, 'layouts'), port: 0, host: '127.0.0.1' });
  const b1 = `http://127.0.0.1:${s1.address().port}`;
  const r1 = await (await fetch(b1 + '/ui-config')).json();
  assert.strictEqual(r1.floatButton, true, 'por defecto el botón está activo');
  s1.closeAllConnections && s1.closeAllConnections(); s1.close();

  const s2 = await createBridge({ layoutsDir: path.join(dir, 'layouts'), port: 0, host: '127.0.0.1', uiCfg: { floatButton: false } });
  const b2 = `http://127.0.0.1:${s2.address().port}`;
  const r2 = await (await fetch(b2 + '/ui-config')).json();
  assert.strictEqual(r2.floatButton, false);
  s2.closeAllConnections && s2.closeAllConnections(); s2.close();
});

test('cliente servido: consulta /ui-config y crea el botón sólo si floatButton !== false', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'public', 'visual-inspector.js'), 'utf8');
  assert.ok(js.includes("'/ui-config'"), 'el cliente pide la config de UI');
  assert.ok(js.includes('function createFloatButton'), 'la creación del botón es una función');
  assert.ok(/cfg\.floatButton !== false\) createFloatButton\(\)/.test(js), 'condición de creación');
  assert.ok(/if \(!floatBtn\) return;/.test(js), 'guards en dock/undock cuando no hay botón');
  assert.ok(js.includes("code === 'KeyE'"), 'el atajo ⌥E/Alt+E sigue intacto sin botón');
});
