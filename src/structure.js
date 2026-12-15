/**
 * structure.js — openhugo-devtools
 *
 * Lector/editor de la ESTRUCTURA de la web por secciones en formato Emmet
 * enriquecido "limpio" (v0.9.x). Reglas de la vista:
 *
 *   - CERO llaves {}: el contenido de un elemento siempre va con = pegado al tag.
 *       h1=titulo            → {{ .Params.titulo }}  (+ clave autoinsertada en el .md)
 *       h1=hero.titulo       → {{ $hero.titulo }}   (plantilla literal; el $ se quita en
 *                            la vista y se restaura al expandir usando las variables
 *                            locales declaradas en el layout: {{ $hero := … }})
 *       div=range hero.botones → {{ range $hero.botones }} ;  =end → {{ end }}
 *       a[href=.url]         → href="{{ .url }}"
 *   - El texto hardcodeado del layout se migra solo a una variable del .md:
 *     <h2>Título</h2>  →  h2=titulo  →  {{ .Params.titulo }} + titulo = "Título" en el .md
 *   - `---` en línea aparte separa secciones nuevas (raíces con data-dv nuevo).
 *   - Los data-dv nunca se muestran; al aplicar se re-inyectan por matching.
 *   - La vista va indentada (árbol); el pre-procesador aplasta los saltos antes de emmet.
 *
 * Round-trip: layout HTML ──serializeRoot──▶ emmet limpio ──(edición)──▶ /structure-apply
 * ──preprocess (placeholders)──▶ emmet ──postprocess──▶ HTML con plantillas exactas.
 */

const path = require('path');
const cheerio = require('cheerio');
const { parse: parseToml } = require('smol-toml');
const { splitFrontmatter } = require('./content.js');

const DV_ATTR = 'data-dv';

const VAR_PH_PREFIX = '__DV_VAR_';
const VAR_PH_RE = /__DV_VAR_([A-Za-z_][\w.-]*)__/g;
const TPL_PH_RE = /__DV_TPL_(\d+)__/g;
const TPL_RE = /\{\{-?\s*([^{}]+?)\s*-?\}\}/g;

const DEFAULT_VAR_ALIASES = { title: '.Title', content: '.Content' };

// keywords de Hugo que no llevan $ al reconstruir la plantilla
const HUGO_KW = new Set(['range', 'if', 'with', 'end', 'else', 'block', 'define', 'partial', 'template', 'in', 'and', 'or', 'not']);

/* ------------------------------------------------------------------ */
/* Escapes Emmet (solo para nombres/atributos; el contenido va con =)  */
/* ------------------------------------------------------------------ */

const EMMET_SPECIAL = '\\.#[](){}*+^>:= "\'\t\n';

function escapeEmmetName(s) {
  let out = '';
  for (const ch of String(s)) out += EMMET_SPECIAL.includes(ch) ? '\\' + ch : ch;
  return out;
}

/* ------------------------------------------------------------------ */
/* Variables locales Hugo ($hero) ⇄ sin $ en la vista                  */
/* ------------------------------------------------------------------ */

/** $hero.titulo → hero.titulo (si hero es variable local del layout) */
function stripLocalDollar(expr, localVars) {
  const lv = localVars || [];
  return String(expr).replace(/\$([A-Za-z_]\w*)/g, (m, name) => lv.includes(name) ? name : '$' + name);
}

