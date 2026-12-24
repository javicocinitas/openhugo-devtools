/**
 * structure-html.js — openhugo-devtools (rama estructura-html, v0.14.0)
 *
 * Vista HTML PLANO de la sección (sin capa emmet al editar; ver PLAN-ESTRUCTURA.md).
 *
 * IMPORTANTE: no usamos el AST de parse5/cheerio para recorrer el layout porque
 * hace foster-parenting dentro de <table> (text/tags se mueven y sus
 * sourceCodeLocation quedan desfasados). Aquí hay un MINI-PARSER propio sobre el
 * texto crudo: stack de tags + "huecos" de texto entre ellos. 100% fiel a los
 * bytes del archivo (entidades, {{ … }}, atributos con comillas/paréntesis…).
 *
 *  - parseFragment(html, start, end): AST plano de tags/comentarios con offsets.
 *  - serializeRootHtml(rootEl info, html, opts): HTML plano indentado (2 espacios).
 *    Quita data-dv (siempre) y class (salvo showClasses o class con {{ … }}).
 *  - expandInlineEmmet(text, …): líneas sueltas que no son HTML ni {{ … }} son
 *    abreviaturas emmet (bloques nuevos) → se expanden con la librería emmet.
 *  - matchDvSplice(newHtml, oldRootHtml, firstDv, opts): re-inyecta data-dv/class
 *    en el HTML editado por matching con el subárbol viejo, con splices sobre el
 *    texto nuevo (si el startTag no se tocó → byte-idéntico).
 */

const {
  DV_ATTR,
  DEFAULT_VAR_ALIASES,
  preprocessAbbreviation,
  postprocessHtml,
  countClasses
} = require('./structure.js');
const { expandEmmet } = require('./emmet.js');

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

/* ------------------------------------------------------------------ */
/* Mini-parser sobre el texto crudo                                     */
/* ------------------------------------------------------------------ */

/** Fin del tag que empieza en lt (respeta comillas y {{ … }} dentro del tag). */
function findTagEnd(html, lt, end) {
  let i = lt + 1;
  let q = null;
  while (i < end) {
    const c = html[i];
    if (q) { if (c === q) q = null; i++; continue; }
    if (c === '"' || c === "'") { q = c; i++; continue; }
    if (c === '{' && html[i + 1] === '{') {
      const j = html.indexOf('}}', i + 2);
      i = j === -1 ? end : j + 2;
      continue;
    }
    if (c === '>') return i + 1;
    i++;
  }
  return end;
}

