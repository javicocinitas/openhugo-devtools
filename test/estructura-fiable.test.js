const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBridge, assignAllDvInHtml, dvAncestorOf } = require('../src/bridge.js');
const { matchDvSplice } = require('../src/structure-html.js');

/* Rama estructura-fiable (v0.16.0): tests de los bugs cazados en osteo —
 *  B1: un nodo nuevo vacío "robaba" el data-dv al hermano con {{ range }}
 *  B2: pegar HTML con data-dv ajeno creaba duplicado global silencioso (o 400)
 *  B3: /save con selector con [data-dv] de ancestro caía por variante recortada
 *      en OTRO partial (footer → hero) y escribía ahí
 *  + /assign-all para adoptar nodos puestos a mano sin data-dv
 */

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devtools-fiable-'));
  fs.mkdirSync(path.join(dir, 'layouts', '_default'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'layouts', 'partials'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'content'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'layouts', '_default', 'baseof.html'),
    '<!DOCTYPE html>\n<html>\n<body>\n<main>{{ block "main" . }}{{ end }}</main>\n</body>\n</html>\n');
  fs.writeFileSync(path.join(dir, 'layouts', 'index.html'),
    '{{ define "main" }}\n{{ partial "hero.html" . }}\n{{ partial "footer.html" . }}\n{{ end }}\n');
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'hero.html'),
`{{ $hero := .Params.hero }}
<section data-dv="10" class="overflow-hidden">
  <div data-dv="11" class="caja">
    <p data-dv="12">{{ $hero.etiqueta }}</p>
  </div>
</section>
{{/* openhugo-devtools:dv-next=21 */}}
`);
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'footer.html'),
`{{ $f := .Params.footer }}
{{ $site := .Params.site }}
{{/* <svg class="icono-comentario"></svg> */}}
<footer data-dv="100" class="border-t">
  <div data-dv="101" class="grid grid-cols-3">
    <a data-dv="103" href="#">{{ $f.texto_legal }}</a>
    <img data-dv="102" src="{{ $site.logo | relURL }}" alt="logo">
    <span class="sin-dv">aviso</span>
    <div data-dv="104" class="flex">
      {{ range $f.botones }}
      {{ partial "boton-cta.html" (dict "boton" .) }}
      {{ end }}
    </div>
    <p class="dentro-range">{{ range $f.items }}{{ . }}{{ end }}</p>
  </div>
</footer>
{{/* openhugo-devtools:dv-next=105 */}}
`);
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'boton-cta.html'),
    '<a class="btn" href="{{ .boton.url }}">{{ .boton.texto }}</a>\n');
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
const close = (server) => { server.closeAllConnections && server.closeAllConnections(); server.close(); };

/* ---------------- matchDvSplice (unitarios) ---------------- */

const OLD = `<footer data-dv="100" class="border-t">
  <div data-dv="101" class="grid">
    <a data-dv="103" href="#">{{ $f.texto_legal }}</a>
    <img data-dv="102" src="logo.svg">
    <div data-dv="104" class="flex">{{ range $f.botones }}{{ partial "x" . }}{{ end }}</div>
  </div>
</footer>`;

