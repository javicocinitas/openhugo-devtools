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

test('GET /visual-inspector.js v0.13.6: el caret se preserva al escribir dentro de nombre(…)', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  const text = await res.text();

  // helper central: toda asignación programática pasa por setEditorValue, que restaura
  // selectionStart/End (clamp al largo nuevo) — antes el caret saltaba al final
  assert.ok(text.includes('function setEditorValue(v, caretPos)'), 'helper setEditorValue');
  const body = text.slice(text.indexOf('function setEditorValue'));
  assert.ok(body.includes('textarea.selectionStart') && body.includes('setSelectionRange'), 'setEditorValue preserva la selección');
  // única asignación directa de valor: dentro del propio helper
  const writes = text.match(/textarea\.value\s*=(?!=)/g) || [];
  assert.strictEqual(writes.length, 1, 'sólo setEditorValue escribe textarea.value');
  // el handler input re-afirma la selección tras los handlers internos
  assert.ok(/addEventListener\('input'[\s\S]*?setSelectionRange\(Math\.min\(s/.test(text), 'el input restaura el caret tras escribir');
  // despliegue de nombre(…) sólo estrictamente dentro del token y caret dentro del paréntesis
  assert.ok(text.includes('pos > m.index && pos < m.index + m[0].length'), 'clic estrictamente dentro del token');
  assert.ok(text.includes('expanded.length - 1'), 'caret dentro del paréntesis al desplegar');
  // Tab y guardar usan el helper con caret explícito/preservado
  assert.ok(text.includes('setEditorValue(value.slice(0, cur.start) + insert + value.slice(end), caret)'), 'Tab usa setEditorValue con caret tras el espacio');
  // el foco se detecta también dentro del shadow DOM (document.activeElement es el host)
  assert.ok(text.includes('textarea.getRootNode()') && text.includes('root.activeElement === textarea'), 'setEditorValue detecta el foco en el shadow root (v0.13.13)');

  server.closeAllConnections && server.closeAllConnections();
  server.close();
});

test('GET /visual-inspector.js v0.13.10: el 500 de class="{{ … }}" se muestra como aviso ámbar con hint', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  const text = await res.text();
  assert.ok(text.includes('.vi-toast.warn'), 'estilo warn (ámbar) para avisos');
  assert.ok(/showToast\('Error: ' \+ \(result\.error[^)]*\) \+ \(result\.hint \? ' — ' \+ result\.hint : ''\), 'warn', 5000\)/.test(text), 'el error de /save incluye el hint y dura 5s');
  assert.ok(text.includes("j.hint ? ' — ' + j.hint : ''"), 'el error de /structure-apply también incluye hint');
  server.closeAllConnections && server.closeAllConnections();
  server.close();
});
