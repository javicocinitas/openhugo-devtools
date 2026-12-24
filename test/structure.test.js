const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBridge } = require('../src/bridge.js');
const {
  preprocessAbbreviation,
  postprocessHtml,
  stripLocalDollar,
  restoreLocalDollar,
  splitSections,
  serializeRoot,
  findSectionRoot,
  matchDvIntoFragment,
  templatesBalanced,
  dotExprInsideBlock,
  insertVarsIntoMarkdown,
  DEFAULT_VAR_ALIASES
} = require('../src/structure.js');
const cheerio = require('cheerio');

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devtools-struct-'));
  fs.mkdirSync(path.join(dir, 'layouts', '_default'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'content'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n' +
    '{{/* openhugo-devtools:dv-next=4 */}}\n' +
    '{{ $hero := .Params.hero }}\n' +
    '<section class="container-max section-py" data-dv="3">\n' +
    '  <h1 id="hero" data-dv="1" class="text-3xl md:text-6xl">{{ .Params.titulo }}</h1>\n' +
    '  <p data-dv="2">{{ $hero.subtitulo }}</p>\n' +
    '</section>\n' +
    '{{ end }}\n'
  );
  fs.writeFileSync(
    path.join(dir, 'content', '_index.md'),
    '+++\ntitle = \'Inicio\'\ndraft = false\n\n[params.hero]\ntitulo = \'x\'\n+++\n\n# Hola\n'
  );
  return dir;
}

