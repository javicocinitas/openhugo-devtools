const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  createBridge,
  enclosingRangeExpr,
  partialRangeCallers,
  appendToTemplateClassAttr,
  findLoopTarget,
  locateInHtml
} = require('../src/bridge.js');

/* ---------------- fixtures ---------------- */

const HERO = `{{ $hero := .Params.hero }}
<section data-dv="10" class="overflow-hidden">
  <div data-dv="11" class="caja">
    <div data-dv="16" class="flex gap-3">
      {{ range $hero.botones }}
      {{ partial "boton-cta.html" (dict "boton" .) }}
      {{ end }}
    </div>
  </div>
</section>
{{/* openhugo-devtools:dv-next=21 */}}
`;

// Mismo tag (<article>) dentro y fuera de un bucle: el locate con matchCount>1
// debe elegir SIEMPRE el del {{ range }} (lista.html), nunca el de otros.html.
const OTROS = `<section data-dv="50">
  <div data-dv="52">
    <article class="otro">único</article>
  </div>
</section>
{{/* openhugo-devtools:dv-next=53 */}}
`;

const LISTA = `<section data-dv="30" class="bg-surface">
  <div data-dv="32" class="grid">
    {{ range .Params.items }}
    <article class="item">
      <p>{{ . }}</p>
    </article>
    {{ end }}
  </div>
</section>
{{/* openhugo-devtools:dv-next=33 */}}
`;

const BOTON_CTA = `{{ $b := .boton }}
<a href="{{ $b.url | safeURL }}" class="{{ $b.clase }}">{{ $b.texto }}</a>
`;

// Segundo bucle con el MISMO tag <article>: sin data-dv de ancestro en el selector,
// "div > article" es ambiguo entre lista.html y lista2.html.
const LISTA2 = `<section data-dv="60" class="bg-alt">
  <div data-dv="62" class="grid">
    {{ range .Params.otros }}
    <article class="item2">
      <p>{{ . }}</p>
    </article>
    {{ end }}
  </div>
</section>
{{/* openhugo-devtools:dv-next=63 */}}
`;

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devtools-loop-'));
  fs.mkdirSync(path.join(dir, 'layouts', '_default'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'layouts', 'partials'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'content'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'layouts', '_default', 'baseof.html'),
    '<!DOCTYPE html>\n<html>\n<body>\n<main>{{ block "main" . }}{{ end }}</main>\n</body>\n</html>\n');
  // otros.html ANTES que lista.html a propósito: el orden de partials no debe decidir
  fs.writeFileSync(path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n{{ partial "hero.html" . }}\n{{ partial "otros.html" . }}\n{{ partial "lista.html" . }}\n{{ partial "lista2.html" . }}\n{{ end }}\n');
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'hero.html'), HERO);
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'otros.html'), OTROS);
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'lista.html'), LISTA);
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'lista2.html'), LISTA2);
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'boton-cta.html'), BOTON_CTA);
  fs.writeFileSync(path.join(dir, 'content', '_index.md'), '+++\ntitle = \'Home\'\n+++\n\nHola\n');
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

/* ---------------- enclosingRangeExpr ---------------- */

test('enclosingRangeExpr: expr del range/with más interno abierto en el offset', () => {
  assert.strictEqual(enclosingRangeExpr(LISTA, LISTA.indexOf('<article')), '.Params.items');
  assert.strictEqual(enclosingRangeExpr(LISTA, LISTA.indexOf('<section')), null);
  const nested = '{{ range .a }}\n{{ range .b }}\n<p>x</p>\n{{ end }}\n{{ end }}';
  assert.strictEqual(enclosingRangeExpr(nested, nested.indexOf('<p>')), '.b');
  assert.strictEqual(enclosingRangeExpr(HERO, HERO.indexOf('{{ partial "boton-cta.html"')), '$hero.botones');
});

/* ---------------- partialRangeCallers ---------------- */

