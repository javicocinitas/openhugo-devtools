/**
 * components.js — openhugo-devtools (v0.12.0)
 *
 * Clases componente: sintaxis `nombre(clases)` dentro del atributo class.
 *
 * Al guardar (POST /save), el puente crea/actualiza
 *   @utility nombre { @apply clases; }
 * en el CSS de componentes (por defecto assets/css/main.css, configurable con
 * components.css en devtools.config.json) y deja en el layout sólo `nombre`.
 * En el panel los componentes se muestran colapsados como `nombre(…)`; al
 * desplegarlos se editan las clases internas y el cambio afecta a TODOS los
 * elementos que usan el componente (vive en una única definición CSS).
 *
 * Contrato:
 *   nombre(px-6 py-2)   → crea/actualiza el @utility; el layout queda con `nombre`
 *   nombre()           → sólo colapsa (sin tocar el CSS)
 *   nombre(…)          → sólo colapsa (forma mostrada por el panel)
 *   nombre(eliminar)   → borra el @utility del CSS y quita la clase del elemento
 *   nombre(borrar|delete) → igual que eliminar
 *
 * Guardas: nombre válido [A-Za-z][A-Za-z0-9_-]{0,63} (sin dos puntos: las variantes
 * van fuera, hover:nombre), sin paréntesis anidados ni sueltos, sin comillas ni
 * {, }, ;, <, >, &, \ dentro del paréntesis, y un mismo nombre no puede aparecer
 * dos veces en la misma lista de clases.
 */