async function startBridge(dir, extra) {
  const server = await createBridge({
    layoutsDir: path.join(dir, 'layouts'),
    contentDir: path.join(dir, 'content'),
    port: 0,
    host: '127.0.0.1',
    ...(extra || {})
  });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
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

function load(html) {
  return cheerio.load(html, { xmlMode: false, decodeEntities: false, sourceCodeLocationInfo: true }, false);
}

/* ------------------------------------------------------------------ */
/* preprocess / postprocess (sin llaves; =var → .md, =expr → plantilla) */
/* ------------------------------------------------------------------ */

test('preprocess: =var en contenido y atributo (==), =expr plantilla, literales aparte', () => {
  const r1 = preprocessAbbreviation('h1#hero=titulo');
  assert.ok(r1.abbr.includes('h1#hero{__DV_VAR_titulo__}'), 'fuera de atributos el placeholder va como texto interno');
  assert.deepStrictEqual(r1.vars, ['titulo']);

  const r2 = preprocessAbbreviation('a[href==url]');
  assert.ok(r2.abbr.includes('href=__DV_VAR_url__'), 'placeholder con = simple (emmet rechaza ==)');
  assert.deepStrictEqual(r2.vars, ['url']);

  const r3 = preprocessAbbreviation('a[href=.url]');
  assert.ok(r3.abbr.includes('href=__DV_TPL_0__'));
  assert.deepStrictEqual(r3.tpls, ['.url']);

  // valor literal de atributo NO se toca
  const r4 = preprocessAbbreviation('input[type=checkbox]');
  assert.ok(r4.abbr.includes('type=checkbox'));
  assert.deepStrictEqual(r4.vars, []);
  assert.deepStrictEqual(r4.tpls, []);

  // expr con espacios (range) en contenido
  const r5 = preprocessAbbreviation('div=range hero.botones>');
  assert.deepStrictEqual(r5.tpls, ['range hero.botones']);
  assert.ok(r5.abbr.includes('div{__DV_TPL_0__}>'), 'el placeholder va como texto interno (emmet)');

  // =end NO es variable del .md (es keyword de Hugo) → plantilla
  const r6 = preprocessAbbreviation('div>a\n=end');
  assert.deepStrictEqual(r6.vars, []);
  assert.deepStrictEqual(r6.tpls, ['end']);
});

test('preprocess: CERO llaves — cualquier { o } lanza error', () => {
  assert.throws(() => preprocessAbbreviation('p{Hola}'), /llaves/);
  assert.throws(() => preprocessAbbreviation('a{ {{ .Title }} }'), /llaves/);
  assert.throws(() => preprocessAbbreviation('div{a}=x'), /llaves/);
});

test('preprocess: los saltos de línea de la vista se aplastan', () => {
  const r = preprocessAbbreviation('section>\n  (div=a)\n  +(p=b)');
  assert.ok(!r.abbr.includes('\n'));
  assert.ok(r.abbr.includes('section>(div{__DV_VAR_a__})+(p{__DV_VAR_b__})'));
});

test('postprocess: =var → .Params/alias; =expr → plantilla restaurando $ de vars locales', () => {
  assert.strictEqual(postprocessHtml('<h1>__DV_VAR_titulo__</h1>', DEFAULT_VAR_ALIASES), '<h1>{{ .Params.titulo }}</h1>');
  assert.strictEqual(postprocessHtml('<h1>__DV_VAR_title__</h1>', DEFAULT_VAR_ALIASES), '<h1>{{ .Title }}</h1>');
  assert.strictEqual(
    postprocessHtml('<div>__DV_TPL_0__</div>', DEFAULT_VAR_ALIASES, ['hero.titulo'], ['hero']),
    '<div>{{ $hero.titulo }}</div>'
  );
  assert.strictEqual(
    postprocessHtml('<div>__DV_TPL_0__</div>', DEFAULT_VAR_ALIASES, ['range hero.botones'], ['hero']),
    '<div>{{ range $hero.botones }}</div>'
  );
  // sin localVars declaradas, el $ se conserva tal cual
  assert.strictEqual(
    postprocessHtml('<div>__DV_TPL_0__</div>', DEFAULT_VAR_ALIASES, ['$x'], []),
    '<div>{{ $x }}</div>'
  );
});

test('stripLocalDollar / restoreLocalDollar son inversas para vars locales', () => {
  assert.strictEqual(stripLocalDollar('$hero.titulo', ['hero']), 'hero.titulo');
  assert.strictEqual(stripLocalDollar('.Params.x | safeHTML', ['hero']), '.Params.x | safeHTML');
  assert.strictEqual(restoreLocalDollar('hero.titulo', ['hero']), '$hero.titulo');
  assert.strictEqual(restoreLocalDollar('range hero.botones', ['hero']), 'range $hero.botones');
  assert.strictEqual(restoreLocalDollar('.Params.sub | safeHTML', ['hero']), '.Params.sub | safeHTML');
  assert.strictEqual(restoreLocalDollar('end', ['hero']), 'end');
});

test('splitSections: --- en línea aparte separa segmentos', () => {
  assert.deepStrictEqual(splitSections('a>b\n---\nc>d\n---\n\n e>f '), ['a>b', 'c>d', 'e>f']);
  assert.deepStrictEqual(splitSections('a>b'), ['a>b']);
  assert.deepStrictEqual(splitSections(''), []);
});

/* ------------------------------------------------------------------ */
/* serialización HTML → emmet limpio (sin llaves, sin $, sin clases)    */
/* ------------------------------------------------------------------ */

test('serializeRoot: vista limpia sin llaves ni $, con =var y =expr', () => {
  const html = '<section class="container-max md:py-28" data-dv="3"><h1 id="hero" data-dv="1">{{ .Params.titulo }}</h1><p data-dv="2">{{ $hero.subtitulo | safeHTML }}</p><ul><li></li><li></li><li></li></ul></section>';
  const $ = load(html);
  const ser = serializeRoot($('section').get(0), DEFAULT_VAR_ALIASES, { localVars: ['hero'] });
  assert.ok(!ser.abbreviation.includes('data-dv'), 'sin data-dv en el visible');
  assert.ok(!ser.abbreviation.includes('{') && !ser.abbreviation.includes('}'), 'CERO llaves en la vista');
  assert.ok(!ser.abbreviation.includes('$'), 'sin $ en la vista');
  assert.ok(!ser.abbreviation.includes('.container-max'), 'sin clases por defecto');
  assert.ok(ser.abbreviation.includes('h1#hero=titulo'), 'variable del .md como =titulo');
  assert.ok(ser.abbreviation.includes('p=hero.subtitulo | safeHTML'), 'plantilla local como =expr sin $');
  assert.ok(ser.abbreviation.includes('li*3'), 'hermanos idénticos colapsados sin paréntesis (li no tiene hijos)');
  assert.ok(ser.internalAbbreviation.includes('data-dv=3'));
  // con clases
  const ser2 = serializeRoot($('section').get(0), DEFAULT_VAR_ALIASES, { showClasses: true, localVars: ['hero'] });
  assert.ok(ser2.abbreviation.includes('md\\:py-28'), 'clases con : escapadas cuando classes:true');
});

test('serializeRoot: texto hardcodeado → variable del .md con el texto como valor (literalVars)', () => {
  const html = '<section data-dv="1"><h2>Título de la sección</h2></section>';
  const $ = load(html);
  const ser = serializeRoot($('section').get(0), DEFAULT_VAR_ALIASES);
  assert.ok(ser.abbreviation.includes('h2=titulo_de_la_seccion'), 'el texto literal se convierte en =slug');
  assert.ok(!ser.abbreviation.includes('Título'), 'el texto no aparece en la vista');
  assert.deepStrictEqual(ser.literalVars, { titulo_de_la_seccion: 'Título de la sección' });
});

test('serializeRoot: alias inversos (.Title → =title) y rangeCheck (dentro de range no hay =var del md)', () => {
  const html = '<section><h1>{{ .Title }}</h1><div>{{ range .Items }}<a href="{{ .Params.url }}">{{ .Params.texto }}</a>{{ end }}</div></section>';
  const $ = load(html);
  const rangeCheck = (el) => el.tagName === 'a';
  const ser = serializeRoot($('section').get(0), DEFAULT_VAR_ALIASES, { rangeCheck });
  assert.ok(ser.abbreviation.includes('h1=title'), '.Title → =title fuera de range');
  assert.ok(ser.abbreviation.includes('href=.Params.url'), 'dentro de range: atributo literal como =.Params.url');
  assert.ok(ser.abbreviation.includes('=.Params.texto') || ser.abbreviation.includes('=.Params.texto'), 'dentro de range: texto como =.Params.texto');
});

test('serializeRoot: paréntesis sólo donde Emmet los exige (hermano con hijos y no último)', () => {
  const { expandEmmet } = require('../src/emmet.js');
  const expandeIgual = (a, b) => {
    const pa = preprocessAbbreviation(a, []);
    const pb = preprocessAbbreviation(b, []);
    const ha = postprocessHtml(expandEmmet(pa.abbr), DEFAULT_VAR_ALIASES, pa.tpls, []);
    const hb = postprocessHtml(expandEmmet(pb.abbr), DEFAULT_VAR_ALIASES, pb.tpls, []);
    assert.strictEqual(ha, hb, `mismo HTML: ${a} ≡ ${b}`);
    return ha;
  };
  // p dentro del div (hermano de h2): ningún hermano intermedio tiene hijos → cero paréntesis,
  // round-trip perfecto: lo que se escribe es lo que se vuelve a leer
  const $1 = load('<section data-dv="1"><div data-dv="2"><h2 data-dv="3">{{ .Params.tit_porque }}</h2><p data-dv="4">{{ .Params.eligelo }}</p></div></section>');
  const s1 = serializeRoot($1('section').get(0), DEFAULT_VAR_ALIASES);
  assert.strictEqual(s1.abbreviation, 'section>\n  div>\n    h2=tit_porque\n    +p=eligelo');
  expandeIgual(s1.abbreviation, 'section>(div>(h2=tit_porque)+(p=eligelo))');
  // p hermano del div (hijo de section): el div tiene hijos y no es último → paréntesis sólo ahí
  const $2 = load('<section data-dv="1"><div data-dv="2"><h2 data-dv="3">{{ .Params.tit_porque }}</h2></div><p data-dv="4">{{ .Params.eligelo }}</p></section>');
  const s2 = serializeRoot($2('section').get(0), DEFAULT_VAR_ALIASES);
  assert.strictEqual(s2.abbreviation, 'section>\n  (div>\n    h2=tit_porque)\n  +p=eligelo');
  const h = expandeIgual(s2.abbreviation, 'section>(div>(h2=tit_porque))+(p=eligelo)');
  assert.ok(h.includes('{{ .Params.tit_porque }}') && h.includes('{{ .Params.eligelo }}'));
});

test('findSectionRoot: sube a <section> aunque el elemento tenga data-dv; fallback al ancestro con dv', () => {
  const $ = load('<section data-dv="3"><div data-dv="9"><h1 data-dv="1">x</h1></div></section>');
  assert.strictEqual(findSectionRoot($('h1').get(0)).tagName, 'section');
  const $2 = load('<div data-dv="5"><p>x</p></div>');
  assert.strictEqual(findSectionRoot($2('p').get(0)).attribs['data-dv'], '5');
  const $3 = load('<main><span>x</span></main>');
  assert.strictEqual(findSectionRoot($3('span').get(0)).tagName, 'span');
});

test('vista indentada por nivel (2 espacios): todos los hijos en línea nueva, mismo nivel = misma columna', () => {
  const html = '<section data-dv="1"><img src="/x.webp" alt=""><div data-dv="2"><p data-dv="3">{{ .Params.herramientas }}</p><h1 data-dv="4">{{ .Params.construimos }}</h1><p data-dv="5">{{ .Params.descripcion }}</p></div></section>';
  const $ = load(html);
  const ser = serializeRoot($('section').get(0), DEFAULT_VAR_ALIASES);
  assert.strictEqual(ser.abbreviation,
    'section>\n' +
    '  img[src="/x.webp" alt=""]\n' +
    '  +div>\n' +
    '    p=herramientas\n' +
    '    +h1=construimos\n' +
    '    +p=descripcion');
});

test('los saltos de la vista indentada (o los que pegue el usuario) se aplastan al aplicar; round-trip', () => {
  const { expandEmmet } = require('../src/bridge.js');
  const plano = 'section>(div=hero.e)+(h1=titulo>(br)+(span=hero.d))+(p=sub)';
  const conSaltos = 'section>\n  (div=hero.e)\n  +(h1=titulo>(br)+(span=hero.d))\n  +(p=sub)';
  const pl = preprocessAbbreviation(plano, ['hero']);
  const ps = preprocessAbbreviation(conSaltos, ['hero']);
  assert.ok(!ps.abbr.includes('\n'), 'los saltos se aplastan');
  assert.ok(!pl.abbr.includes('='), 'fuera de atributos no queda ningún = (placeholder como texto)');
  const hPlano = postprocessHtml(expandEmmet(pl.abbr), DEFAULT_VAR_ALIASES, pl.tpls, ['hero']);
  const hSaltos = postprocessHtml(expandEmmet(ps.abbr), DEFAULT_VAR_ALIASES, ps.tpls, ['hero']);
  assert.strictEqual(hPlano, hSaltos);
  assert.ok(hPlano.includes('{{ $hero.e }}') && hPlano.includes('{{ .Params.titulo }}'));
});

test('preprocess: =banda.titulo (raíz no local) → variable anidada del .md, no plantilla', () => {
  const r = preprocessAbbreviation('h2=banda.titulo', ['hero']);
  assert.deepStrictEqual(r.vars, ['banda.titulo']);
  assert.deepStrictEqual(r.tpls, []);
  const out = postprocessHtml('<h2>__DV_VAR_banda.titulo__</h2>', DEFAULT_VAR_ALIASES, r.tpls, ['hero']);
  assert.ok(out.includes('{{ .Params.banda.titulo }}'));
});

test('insertVarsIntoMarkdown: clave punteada crea entrada anidada en la raíz (banda.titulo = …)', () => {
  const md = "+++\ntitle = 'Inicio'\n\n[params.hero]\ntitulo = 'x'\n+++\n\nx\n";
  const r = insertVarsIntoMarkdown(md, ['banda.titulo'], DEFAULT_VAR_ALIASES, { abs: '/tmp/x.md', rel: 'content/_index.md' }, { 'banda.titulo': 'Título' });
  assert.strictEqual(r.ok, true);
  assert.ok(r.md.includes('banda.titulo = "Título"'));
  assert.ok(r.md.indexOf('banda.titulo') < r.md.indexOf('[params.hero]'), 'en la raíz, antes de tablas');
  // si ya existe, no se duplica
  const r2 = insertVarsIntoMarkdown(r.md, ['banda.titulo'], DEFAULT_VAR_ALIASES, { abs: '/tmp/x.md', rel: 'content/_index.md' });
  assert.deepStrictEqual(r2.inserted, []);
  assert.strictEqual((r2.md.match(/banda\.titulo/g) || []).length, 1);
});

/* ------------------------------------------------------------------ */
/* matching de data-dv + class                                         */
/* ------------------------------------------------------------------ */

test('matchDvIntoFragment: hereda dv y class por forma; raíces tras --- reciben dv nuevo', () => {
  const oldHtml = '<section data-dv="3" class="a"><h1 data-dv="1">t</h1><p data-dv="2" class="old">s</p></section>';
  const newHtml = '<section class="a editada"><h1>t</h1><p>s</p><span>nuevo</span></section>\n<footer class="pie"></footer>';
  const r = matchDvIntoFragment(newHtml, oldHtml, '4', { assignNewRoots: true });
  assert.ok(r.html.includes('data-dv="3"'), 'la raíz hereda el dv');
  assert.ok(r.html.includes('data-dv="1"'));
  assert.ok(r.html.includes('data-dv="2" class="old"') || r.html.includes('class="old" data-dv="2"'), 'el p hereda class+dv (no trae class)');
  assert.ok(!r.html.includes('<span data-dv') && !r.html.includes('<span class'), 'el span nuevo no hereda nada');
  assert.ok(r.html.includes('<footer class="pie" data-dv="4">') || r.html.includes('data-dv="4"'), 'la raíz tras --- recibe dv nuevo');
  assert.deepStrictEqual(r.assigned, ['4']);
});

test('templatesBalanced: detecta llaves sueltas y bloques desbalanceados', () => {
  assert.strictEqual(templatesBalanced('{{ if .X }}<p>a</p>{{ end }}'), true);
  assert.strictEqual(templatesBalanced('{{ if .X }}<p>a</p>'), false);
  assert.strictEqual(templatesBalanced('<p>{{ .Title }</p>'), false);
  assert.strictEqual(templatesBalanced('{{/* comentario */}}<p>{{ .Content }}</p>'), true);
});

/* ------------------------------------------------------------------ */
/* autoinsert en el .md (con valor inicial de texto migrado)           */
/* ------------------------------------------------------------------ */

test('insertVarsIntoMarkdown: inserta claves nuevas tras +++ con valor inicial (literal o nombre)', () => {
  const md = "+++\ntitle = 'Inicio'\ndraft = false\n\n[params.hero]\ntitulo = 'x'\n+++\n\n# Hola\n";
  const r = insertVarsIntoMarkdown(md, ['subtitulo', 'titulo_de_la_seccion'], DEFAULT_VAR_ALIASES, { abs: '/tmp/x.md', rel: 'content/_index.md' }, { titulo_de_la_seccion: 'Título de la sección' });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.inserted, ['subtitulo', 'titulo_de_la_seccion']);
  assert.ok(r.md.includes('subtitulo = "subtitulo"'), 'valor inicial = nombre si no hay literal');
  assert.ok(r.md.includes('titulo_de_la_seccion = "Título de la sección"'), 'valor inicial = el texto migrado');
  assert.ok(r.md.indexOf('subtitulo =') < r.md.indexOf('[params.hero]'), 'antes de las tablas');
  assert.ok(r.md.includes("title = 'Inicio'"), 'no pisa lo existente');
});

