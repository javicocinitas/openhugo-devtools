const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBridge } = require('../src/bridge.js');

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devtools-cls-'));
  fs.mkdirSync(path.join(dir, 'layouts', '_default'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'layouts', '_default', 'baseof.html'),
    '<!DOCTYPE html>\n<html>\n<body class="bg-white">\n<main class="container-max">hola</main>\n</body>\n</html>\n'
  );
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<section class="py-16"><h1 class="text-3xl font-bold">Hola</h1></section>\n'
  );
  return dir;
}

async function startBridge(dir) {
  const server = await createBridge({ layoutsDir: path.join(dir, 'layouts'), port: 0, host: '127.0.0.1' });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test('GET /visual-inspector.js v0.13: autocompletado con Tab y aviso de typos (sin dropdowns)', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  assert.strictEqual(res.status, 200);
  const text = await res.text();

  // Tab completa el token del caret y cicla
  assert.ok(text.includes('completeWithTab'), 'handler de Tab para autocompletar');
  assert.ok(text.includes("e.key !== 'Tab'"), 'Tab secuestrado en el editor de clases');
  assert.ok(text.includes('candidatesFor'), 'candidatos desde clases conocidas');
  // set de clases reales leído del CSS de la página (link compilado + tailwind-browser vivo)
  assert.ok(text.includes('classesFromCssRules'), 'escaneo de reglas CSS para validar');
  assert.ok(text.includes('document.adoptedStyleSheets'), 'también adoptedStyleSheets');
  assert.ok(text.includes('VARIANTS'), 'lista fija de variantes (van antes)');
  // typos: subrayado + pista "¿quizás …?"
  assert.ok(text.includes('cls-invalid'), 'clase CSS de subrayado ondulado para inválidas');
  assert.ok(text.includes('vi-typo-hint'), 'línea de pista de typos');
  assert.ok(text.includes('no existe — ¿quizás'), 'mensaje de sugerencia de corrección');
  assert.ok(text.includes('levenshtein'), 'distancia de edición para la sugerencia');
  assert.ok(text.includes('isTokenValid'), 'validación de token (componente/valor arbitrario/variantes)');
  assert.ok(text.includes('tokenComplete'), 'un token sólo se marca como inválido cuando está terminado (espacio antes y después, o caret fuera)');
  // sin overlays nuevos: no hay dropdown de autocompletado
  assert.ok(!text.includes('vi-autocomplete'), 'sin dropdown de autocompletado');
  assert.ok(!text.includes('vi-suggest'), 'sin lista flotante de sugerencias');

  server.closeAllConnections && server.closeAllConnections();
  server.close();
});