test('partialRangeCallers: un partial llamado dentro de {{ range }} hereda el expr del bucle', () => {
  const dir = makeProject();
  const layouts = path.join(dir, 'layouts');
  const { pageLayoutCandidates } = require('../src/bridge.js');
  const candidates = pageLayoutCandidates(layouts, path.join(layouts, 'index.html'));
  const map = partialRangeCallers(layouts, candidates);
  const cta = path.join(layouts, 'partials', 'boton-cta.html');
  assert.strictEqual(map.get(cta), '$hero.botones');
  assert.strictEqual(map.get(path.join(layouts, 'partials', 'hero.html')), undefined, 'hero no es llamado dentro de un range');
});

/* ---------------- appendToTemplateClassAttr ---------------- */

test('appendToTemplateClassAttr: añade clases fijas tras class="{{ … }}" sin tocar las llaves', () => {
  assert.strictEqual(appendToTemplateClassAttr('class="{{ $b.clase }}"', 'px-4 py-2'), 'class="{{ $b.clase }} px-4 py-2"');
  assert.strictEqual(appendToTemplateClassAttr("class='{{ .x }}'", 'mt-2'), "class='{{ .x }} mt-2'");
  assert.strictEqual(appendToTemplateClassAttr('class="{{ $b.clase }}"', ''), null);
  assert.strictEqual(appendToTemplateClassAttr('class="fija"', 'px-4'), null, 'class sin plantilla no se toca aquí');
});

/* ---------------- findLoopTarget / locateInHtml onlyInRange ---------------- */

test('findLoopTarget: sin data-dv de ancestro y dos bucles con el mismo tag → loopAmbiguous (nunca "el primero")', () => {
  const dir = makeProject();
  const layouts = path.join(dir, 'layouts');
  const t = findLoopTarget(layouts, path.join(layouts, 'index.html'), 'div > article:nth-child(2)', 0, 3, 1);
  assert.ok(t && t.loopAmbiguous, 'detecta la ambigüedad en vez de elegir uno');
  assert.deepStrictEqual(t.loopAmbiguous.map(f => path.basename(f)).sort(), ['lista.html', 'lista2.html']);
});

test('findLoopTarget: partial dentro de {{ range }} (botones del hero) resuelve al partial con el expr del llamador', () => {
  const dir = makeProject();
  const layouts = path.join(dir, 'layouts');
  const t = findLoopTarget(layouts, path.join(layouts, 'index.html'), 'div[data-dv="16"] > a:nth-child(2)', 0, 2, 1);
  assert.ok(t, 'encuentra el <a> del partial llamado en el range');
  assert.strictEqual(path.basename(t.file), 'boton-cta.html');
  assert.strictEqual(t.loop.expr, '$hero.botones');
  assert.strictEqual(t.loop.count, 2);
});

test('findLoopTarget: selector con data-dv de ancestros ancla al partial correcto aunque otro tenga el mismo tag en su propio range', () => {
  const dir = makeProject();
  const layouts = path.join(dir, 'layouts');
  const idx = path.join(layouts, 'index.html');
  // dv de LISTA: gana lista.html aunque OTROS vaya antes en el índice y tenga <article>
  const t = findLoopTarget(layouts, idx, 'section[data-dv="30"] > div[data-dv="32"] > article:nth-child(2)', 0, 3, 1);
  assert.ok(t && path.basename(t.file) === 'lista.html');
  assert.strictEqual(t.loop.expr, '.Params.items');
  // dv de OTROS (fuera de range) con matchCount>1: los recortes que tiran el dv no valen → null
  assert.strictEqual(findLoopTarget(layouts, idx, 'section[data-dv="50"] > div[data-dv="52"] > article:nth-child(2)', 0, 3, 1), null);
});