test('insertVarsIntoMarkdown: archivo nuevo con draft=true', () => {
  const r = insertVarsIntoMarkdown(null, ['cta'], DEFAULT_VAR_ALIASES, { abs: '/tmp/n.md', rel: 'content/blog/nuevo.md' });
  assert.strictEqual(r.created, true);
  assert.ok(r.md.includes('draft = true'));
  assert.ok(r.md.includes('cta = "cta"'));
});

/* ------------------------------------------------------------------ */
/* Endpoints /structure y /structure-apply                             */
/* ------------------------------------------------------------------ */

test('POST /structure: vista limpia sin llaves ni $ ni clases; devuelve localVars y literalVars', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const r = await post(base, '/structure', { filePath: 'layouts/index.html', dv: '1', selector: 'h1', index: 0 });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.rootDv, '3');
  assert.ok(!r.body.abbreviation.includes('data-dv'));
  assert.ok(!r.body.abbreviation.includes('{') && !r.body.abbreviation.includes('}'), 'cero llaves');
  assert.ok(!r.body.abbreviation.includes('$'), 'sin $ (hero es var local)');
  assert.ok(!r.body.abbreviation.includes('.container-max'), 'sin clases por defecto');
  assert.ok(r.body.abbreviation.startsWith('section>'));
  assert.ok(r.body.abbreviation.includes('h1#hero=titulo'));
  assert.ok(r.body.abbreviation.includes('p=hero.subtitulo'), 'plantilla local sin $');
  assert.deepStrictEqual(r.body.localVars, ['hero']);
  assert.ok(r.body.classCount > 0);

  const r2 = await post(base, '/structure', { filePath: 'layouts/index.html', dv: '1', selector: 'h1', index: 0, classes: true });
  assert.ok(r2.body.abbreviation.includes('section.container-max.section-py'));
  close(server);
});