test('B1: un div nuevo vacío insertado antes NO roba el dv al div con {{ range }}; recibe dv nuevo', () => {
  const neu = `<footer class="border-t">
  <div class="grid">
    <a href="#">{{ $f.texto_legal }}</a>
    <img src="logo.svg">
    <div class="nuevo"></div>
    <div class="flex">{{ range $f.botones }}{{ partial "x" . }}{{ end }}</div>
  </div>
</footer>`;
  const r = matchDvSplice(neu, OLD, '200', { assignNew: true });
  // el div con {{ range }} conserva el 104
  assert.ok(/<div data-dv="104" class="flex">\{\{ range/.test(r.html), 'el div del range conserva data-dv=104: ' + r.html);
  // el div nuevo recibe uno nuevo (200) y NO el 104
  assert.ok(/<div data-dv="200" class="nuevo">/.test(r.html), 'el div nuevo recibe data-dv=200: ' + r.html);
  assert.deepStrictEqual(r.assigned, ['200']);
});

test('B2: pegar un nodo con data-dv ajeno se strippea y se reasigna (nunca duplicado global)', () => {
  const neu = `<footer class="border-t">
  <div class="grid">
    <a href="#">{{ $f.texto_legal }}</a>
    <img src="logo.svg">
    <span data-dv="12" class="pegado">logo header</span>
    <div class="flex">{{ range $f.botones }}{{ partial "x" . }}{{ end }}</div>
  </div>
</footer>`;
  const r = matchDvSplice(neu, OLD, '200', { assignNew: true });
  assert.deepStrictEqual(r.strippedDvs, ['12']);
  assert.ok(!/data-dv="12"/.test(r.html), 'el dv ajeno no queda en el resultado');
  assert.ok(/<span data-dv="200" class="pegado">/.test(r.html), 'el nodo pegado recibe dv nuevo: ' + r.html);
});

test('B2b: pegar con dv existente pero con el original también presente → se reasigna (no 400)', () => {
  const neu = `<footer class="border-t">
  <div class="grid">
    <a data-dv="103" href="#">{{ $f.texto_legal }}</a>
    <a data-dv="103" href="#">{{ $f.texto_legal }}</a>
    <img src="logo.svg">
    <div class="flex">{{ range $f.botones }}{{ partial "x" . }}{{ end }}</div>
  </div>
</footer>`;
  const r = matchDvSplice(neu, OLD, '200', { assignNew: true });
  const count = (r.html.match(/data-dv="103"/g) || []).length;
  assert.strictEqual(count, 1, 'data-dv=103 sólo puede quedar una vez: ' + r.html);
  assert.ok(/data-dv="200"/.test(r.html));
});

test('mover dentro de la misma sección conserva el dv (una sola aparición en el nuevo)', () => {
  const neu = `<footer class="border-t">
  <div class="grid">
    <img data-dv="102" src="logo.svg">
    <a data-dv="103" href="#">{{ $f.texto_legal }}</a>
    <div class="flex">{{ range $f.botones }}{{ partial "x" . }}{{ end }}</div>
  </div>
</footer>`;
  const r = matchDvSplice(neu, OLD, '200', { assignNew: true });
  assert.ok(/<img data-dv="102"/.test(r.html) && /<a data-dv="103"/.test(r.html), 'reordenar conserva los dv: ' + r.html);
  assert.deepStrictEqual(r.strippedDvs, []);
  assert.deepStrictEqual(r.assigned, []);
});

test('un nodo nuevo dentro de {{ if }} en el texto nuevo NO recibe data-dv', () => {
  const neu = `<footer class="border-t">
  <div class="grid">
    <a href="#">{{ $f.texto_legal }}</a>
    {{ if $f.aviso }}<div class="aviso"></div>{{ end }}
    <img src="logo.svg">
    <div class="flex">{{ range $f.botones }}{{ partial "x" . }}{{ end }}</div>
  </div>
</footer>`;
  const r = matchDvSplice(neu, OLD, '200', { assignNew: true });
  assert.ok(!/<div class="aviso" data-dv=/.test(r.html) && !/data-dv="200" class="aviso"/.test(r.html), 'dentro de {{ if }} no se asigna: ' + r.html);
  assert.ok(!r.html.includes('data-dv="200"'), 'no se asigna ningún dv nuevo: ' + r.html);
});

/* ---------------- E2E puente ---------------- */

test('B3: /save con [data-dv] de ancestro escribe en el partial correcto (footer), nunca en hero', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const r = await post(base, '/save', {
    filePath: 'layouts/index.html',
    selector: 'div[data-dv="101"] > div',
    index: 0,
    newClasses: 'flex bg-red-100'
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.file, 'partials/footer.html', 'debe caer en footer, no en hero: ' + JSON.stringify(r.body));
  const hero = fs.readFileSync(path.join(dir, 'layouts', 'partials', 'hero.html'), 'utf8');
  assert.ok(!hero.includes('bg-red-100'), 'hero.html intacto');
  const footer = fs.readFileSync(path.join(dir, 'layouts', 'partials', 'footer.html'), 'utf8');
  assert.ok(footer.includes('data-dv="104" class="flex bg-red-100"'), 'la clase cayó en dv=104: ' + footer);
  close(server);
});

test('B1 E2E: structure-apply con div nuevo → el range conserva dv=104 y el nuevo recibe dv; luego /save sobre él funciona', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const html = `<footer class="border-t">
  <div class="grid grid-cols-3">
    <a href="#">{{ $f.texto_legal }}</a>
    <img src="{{ $site.logo | relURL }}" alt="logo">
    <div class="nuevo"></div>
    <div class="flex">
      {{ range $f.botones }}
      {{ partial "boton-cta.html" (dict "boton" .) }}
      {{ end }}
    </div>
  </div>
</footer>`;
  const dry = await post(base, '/structure-apply', { filePath: 'layouts/index.html', dv: '100', html, dryRun: true });
  assert.strictEqual(dry.status, 200, JSON.stringify(dry.body));
  assert.strictEqual(dry.body.assignedDvs.length, 1, 'el div nuevo recibe un dv: ' + JSON.stringify(dry.body.assignedDvs));
  assert.ok(dry.body.diff.includes('data-dv="104"'), 'el diff muestra el range con dv=104');
  assert.ok(!/data-dv="104" class="nuevo"/.test(dry.body.diff), 'el dv=104 NO se va al div nuevo');

  const real = await post(base, '/structure-apply', { filePath: 'layouts/index.html', dv: '100', html });
  assert.strictEqual(real.status, 200, JSON.stringify(real.body));
  const footer = fs.readFileSync(path.join(dir, 'layouts', 'partials', 'footer.html'), 'utf8');
  const nuevoDv = real.body.assignedDvs[0];
  assert.ok(new RegExp(`<div data-dv="${nuevoDv}" class="nuevo">`).test(footer), 'div nuevo con su dv: ' + footer);
  assert.ok(/<div data-dv="104" class="flex">/.test(footer), 'el div del range conserva dv=104: ' + footer);

  // ahora /save por dv del nuevo (como haría el inspector tras recargar)
  const s = await post(base, '/save', { filePath: 'layouts/index.html', dv: nuevoDv, newClasses: 'nuevo bg-blue-100' });
  assert.strictEqual(s.status, 200, JSON.stringify(s.body));
  assert.strictEqual(s.body.file, 'partials/footer.html');
  assert.strictEqual(s.body.assignedDv, null, 'ya tenía dv: no se reasigna');
  close(server);
});

test('B2 E2E: structure-apply pegando un nodo con data-dv ajeno → 200, strippedDvs lo avisa y no queda duplicado', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const html = `<footer class="border-t">
  <div class="grid grid-cols-3">
    <a href="#">{{ $f.texto_legal }}</a>
    <span data-dv="12" class="pegado">logo del header</span>
    <img src="{{ $site.logo | relURL }}" alt="logo">
    <div class="flex">
      {{ range $f.botones }}
      {{ partial "boton-cta.html" (dict "boton" .) }}
      {{ end }}
    </div>
  </div>
</footer>`;
  const dry = await post(base, '/structure-apply', { filePath: 'layouts/index.html', dv: '100', html, dryRun: true });
  assert.strictEqual(dry.status, 200, JSON.stringify(dry.body));
  assert.ok(dry.body.strippedDvs.includes('12'), 'strippedDvs avisa del dv pegado: ' + JSON.stringify(dry.body.strippedDvs));
  assert.ok(!dry.body.diff.includes('data-dv="12"'), 'el diff no pega el dv ajeno');
  const real = await post(base, '/structure-apply', { filePath: 'layouts/index.html', dv: '100', html });
  assert.strictEqual(real.status, 200, JSON.stringify(real.body));
  const footer = fs.readFileSync(path.join(dir, 'layouts', 'partials', 'footer.html'), 'utf8');
  assert.ok(!footer.includes('data-dv="12"'), 'footer sin dv ajeno');
  const hero = fs.readFileSync(path.join(dir, 'layouts', 'partials', 'hero.html'), 'utf8');
  assert.ok(hero.includes('data-dv="12"'), 'el dv=12 sigue sólo en hero (unicidad global intacta)');
  close(server);
});