test('findLoopTarget: dv con :nth-child en el mismo segmento (nth posicional del DOM) sigue anclando por dv', () => {
  const dir = makeProject();
  const layouts = path.join(dir, 'layouts');
  // en el DOM section[data-dv=30] puede ser :nth-child(5) bajo main; en el código es único
  const t = findLoopTarget(layouts, path.join(layouts, 'index.html'),
    'section[data-dv="30"]:nth-child(5) > div[data-dv="32"] > article:nth-child(2)', 0, 3, 1);
  assert.ok(t && t.file && path.basename(t.file) === 'lista.html', 'ancla por el atributo dv, no por el nth');
  assert.strictEqual(t.loop.expr, '.Params.items');
});

test('findLoopTarget: sin plantilla de bucle devuelve null (el llamador decide el 409)', () => {
  const dir = makeProject();
  const layouts = path.join(dir, 'layouts');
  // no hay ningún <h1> dentro de un {{ range }} en el proyecto fixture
  assert.strictEqual(findLoopTarget(layouts, path.join(layouts, 'index.html'), 'h1:nth-child(2)', 0, 4, 1), null);
});

test('locateInHtml onlyInRange: descarta matches fuera de {{ range }} aunque existan', () => {
  const found = locateInHtml(OTROS, 'div > article', 0, { onlyInRange: true });
  assert.strictEqual(found, null, 'article fuera de range no vale con onlyInRange');
  const ok = locateInHtml(LISTA, 'div > article:nth-child(2)', 0, { onlyInRange: true });
  assert.ok(ok && ok.node, 'el del range sí vale');
  assert.strictEqual(ok.inRange, true);
  assert.strictEqual(ok.loopExpr, '.Params.items');
});

/* ---------------- E2E sobre el puente ---------------- */

test('E2E /locate: item de bucle → plantilla del bucle con loop{expr,index,count}', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  try {
    const r = await post(base, '/locate', {
      filePath: 'layouts/index.html',
      selector: 'section[data-dv="30"] > div[data-dv="32"] > article:nth-child(2)',
      index: 0,
      matchCount: 3,
      loopIndex: 1
    });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.ok, true);
    assert.strictEqual(r.body.file, 'partials/lista.html');
    assert.strictEqual(r.body.inRange, true);
    assert.deepStrictEqual(r.body.loop, { expr: '.Params.items', index: 1, count: 3 });

    // sin data-dv de ancestro y dos bucles con <article> → aviso de ambigüedad (lectura)
    const rAmb = await post(base, '/locate', {
      filePath: 'layouts/index.html',
      selector: 'div > article:nth-child(2)',
      index: 0,
      matchCount: 3,
      loopIndex: 1
    });
    assert.strictEqual(rAmb.status, 200);
    assert.ok(Array.isArray(rAmb.body.loopAmbiguous) && rAmb.body.loopAmbiguous.length === 2, 'loopAmbiguous con los dos partials');

    // hero: partial dentro del range
    const r2 = await post(base, '/locate', {
      filePath: 'layouts/index.html',
      selector: 'div[data-dv="16"] > a:nth-child(2)',
      index: 0,
      matchCount: 2,
      loopIndex: 1
    });
    assert.strictEqual(r2.body.file, 'partials/boton-cta.html');
    assert.strictEqual(r2.body.loop.expr, '$hero.botones');
  } finally { server.close(); }
});

test('E2E /save en bucle: escribe la clase en la plantilla (sin data-dv) y afecta a todos; otro partial intacto', async () => {
  const dir = makeProject();
  const listaPath = path.join(dir, 'layouts', 'partials', 'lista.html');
  const otrosPath = path.join(dir, 'layouts', 'partials', 'otros.html');
  const antesOtros = fs.readFileSync(otrosPath, 'utf8');
  const { server, base } = await startBridge(dir);
  try {
    const r = await post(base, '/save', {
      filePath: 'layouts/index.html',
      selector: 'section[data-dv="30"] > div[data-dv="32"] > article:nth-child(2)',
      index: 0,
      matchCount: 3,
      loopIndex: 1,
      newClasses: 'item bg-red-100'
    });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.file, 'partials/lista.html');
    assert.strictEqual(r.body.inRange, true);
    assert.strictEqual(r.body.assignedDv, null, 'dentro del bucle nunca se asigna data-dv');
    assert.deepStrictEqual(r.body.loop, { expr: '.Params.items', index: 1, count: 3 });
    const despues = fs.readFileSync(listaPath, 'utf8');
    assert.ok(despues.includes('<article class="item bg-red-100">'), 'la clase quedó en la plantilla del range');
    assert.ok(!despues.includes('<article data-dv'), 'el article del range no recibe data-dv');
    assert.strictEqual(fs.readFileSync(otrosPath, 'utf8'), antesOtros, 'otros.html intacto');
  } finally { server.close(); }
});