test('POST /structure: texto hardcodeado → =slug y literalVars para migrarlo al .md', async () => {
  const dir = makeProject();
  fs.writeFileSync(
    path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n<section data-dv="1"><h2>Título de la sección</h2></section>\n{{ end }}\n'
  );
  const { server, base } = await startBridge(dir);
  const r = await post(base, '/structure', { filePath: 'layouts/index.html', dv: '1', selector: 'h2', index: 0 });
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.abbreviation.includes('h2=titulo_de_la_seccion'), 'vista limpia, sin el texto');
  assert.ok(!r.body.abbreviation.includes('Título'));
  assert.deepStrictEqual(r.body.literalVars, { titulo_de_la_seccion: 'Título de la sección' });

  // apply: el texto migra al .md con su valor y el layout queda con la variable
  const a = await post(base, '/structure-apply', {
    filePath: 'layouts/index.html', dv: '1', selector: 'h2', index: 0, rootDv: '1',
    abbreviation: r.body.abbreviation, contentFile: 'content/_index.md', literalVars: r.body.literalVars
  });
  assert.strictEqual(a.status, 200, JSON.stringify(a.body));
  const after = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.ok(after.includes('{{ .Params.titulo_de_la_seccion }}'), 'el layout usa la variable');
  assert.ok(!after.includes('Título de la sección'), 'el texto ya no está hardcodeado en el layout');
  const md = fs.readFileSync(path.join(dir, 'content', '_index.md'), 'utf8');
  assert.ok(md.includes('titulo_de_la_seccion = "Título de la sección"'), 'el .md recibe el texto como valor inicial');
  close(server);
});