/** hero.titulo → $hero.titulo (si hero es var local); keywords y .campo tal cual */
function restoreLocalDollar(expr, localVars) {
  const lv = localVars || [];
  return String(expr).replace(/(^|[\s(|])((?:[A-Za-z_]\w*)(?:\.[\w-]+)*)/g, (m, pre, tok) => {
    if (HUGO_KW.has(tok)) return m;
    const root = tok.split('.')[0];
    if (lv.includes(root)) return pre + '$' + tok;
    return m;
  });
}

/* ------------------------------------------------------------------ */
/* Variables Hugo: {{ .Params.x }} / alias ⇄ =x ; texto literal → =slug */
/* ------------------------------------------------------------------ */

function invertAliases(aliases) {
  const inv = {};
  for (const [name, expr] of Object.entries(aliases || {})) inv[expr] = name;
  return inv;
}

/** expr de plantilla ('.Params.sub', '.Params.banda.titulo', '.Title', …) → nombre de variable, o null. */
function tplToVar(expr, invAliases) {
  const e = String(expr).trim();
  if (invAliases[e]) return invAliases[e];
  const m = e.match(/^\.Params\.([A-Za-z_][\w]*(?:\.[\w-]+)*)$/);
  if (m) return m[1];
  return null;
}

/** slug único para texto hardcodeado: "Título de la sección" → titulo_de_la_seccion */
function slugify(s, used) {
  const base = String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'texto';
  let name = base, k = 2;
  while (used.has(name)) { name = base + '_' + k; k++; }
  used.add(name);
  return name;
}

/**
 * Pre-procesa la abreviatura (vista limpia, sin llaves):
 * - `=expr` en contenido → placeholder: ident simple → __DV_VAR_x__ (al .md);
 *   cualquier otra cosa → __DV_TPL_i__ (plantilla literal, sin $ en vars locales).
 * - `=expr` en atributo (k=expr) → ident simple → var; empieza con . o $ → plantilla;
 *   si no → valor literal del atributo (href=/x/).
 * - cualquier { o } lanza error (cero llaves en la vista).
 * - los saltos de línea fuera de atributos se aplastan (emmet no los admite).
 * Devuelve { abbr, vars, tpls }.
 */
function preprocessAbbreviation(abbr, localVars) {
  const lv = localVars || [];
  const vars = [];
  const tpls = [];
  let out = '';
  let i = 0;
  const n = abbr.length;
  let inAttr = false;
  const IDENT = /^[A-Za-z_][\w-]*$/;
  const IDENT_PATH = /^[A-Za-z_][\w]*(?:\.[\w-]+)*$/;
  while (i < n) {
    const c = abbr[i];
    if (c === '{' || c === '}') {
      throw new Error('Sin llaves {}: el contenido va con =nombre (variable del .md) o =expr (plantilla Hugo) pegado al elemento');
    }
    if (!inAttr && c === '[') { inAttr = true; out += c; i++; continue; }
    if (inAttr && c === ']') { inAttr = false; out += c; i++; continue; }
    if (c === '\n' || c === '\r') { i++; while (i < n && (abbr[i] === ' ' || abbr[i] === '\t')) i++; continue; }
    if (c === '=') {
      if (inAttr) {
        const nx = abbr[i + 1];
        if (nx === '=') {
          // k==var (o k==grupo.var) → variable del .md en el atributo
          const m = abbr.slice(i + 2).match(/^[A-Za-z_][\w]*(?:\.[\w-]+)*/);
          if (m) {
            vars.push(m[0]);
            out += '==' + VAR_PH_PREFIX + m[0] + '__';
            i += 2 + m[0].length;
            continue;
          }
        }
        if (nx === '.' || nx === '$') {
          // k=.expr / k=$expr → plantilla Hugo en el atributo
          const m = abbr.slice(i + 1).match(/^[^\s\]]+/);
          const expr = m ? m[0] : '';
          tpls.push(expr);
          out += '=' + '__DV_TPL_' + (tpls.length - 1) + '__';
          i += 1 + expr.length;
          continue;
        }
        out += c; i++; continue; // valor literal del atributo (href=/x/, type=checkbox)
      }
      // contenido del elemento: leer hasta operador emmet, salto de línea o fin.
      // El placeholder va como texto {…} en el string INTERNO (emmet no admite = en
      // tags); en la vista no hay llaves porque esto ocurre después de ella.
      const m = abbr.slice(i + 1).match(/^[^>+()[\]{}\n\r]*/);
      const expr = (m ? m[0] : '').trim();
      if (!expr) throw new Error('= vacío: escribe =nombre (variable del .md) o =expr (plantilla)');
      // Regla: ident simple no keyword → var del .md; camino con puntos cuya raíz NO es
      // var local (banda.titulo) → var anidada del .md (.Params.banda.titulo); si empieza
      // con . o $, o es keyword/con espacios → plantilla literal {{ expr }}
      const root = expr.split('.')[0];
      if (IDENT_PATH.test(expr) && !HUGO_KW.has(expr) && (expr.includes('.') ? !lv.includes(root) : true)) {
        vars.push(expr);
        out += '{' + VAR_PH_PREFIX + expr + '__}';
      } else {
        tpls.push(expr);
        out += '{__DV_TPL_' + (tpls.length - 1) + '__}';
      }
      i += 1 + (m ? m[0].length : 0);
      continue;
    }
    out += c;
    i++;
  }
  return { abbr: out, vars, tpls };
}