test('E2E /save con matchCount>1 pero sin plantilla de bucle → flujo normal (404 si no existe), nada escrito', async () => {
  const dir = makeProject();
  const otrosPath = path.join(dir, 'layouts', 'partials', 'otros.html');
  const listaPath = path.join(dir, 'layouts', 'partials', 'lista.html');
  const antesOtros = fs.readFileSync(otrosPath, 'utf8');
  const antesLista = fs.readFileSync(listaPath, 'utf8');
  const { server, base } = await startBridge(dir);
  try {
    // v0.14.3: sin bucle no hay 409 loopTemplateNotFound; el selector con nth real resuelve
    // por posición dentro de la página (aquí no existe ningún h1 → 404, nada tocado)
    const r = await post(base, '/save', {
      filePath: 'layouts/index.html',
      selector: 'h1:nth-child(2)',
      index: 0,
      matchCount: 3,
      newClasses: 'bg-red-100'
    });
    assert.strictEqual(r.status, 404);
    assert.strictEqual(fs.readFileSync(otrosPath, 'utf8'), antesOtros, 'otros.html intacto');
    assert.strictEqual(fs.readFileSync(listaPath, 'utf8'), antesLista, 'lista.html intacto');

    // y con un elemento literal fuera de bucle (con dv de ancestro) matchCount>1 no rompe:
    // resuelve al article único de otros.html por posición
    const r2 = await post(base, '/save', {
      filePath: 'layouts/index.html',
      selector: 'section[data-dv="50"] > div[data-dv="52"] > article:nth-child(1)',
      index: 0,
      matchCount: 2,
      newClasses: 'otro bg-blue-100'
    });
    assert.strictEqual(r2.status, 200, JSON.stringify(r2.body));
    assert.strictEqual(r2.body.file, 'partials/otros.html');
    assert.strictEqual(r2.body.inRange, false);
    assert.ok(fs.readFileSync(otrosPath, 'utf8').includes('class="otro bg-blue-100"'));
  } finally { server.close(); }
});

test('E2E /save sobre class="{{ … }}" en bucle: 500 con hint; con appendToTemplateClass añade clases fijas a la plantilla', async () => {
  const dir = makeProject();
  const ctaPath = path.join(dir, 'layouts', 'partials', 'boton-cta.html');
  const { server, base } = await startBridge(dir);
  try {
    const sel = { filePath: 'layouts/index.html', selector: 'div[data-dv="16"] > a:nth-child(2)', index: 0, matchCount: 2, loopIndex: 1 };
    const r1 = await post(base, '/save', { ...sel, newClasses: 'w-full' });
    assert.strictEqual(r1.status, 500, 'sin appendToTemplateClass sigue el 500 con hint');
    assert.ok(r1.body.hint);

    const r2 = await post(base, '/save', { ...sel, newClasses: 'w-full', appendToTemplateClass: true });
    assert.strictEqual(r2.status, 200, JSON.stringify(r2.body));
    assert.strictEqual(r2.body.appendedToTemplateClass, true);
    assert.strictEqual(r2.body.file, 'partials/boton-cta.html');
    assert.deepStrictEqual(r2.body.loop, { expr: '$hero.botones', index: 1, count: 2 });
    const despues = fs.readFileSync(ctaPath, 'utf8');
    assert.ok(despues.includes('class="{{ $b.clase }} w-full"'), 'clases fijas tras la plantilla, llaves intactas');
  } finally { server.close(); }
});