test('POST /structure-apply: editar con emmet limpio + sección tras ---; crea vars en el .md', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const file = path.join(dir, 'layouts', 'index.html');
  const struct = await post(base, '/structure', { filePath: 'layouts/index.html', dv: '1', selector: 'h1', index: 0, classes: true });
  const edited = struct.body.abbreviation
    .replace('section.container-max.section-py', 'section.container-max.section-py.bg-white')
    + '\n---\nsection.bloque-nuevo>h2=cta+p=texto_cta';
  const r = await post(base, '/structure-apply', {
    filePath: 'layouts/index.html', dv: '1', selector: 'h1', index: 0,
    rootDv: struct.body.rootDv, abbreviation: edited, contentFile: 'content/_index.md'
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.deepStrictEqual(r.body.assignedDvs, ['4']);
  assert.ok(r.body.insertedVars.includes('cta') && r.body.insertedVars.includes('texto_cta'));
  const after = fs.readFileSync(file, 'utf8');
  assert.ok(after.includes('{{ .Params.titulo }}'), 'variables existentes preservadas');
  assert.ok(after.includes('{{ $hero.subtitulo }}'), 'plantilla local restaurada CON $');
  assert.ok(after.includes('{{ .Params.cta }}'));
  assert.ok(after.includes('data-dv="4"'));
  assert.ok(after.includes('bg-white'));
  assert.ok(after.includes('dv-next=5'));
  const md = fs.readFileSync(path.join(dir, 'content', '_index.md'), 'utf8');
  assert.ok(md.includes('cta = "cta"') || md.includes("cta = 'cta'"));
  close(server);
});

test('POST /structure-apply con emmet SIN clases: conserva class y data-dv', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const struct = await post(base, '/structure', { filePath: 'layouts/index.html', dv: '1', selector: 'h1', index: 0 });
  assert.ok(!struct.body.abbreviation.includes('.container-max'));
  const edited = struct.body.abbreviation.replace('p=hero.subtitulo', 'p=hero.subtitulo\n  +(p=nuevo)');
  const r = await post(base, '/structure-apply', {
    filePath: 'layouts/index.html', dv: '1', selector: 'h1', index: 0,
    rootDv: struct.body.rootDv, abbreviation: edited, contentFile: 'content/_index.md'
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const after = fs.readFileSync(path.join(dir, 'layouts', 'index.html'), 'utf8');
  assert.ok(after.includes('class="container-max section-py"'), 'class re-inyectada');
  assert.ok(after.includes('class="text-3xl md:text-6xl"'));
  assert.ok(after.includes('data-dv="1"') && after.includes('data-dv="2"') && after.includes('data-dv="3"'));
  assert.ok(after.includes('{{ .Params.nuevo }}'));
  close(server);
});

test('POST /structure-apply: vacío borra la sección; rootDv obsoleto → 404; llaves → 400 sin tocar nada', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const file = path.join(dir, 'layouts', 'index.html');
  const before = fs.readFileSync(file, 'utf8');
  const struct = await post(base, '/structure', { filePath: 'layouts/index.html', dv: '2', selector: 'p', index: 0 });

  // llaves en la entrada → 400 y el archivo intacto (antes de borrar nada)
  const llaves = await post(base, '/structure-apply', {
    filePath: 'layouts/index.html', selector: 'section', index: 0, rootDv: '3',
    abbreviation: 'section{p=texto}', contentFile: 'content/_index.md'
  });
  assert.strictEqual(llaves.status, 400);
  assert.ok(llaves.body.error.includes('llaves'));
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'archivo intacto');

  const del = await post(base, '/structure-apply', {
    filePath: 'layouts/index.html', dv: '2', selector: 'p', index: 0,
    rootDv: struct.body.rootDv, abbreviation: '   \n---\n  ', contentFile: 'content/_index.md'
  });
  assert.strictEqual(del.status, 200);
  assert.strictEqual(del.body.deleted, true);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('<section'));

  const bad = await post(base, '/structure-apply', {
    filePath: 'layouts/index.html', dv: '2', selector: 'p', index: 0, rootDv: '99', abbreviation: 'section>x'
  });
  assert.strictEqual(bad.status, 404);
  close(server);
});