/** Vuelve a poner las plantillas: __DV_VAR_x__ → {{ .Params.x }} (o alias);
 *  __DV_TPL_i__ → {{ expr }} restaurando los $ de las variables locales. */
function postprocessHtml(html, aliases, tpls, localVars) {
  return String(html)
    .replace(TPL_PH_RE, (m, i) => {
      const expr = tpls && tpls[Number(i)];
      return expr === undefined ? m : '{{ ' + restoreLocalDollar(expr, localVars) + ' }}';
    })
    .replace(VAR_PH_RE, (m, name) => '{{ ' + ((aliases && aliases[name]) || ('.Params.' + name)) + ' }}');
}

/* ------------------------------------------------------------------ */
/* Serialización AST → emmet limpio                                    */
/* ------------------------------------------------------------------ */

/**
 * Raíz de la "sección" del elemento: ancestro más cercano (incluido él)
 * que sea <section>/<article>; si no hay, el más cercano con data-dv;
 * si no, el propio elemento.
 */
function findSectionRoot(node) {
  let cur = node;
  while (cur && cur.type === 'tag') {
    if (cur.tagName === 'section' || cur.tagName === 'article') return cur;
    cur = cur.parent;
  }
  cur = node;
  while (cur && cur.type === 'tag') {
    if ((cur.attribs || {})[DV_ATTR]) return cur;
    cur = cur.parent;
  }
  return node;
}