test('E2E /save sin data-dv de ancestro con dos bucles iguales → 409 loopAmbiguous, nada escrito', async () => {
  const dir = makeProject();
  const listaPath = path.join(dir, 'layouts', 'partials', 'lista.html');
  const lista2Path = path.join(dir, 'layouts', 'partials', 'lista2.html');
  const antes1 = fs.readFileSync(listaPath, 'utf8');
  const antes2 = fs.readFileSync(lista2Path, 'utf8');
  const { server, base } = await startBridge(dir);
  try {
    const r = await post(base, '/save', {
      filePath: 'layouts/index.html',
      selector: 'div > article:nth-child(2)',
      index: 0,
      matchCount: 3,
      newClasses: 'bg-red-100'
    });
    assert.strictEqual(r.status, 409);
    assert.strictEqual(r.body.loopAmbiguous, true);
    assert.strictEqual(r.body.files.length, 2);
    assert.strictEqual(fs.readFileSync(listaPath, 'utf8'), antes1);
    assert.strictEqual(fs.readFileSync(lista2Path, 'utf8'), antes2);
  } finally { server.close(); }
});

test('E2E /structure con matchCount>1 sirve la sección del bucle con loop en la respuesta', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  try {
    const r = await post(base, '/structure', {
      filePath: 'layouts/index.html',
      selector: 'section[data-dv="30"] > div[data-dv="32"] > article:nth-child(3)',
      index: 0,
      matchCount: 3,
      loopIndex: 2,
      format: 'html',
      classes: false
    });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.file, 'partials/lista.html');
    assert.strictEqual(r.body.inRange, true);
    assert.deepStrictEqual(r.body.loop, { expr: '.Params.items', index: 2, count: 3 });
    // la sección raíz es el propio <article> dentro del bucle (findSectionRoot no cruza
    // bloques {{ }}): la vista HTML plano muestra el article editable con su {{ . }}
    assert.ok(r.body.htmlView.includes('<article'), 'la vista muestra el article del bucle');
    assert.ok(r.body.htmlView.includes('{{ . }}'), 'el {{ . }} del item se conserva como texto plano');
  } finally { server.close(); }
});

/* ---------------- v0.14.6: índice global del DOM → (item, posición dentro de la plantilla) ---------------- */

const FISIOS = `<section data-dv="120" class="">
  <div data-dv="121" class="caja">
    <div data-dv="125" class="grid">
      {{ range $f.miembros }}
      <article>
  <div class="p-6">
    <img src="{{ .imagen }}" class="h-70">
  </div>
<div>
  <h3>{{ .nombre }}</h3>
  <p>{{ .bio }}</p>
</div>
</article>
      {{ end }}
    </div>
  </div>
</section>
{{/* openhugo-devtools:dv-next=126 */}}
`;

function makeFisiosProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devtools-fisios-'));
  fs.mkdirSync(path.join(dir, 'layouts', '_default'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'layouts', 'partials'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'content'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'layouts', '_default', 'baseof.html'),
    '<!DOCTYPE html>\n<html>\n<body>\n<main>{{ block "main" . }}{{ end }}</main>\n</body>\n</html>\n');
  fs.writeFileSync(path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n{{ partial "fisios.html" . }}\n{{ end }}\n');
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'fisios.html'), FISIOS);
  fs.writeFileSync(path.join(dir, 'content', '_index.md'), '+++\ntitle = \'Home\'\n+++\n');
  return dir;
}

// Selector base (sin nth) del div dentro del article del range: en el DOM hay
// 3 articles × 2 divs = 6 matches; loopIndex = índice GLOBAL g.
const FIS_SEL = 'section[data-dv="120"] > div[data-dv="121"] > div[data-dv="125"] > article > div';