test('POST /structure-apply dentro de {{ range }} (issue #7): inRange, el .md NO se toca, warning si queda .Params en el bucle', async () => {
  const dir = makeProject();
  const layoutFile = path.join(dir, 'layouts', 'index.html');
  const mdFile = path.join(dir, 'content', '_index.md');
  fs.writeFileSync(
    layoutFile,
    '{{ define "main" }}\n{{ range .Pages }}\n<article class="card"><h2>{{ .Title }}</h2><p>{{ .Params.desc }}</p></article>\n{{ end }}\n{{ end }}\n'
  );
  const beforeMd = fs.readFileSync(mdFile, 'utf8');
  const { server, base } = await startBridge(dir);
  const struct = await post(base, '/structure', { filePath: 'layouts/index.html', selector: 'article > h2', index: 0 });
  assert.strictEqual(struct.status, 200);
  assert.strictEqual(struct.body.inRange, true);
  assert.ok(struct.body.abbreviation.includes('h2=.Title'), 'dentro de range: .Title literal como =.Title (no =title)');
  assert.ok(!struct.body.abbreviation.includes('=title'));

  const edited = struct.body.abbreviation + '\n---\nsection.extra>h3=nueva_var';
  const r = await post(base, '/structure-apply', {
    filePath: 'layouts/index.html', selector: 'article > h2', index: 0,
    abbreviation: edited, contentFile: 'content/_index.md'
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.inRange, true);
  assert.deepStrictEqual(r.body.assignedDvs, []);
  // v0.13.14 (issue #7): dentro de range el .md no se modifica y se avisa
  assert.strictEqual(r.body.mdSkippedInRange, true);
  assert.deepStrictEqual(r.body.insertedVars, []);
  assert.ok(Array.isArray(r.body.warnings) && r.body.warnings.length > 0 && r.body.warnings[0].includes('dentro de un bloque'),
    'warning por expr con . dentro del bloque: ' + JSON.stringify(r.body.warnings));
  const after = fs.readFileSync(layoutFile, 'utf8');
  assert.ok(after.includes('{{ range .Pages }}') && after.includes('{{ end }}'));
  assert.ok(after.includes('{{ .Title }}') && after.includes('{{ .Params.desc }}'));
  assert.ok(after.includes('{{ .Params.nueva_var }}'));
  assert.strictEqual(fs.readFileSync(mdFile, 'utf8'), beforeMd, '.md intacto (no se toca dentro de range)');
  close(server);
});

test('POST /emmet: =var y =expr; rechaza llaves', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const ok = await post(base, '/emmet', { abbreviation: 'h1#hero=titulo+p=cta', localVars: [] });
  assert.strictEqual(ok.status, 200);
  assert.ok(ok.body.html.includes('{{ .Params.titulo }}'));
  assert.deepStrictEqual(ok.body.vars.sort(), ['cta', 'titulo']);

  const tpl = await post(base, '/emmet', { abbreviation: 'a=.Title', localVars: [] });
  assert.strictEqual(tpl.status, 200);
  assert.ok(tpl.body.html.includes('{{ .Title }}'));

  const tpl2 = await post(base, '/emmet', { abbreviation: 'div=hero.x', localVars: ['hero'] });
  assert.ok(tpl2.body.html.includes('{{ $hero.x }}'), 'localVars restaura el $');

  const llaves = await post(base, '/emmet', { abbreviation: 'a{ {{ .Title }} }' });
  assert.strictEqual(llaves.status, 400);
  assert.ok(llaves.body.error.includes('llaves'));

  const a = await post(base, '/emmet', { abbreviation: 'a=texto_boton' });
  assert.ok(!a.body.html.includes('href=""'));
  close(server);
});

test('el cliente tiene la pestaña Estructura limpia (sin leyendas, sin semibold en el textarea)', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  const text = await res.text();
  assert.ok(text.includes('data-tab="estructura"'));
  assert.ok(text.includes('/structure-apply'));
  assert.ok(!text.includes('>Estructura (Emmet)<'), 'sin leyenda de título');
  assert.ok(!text.includes('vi-emmet-target'), 'sin texto antes del textarea');
  assert.ok(text.includes('vi-emmet-classes'), 'toggle de clases');
  assert.ok(!/vi-textarea-emmet[^}]*font-weight:\s*600/.test(text), 'el textarea ya no es semibold');
  close(server);
});

/* ------------------------------------------------------------------ */
/* v0.13.7 (issue #6): round-trip robusto HTML → emmet → HTML            */
/* ------------------------------------------------------------------ */

// helper: serializa el primer <section> de `html` y re-expande la vista servida
function roundTrip(html, opts) {
  const $ = load(html);
  const ser = serializeRoot($('section').get(0), DEFAULT_VAR_ALIASES, Object.assign({ rangeCheck: () => false, localVars: [] }, opts || {}));
  const { expandEmmet } = require('../src/emmet.js');
  const parts = [];
  for (const seg of splitSections(ser.abbreviation)) {
    const pre = preprocessAbbreviation(seg, (opts && opts.localVars) || []);
    parts.push(postprocessHtml(expandEmmet(pre.abbr, {}), DEFAULT_VAR_ALIASES, pre.tpls, (opts && opts.localVars) || []));
  }
  return { abbr: ser.abbreviation, html: parts.join('\n') };
}

test('round-trip: =expr con comillas y paréntesis (partial … (dict …)) no rompe emmet', () => {
  const html = '<section><summary>{{ .pregunta }} {{ partial "icono.html" (dict "nombre" .icono "clase" "h-4") }}</summary></section>';
  const r = roundTrip(html);
  const pre = preprocessAbbreviation(r.abbr, []);
  assert.ok(!pre.abbr.includes('(dict'), 'en el interno el (dict …) va dentro del placeholder, no suelto');
  assert.ok(r.html.includes('{{ .pregunta }}'), 'primera plantilla intacta');
  assert.ok(r.html.includes('{{ partial "icono.html" (dict "nombre" .icono "clase" "h-4") }}'), 'segunda plantilla intacta (no fundidas)');
});

test('round-trip: varias {{ … }} seguidas en un nodo de texto → bloque crudo ={{ a }} {{ b }}', () => {
  const html = '<section><div>{{ range seq .estrellas }}{{ partial "icono.html" (dict "nombre" "star") }}{{ end }}</div></section>';
  const r = roundTrip(html);
  assert.ok(r.abbr.includes('={{ range seq .estrellas }}'), 'se sirven con llaves (bloque crudo)');
  assert.ok(r.html.includes('{{ range seq .estrellas }}') && r.html.includes('{{ end }}'), 're-expanden como plantillas separadas');
  assert.ok(r.html.includes('{{ partial "icono.html" (dict "nombre" "star") }}'));
});

test('round-trip: clases con corchetes van como [class="…"] entrecomillado', () => {
  const html = '<section><summary class="[&::-webkit-details-marker]:hidden">x</summary><div class="to-[#fbeee8] w-1/2">y</div></section>';
  const r = roundTrip(html, { showClasses: true });
  assert.ok(r.abbr.includes('[class="[&::-webkit-details-marker]:hidden"]'), 'clase con [ ] → atributo entrecomillado');
  assert.ok(r.abbr.includes('to-\\[\\#fbeee8\\]') || r.abbr.includes('[class="to-[#fbeee8] w-1/2"]'), 'w-1/2 puede ir en .cls; to-[#…] en quoted');
  assert.ok(r.html.includes('[&::-webkit-details-marker]:hidden'), 'la clase sobrevive al round-trip');
  assert.ok(r.html.includes('to-[#fbeee8]') && r.html.includes('w-1/2'));
});