/** Atributos de un startTag: [{ name, start, end }] con offsets relatifs al startTag. */
function parseAttrs(tagText) {
  const m = tagText.match(/^<\s*([a-zA-Z][\w-]*)/);
  if (!m) return { name: '', attrs: [] };
  const name = m[1].toLowerCase();
  const attrs = [];
  const re = /([^\s=/>"']+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?/g;
  re.lastIndex = m[0].length;
  let am;
  while ((am = re.exec(tagText)) !== null) {
    if (am.index >= tagText.length - 1) break;
    attrs.push({ name: am[1].toLowerCase(), start: am.index, end: am.index + am[0].length });
    if (am[0].includes('>')) break;
  }
  return { name, attrs };
}

/**
 * Parsea html[start,end) a un AST plano: root.children = tags/comentarios con
 * offsets absolutos. Los text nodes no son nodos: el texto vive en los "huecos"
 * entre hijos (se lee con html.slice). Los tags void no esperan cierre; un cierre
 * </name> cierra el nodo abierto correspondiente (si lo hay).
 */
function parseFragment(html, start, end) {
  const root = { type: 'root', name: '#root', children: [], start, end };
  const stack = [root];
  let i = start;
  while (i < end) {
    const lt = html.indexOf('<', i);
    if (lt === -1 || lt >= end) break;
    if (html.startsWith('<!--', lt)) {
      const ce = html.indexOf('-->', lt + 4);
      const e = (ce === -1 ? end : ce + 3);
      stack[stack.length - 1].children.push({ type: 'comment', start: lt, end: Math.min(e, end) });
      i = Math.min(e, end);
      continue;
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const gt = html.indexOf('>', lt + 2);
      i = gt === -1 ? end : gt + 1;
      continue;
    }
    const gt = findTagEnd(html, lt, end);
    const tagText = html.slice(lt, gt);
    if (tagText.startsWith('</')) {
      const nm = (tagText.match(/^<\/\s*([a-zA-Z][\w-]*)/) || [])[1];
      if (nm) {
        const low = nm.toLowerCase();
        for (let s = stack.length - 1; s > 0; s--) {
          if (stack[s].name === low) {
            stack[s].endTagStart = lt;
            stack[s].endTagEnd = gt;
            stack[s].end = gt;
            stack.length = s;
            break;
          }
        }
      }
      i = gt;
      continue;
    }
    const { name, attrs } = parseAttrs(tagText);
    if (!name) { i = gt; continue; }
    const node = { type: 'tag', name, start: lt, tagEnd: gt, end: gt, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!VOID_TAGS.has(name)) stack.push(node);
    i = gt;
  }
  // los que quedaron abiertos: end = end del rango, sin endTag
  for (let s = 1; s < stack.length; s++) stack[s].end = end;
  return root;
}

/** Texto crudo de los huecos directos de un nodo (para el matching por contenido). */
function textOfParsed(node, html) {
  let t = '';
  let cursor = node.tagEnd != null ? node.tagEnd : node.start;
  for (const k of node.children || []) { t += html.slice(cursor, k.start); cursor = k.end; }
  t += html.slice(cursor, node.endTagStart != null ? node.endTagStart : node.end);
  return t.trim();
}

/** Valor crudo de un atributo del nodo (texto del startTag). */
function attrValueParsed(node, html, name) {
  const a = (node.attrs || []).find(x => x.name === name);
  if (!a) return null;
  return html.slice(node.start + a.start, node.start + a.end);
}

/* ------------------------------------------------------------------ */
/* Serialización → HTML plano indentado                                 */
/* ------------------------------------------------------------------ */

/**
 * startTag del nodo quitando los atributos que la vista oculta (data-dv siempre;
 * class salvo showClasses o class con plantilla {{ … }}). Devuelve el TEXTO.
 */
function stripStartTagAttrs(node, html, dropClass) {
  let text = html.slice(node.start, node.tagEnd);
  const drops = [];
  const dvA = (node.attrs || []).find(a => a.name === DV_ATTR);
  if (dvA) drops.push(dvA);
  const clsA = (node.attrs || []).find(a => a.name === 'class');
  if (dropClass && clsA) {
    const val = attrValueParsed(node, html, 'class') || '';
    if (!/\{\{/.test(val)) drops.push(clsA);
  }
  drops.sort((a, b) => b.start - a.start);
  for (const d of drops) {
    let s = d.start;
    const e = d.end;
    if (s > 0 && text[s - 1] === ' ') s--; // quita también el espacio previo
    text = text.slice(0, s) + text.slice(e);
  }
  return text;
}

function makeBuilder() {
  return {
    str: '',
    line(s) { this.str += (this.str ? '\n' : '') + s; },
    append(s) { this.str += s; }
  };
}

/**
 * Serializa un nodo. Respeta la adyacencia del original: si entre dos nodos no
 * había ni un espacio (hueco vacío), van en la MISMA línea (un salto añadiría un
 * espacio en el render); si había whitespace, va en línea nueva (el salto lo
 * sustituye). inline=true → el nodo va pegado a la línea actual.
 * v0.17.0 (rama estructura-fiel): `indent` conserva el whitespace original del
 * hueco previo (indentación real del archivo), para que la vista sirva el archivo
 * tal cual está escrito y el diff de un apply muestre sólo lo realmente editado
 * (antes se re-indentaba todo a 2 espacios y el diff salía todo en rojo/verde).
 */
function serializeNode(node, html, opts, depth, b, inline, indent) {
  const ind = inline ? '' : (indent != null ? indent : '  '.repeat(depth));
  if (node.type === 'comment') {
    const t = html.slice(node.start, node.end);
    if (inline) b.append(t); else b.line(ind + t);
    return;
  }
  if (node.type !== 'tag') return;

  const startTag = stripStartTagAttrs(node, html, opts.showClasses !== true);
  const endTag = node.endTagEnd != null ? html.slice(node.endTagStart, node.endTagEnd) : null;
  const innerStart = node.tagEnd;
  const innerEnd = node.endTagStart != null ? node.endTagStart : node.end;
  const kids = node.children || [];

  if (inline) b.append(startTag); else b.line(ind + startTag);

  if (kids.length === 0) {
    // solo texto (o vacío): <tag>texto</tag> en la línea actual, texto crudo
    // colapsado a una línea pero conservando los espacios de los extremos
    const text = html.slice(innerStart, innerEnd);
    if (text.trim()) b.append(text.replace(/\s+/g, ' '));
    if (endTag) b.append(endTag);
    return;
  }

  // v0.17.0: whitespace tras el primer salto del hueco = indentación original de la línea
  const leadOf = (gap) => {
    const nl = gap.indexOf('\n');
    if (nl === -1) return null;
    const m = gap.slice(nl + 1).match(/^\s*/);
    return m ? m[0] : '';
  };
  let cursor = innerStart;
  let pendingInline = false; // el siguiente nodo va pegado (hueco vacío o texto sin ws final)
  for (const k of kids) {
    const gap = html.slice(cursor, k.start);
    const lead = leadOf(gap); // indentación original (v0.17.0); null si no hay salto
    if (gap.length === 0) {
      pendingInline = true;
    } else if (!gap.trim()) {
      pendingInline = false; // whitespace-only: el salto de línea lo sustituye
    } else {
      // hueco con texto: si empieza pegado al nodo anterior (sin ws) va en su
      // misma línea; si no, en línea propia. El nodo siguiente irá pegado solo
      // si el hueco no termina en whitespace.
      const startsWS = /^\s/.test(gap), endsWS = /\s$/.test(gap);
      if (!startsWS) b.append(gap.replace(/\s+/g, ' '));
      else b.line((lead != null ? lead : '  '.repeat(depth + 1)) + gap.trim().replace(/\s+/g, ' '));
      pendingInline = !endsWS;
    }
    serializeNode(k, html, opts, depth + 1, b, pendingInline, lead); // v0.17.0: conserva la indentación original (null → 2 espacios)
    pendingInline = false;
    cursor = k.end;
  }
  const tail = html.slice(cursor, innerEnd);
  if (tail.length === 0) pendingInline = true;
  else if (!tail.trim()) pendingInline = false;
  else {
    const startsWS = /^\s/.test(tail), endsWS = /\s$/.test(tail);
    const lead = leadOf(tail);
    if (!startsWS) b.append(tail.replace(/\s+/g, ' '));
    else b.line((lead != null ? lead : '  '.repeat(depth + 1)) + tail.trim().replace(/\s+/g, ' '));
    pendingInline = !endsWS;
  }

  if (endTag) {
    if (pendingInline) b.append(endTag); else b.line(ind + endTag);
  }
}

function hasHtmlCommentsDeep(node) {
  if (!node) return false;
  if (node.type === 'comment') return true;
  return (node.children || []).some(hasHtmlCommentsDeep);
}

/**
 * Serializa la sección a HTML plano.
 * rootInfo: { start, end } (offsets del nodo raíz en html) — p. ej. de cheerio.
 * Devuelve { html, classCount, hasHtmlComments }.
 */
function serializeRootHtml(rootInfo, html, opts) {
  const o = opts || {};
  const frag = parseFragment(html, rootInfo.start, rootInfo.end);
  const rootEl = frag.children.find(c => c.type === 'tag') || null;
  const b = makeBuilder();
  if (rootEl) serializeNode(rootEl, html, o, 0, b, false, ''); // v0.17.0: raíz sin indent
  return {
    html: b.str + '\n',
    classCount: rootEl ? countClassesCheerioish(rootEl, html) : 0,
    hasHtmlComments: hasHtmlCommentsDeep(frag)
  };
}

/** nº de clases del subárbol (cuenta los huecos/atributos class del mini-AST). */
function countClassesCheerioish(node, html) {
  if (!node) return 0;
  let n = 0;
  if (node.type === 'tag') {
    const cls = attrValueParsed(node, html, 'class') || '';
    const m = cls.match(/class\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]*))/);
    if (m && !/\{\{/.test(m[0])) {
      const v = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : m[4]);
      if (v && v.trim()) n = v.trim().split(/\s+/).length;
    }
  }
  for (const c of (node.children || [])) n += countClassesCheerioish(c, html);
  return n;
}

/* ------------------------------------------------------------------ */
/* Emmet inline (líneas sueltas dentro del HTML plano)                  */
/* ------------------------------------------------------------------ */

/** Línea emmet: no vacía, no empieza con '<' (tag/comentario HTML) y no es un bloque {{ … }}. */
function isEmmetLine(line) {
  const t = String(line).trim();
  if (!t) return false;
  if (t.startsWith('<')) return false;
  if (t.includes('{{')) return false;
  return true;
}

/**
 * Expande las líneas emmet del texto HTML plano. Devuelve { html, vars, expanded }.
 * Lanza Error con el nº de línea si una abreviatura falla.
 */
function expandInlineEmmet(text, localVars, aliases, snippets) {
  const lines = String(text).split('\n');
  const vars = [];
  const expanded = [];
  const out = lines.map((ln, i) => {
    if (!isEmmetLine(ln)) return ln;
    const indent = (ln.match(/^\s*/) || [''])[0];
    let pre;
    try {
      pre = preprocessAbbreviation(ln.trim(), localVars || []);
    } catch (err) {
      throw new Error(`Línea ${i + 1}: ${err.message}`);
    }
    let h;
    try {
      h = expandEmmet(pre.abbr, snippets);
    } catch (err) {
      throw new Error(`Línea ${i + 1}: abreviatura emmet inválida: ${String(err.message).split('\n')[0]}`);
    }
    h = postprocessHtml(h, aliases || DEFAULT_VAR_ALIASES, pre.tpls, localVars || []);
    if (!/href/i.test(pre.abbr)) h = h.replace(/<a\b([^>]*?)\shref=""(?=[^>]*>)/g, '<a$1');
    vars.push(...pre.vars);
    expanded.push(i + 1);
    return h.split('\n').map(l => (l.trim() ? indent + l : l)).join('\n');
  });
  return { html: out.join('\n'), vars, expanded };
}

/* ------------------------------------------------------------------ */
/* Matching data-dv / class por splice sobre el texto nuevo             */
/* ------------------------------------------------------------------ */

function dvValuesLocal(html) {
  const re = /data-dv\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  const out = [];
  let m;
  while ((m = re.exec(html)) !== null) out.push(m[1] !== undefined ? m[1] : m[2]);
  return out;
}

/** ¿Hay un bloque Hugo ({{ range }}/{{ if }}/{{ with }}/…) abierto antes de offset? (sobre texto plano) */
function inBlockAt(html, offset) {
  const re = /\{\{-?\s*(range|if|with|block|define)\b[\s\S]*?-?\}\}|\{\{-?\s*end\s*-?\}\}/g;
  let depth = 0, m;
  while ((m = re.exec(html)) !== null) {
    if (m.index >= offset) break;
    if (m[1]) depth++; else if (depth > 0) depth--;
  }
  return depth > 0;
}

/** Conjunto normalizado de plantillas {{ … }} de un texto (señal de identidad del nodo). */
function tplSetOf(text) {
  const s = new Set();
  const re = /\{\{-?[\s\S]*?-?\}\}/g;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) s.add(m[0].replace(/\s+/g, ' ').trim());
  return s;
}

/** Plantillas {{ … }} de TODO el contenido interno de un nodo (recursivo, no sólo huecos directos). */
function tplSetOfNode(node, html) {
  const inner = html.slice(node.tagEnd != null ? node.tagEnd : node.start, node.endTagStart != null ? node.endTagStart : node.end);
  return tplSetOf(inner);
}

/**
 * Re-inyecta data-dv y class en newHtml emparejando con oldRootHtml (mismo
 * algoritmo que matchDvIntoFragment: la raíz hereda siempre; los hijos por tag
 * + id + texto + plantillas). Los splices se aplican sobre el texto nuevo de
 * derecha a izquierda. Si el startTag nuevo es igual al servido (sin los attrs
 * ocultos) se restaura el original → byte-idéntico.
 *
 * v0.16.0 (rama estructura-fiable) — endurecido:
 *  1. data-dv PEGADOS desde fuera (valor que no existe en el viejo, o duplicado
 *     porque el original también sigue) se quitan/reasignan solos: nunca un 400
 *     por dv pegado ni un duplicado global silencioso. Si el dv sí existe en el
 *     viejo y sólo hay una aparición en el nuevo (se MOVIÓ el nodo), se conserva.
 *  2. Los nodos NUEVOS sin match reciben data-dv (opts.assignNew; antes sólo las
 *     raíces nuevas) — salvo que caigan dentro de un bloque {{ … }} abierto.
 *  3. El matching descarta candidatos cuando uno tiene {{ … }} y el otro no
 *     (antes un <div> vacío nuevo "robaba" el dv al <div> con {{ range }}),
 *     puntúa plantillas iguales (+3), dv entrante fuerza el match (+100),
 *     id (+2), texto (+1), atributo clave compartido (+1).
 *  4. Devuelve dvMoves (dv que aterrizan en otro tag) y strippedDvs, para que el
 *     dryRun los muestre en el diff.
 * opts: { assignNew (v0.16.0; assignNewRoots vale como alias), showClasses }
 */
function matchDvSplice(newHtml, oldRootHtml, firstDv, opts) {
  const o = opts || {};
  const assignNew = o.assignNew !== undefined ? o.assignNew : !!o.assignNewRoots;
  const nFrag = parseFragment(newHtml, 0, newHtml.length);
  const oFrag = parseFragment(oldRootHtml, 0, oldRootHtml.length);
  const newRoots = nFrag.children.filter(c => c.type === 'tag');
  const oldRoots = oFrag.children.filter(c => c.type === 'tag');
  const oldRoot = oldRoots[0] || null;

  const oldDvSet = new Set(dvValuesLocal(oldRootHtml));
  const usedDv = new Set(dvValuesLocal(oldRootHtml));
  let next = parseInt(firstDv, 10);
  if (!Number.isFinite(next)) next = 1;
  const assigned = [];
  const strippedDvs = [];
  const dvMoves = [];
  function claimDv() {
    while (usedDv.has(String(next))) next++;
    const v = String(next);
    usedDv.add(v);
    next++;
    assigned.push(v);
    return v;
  }

  // valores de atributos del AST viejo (data-dv/class)
  function oldAttr(node, name) {
    const a = (node.attrs || []).find(x => x.name === name);
    if (!a) return null;
    const raw = oldRootHtml.slice(node.start + a.start, node.start + a.end);
    const m = raw.match(/=\s*("([^"]*)"|'([^']*)'|([^\s>]*))/);
    return m ? (m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : m[4])) : '';
  }
  function newHasAttr(node, name) {
    return (node.attrs || []).some(a => a.name === name);
  }
  function newAttrVal(node, name) {
    const a = (node.attrs || []).find(x => x.name === name);
    if (!a) return null;
    const raw = newHtml.slice(node.start + a.start, node.start + a.end);
    const m = raw.match(/=\s*("([^"]*)"|'([^']*)'|([^\s>]*))/);
    return m ? (m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : m[4])) : '';
  }

  const recs = []; // { o, n, dv?, cls? }
  function inherit(oldN, newN, force) {
    if (force || (oldN.name === newN.name && (oldAttr(oldN, 'id') || '') === (newHasAttr(newN, 'id') ? newAttrVal(newN, 'id') : ''))) {
      const rec = { o: oldN, n: newN };
      const dv = oldAttr(oldN, DV_ATTR);
      if (dv && !newHasAttr(newN, DV_ATTR)) {
        rec.dv = dv;
        // v0.16.0: si el dv aterriza en otro tag, lo anotamos para el diff
        if (oldN.name !== newN.name) dvMoves.push({ dv, from: oldN.name, to: newN.name });
      }
      const cls = oldAttr(oldN, 'class');
      if (cls && !/\{\{/.test(cls) && !newHasAttr(newN, 'class')) rec.cls = cls;
      if (rec.dv || rec.cls) recs.push(rec);
    }
  }

  // v0.16.0: puntuación de un candidato viejo para un nodo nuevo
  function scorePair(oN, nN) {
    const oT = textOfParsed(oN, oldRootHtml);
    const nT = textOfParsed(nN, newHtml);
    // plantillas del contenido PROFUNDO del nodo (recursivo): si uno tiene
    // {{ … }} dentro y el otro no, NO son el mismo nodo (evita que un div
    // vacío nuevo robe el dv al div con {{ range }})
    const oTpl = tplSetOfNode(oN, oldRootHtml);
    const nTpl = tplSetOfNode(nN, newHtml);
    if ((oTpl.size > 0) !== (nTpl.size > 0)) return -1;
    // un data-dv entrante fuerza el match con su nodo viejo
    const nDv = newAttrVal(nN, DV_ATTR);
    if (nDv && oldAttr(oN, DV_ATTR) === nDv) return 100;
    let score = 0;
    if (oTpl.size > 0 && nTpl.size === oTpl.size && [...oTpl].every(t => nTpl.has(t))) score += 3;
    const oId = oldAttr(oN, 'id') || '';
    const nId = newHasAttr(nN, 'id') ? newAttrVal(nN, 'id') : '';
    if (oId && oId === nId) score += 2;
    if (oT && oT === nT) score += 1;
    for (const key of ['src', 'href', 'alt', 'title', 'for', 'type']) {
      const ov = oldAttr(oN, key);
      if (ov && ov === newAttrVal(nN, key)) { score += 1; break; }
    }
    return score;
  }

  const matchedSet = new Set(); // nodos nuevos que hicieron match con uno viejo (v0.16.0)
  function matchNode(oldN, newN, inheritRoot) {
    inherit(oldN, newN, inheritRoot);
    matchedSet.add(newN);
    const oKids = (oldN.children || []).filter(c => c.type === 'tag');
    const nKids = (newN.children || []).filter(c => c.type === 'tag');
    const used = new Set();
    for (const nk of nKids) {
      let best = -1, bestScore = -1;
      for (let i = 0; i < oKids.length; i++) {
        if (used.has(i) || oKids[i].name !== nk.name) continue;
        const s = scorePair(oKids[i], nk);
        if (s > bestScore) { bestScore = s; best = i; }
      }
      if (best !== -1 && bestScore >= 0) { used.add(best); matchNode(oKids[best], nk, false); }
    }
  }
  if (oldRoot && newRoots.length) matchNode(oldRoot, newRoots[0], true);

  // v0.16.0: recorrer TODOS los nodos nuevos — los que no matchearon reciben dv
  // (assignNew), y los data-dv pegados ajenos/duplicados se quitan o reasignan.
  const matchedNew = matchedSet;
  const newDvCount = Object.create(null);
  for (const v of dvValuesLocal(newHtml)) newDvCount[v] = (newDvCount[v] || 0) + 1;
  const extraEdits = []; // { from, to, text }
  (function walkNew(n) {
    for (const c of n.children || []) {
      if (c.type !== 'tag') continue;
      const dvAttr = (c.attrs || []).find(a => a.name === DV_ATTR);
      const dvVal = dvAttr ? newAttrVal(c, DV_ATTR) : null;
      if (dvAttr && dvVal) {
        const ajeno = !oldDvSet.has(dvVal);                 // pegado desde otro archivo/sección
        const duplicado = (newDvCount[dvVal] || 0) > 1 && !matchedNew.has(c); // el original también sigue
        if (ajeno || duplicado) {
          // quitar el atributo (con el espacio previo) y, si procede, reasignar uno nuevo
          let s = c.start + dvAttr.start;
          if (newHtml[s - 1] === ' ') s--;
          const e = c.start + dvAttr.end;
          strippedDvs.push(dvVal);
          if (assignNew && !inBlockAt(newHtml, c.start)) {
            extraEdits.push({ from: s, to: e, text: ` ${DV_ATTR}="${claimDv()}"` });
          } else {
            extraEdits.push({ from: s, to: e, text: '' });
          }
        }
      } else if (!matchedNew.has(c) && assignNew && !inBlockAt(newHtml, c.start)) {
        extraEdits.push({ from: c.start + 1 + c.name.length, to: c.start + 1 + c.name.length, text: ` ${DV_ATTR}="${claimDv()}"` });
      }
      walkNew(c);
    }
  })(nFrag);

  // splices sobre el texto nuevo, de derecha a izquierda
  const edits = [...extraEdits];
  for (const rec of recs) {
    const n = rec.n;
    const newStart = newHtml.slice(n.start, n.tagEnd);
    let ins = '';
    if (rec.dv && !newHasAttr(n, DV_ATTR)) ins += ` ${DV_ATTR}="${rec.dv}"`;
    if (rec.cls && !newHasAttr(n, 'class')) ins += ` class="${String(rec.cls).replace(/"/g, '&quot;')}"`;
    if (rec.o) {
      const oldStart = oldRootHtml.slice(rec.o.start, rec.o.tagEnd);
      const servedStart = stripStartTagAttrs(rec.o, oldRootHtml, o.showClasses !== true);
      if (newStart === servedStart && (rec.dv || rec.cls)) {
        // startTag intacto: restaurar el original (byte-idéntico, attrs en su sitio)
        edits.push({ from: n.start, to: n.tagEnd, text: oldStart });
        continue;
      }
    }
    if (ins) {
      const at = n.start + 1 + n.name.length;
      edits.push({ from: at, to: at, text: ins });
    }
  }

  edits.sort((a, b) => b.from - a.from);
  let out = newHtml;
  for (const e of edits) out = out.slice(0, e.from) + e.text + out.slice(e.to);
  return { html: out, assigned, strippedDvs, dvMoves };
}

module.exports = {
  parseFragment,
  serializeRootHtml,
  serializeNode,
  stripStartTagAttrs,
  isEmmetLine,
  expandInlineEmmet,
  matchDvSplice
};