test('v0.14.6 findLoopTarget: dos <div> hermanos en la plantilla — g%k elige el hermano correcto y loop da item/count reales', () => {
  const dir = makeFisiosProject();
  const layouts = path.join(dir, 'layouts');
  const idx = path.join(layouts, 'index.html');
  // g=3 → item 1, intra 1 → segundo <div> (sin class; el primero tiene p-6)
  const t1 = findLoopTarget(layouts, idx, FIS_SEL, 0, 6, 3);
  assert.ok(t1 && t1.node);
  assert.strictEqual(t1.node.attribs.class, undefined, 'segundo div: sin class');
  assert.strictEqual(t1.loop.expr, '$f.miembros');
  assert.strictEqual(t1.loop.index, 1);
  assert.strictEqual(t1.loop.count, 3);
  assert.strictEqual(t1.loop.intra, 1, 'v0.15.0: intra dentro de la plantilla');
  // v0.15.0: anchors semánticos del item (las {{ … }} de cada hermano)
  assert.strictEqual(t1.loop.anchors.length, 2);
  assert.ok(t1.loop.anchors[0].tpls.some(t => t.includes('.imagen')), 'anchor 0 = div de la imagen ({{ .imagen }})');
  assert.ok(t1.loop.anchors[1].tpls.some(t => t.includes('.bio')), 'anchor 1 = div nuevo ({{ .nombre }}…{{ .bio }})');
  // g=2 → item 1, intra 0 → primer <div class="p-6">
  const t0 = findLoopTarget(layouts, idx, FIS_SEL, 0, 6, 2);
  assert.strictEqual(t0.node.attribs.class, 'p-6');
  assert.strictEqual(t0.loop.intra, 0);
  // g=0 → item 0, intra 0
  const t00 = findLoopTarget(layouts, idx, FIS_SEL, 0, 6, 0);
  assert.strictEqual(t00.node.attribs.class, 'p-6');
  assert.strictEqual(t00.loop.index, 0);
  assert.strictEqual(t00.loop.count, 3);
  // selector estricto con :nth-child(1) en el último segmento (div de la imagen):
  // k se cuenta sin nth (2 por item) → loop coherente aunque la variante ganadora tenga nth
  const tNth1 = findLoopTarget(layouts, idx, FIS_SEL.replace('article > div', 'article:nth-child(2) > div:nth-child(1)'), 0, 6, 2);
  assert.strictEqual(tNth1.node.attribs.class, 'p-6', 'primer div del item 1');
  assert.strictEqual(tNth1.loop.index, 1);
  // v0.15.0: intraOverride (elegido a mano en el panel) prima sobre g%k — g=0 pero intra=1 → segundo div
  const tOv = findLoopTarget(layouts, idx, FIS_SEL, 0, 6, 0, 1);
  assert.strictEqual(tOv.node.attribs.class, undefined, 'con intraOverride=1 y g=0 igualmente pilla el segundo div');
  assert.strictEqual(tOv.loop.intra, 1);
});

test('v0.14.6 E2E /save: las clases del segundo <div> del item van al segundo <div> de la plantilla, no al de la imagen', async () => {
  const dir = makeFisiosProject();
  const fisiosPath = path.join(dir, 'layouts', 'partials', 'fisios.html');
  const { server, base } = await startBridge(dir);
  try {
    const r = await post(base, '/save', {
      filePath: 'layouts/index.html',
      selector: FIS_SEL.replace('article > div', 'article:nth-child(2) > div:nth-child(2)'),
      index: 0,
      matchCount: 6,
      loopIndex: 3,
      newClasses: 'bg-red-100'
    });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.file, 'partials/fisios.html');
    assert.deepStrictEqual(r.body.loop, { expr: '$f.miembros', index: 1, count: 3 }, 'loop informa item 1 de 3 (no índice global 3 de 6)');
    const despues = fs.readFileSync(fisiosPath, 'utf8');
    assert.ok(despues.includes('<div class="p-6">'), 'el div de la imagen queda intacto');
    assert.ok(despues.includes('<div class="bg-red-100">'), 'el segundo div de la plantilla recibe las clases');
  } finally { server.close(); }
});