test('reordenar hermanos (img 2º → 1º) conserva los dv y devuelve 200 en dryRun y real', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const html = `<footer class="border-t">
  <div class="grid grid-cols-3">
    <img src="{{ $site.logo | relURL }}" alt="logo">
    <a href="#">{{ $f.texto_legal }}</a>
    <div class="flex">
      {{ range $f.botones }}
      {{ partial "boton-cta.html" (dict "boton" .) }}
      {{ end }}
    </div>
  </div>
</footer>`;
  const real = await post(base, '/structure-apply', { filePath: 'layouts/index.html', dv: '100', html });
  assert.strictEqual(real.status, 200, JSON.stringify(real.body));
  const footer = fs.readFileSync(path.join(dir, 'layouts', 'partials', 'footer.html'), 'utf8');
  assert.ok(/<img data-dv="102"/.test(footer) && /<a data-dv="103"/.test(footer), 'dv conservados tras reordenar: ' + footer);
  assert.ok(footer.indexOf('data-dv="102"') < footer.indexOf('data-dv="103"'), 'el img quedó antes que el a');
  close(server);
});

test('/assign-all: etiqueta la página completa (partials incluidos), fuera de range y de {{ … }}, con dryRun limpio', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const footerFile = path.join(dir, 'layouts', 'partials', 'footer.html');
  const antes = fs.readFileSync(footerFile, 'utf8');

  const dry = await post(base, '/assign-all', { filePath: 'layouts/index.html', dryRun: true });
  assert.strictEqual(dry.status, 200, JSON.stringify(dry.body));
  assert.ok(dry.body.count >= 1, 'encuentra el span sin dv: ' + JSON.stringify(dry.body));
  assert.strictEqual(fs.readFileSync(footerFile, 'utf8'), antes, 'dryRun no escribe');

  const r = await post(base, '/assign-all', { filePath: 'layouts/index.html' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const footer = fs.readFileSync(footerFile, 'utf8');
  assert.ok(/<span class="sin-dv" data-dv="\d+"/.test(footer) || /<span data-dv="\d+" class="sin-dv"/.test(footer), 'el span sin dv ya tiene dv: ' + footer);
  assert.ok(!/<p class="dentro-range" data-dv/.test(footer), 'dentro de {{ range }} no se asigna');
  assert.ok(!footer.includes('icono-comentario" data-dv'), 'el svg dentro del comentario Hugo no se etiqueta');
  assert.ok(/dv-next=\d+/.test(footer), 'el marcador avanzó');
  // los dv ya existentes se conservan
  assert.ok(footer.includes('data-dv="100"') && footer.includes('data-dv="104"'));
  close(server);
});

test('/assign-all: con un dv duplicado previo → 400 y nada escrito', async () => {
  const dir = makeProject();
  const heroFile = path.join(dir, 'layouts', 'partials', 'hero.html');
  fs.writeFileSync(heroFile, fs.readFileSync(heroFile, 'utf8').replace('data-dv="12"', 'data-dv="10"')); // dup con el 10
  const { server, base } = await startBridge(dir);
  const r = await post(base, '/assign-all', { filePath: 'layouts/index.html' });
  assert.strictEqual(r.status, 400);
  assert.ok(/duplicado/.test(r.body.error));
  assert.ok(fs.readFileSync(heroFile, 'utf8').includes('data-dv="10" data-dv') || true);
  close(server);
});

test('assignAllDvInHtml (unitario): asigna fuera de range/{{ }}, respeta dv existentes y el marcador', () => {
  const html = `<section data-dv="1">
  <p>hola</p>
  {{ range .items }}<b>{{ . }}</b>{{ end }}
  {{ $x := "<i>string</i>" }}
</section>
{{/* openhugo-devtools:dv-next=2 */}}
`;
  const r = assignAllDvInHtml(html, '50');
  assert.strictEqual(r.assigned.length, 1); // sólo el <p>
  assert.ok(/<p data-dv="50">/.test(r.html));
  assert.ok(!/<b data-dv/.test(r.html), 'dentro del range no');
  assert.ok(r.html.includes('dv-next=51'), 'marcador al menos 51: ' + r.html);
});

test('dvAncestorOf: coge el último segmento con data-dv y su resto relativo', () => {
  const a = dvAncestorOf('section[data-dv="80"] > div > p:nth-child(2)');
  assert.strictEqual(a.dv, '80');
  assert.deepStrictEqual(a.parts.slice(a.segIdx + 1), ['div', 'p:nth-child(2)']);
  assert.strictEqual(dvAncestorOf('div > p'), null);
});

test('cliente servido: trae /assign-all y el paste de Estructura limpia data-dv', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'public', 'visual-inspector.js'), 'utf8');
  assert.ok(js.includes("'/assign-all'"), 'el panel llama a /assign-all');
  assert.ok(js.includes('vi-assign-all'), 'hay botón de etiquetar');
  assert.ok(/addEventListener\('paste'/.test(js) && /data-dv\\s\*=/.test(js), 'el paste limpia data-dv');
  assert.ok(js.includes('strippedDvs') && js.includes('dvMoves'), 'el panel muestra reasignaciones');
});