test('round-trip: atributo mixto con plantilla y literal (aria-label="{{ $v.n }} de 5")', () => {
  const html = '<section><div aria-label="{{ $v.estrellas }} de 5 estrellas">{{ $v.texto }}</div></section>';
  const r = roundTrip(html, { localVars: ['v'] });
  assert.ok(r.abbr.includes('aria-label="{{ \\$v.estrellas }} de 5 estrellas"'), 'entrecomillado con \\$ para emmet');
  assert.ok(r.html.includes('aria-label="{{ $v.estrellas }} de 5 estrellas"'), 'el $ sobrevive (emmet deshace \\$)');
});

test('round-trip: atributo con plantilla literal y pipes (href="{{ $b.url | safeURL }}")', () => {
  const html = '<section><a href="{{ $b.url | safeURL }}" target="_blank" rel="noopener">{{ $b.texto }}</a></section>';
  const r = roundTrip(html, { localVars: ['b'] });
  assert.ok(r.abbr.includes('href="{{ \\$b.url | safeURL }}"'), 'con espacios → entrecomillado (no rompe el siguiente atributo)');
  assert.ok(r.abbr.includes('target="_blank"') && r.abbr.includes('rel="noopener"'), 'los demás atributos intactos');
  assert.ok(r.html.includes('href="{{ $b.url | safeURL }}"') && r.html.includes('target="_blank"'));
});

test('round-trip: href="{{ .Params.url }}" fuera de range → href==url (variable del .md)', () => {
  const html = '<section><a href="{{ .Params.url }}">x</a></section>';
  const r = roundTrip(html);
  assert.ok(r.abbr.includes('href==url'), 'doble = → variable del .md (antes quedaba como literal "url")');
  assert.ok(r.html.includes('href="{{ .Params.url }}"'));
});

test('round-trip: clases normales siguen en sintaxis .cls con \\: escapado', () => {
  const html = '<section><h1 class="text-3xl md:text-6xl w-1/2">x</h1></section>';
  const r = roundTrip(html, { showClasses: true });
  assert.ok(r.abbr.includes('h1.text-3xl.md\\:text-6xl.w-1\\/2') || r.abbr.includes('h1.text-3xl.md\\:text-6xl.w-1/2'), '.cls con \\: y / vale');
  assert.ok(r.html.includes('class="text-3xl md:text-6xl w-1/2"'));
});

test('round-trip: el usuario sigue sin poder meter llaves a mano (400 en preprocess)', () => {
  assert.throws(() => preprocessAbbreviation('p={hola}'), /Sin llaves/);
  assert.throws(() => preprocessAbbreviation('p=a{b}'), /Sin llaves/);
});

test('POST /structure devuelve roundTrip.ok y valida la vista servida (issue #6)', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const r = await post(base, '/structure', { filePath: 'layouts/index.html', dv: '1', selector: 'h1', index: 0 });
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.roundTrip && r.body.roundTrip.ok === true, 'roundTrip.ok en la respuesta');
  // la abreviatura servida re-expande sola de verdad
  const { expandEmmet } = require('../src/emmet.js');
  for (const seg of splitSections(r.body.abbreviation)) {
    const pre = preprocessAbbreviation(seg, r.body.localVars);
    expandEmmet(pre.abbr, {});
  }
  close(server);
});

test('POST /structure-apply: el error de emmet indica la sección que rompe', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const bad = 'section>h1=titulo\n---\nsection>p={roto}';
  const r = await post(base, '/structure-apply', { filePath: 'layouts/index.html', dv: '1', abbreviation: bad, contentFile: 'content/_index.md' });
  assert.strictEqual(r.status, 400);
  assert.ok(r.body.error.includes('sección 2'), 'dice qué sección (la 2ª) rompe: ' + r.body.error);
  close(server);
});

test('el cliente avisa si el round-trip servido no es válido (issue #6)', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  const text = await res.text();
  assert.ok(text.includes('roundTrip') && text.includes('round-trip'), 'el cliente muestra el aviso de roundTrip');
  close(server);
});

/* ------------------------------------------------------------------ */
/* v0.13.14 (issue #7): texto literal dentro de {{ range }} no se       */
/* migra a .Params (rompería Hugo); el .md no se toca dentro de range;  */
/* render check post-apply con revert automático.                       */
/* ------------------------------------------------------------------ */

test('dotExprInsideBlock (issue #7): detecta expr con . dentro de range/with; no fuera, no con $var, no en if suelto', () => {
  assert.strictEqual(dotExprInsideBlock('<p>{{ .Params.titulo }}</p>'), null);
  // v0.17.0: dentro de range/with sólo avisamos por .Params/.Site (no existen en el item);
  // .Title puede ser legítimo ({{ range .Pages }}) y {{ .campo }} es del propio item
  assert.strictEqual(dotExprInsideBlock('{{ range .Pages }}<p>{{ .Title }}</p>{{ end }}'), null, '.Title en range .Pages es legítimo');
  assert.strictEqual(dotExprInsideBlock('{{ range $faq.preguntas }}<p>{{ .pregunta }}</p>{{ end }}'), null, 'v0.17.0: {{ .campo }} del item NO es falso positivo (caso FAQ de osteo)');
  assert.strictEqual(dotExprInsideBlock('{{ range .Params.items }}<p>{{ .Params.texto }}</p>{{ end }}'), '.Params.texto', 'issue #7: .Params dentro de range SÍ avisa');
  assert.strictEqual(dotExprInsideBlock('{{ range $i, $item := .Params.items }}{{ $item }}{{ end }}'), null);
  assert.strictEqual(dotExprInsideBlock('{{ with .Params.x }}{{ .Params.y }}{{ end }}'), '.Params.y');
  assert.strictEqual(dotExprInsideBlock('{{ if .Params.ok }}<p>{{ .Params.dentro }}</p>{{ end }}'), null, 'if no cambia el dot');
  assert.strictEqual(dotExprInsideBlock('{{ range .Pages }}{{ if .Params.flag }}{{ .Params.x }}{{ end }}{{ end }}'), '.Params.x', 'range con if dentro: el dot sigue siendo el item');
  assert.strictEqual(dotExprInsideBlock('{{/* comentario {{ .Params.x }} */}}<p>{{ .Params.ok }}</p>'), null, 'los comentarios Hugo no cuentan');
});