/** Valor de atributo: plantilla → =expr (sin {{ }} ni $); texto → "literal". */
function serializeAttrValue(v, invAliases, allowVars, localVars) {
  const tpl = String(v).match(/^\s*(\{\{-?\s*[^{}]+?\s*-?\}\})\s*$/);
  if (tpl) {
    const expr = tpl[1].replace(/^\{\{-?\s*|\s*-?\}\}$/g, '');
    if (allowVars) {
      const name = tplToVar(expr, invAliases);
      if (name) return '=' + name;
    }
    return '=' + stripLocalDollar(expr, localVars);
  }
  // texto literal en atributo (alt, title…): se queda con comillas
  return '"' + String(v).replace(/"/g, '&quot;') + '"';
}

/**
 * Texto de un nodo → { kind:'var', name, literal? } | { kind:'expr', value } | { kind:'empty' }.
 * - solo plantillas {{…}} → expr sin llaves (o =var si es .Params.x/alias y allowVars)
 * - texto literal → variable nueva del .md (slug), con literal=texto como valor inicial
 */
function serializeText(data, invAliases, allowVars, localVars, ctx) {
  const raw = String(data);
  if (!raw.trim()) return { kind: 'empty' };
  const t = raw.trim();
  // ¿solo plantillas? (una o varias, sin texto literal entre medias)
  const stripped = t.replace(TPL_RE, '');
  if (!stripped.trim()) {
    const matches = [...t.matchAll(TPL_RE)].map(m => m[1]);
    if (matches.length === 1 && allowVars) {
      const name = tplToVar(matches[0], invAliases);
      if (name) return { kind: 'var', name };
    }
    return { kind: 'expr', value: stripLocalDollar(matches.join(' '), localVars) };
  }
  // hay texto literal → se migra a una variable del .md con el texto como valor inicial
  const name = slugify(t, ctx.usedSlugs);
  ctx.literalVars[name] = t;
  return { kind: 'var', name, literal: t };
}

/** Items (texto/elemento) tras `>`: PLANO, una línea (el usuario prefiere sin indent). */
function serializeSequence(items, opts, depth) {
  const d = depth || 0;
  // Vista indentada: 2 espacios por nivel, TODOS los items en línea nueva
  // (el primero sin operador, pegado al '>' del padre tras aplastar; los
  // hermanos con '+'), así los elementos del mismo nivel quedan en la misma
  // columna. Al aplicar, el preprocesador aplasta los saltos.
  const nl = '\n' + '  '.repeat(d);
  const visible = items.filter(it => it.el || (it.text && it.text.kind !== 'empty'));
  const pureEls = items.every(i => i.el);
  if (pureEls && !opts.withDv) {
    const parts = items.map(i => serializeElement(i.el, opts, d));
    const out = [];
    let i = 0;
    while (i < parts.length) {
      let j = i;
      while (j + 1 < parts.length && parts[j + 1] === parts[i]) j++;
      const count = j - i + 1;
      const isLast = j === parts.length - 1;
      // En Emmet el "+" se engancha al último tag creado. Paréntesis sólo en
      // el hermano que tiene descendencia (">" en su serialización) y NO es
      // el último del grupo (o se repite con *N): si no, el "+" siguiente se
      // colaría dentro de él (`section>div>c+p` mete el p dentro del div).
      // Resto de hermanos van sueltos: `div>h2+p` ya es h2 y p dentro del div.
      const needsPar = parts[i].includes('>') && (count > 1 || !isLast);
      const part = needsPar ? '(' + parts[i] + ')' : parts[i];
      out.push(count > 1 ? part + '*' + count : part);
      i = j + 1;
    }
    return nl + out.join(nl + '+');
  }
  // mixto texto/elemento: paréntesis en los elementos salvo en el último item
  // visible (un "=" o "+" después se engancharía dentro si no); el texto va
  // pegado con '=' al elemento anterior
  let body = '';
  let needPlus = false;
  let vi = -1;
  const lastVi = visible.length - 1;
  for (const it of items) {
    if (it.el) {
      vi++;
      const open = vi < lastVi ? '(' : '';
      const close = vi < lastVi ? ')' : '';
      body += (needPlus ? nl + '+' : nl) + open + serializeElement(it.el, opts, d) + close;
      needPlus = true;
    } else if (it.text && it.text.kind !== 'empty') {
      body += '=' + (it.text.kind === 'var' ? it.text.name : it.text.value);
    }
  }
  return body;
}

function serializeElement(el, opts, depth) {
  if (!el || el.type !== 'tag') return '';
  const at = el.attribs || {};
  let s = el.tagName;
  if (at.id) s += '#' + escapeEmmetName(at.id);
  const classIsTpl = /\{\{/.test(String(at.class || ''));
  if (at.class && !classIsTpl && opts.showClasses !== false) {
    for (const c of String(at.class).trim().split(/\s+/)) if (c) s += '.' + escapeEmmetName(c);
  }
  // dentro de {{ range }} .Params/alias son del item, no del .md → no convertir a =var
  const inRange = !!(opts.rangeCheck && el.sourceCodeLocation && opts.rangeCheck(el));
  const allowVars = !inRange;
  const attrs = [];
  if (opts.withDv && at[DV_ATTR]) attrs.push(DV_ATTR + '=' + at[DV_ATTR]);
  for (const k of Object.keys(at)) {
    if (k === 'id' || k === DV_ATTR) continue;
    if (k === 'class' && !classIsTpl) continue;
    attrs.push(k + serializeAttrValue(at[k], opts.invAliases, allowVars, opts.localVars));
  }
  if (attrs.length) s += '[' + attrs.join(' ') + ']';

  const kids = el.children || [];
  if (kids.some(c => c.type === 'comment')) opts.hasHtmlComments = true;

  // items en ORDEN: bloques de texto con contenido y elementos (intercalado fiel)
  const ctx = opts.ctx;
  const items = [];
  let buf = '';
  for (const c of kids) {
    if (c.type === 'text') buf += c.data;
    else if (c.type === 'tag') {
      if (buf.trim()) items.push({ text: serializeText(buf, opts.invAliases, allowVars, opts.localVars, ctx) });
      buf = '';
      items.push({ el: c });
    }
  }
  if (buf.trim()) items.push({ text: serializeText(buf, opts.invAliases, allowVars, opts.localVars, ctx) });

  const firstEl = items.findIndex(i => i.el);
  if (firstEl === -1) {
    const t = items.length ? items[0].text : { kind: 'empty' };
    if (t.kind === 'var') return s + '=' + t.name;
    if (t.kind === 'expr') return s + '=' + t.value;
    return s;
  }

  let out = s;
  // contenido inicial (antes del primer hijo): =expr pegado al tag
  const before = items.slice(0, firstEl).map(i => i.text).filter(t => t.kind !== 'empty');
  if (before.length) out += '=' + before.map(b => b.kind === 'var' ? b.name : b.value).join(' ');

  out += '>' + serializeSequence(items.slice(firstEl), opts, (depth || 0) + 1);
  return out;
}

/** Número total de clases del subárbol (para "clases (N)" en la UI). */
function countClasses(el) {
  if (!el || el.type !== 'tag') return 0;
  let n = 0;
  const cls = (el.attribs && el.attribs.class) || '';
  if (!/\{\{/.test(cls)) n += cls.trim() ? cls.trim().split(/\s+/).length : 0;
  for (const c of el.children || []) if (c.type === 'tag') n += countClasses(c);
  return n;
}

/**
 * Serializa el nodo raíz a emmet limpio.
 * opts: { showClasses, rangeCheck, localVars }
 * → { abbreviation, internalAbbreviation, hasHtmlComments, classCount, literalVars }
 */
function serializeRoot(rootEl, aliases, opts) {
  const showClasses = !!(opts && opts.showClasses === true); // limpia por defecto
  const inv = invertAliases(aliases);
  const mk = (withDv, sc) => ({ withDv, showClasses: sc, invAliases: inv, hasHtmlComments: false, rangeCheck: opts && opts.rangeCheck, localVars: (opts && opts.localVars) || [], ctx: { usedSlugs: new Set(), literalVars: {} } });
  const optsVisible = mk(false, showClasses);
  const optsInternal = mk(true, true);
  return {
    abbreviation: serializeElement(rootEl, optsVisible, 0),
    internalAbbreviation: serializeElement(rootEl, optsInternal, 0),
    hasHtmlComments: optsVisible.hasHtmlComments || optsInternal.hasHtmlComments,
    classCount: countClasses(rootEl),
    literalVars: { ...optsVisible.ctx.literalVars, ...optsInternal.ctx.literalVars }
  };
}

/* ------------------------------------------------------------------ */
/* `---` separa secciones                                              */
/* ------------------------------------------------------------------ */

function splitSections(text) {
  const segs = [[]];
  for (const ln of String(text).split(/\r?\n/)) {
    if (ln.trim() === '---') segs.push([]);
    else segs[segs.length - 1].push(ln);
  }
  return segs.map(a => a.join('\n').trim()).filter(s => s.length > 0);
}

/* ------------------------------------------------------------------ */
/* Matching de data-dv y class (nunca se muestran, pero se conservan)  */
/* ------------------------------------------------------------------ */

function textOf(el) {
  return ((el.children || []).filter(c => c.type === 'text').map(c => c.data).join('') || '').trim();
}

/**
 * Inyecta data-dv y class en el HTML nuevo haciendo matching con el subárbol viejo:
 * - la primera raíz hereda SIEMPRE data-dv y (si no trae) class de la raíz vieja;
 * - los hijos se emparejan por tag, puntuando +2 si el id coincide y +1 si el
 *   contenido de texto coincide;
 * - si el nodo nuevo no trae class, hereda la del viejo; si trae, se respeta;
 * - las raíces tras `---` (opts.assignNewRoots) reciben el siguiente data-dv libre.
 */
function matchDvIntoFragment(newHtml, oldRootHtml, firstDv, opts) {
  const $n = cheerio.load(newHtml, { xmlMode: false, decodeEntities: false }, false);
  const $o = cheerio.load(oldRootHtml, { xmlMode: false, decodeEntities: false }, false);
  const oldRoots = $o.root().children().toArray().filter(e => e.type === 'tag');
  const newRoots = $n.root().children().toArray().filter(e => e.type === 'tag');
  const oldRoot = oldRoots[0] || null;
  const usedDv = new Set();
  const dvRe = /data-dv\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = dvRe.exec(oldRootHtml)) !== null) usedDv.add(m[1] !== undefined ? m[1] : m[2]);
  let next = parseInt(firstDv, 10);
  if (!Number.isFinite(next)) next = 1;
  const assigned = [];
  function claimDv() {
    while (usedDv.has(String(next))) next++;
    const v = String(next);
    usedDv.add(v);
    next++;
    assigned.push(v);
    return v;
  }
  function inherit(o, n, force) {
    n.attribs = n.attribs || {};
    const oAt = o.attribs || {};
    if (force || (o.tagName === n.tagName && String(oAt.id || '') === String((n.attribs || {}).id || ''))) {
      if (oAt[DV_ATTR] && !n.attribs[DV_ATTR]) n.attribs[DV_ATTR] = oAt[DV_ATTR];
      if (oAt.class && !n.attribs.class) n.attribs.class = oAt.class;
    }
  }
  function matchNode(o, n, inheritRoot) {
    n.attribs = n.attribs || {};
    inherit(o, n, inheritRoot);
    const oKids = (o.children || []).filter(c => c.type === 'tag');
    const nKids = (n.children || []).filter(c => c.type === 'tag');
    const used = new Set();
    for (const nk of nKids) {
      let best = -1, bestScore = -1;
      const nId = (nk.attribs || {}).id || '';
      const nText = textOf(nk);
      for (let i = 0; i < oKids.length; i++) {
        if (used.has(i) || oKids[i].tagName !== nk.tagName) continue;
        let score = 0;
        const oId = (oKids[i].attribs || {}).id || '';
        if (oId && oId === nId) score += 2;
        const oText = textOf(oKids[i]);
        if (oText && oText === nText) score += 1;
        if (score > bestScore) { bestScore = score; best = i; }
      }
      if (best !== -1) { used.add(best); matchNode(oKids[best], nk, false); }
    }
  }
  if (oldRoot && newRoots.length) matchNode(oldRoot, newRoots[0], true);
  if (opts && opts.assignNewRoots) {
    for (let i = 1; i < newRoots.length; i++) {
      newRoots[i].attribs = newRoots[i].attribs || {};
      if (!newRoots[i].attribs[DV_ATTR]) newRoots[i].attribs[DV_ATTR] = claimDv();
    }
  }
  return { html: $n.html(), assigned };
}

/* ------------------------------------------------------------------ */
/* Guardas de plantillas                                               */
/* ------------------------------------------------------------------ */

function stripHugoCommentsLocal(s) {
  return String(s).replace(/\{\{-?\s*\/\*[\s\S]*?\*\/-?\}\}/g, '');
}

function tplCounts(s) {
  const t = stripHugoCommentsLocal(s);
  return {
    open: (t.match(/\{\{/g) || []).length,
    close: (t.match(/\}\}/g) || []).length,
    blockDelta: (t.match(/\{\{-?\s*(range|if|with|block|define)\b/g) || []).length
      - (t.match(/\{\{-?\s*end\s*-?\}\}/g) || []).length
  };
}

function templatesBalanced(s) {
  const t = stripHugoCommentsLocal(s);
  const c = tplCounts(t);
  if (c.open !== c.close || c.blockDelta !== 0) return false;
  const re = /\{\{-?\s*(range|if|with|block|define)\b|\{\{-?\s*end\s*-?\}\}/g;
  let depth = 0, m;
  while ((m = re.exec(t)) !== null) {
    if (m[1]) depth++;
    else { depth--; if (depth < 0) return false; }
  }
  return depth === 0;
}

/* ------------------------------------------------------------------ */
/* Autoinsert de variables en el .md de content/                       */
/* ------------------------------------------------------------------ */

const RESERVED_FM_KEYS = new Set(['title', 'description', 'date', 'draft', 'slug', 'url', 'layout', 'type', 'weight', 'aliases', 'tags', 'categories']);

function tomlStr(v) {
  return '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n') + '"';
}

/**
 * Inserta las claves que faltan en el frontmatter del .md. Valor inicial =
 * initialValues[key] (texto literal migrado) o el propio nombre.
 * Inserción quirúrgica tras la línea de apertura (antes de tablas [params.…]).
 * mdText = null → crea el archivo con draft = true.
 */
function insertVarsIntoMarkdown(mdText, varNames, aliases, target, initialValues) {
  const existed = mdText != null;
  const slug = path.basename(target.rel, '.md').replace(/^_/, '') || 'pagina';
  const entries = [];
  const seen = new Set();
  for (const name of varNames || []) {
    if (seen.has(name)) continue;
    seen.add(name);
    const alias = (aliases || {})[name];
    if (alias === '.Content') continue;
    entries.push({ name, key: alias === '.Title' ? 'title' : name, value: (initialValues && initialValues[name]) || name });
  }
  const base = { created: false, existed, abs: target.abs, rel: target.rel };
  if (!existed) {
    const lines = ['+++', `title = '${slug}'`, 'draft = true'];
    for (const e of entries) lines.push(`${e.key} = ${tomlStr(e.value)}`);
    lines.push('+++', '', '');
    return { ok: true, md: lines.join('\n'), inserted: entries.map(e => e.key), unused: [], ...base, created: true };
  }
  const { fm, body } = splitFrontmatter(mdText);
  if (!fm) {
    const lines = ['+++', `title = '${slug}'`];
    for (const e of entries) lines.push(`${e.key} = ${tomlStr(e.value)}`);
    lines.push('+++', '', body.replace(/^\n+/, ''));
    return { ok: true, md: lines.join('\n'), inserted: entries.map(e => e.key), unused: [], ...base };
  }
  if (fm.delim === '+++') {
    let obj;
    try { obj = parseToml(fm.body); } catch (err) {
      return { ok: false, error: 'frontmatter TOML roto: ' + String(err.message).split('\n')[0] };
    }
    // ¿existe la clave? (navega el path: banda.titulo → obj.banda.titulo)
    const hasKey = (key) => key.split('.').reduce((o, k) => (o && typeof o === 'object') ? o[k] : undefined, obj) !== undefined;
    const toInsert = entries.filter(e => !hasKey(e.key));
    const usedKeys = new Set(entries.map(e => e.key.split('.')[0]));
    const unused = Object.keys(obj).filter(k => !usedKeys.has(k) && !RESERVED_FM_KEYS.has(k) && typeof obj[k] !== 'object');
    if (!toInsert.length) return { ok: true, md: mdText, inserted: [], unused, ...base };
    const at = mdText.indexOf('\n') + 1;
    // clave punteada (banda.titulo) → línea "banda.titulo = …" en la raíz (antes de tablas): TOML la convierte en anidada
    const lines = toInsert.map(e => `${e.key} = ${tomlStr(e.value)}`).join('\n') + '\n';
    return { ok: true, md: mdText.slice(0, at) + lines + mdText.slice(at), inserted: toInsert.map(e => e.key), unused, ...base };
  }
  // YAML (---)
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const toInsert = entries.filter(e => !new RegExp('^' + esc(e.key) + '\\s*:', 'm').test(fm.body));
  if (!toInsert.length) return { ok: true, md: mdText, inserted: [], unused: [], ...base };
  const at = mdText.indexOf('\n') + 1;
  const lines = toInsert.map(e => `${e.key}: ${tomlStr(e.value)}`).join('\n') + '\n';
  return { ok: true, md: mdText.slice(0, at) + lines + mdText.slice(at), inserted: toInsert.map(e => e.key), unused: [], ...base };
}

module.exports = {
  DV_ATTR,
  DEFAULT_VAR_ALIASES,
  VAR_PH_RE,
  preprocessAbbreviation,
  postprocessHtml,
  stripLocalDollar,
  restoreLocalDollar,
  findSectionRoot,
  serializeRoot,
  serializeElement,
  countClasses,
  splitSections,
  matchDvIntoFragment,
  matchIntoFragment: matchDvIntoFragment,
  tplCounts,
  templatesBalanced,
  insertVarsIntoMarkdown
};