const TOKEN_RE_SRC = '([A-Za-z][A-Za-z0-9_-]*)\\(([^()]*)\\)';
const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const DELETE_WORDS = new Set(['eliminar', 'borrar', 'delete']);
const ELLIPSIS_RE = /^(…|\.\.\.)$/;
const FORBIDDEN_INNER_RE = /["'<>&{};\\]/;

/**
 * Trocea una cadena de clases detectando tokens `nombre(...)`.
 * Devuelve { error } o { layoutTokens, ops }:
 *   layoutTokens — tokens para el atributo class del layout (componentes colapsados a `nombre`;
 *                  los de acción 'delete' no van al layout: se quita la clase)
 *   ops — [{ name, action: 'upsert'|'delete'|'collapsed', classes? }]
 */
function parseComponentTokens(input) {
  const text = String(input || '');
  const re = new RegExp(TOKEN_RE_SRC, 'g');
  const layoutTokens = [];
  const ops = [];
  const seen = new Set();
  let last = 0;
  let m;

  const pushGap = (gap) => {
    if (/[()]/.test(gap)) {
      return `Paréntesis sueltos en las clases ("${gap.trim().slice(0, 40)}"). Usa nombre(clases) o quítalos.`;
    }
    for (const t of gap.split(/\s+/)) if (t) layoutTokens.push(t);
    return null;
  };

  while ((m = re.exec(text)) !== null) {
    const gapErr = pushGap(text.slice(last, m.index));
    if (gapErr) return { error: gapErr };
    last = m.index + m[0].length;
    const name = m[1];
    const innerRaw = m[2];
    const inner = innerRaw.trim();
    if (m.index > 0 && text[m.index - 1] === ':') {
      return { error: `Las variantes van fuera del paréntesis: escribe hover:${name} sin clases dentro (hover:${name}(…) no está soportado)` };
    }
    if (!NAME_RE.test(name)) return { error: `Nombre de componente inválido: "${name}"` };
    if (seen.has(name)) return { error: `El componente "${name}" aparece más de una vez en la misma lista de clases` };
    seen.add(name);
    if (inner === '' || ELLIPSIS_RE.test(inner)) {
      ops.push({ name, action: 'collapsed' });
      layoutTokens.push(name);
    } else if (DELETE_WORDS.has(inner.toLowerCase())) {
      ops.push({ name, action: 'delete' });
      // no se añade a layoutTokens: la clase se quita del elemento
    } else {
      if (FORBIDDEN_INNER_RE.test(innerRaw)) {
        return { error: `Clases inválidas dentro de ${name}(…): no se admiten comillas, <, >, &, {, }, ; ni \\` };
      }
      const classes = inner.split(/\s+/).filter(Boolean);
      if (!classes.length) {
        ops.push({ name, action: 'collapsed' });
        layoutTokens.push(name);
      } else {
        ops.push({ name, action: 'upsert', classes: classes.join(' ') });
        layoutTokens.push(name);
      }
    }
  }
  const tailErr = pushGap(text.slice(last));
  if (tailErr) return { error: tailErr };
  return { layoutTokens, ops };
}

/** Bloques `@utility nombre { … }` del CSS con matching de llaves. */
function findUtilityBlocks(css) {
  const out = [];
  const re = /@utility\s+([A-Za-z][A-Za-z0-9_-]*)\s*\{/g;
  let m;
  css = String(css || '');
  while ((m = re.exec(css)) !== null) {
    const open = m.index + m[0].length - 1; // posición de '{'
    let depth = 1;
    let i = open + 1;
    while (i < css.length && depth > 0) {
      const ch = css[i];
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      i++;
    }
    if (depth !== 0) continue; // bloque desbalanceado: se ignora
    out.push({ name: m[1], start: m.index, end: i, body: css.slice(open + 1, i - 1) });
  }
  return out;
}

/** Lista los componentes definidos: [{ name, classes }] (clases leídas del @apply). */
function listComponents(css) {
  return findUtilityBlocks(css).map(b => ({
    name: b.name,
    classes: [...b.body.matchAll(/@apply\s+([^;]+);/g)].map(a => a[1].trim()).filter(Boolean).join(' ')
  }));
}

/** Crea o reemplaza el bloque `@utility name` con `@apply classes;`. Devuelve { css, created }. */
function upsertComponent(css, name, classes) {
  css = String(css || '');
  const block = findUtilityBlocks(css).find(b => b.name === name);
  const newBlock = `@utility ${name} {\n  @apply ${classes};\n}`;
  if (block) {
    return { css: css.slice(0, block.start) + newBlock + css.slice(block.end), created: false };
  }
  let prefix = css;
  if (prefix.length && !prefix.endsWith('\n')) prefix += '\n';
  if (prefix.length) prefix += '\n';
  return { css: prefix + newBlock + '\n', created: true };
}

/** Borra el bloque `@utility name` completo. Devuelve { found, css }. */
function removeComponent(css, name) {
  css = String(css || '');
  const block = findUtilityBlocks(css).find(b => b.name === name);
  if (!block) return { found: false, css };
  let out = css.slice(0, block.start) + css.slice(block.end);
  out = out.replace(/\n{3,}/g, '\n\n'); // colapsa el hueco que deja el bloque
  return { found: true, css: out };
}

/** true si las llaves del CSS están balanceadas. */
function bracesBalanced(css) {
  let depth = 0;
  for (const ch of String(css || '')) {
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    if (depth < 0) return false;
  }
  return depth === 0;
}

/**
 * v0.13.11 (issue #3): versión de tailwindcss instalada en el proyecto
 * (lee <root>/node_modules/tailwindcss/package.json; root = dirname(layoutsDir)).
 * Devuelve el string de versión o null si no está instalado.
 */
function detectTailwindVersion(projectRoot) {
  try {
    const pkg = JSON.parse(require('fs').readFileSync(
      require('path').join(String(projectRoot), 'node_modules', 'tailwindcss', 'package.json'), 'utf8'));
    return pkg.version || null;
  } catch {
    return null;
  }
}

/**
 * ¿La versión de Tailwind soporta `@apply` dentro de `@utility`?
 * Fix upstream tailwindlabs/tailwindcss#14144 landed en 4.0.0-alpha.20 → cualquier
 * 4.x estable lo soporta (verificado E2E con @tailwindcss/cli 4.3.5: `.tarjeta`
 * sale en el build estático con --minify). Devuelve true/false, o null si desconocida.
 */
function supportsApplyInUtility(version) {
  if (!version) return null;
  const m = String(version).match(/^(\d+)\.(\d+)\.(\d+)(?:-alpha\.(\d+))?/);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  if (major < 4) return false;
  if (major > 4) return true;
  if (minor > 0) return true;
  if (m[4] !== undefined) return Number(m[4]) >= 20; // 4.0.0-alpha.N
  return true; // 4.0.0 estable
}

/** Cuántas veces aparece `name` como token entero en atributos class del HTML. */
function countClassUsageInHtml(html, name) {
  let count = 0;
  const re = /class\s*=\s*"([^"]*)"|class\s*=\s*'([^']*)'/g;
  let m;
  while ((m = re.exec(String(html || ''))) !== null) {
    const val = m[1] !== undefined ? m[1] : m[2];
    for (const t of val.split(/\s+/)) if (t === name) count++;
  }
  return count;
}

module.exports = {
  parseComponentTokens,
  findUtilityBlocks,
  listComponents,
  upsertComponent,
  removeComponent,
  bracesBalanced,
  countClassUsageInHtml,
  detectTailwindVersion,
  supportsApplyInUtility,
  DELETE_WORDS
};
