const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

/* Rama estructura-color (v0.19.0): resaltado de sintaxis en el editor de Estructura
 * (pre vi-emmet-highlight detrás del textarea transparente, como en Estilo) y cajas de
 * código con fondo sólido (vi-code-wrap ya no es transparente; preview/diff con borde).
 * Como el cliente es un IIFE servido, se comprueba sobre el fuente servido.
 */

const SRC = path.join(__dirname, '..', 'src', 'public', 'visual-inspector.js');

test('cliente servido: editor de Estructura con pre de resaltado y paleta sx-*', () => {
  const js = fs.readFileSync(SRC, 'utf8');
  assert.ok(js.includes('id="vi-emmet-highlight"'), 'existe el pre de highlight');
  assert.ok(js.includes('class="vi-emmet-hl"'), 'clase del pre con métricas propias');
  for (const cls of ['sx-tag', 'sx-attr', 'sx-str', 'sx-tpl', 'sx-block', 'sx-comment']) {
    assert.ok(js.includes(`.${cls}`), 'paleta define .' + cls);
  }
  assert.ok(js.includes('function renderEmmetHighlight'), 'tokenizador presente');
  assert.ok(js.includes('function syncEmmetHighlight'), 'sync de scroll presente');
  assert.ok(js.includes("addEventListener('scroll', syncEmmetHighlight)"), 'el pre sigue al scroll del textarea');
  // bloques de control en violeta, plantillas en ámbar, tags en azul
  assert.ok(/sx-block\s*\{\s*color:\s*#c084fc/.test(js), 'range/end en violeta');
  assert.ok(/sx-tpl\s*\{\s*color:\s*#fbbf24/.test(js), '{{ … }} en ámbar');
  assert.ok(/sx-tag\s*\{\s*color:\s*#60a5fa/.test(js), 'tags HTML en azul');
  // textarea transparente con caret (el texto se ve en el pre)
  assert.ok(/\.vi-textarea-emmet\s*\{[^}]*color:\s*transparent/.test(js), 'textarea transparente');
  assert.ok(/caret-color/.test(js), 'caret visible');
});

test('cliente servido: las cajas de código ya no son transparentes', () => {
  const js = fs.readFileSync(SRC, 'utf8');
  assert.ok(/\.vi-code-wrap\s*\{[^}]*background:\s*#0b1220/.test(js), 'vi-code-wrap con fondo sólido');
  assert.ok(/\.vi-code-wrap\s*\{[^}]*border:\s*1px solid/.test(js), 'vi-code-wrap con borde');
  assert.ok(/\.vi-diff\s*\{[^}]*background:\s*#0b1220/.test(js), 'diff opaco');
  assert.ok(/\.vi-preview\s*\{[^}]*background:\s*#0b1220/.test(js), 'preview opaca');
});

test('tokenizador: en el regex servido los comentarios van antes que las plantillas y los tags', () => {
  const js = fs.readFileSync(SRC, 'utf8');
  const line = js.split('\n').find(l => l.includes('const re = /') && l.includes('\\/\\*'));
  assert.ok(line, 'línea del regex del tokenizador encontrada');
  const iComentario = line.indexOf('\\/\\*');   // {{/* … */}} (en el fuente: \/\*)
  const iPlantilla = line.indexOf('\\{\\{-?', iComentario + 5); // 2ª aparición: {{ … }} genérico
  const iTag = line.indexOf('<\\/');            // tags <…>
  assert.ok(iComentario !== -1 && iPlantilla !== -1 && iTag !== -1, 'las tres alternativas están: ' + line);
  assert.ok(iComentario < iPlantilla && iPlantilla < iTag, 'prioridad: comentario Hugo > {{ … }} > tag');
});
