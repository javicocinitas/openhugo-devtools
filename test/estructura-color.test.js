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
  assert.ok(/sx-tag\s*\{\s*color:\s*#bfdbfe/.test(js), 'v0.19.1: tags HTML en azul claro (más contraste)');
  // textarea transparente con caret (el texto se ve en el pre)
  assert.ok(/\.vi-textarea-emmet\s*\{[^}]*color:\s*transparent/.test(js), 'textarea transparente');
  assert.ok(/caret-color/.test(js), 'caret visible');
});

test('cliente servido: las cajas de código son opacas y SIN borde (v0.19.1)', () => {
  const js = fs.readFileSync(SRC, 'utf8');
  const wrap = js.match(/\.vi-code-wrap\s*\{([^}]*)\}/);
  assert.ok(wrap && /background:\s*#0b1220/.test(wrap[1]), 'vi-code-wrap con fondo sólido');
  assert.ok(wrap && !/border\s*:/.test(wrap[1]), 'v0.19.1: vi-code-wrap sin borde (border-radius no cuenta)');
  // v0.19.2 (ui-caret-fix): el wrap NO lleva padding — va en los hijos, para que el pre
  // (absolute inset:0) y el textarea (flujo) compartan caja y el caret cuadre con el pintado
  assert.ok(wrap && !/padding\s*:/.test(wrap[1]), 'v0.19.2: vi-code-wrap sin padding (evita desfase pre/textarea de 10px)');
  assert.ok(/scrollbar-gutter:\s*stable/.test(js), 'v0.19.2: scrollbar-gutter estable en pre y textarea');
  assert.ok(/padding:\s*8px 10px 6px/.test(js), 'v0.19.2: el padding horizontal vive en los hijos del wrap');
  for (const sel of ['.vi-diff', '.vi-preview']) {
    const m = js.match(new RegExp(sel.replace('.', '\\.') + '\\s*\\{([^}]*)\\}'));
    assert.ok(m && /background:\s*#0b1220/.test(m[1]), sel + ' opaco');
    assert.ok(m && !/border\s*:/.test(m[1]), 'v0.19.1: ' + sel + ' sin borde (border-radius no cuenta)');
  }
});

test('cliente servido: scrollbar minimal en la gama del editor (v0.19.1)', () => {
  const js = fs.readFileSync(SRC, 'utf8');
  assert.ok(js.includes('::-webkit-scrollbar-thumb') && js.includes('#334155'), 'webkit thumb #334155');
  assert.ok(/scrollbar-width:\s*thin/.test(js) && /scrollbar-color:\s*#334155/.test(js), 'Firefox thin #334155');
});

test('cliente servido: la fila de botones del diff es opaca (v0.20.1, rama diff-opaco)', () => {
  const js = fs.readFileSync(SRC, 'utf8');
  const m = js.match(/#vi-diff-actions\s*\{([^}]*)\}/);
  assert.ok(m && /background:\s*#0b1220/.test(m[1]), 'vi-diff-actions con fondo sólido (antes rgba(0,0,0,0))');
  assert.ok(m && /border-top/.test(m[1]), 'separador superior con el diff');
  const d = js.match(/\.vi-diff\s*\{([^}]*)\}/);
  assert.ok(d && /z-index:\s*2/.test(d[1]), 'v0.20.1: el diff va por encima del pre del highlight (z-index), no se mezcla');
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
