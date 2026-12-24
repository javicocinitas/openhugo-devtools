const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBridge } = require('../src/bridge.js');
const { serializeRootHtml } = require('../src/structure-html.js');

/* Rama estructura-fiel (v0.17.0): la vista de Estructura conserva la indentación
 * ORIGINAL del archivo (antes se re-indentaba todo a 2 espacios → el diff salía
 * todo en rojo/verde y un apply reescribía la sección entera). Con esto, editar
 * una línea (p. ej. envolver un {{ partial }} en un div) muestra en el diff SOLO
 * lo cambiado y el resto del archivo queda byte-idéntico.
 * También: dotExprInsideBlock ya no da falso positivo con {{ .campo }} del item.
 */

function loadLoc(html) {
  const cheerio = require('cheerio');
  return cheerio.load(html, { xmlMode: false, decodeEntities: false, sourceCodeLocationInfo: true }, false);
}

// fixture con indentación IRREGULAR (como contacto.html real de osteo)
const CONTACTO = `{{ $faq := .Params.faq }}
{{ $c := .Params.contacto }}
<section data-dv="80" class="">
  <div data-dv="81" class="caja grid">
      <div data-dv="84" class="py-10">
        {{ range $faq.preguntas }}
        <details>
          <summary>{{ .pregunta }} {{ partial "icono.html" (dict "nombre" $faq.icono_chevron "clase" "h-4 w-4") }}</summary>
        </details>
        {{ end }}
      </div>
    <div data-dv="90" class="border-l">
      <div data-dv="94" class="relative">
        <img data-dv="95" src="{{ $c.mapa_imagen | relURL }}" class="w-full">
        {{ partial "icono.html" (dict "nombre" $c.icono_pin "clase" "absolute h-10 w-10") }}
        <a data-dv="97" href="#">mapa</a>
      </div>
    </div>
  </div>
</section>
{{/* openhugo-devtools:dv-next=98 */}}
`;

test('serializeRootHtml conserva la indentación original del archivo (no re-indenta a 2)', () => {
  const $ = loadLoc(CONTACTO);
  const sec = $('section').get(0);
  const loc = sec.sourceCodeLocation;
  const ser = serializeRootHtml({ start: loc.startOffset, end: loc.endOffset }, CONTACTO, { showClasses: false });
  // la línea del div 84 tiene 6 espacios en el original y debe servirse con 6
  assert.ok(ser.html.includes('\n      <div>'), 'conserva los 6 espacios originales: ' + JSON.stringify(ser.html.slice(0, 120)));
  assert.ok(!ser.html.includes('\n  <div data-dv'), 'no re-indenta a 2 espacios');
  // y {{ }} byte-idénticos
  assert.ok(ser.html.includes('{{ partial "icono.html" (dict "nombre" $c.icono_pin "clase" "absolute h-10 w-10") }}'));
});

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devtools-fiel-'));
  fs.mkdirSync(path.join(dir, 'layouts', '_default'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'layouts', 'partials'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'content'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'layouts', '_default', 'baseof.html'),
    '<!DOCTYPE html>\n<html>\n<body>\n<main>{{ block "main" . }}{{ end }}</main>\n</body>\n</html>\n');
  fs.writeFileSync(path.join(dir, 'layouts', 'index.html'), '{{ define "main" }}\n{{ partial "contacto.html" . }}\n{{ end }}\n');
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'contacto.html'), CONTACTO);
  fs.writeFileSync(path.join(dir, 'layouts', 'partials', 'icono.html'), '<svg></svg>\n');
  fs.writeFileSync(path.join(dir, 'content', '_index.md'), '+++\ntitle = \'Home\'\n+++\n');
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

test('E2E: envolver el {{ partial }} del mapa en un div → diff SOLO con el wrap, resto byte-idéntico, sin warnings', async () => {
  const dir = makeProject();
  const { server, base } = await startBridge(dir);
  const file = path.join(dir, 'layouts', 'partials', 'contacto.html');
  const original = fs.readFileSync(file, 'utf8');

  // servir la vista (dv=80) y envolver la línea del icono_pin en un div
  const s0 = await post(base, '/structure', { filePath: 'layouts/index.html', dv: '80', format: 'html', classes: true });
  assert.strictEqual(s0.status, 200);
  const view = s0.body.htmlView;
  // la vista conserva la indentación original (8 espacios en la línea del partial)
  assert.ok(view.includes('\n        {{ partial "icono.html" (dict "nombre" $c.icono_pin'), 'la vista conserva los 8 espacios originales');
  const edited = view.split('\n').map(ln => {
    if (ln.includes('icono_pin')) {
      const ind = ln.slice(0, ln.length - ln.trimStart().length);
      return `${ind}<div class="wrap-pin">\n${ind}  ${ln.trim()}\n${ind}</div>`;
    }
    return ln;
  }).join('\n');

  const dry = await post(base, '/structure-apply', { filePath: 'layouts/index.html', dv: '80', html: edited, dryRun: true });
  assert.strictEqual(dry.status, 200, JSON.stringify(dry.body));
  assert.deepStrictEqual(dry.body.assignedDvs.length, 1, 'el div nuevo recibe un dv');
  assert.deepStrictEqual(dry.body.warnings, [], 'sin falso positivo de {{ .pregunta }} en el range: ' + JSON.stringify(dry.body.warnings));
  // el diff muestra SOLO el wrap (y el marcador dv-next), no toda la sección
  const diffBody = (dry.body.diff || '').split('\n').filter(l => l.trim().length > 1 && !l.includes('dv-next')).join('\n'); // sin marcador ni líneas vacías
  const addLines = diffBody.split('\n').filter(l => l.startsWith('+'));
  const delLines = diffBody.split('\n').filter(l => l.startsWith('-'));
  assert.ok(addLines.length <= 3 && delLines.length <= 1, `diff mínimo (wrap): +${addLines.length}/-${delLines.length}\n${dry.body.diff}`);
  assert.ok(addLines.some(l => l.includes('wrap-pin')), 'el + trae el div nuevo');
  assert.ok(!/details|horario|range \$faq/.test(diffBody), 'el diff no toca el FAQ ni el resto de la sección');

  const real = await post(base, '/structure-apply', { filePath: 'layouts/index.html', dv: '80', html: edited });
  assert.strictEqual(real.status, 200, JSON.stringify(real.body));
  const after = fs.readFileSync(file, 'utf8');
  // el wrap quedó con dv nuevo
  const wrapDv = real.body.assignedDvs[0];
  assert.ok(new RegExp(`<div data-dv="${wrapDv}" class="wrap-pin">`).test(after));
  // y el archivo quedó igual que el original salvo el wrap insertado y el marcador:
  const lineaPin = '        {{ partial "icono.html" (dict "nombre" $c.icono_pin "clase" "absolute h-10 w-10") }}';
  const esperado = original.replace(lineaPin, `        <div data-dv="${wrapDv}" class="wrap-pin">\n          ${lineaPin.trim()}\n        </div>`);
  const norm = (s) => s.replace(/dv-next=\d+/g, 'dv-next=N').replace(/\n\s*\n(\{\{\/\*)/g, '\n$1');
  assert.strictEqual(norm(after), norm(esperado), 'fuera del wrap, el archivo queda byte-idéntico (indentación incluida)');
  close(server);
});