test('serializeRoot (issue #7): texto literal dentro de range → ="texto" y literalVars vacío; fuera de range sí migra', () => {
  const html = '<section data-dv="40"><p data-dv="45">{{ range $i, $item := $eq.items }}{{ if $i }}<span class="sep">·</span>{{ end }}{{ $item }}{{ end }}</p></section>';
  const ser = serializeRoot(load(html)('section').get(0), DEFAULT_VAR_ALIASES, { rangeCheck: (el) => el.tagName === 'span', localVars: ['eq'] });
  assert.ok(ser.abbreviation.includes('"·"'), 'el · se sirve como string literal: ' + ser.abbreviation);
  assert.ok(!ser.abbreviation.includes('=texto'));
  assert.deepStrictEqual(ser.literalVars, {}, 'dentro de range no se migra nada al .md');

  const html2 = '<section data-dv="1"><h2>Título de la sección</h2></section>';
  const ser2 = serializeRoot(load(html2)('section').get(0), DEFAULT_VAR_ALIASES, { rangeCheck: () => false, localVars: [] });
  assert.deepStrictEqual(ser2.literalVars, { titulo_de_la_seccion: 'Título de la sección' }, 'fuera de range sigue migrando (sin regresión)');
});

test('issue #7 E2E: texto literal dentro de {{ range }} → ="·" (string Hugo), nunca .Params; apply no toca el .md', async () => {
  const dir = makeProject();
  const layoutFile = path.join(dir, 'layouts', 'index.html');
  const mdFile = path.join(dir, 'content', '_index.md');
  fs.writeFileSync(
    layoutFile,
    '{{ define "main" }}\n{{ $eq := .Params.equipo }}\n' +
    '<section data-dv="40">\n  <p data-dv="45">{{ range $i, $item := $eq.destacado_items }}{{ if $i }} <span class="sep">·</span> {{ end }}{{ $item }}{{ end }}</p>\n</section>\n{{ end }}\n'
  );
  const beforeMd = fs.readFileSync(mdFile, 'utf8');
  const { server, base } = await startBridge(dir);

  const struct = await post(base, '/structure', { filePath: 'layouts/index.html', dv: '40', selector: 'section', index: 0 });
  assert.strictEqual(struct.status, 200, JSON.stringify(struct.body));
  assert.ok(struct.body.abbreviation.includes('"·"'), 'el · se sirve como ="·", no como =texto: ' + struct.body.abbreviation);
  assert.ok(!struct.body.abbreviation.includes('=texto'));
  assert.deepStrictEqual(struct.body.literalVars, {}, 'dentro de range no se genera literalVars');

  const r = await post(base, '/structure-apply', {
    filePath: 'layouts/index.html', dv: '40', selector: 'section', index: 0,
    abbreviation: struct.body.abbreviation, contentFile: 'content/_index.md', literalVars: struct.body.literalVars
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.deepStrictEqual(r.body.insertedVars, [], 'no se inserta ninguna variable nueva en el .md');
  const after = fs.readFileSync(layoutFile, 'utf8');
  assert.ok(after.includes('{{ "·" }}'), 'el separador queda como string Hugo válido dentro del range');
  assert.ok(!after.includes('.Params.texto'), 'nunca se genera .Params.texto dentro del range');
  assert.strictEqual(fs.readFileSync(mdFile, 'utf8'), beforeMd, '.md intacto');
  close(server);
});

test('cliente v0.13.15: toast fijo con × en warn/error, atajo ⌘S/Ctrl+S (KeyS) y wrap ENTRE clases sin romperlas (peticiones #8/#9/#10)', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const res = await fetch(base + '/visual-inspector.js');
  const text = await res.text();
  assert.ok(text.includes('vi-toast-x'), 'el toast lleva botón ×');
  assert.ok(text.includes('sticky'), 'warn/error quedan fijos (sticky) hasta cerrarlos');
  assert.ok(text.includes('KeyS') && text.includes('metaKey'), 'atajo ⌘S / Ctrl+S');
  // #10 corregido: wrap (pre-wrap), pero sin partir clases (sin break-all) ni scroll horizontal
  assert.ok(/vi-highlight, \.vi-textarea[^}]*white-space:\s*pre-wrap/.test(text), 'editor de clases con wrap');
  assert.ok(!/vi-highlight, \.vi-textarea[^}]*break-all/.test(text), 'sin break-all: las clases no se parten por la mitad');
  assert.ok(/vi-highlight, \.vi-textarea[^}]*overflow-wrap:\s*break-word/.test(text), 'una clase más larga que la línea sí se parte (sólo si no cabe entera)');
  assert.ok(!/vi-highlight, \.vi-textarea[^}]*overflow:\s*auto/.test(text), 'sin scroll horizontal en el editor de clases');
  assert.ok(/vi-textarea-emmet[^}]*white-space:\s*pre-wrap/.test(text) && !/vi-textarea-emmet[^}]*white-space:\s*pre;/.test(text), 'editor de estructura con wrap suave');
  close(server);
});
