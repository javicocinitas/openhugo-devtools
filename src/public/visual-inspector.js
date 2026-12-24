/**
 * visual-inspector.js — Inspector Visual Quirúrgico (Fase 1, versión depurada)
 *
 * Se inyecta solo en {{ if hugo.IsServer }}.
 * Crea un botón flotante en el centro-derecha.
 * Alt+E (⌥E en Mac) o clic en el botón activa/desactiva el modo inspección.
 * Esc cierra el panel si está abierto.
 * v0.14.4: con el panel abierto, ↑ sube al elemento padre y ↓ vuelve al hijo
 * (hasta <body>, que también se puede seleccionar y estilar — cae en baseof.html);
 * dentro de los editores del panel, ⌥+↑ / ⌥+↓ (las flechas solas mueven el caret).
 * v0.14.5: ↓ al final del camino del clic baja al primer hijo elemento (explora abajo).
 */

(function () {
  'use strict';

  console.log('[visual-inspector] Script cargando...');

  /* ------------------------------------------------------------------ */
  /* Esperar al DOM                                                     */
  /* ------------------------------------------------------------------ */

  function ready(fn) {
    if (document.readyState !== 'loading') {
      fn();
    } else {
      document.addEventListener('DOMContentLoaded', fn);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Configuración                                                      */
  /* ------------------------------------------------------------------ */

  const BRIDGE_BASE = 'http://localhost:3000';
  const BRIDGE_URL = BRIDGE_BASE + '/save';
  const HOST_CLASS = 'visual-inspector-host';
  const PANEL_ID = 'visual-inspector-panel';
  const FLOAT_BTN_ID = 'visual-inspector-float';

  let inspectorEnabled = false;
  let currentTarget = null;
  let navStack = [];   // v0.14.4: ancestros [body, …, elemento] para navegar con ↑/↓
  let navIndex = -1;   // v0.14.4: posición de currentTarget dentro de navStack
  let originalClasses = '';
  let currentFilePath = '';
  let currentSelector = '';
  let currentIndex = 0;
  let currentDv = ''; // data-dv del elemento seleccionado ('' = sin etiquetar todavía)
  let currentInRange = false; // true si el elemento está dentro de {{ range }}/{{ if }}/{{ with }}
  let currentMatchCount = 1;  // v0.14.1: cuántos elementos matchean currentSelector en el DOM (>1 ⇒ bucle)
  let currentLoopIndex = 0;   // v0.14.1: índice del elemento clicado dentro del bucle (0-based)
  let currentLoop = null;     // v0.14.1: { expr, index, count } que devuelve el puente si resolvió a la plantilla del bucle
  let currentLoopSelector = ''; // v0.14.1: selector sin el :nth-child final (matchea a TODOS los items del bucle)
  let currentIntraOverride = null; // v0.15.0: anchor elegido a mano en el panel (índice dentro de la plantilla del bucle); null = automático (g%k)
  let previewOriginals = null;  // v0.14.1: Map(el → class original) para restaurar la preview en vivo
  let componentsMap = {}; // v0.12.0: nombre de componente (@utility) → clases internas ("px-6 py-2 …")

  /* ------------------------------------------------------------------ */
  /* Utilidades                                                         */
  /* ------------------------------------------------------------------ */

  // Selector estricto SOLO con tag + data-dv (si lo tiene) + :nth-child real (sin clases,
  // para no romper css-select con clases tipo "md:py-28" que parecen pseudo-clases).
  // v0.14.1: el data-dv de los ancestros ancla el selector al archivo correcto aunque
  // haya elementos idénticos en otros partials con {{ range }} (problemas/fisios…).
  // Incluye el contenedor raíz (main/header/footer) porque ese vive en
  // baseof.html / partials, que es el archivo destino en esos casos.
  function getStrictSelector(el) {
    const parts = [];
    let current = el;
    while (current && current.nodeType === 1) {
      const tag = current.tagName;
      let sel = tag.toLowerCase();
      if (current.hasAttribute && current.hasAttribute('data-dv')) {
        sel += '[data-dv="' + current.getAttribute('data-dv') + '"]';
      }
      if (tag !== 'BODY' && tag !== 'MAIN' && tag !== 'HEADER' && tag !== 'FOOTER') {
        let nth = 1;
        let sibling = current.previousElementSibling;
        while (sibling) { nth++; sibling = sibling.previousElementSibling; }
        if (nth > 1) sel += ':nth-child(' + nth + ')';
      }
      parts.unshift(sel);
      if (tag === 'BODY' || tag === 'MAIN' || tag === 'HEADER' || tag === 'FOOTER') break;
      current = current.parentElement;
    }
    return parts.join(' > ');
  }

  // v0.14.3: selector BASE del bucle — quita TODOS los :nth-child (conserva el [data-dv]).
  // El nth del DOM es posicional global (p. ej. section[data-dv=120] es :nth-child(5) bajo
  // main) y no existe así en el código del archivo; sin quitarlo, querySelectorAll del
  // base daba 1 en vez de N y el puente no entraba en modo bucle. Con el nth quitado, un
  // item de bucle da N (los N items comparten la ruta) y un elemento único anclado por dv
  // da 1 (el dv es único en el DOM).
  function loopBaseSelector(sel) {
    return String(sel).split(' > ')
      .map(seg => seg.replace(/:nth-child\(\d+\)/g, ''))
      .join(' > ');
  }

  // Con el selector anterior ya único por :nth-child, el índice siempre es 0.
  function getElementIndex() {
    return 0;
  }

  // Etiqueta corta del elemento SOLO (sin padres): tag#id
  // El data-dv sigue siendo la identidad interna (viaja en el payload del puente
  // y en el JSON de Copiar ref), pero no se muestra en la UI: tag#id basta.
  function shortLabel(el) {
    let label = el.tagName.toLowerCase();
    if (el.id) label += '#' + el.id;
    return label;
  }

  function detectCurrentFile(el) {
    // El propio contenedor vive en baseof.html / partials
    if (el.tagName === 'BODY') return 'layouts/_default/baseof.html';
    if (el.tagName === 'MAIN') return 'layouts/_default/baseof.html';
    if (el.tagName === 'HEADER') return 'layouts/partials/header.html';
    if (el.tagName === 'FOOTER') return 'layouts/partials/footer.html';
    // Si el elemento está dentro de <header> o <footer>, el archivo es el partial
    let a = el;
    while (a && a !== document.body) {
      const t = a.tagName;
      if (t === 'HEADER') return 'layouts/partials/header.html';
      if (t === 'FOOTER') return 'layouts/partials/footer.html';
      a = a.parentElement;
    }

    const meta = document.getElementById('hugo-dev-meta');
    if (meta && meta.textContent) {
      try {
        const data = JSON.parse(meta.textContent);
        if (data.currentLayout) return data.currentLayout;
      } catch { /* ignorar */ }
    }
    const p = window.location.pathname;
    const fallback = {
      '/': 'layouts/index.html',
      '/sobre/': 'layouts/_default/single.html',
      '/contacto/': 'layouts/_default/single.html',
      '/blog/': 'layouts/_default/list.html',
      '/proyectos/': 'layouts/_default/list.html'
    };
    if (fallback[p]) return fallback[p];
    if (p.startsWith('/blog/')) return 'layouts/_default/single.html';
    if (p.startsWith('/proyectos/')) return 'layouts/_default/single.html';
    return 'layouts/_default/single.html';
  }

  // .md de contenido asociado a la URL actual (lo usa el editor de content/ para enlazar página ↔ .md)
  function guessContentFile() {
    const p = window.location.pathname;
    if (p === '/') return 'content/_index.md';
    const parts = p.replace(/^\/|\/$/g, '').split('/').filter(Boolean);
    if (parts.length === 1) return 'content/' + parts[0] + '/_index.md';
    return 'content/' + parts.join('/') + '.md';
  }

  /* ------------------------------------------------------------------ */
  /* Clases componente (v0.12.0): nombre(clases) ↔ @utility del CSS      */
  /* ------------------------------------------------------------------ */

  // Carga el mapa nombre → clases internas desde el puente (GET /components)
  async function loadComponents() {
    try {
      const r = await fetch(BRIDGE_BASE + '/components');
      const j = await r.json();
      if (r.ok && j.ok && Array.isArray(j.components)) {
        componentsMap = {};
        for (const c of j.components) componentsMap[c.name] = c.classes || '';
      }
    } catch { /* sin puente: sin componentes */ }
  }

  // Vista del editor: los componentes conocidos se muestran colapsados como nombre(…)
  function displayClasses(raw) {
    return String(raw || '').split(/\s+/).filter(Boolean).map(tok => {
      if (!tok.includes('(') && componentsMap[tok] !== undefined) return tok + '(…)';
      return tok;
    }).join(' ');
  }

  // Preview en vivo sobre el elemento: nombre(…) → nombre; nombre(clases) → las
  // clases sueltas (así se ve el resultado real); nombre(eliminar) → se quita.
  function previewClasses(text) {
    const re = /([A-Za-z][A-Za-z0-9_-]*)\(([^()]*)\)/g;
    const out = [];
    const pushPlain = (s) => { for (const t of s.split(/\s+/)) if (t) out.push(t); };
    let last = 0, m;
    text = String(text || '');
    while ((m = re.exec(text)) !== null) {
      pushPlain(text.slice(last, m.index));
      last = m.index + m[0].length;
      const inner = m[2].trim();
      if (/^(eliminar|borrar|delete)$/i.test(inner)) continue;
      if (inner === '' || /^(…|\.\.\.)$/.test(inner)) { out.push(m[1]); continue; }
      for (const t of inner.split(/\s+/)) if (t) out.push(t);
    }
    pushPlain(text.slice(last));
    return out.join(' ');
  }

  /* ------------------------------------------------------------------ */
  /* Autocompletado con Tab + aviso de typos (v0.13.0)                   */
  /*                                                                     */
  /* Sin dropdowns: Tab completa el token actual con clases que ya existen */
  /* en la web (CSS compilado linkado + reglas vivas de tailwind-browser) */
  /* + componentes + variantes fijas; Tab repetido cicla. Las clases que  */
  /* no generan regla en el build se subrayan en rojo tenue y la pista */
  /* sugiere la más parecida ("¿quizás …?").                            */
  /* ------------------------------------------------------------------ */

  // Variantes fijas conocidas (van delante, con ":"); la validación las
  // acepta si aparecen como prefijo de alguna clase del build o de esta lista.
  const VARIANTS = [
    'sm', 'md', 'lg', 'xl', '2xl', 'hover', 'focus', 'focus-visible', 'focus-within',
    'active', 'visited', 'disabled', 'enabled', 'first', 'last', 'only', 'odd', 'even',
    'dark', 'group-hover', 'group-focus', 'peer-hover', 'peer-checked', 'peer-focus',
    'max-sm', 'max-md', 'max-lg', 'max-xl', 'max-2xl', 'print', 'rtl', 'ltr',
    'motion-safe', 'motion-reduce', 'inverted-colors', 'starting'
  ];

  let knownClasses = new Set();   // clases que existen de verdad en el build (del CSS de la página)
  let knownVariants = new Set(VARIANTS);
  let knownRefreshTimer = null;
  let panelIsOpen = () => false;     // lo fija buildUI
  let onKnownRefreshed = () => {};  // lo fija buildUI (re-pintar resaltado + pista)

  // Token (clase) donde está el caret: { start, end, token }
  // Los paréntesis delimitan también (dentro de nombre(…) se autocompleta la clase interna)
  function currentToken(text, pos) {
    const before = String(text).slice(0, pos);
    const partial = (before.match(/[^\s()]*$/) || [''])[0];
    const start = pos - partial.length;
    const rest = (String(text).slice(pos).match(/^[^\s()]*/) || [''])[0];
    return { start, end: pos + rest.length, token: String(text).slice(start, pos + rest.length) };
  }

  // Deshace el escape CSS de los selectores (.sm\:text-6xl → sm:text-6xl)
  function unescapeClass(s) {
    return s.replace(/\\(.)/g, '$1');
  }

  // Clases de todas las hojas de estilo accesibles (link compilado + style vivo de tailwind-browser)
  function classesFromCssRules() {
    const set = new Set();
    const scanRules = (rules) => {
      for (const rule of rules) {
        if (rule.selectorText) {
          const re = /\.((?:\\.|[A-Za-z0-9_-])+)/g;
          let m;
          while ((m = re.exec(rule.selectorText)) !== null) set.add(unescapeClass(m[1]));
        }
        if (rule.cssRules) { try { scanRules(rule.cssRules); } catch { /* cross-origin */ } }
      }
    };
    for (const sheet of document.styleSheets) {
      try { scanRules(sheet.cssRules); } catch { /* cross-origin */ }
    }
    for (const sheet of (document.adoptedStyleSheets || [])) {
      try { scanRules(sheet.cssRules); } catch { /* no legible */ }
    }
    return set;
  }

  function refreshKnownClasses() {
    knownClasses = classesFromCssRules();
    knownVariants = new Set(VARIANTS);
    for (const c of knownClasses) {
      const parts = c.split(':');
      for (let i = 1; i < parts.length; i++) knownVariants.add(parts.slice(0, i).join(':'));
    }
  }

  function scheduleKnownRefresh() {
    clearTimeout(knownRefreshTimer);
    knownRefreshTimer = setTimeout(() => {
      refreshKnownClasses();
      if (panelIsOpen()) onKnownRefreshed();
    }, 300);
  }

  // ¿El token genera regla en el build? (componente nombre(…) y valor arbitrario […] → válidos por sintaxis)
  function isTokenValid(tok) {
    if (!tok) return true;
    if (tok.includes('(')) return true;
    if (tok.includes('[')) return true;
    if (componentsMap[tok] !== undefined) return true;
    const parts = tok.split(':');
    const base = parts[parts.length - 1];
    if (!base) return true; // sólo se ha escrito la variante (p.ej. "sm:")
    const variants = parts.slice(0, -1);
    return (knownClasses.has(base) || knownClasses.has(tok)) && variants.every(v => knownVariants.has(v));
  }

  // Un token sólo se marca como inválido cuando está TERMINADO: con espacio antes
  // y (espacio después O el caret ya salió del token). Mientras se escribe al final
  // (sin espacio detrás y con el caret dentro) no se marca: se valida al dejar un
  // espacio después o al mover el caret fuera del token.
  function tokenComplete(text, start, end, caret) {
    const beforeOk = start === 0 || /\s/.test(text[start - 1]);
    const afterOk = end < text.length
      ? /\s/.test(text[end])
      : (caret == null || caret < start); // al final del texto: terminado sólo si el caret ya salió
    return beforeOk && afterOk;
  }

  // Distancia de edición (para "¿quizás …?")
  function levenshtein(a, b) {
    a = String(a); b = String(b);
    const prev = new Array(b.length + 1);
    for (let j = 0; j <= b.length; j++) prev[j] = j;
    for (let i = 1; i <= a.length; i++) {
      let last = prev[0];
      prev[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const tmp = prev[j];
        prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1));
        last = tmp;
      }
    }
    return prev[b.length];
  }

  /* ------------------------------------------------------------------ */
  /* Shadow DOM y UI                                                    */
  /* ------------------------------------------------------------------ */

  function buildUI() {
    console.log('[visual-inspector] buildUI iniciado');
    loadComponents(); // v0.12.0: mapa de componentes (@utility) para pintar nombre(…)
    refreshKnownClasses(); // v0.13.0: set de clases reales del build (para Tab y typos)

    const host = document.createElement('div');
    host.id = HOST_CLASS;
    document.body.appendChild(host);

    const shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      :host { font-family: system-ui, sans-serif; font-size: 13px; color: #e2e8f0; color-scheme: dark; }
      /* v0.19.1 (rama ui-ajustes): scrollbar minimal en la gama del editor (gris azulado #334155 sobre transparente) */
      ::-webkit-scrollbar { width: 8px; height: 8px; }
      ::-webkit-scrollbar-thumb { background: #334155; border-radius: 999px; }
      ::-webkit-scrollbar-thumb:hover { background: #475569; }
      ::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
      * { scrollbar-width: thin; scrollbar-color: #334155 transparent; }
      #${PANEL_ID} {
        position: fixed; right: 24px; top: 50%; transform: translateY(-50%);
        width: min(360px, calc(100vw - 32px)); height: 500px; max-height: calc(100vh - 32px);
        background: #0f172a; border: 1px solid #1e293b; border-radius: 12px;
        box-shadow: 0 20px 25px -5px rgb(0 0 0 / 0.55);
        z-index: 2147483647; display: none; flex-direction: column; overflow: hidden;
        animation: vi-fadeIn 0.18s ease-out;
      }
      /* v0.14.0 (rama estructura-html): en la pestaña Estructura el panel se ensancha
         (el HTML plano necesita más ancho que las clases sueltas) */
      #${PANEL_ID}.vi-wide { width: min(560px, calc(100vw - 32px)); }
      /* <900px: el panel se ancla abajo a la derecha (mismo margen 24px que a la derecha)
         y baja a 400px de alto, para dejar más web visible alrededor */
      @media (max-width: 899px) {
        #${PANEL_ID} { top: auto; bottom: 24px; transform: none; height: 400px; }
      }
      @keyframes vi-fadeIn { from { opacity: 0; } to { opacity: 1; } }
      .vi-close { position: absolute; top: 8px; right: 10px; background: none; border: none; cursor: pointer; font-size: 18px; color: #94a3b8; line-height: 1; padding: 2px 6px; border-radius: 6px; z-index: 2; }
      .vi-close:hover { background: #1e293b; color: #e2e8f0; }
      .vi-body { padding: 18px 24px 16px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; flex: 1; min-height: 0; }
      .vi-plain { font-family: ui-monospace, monospace; font-size: 12px; color: #94a3b8; word-break: break-all; line-height: 1.5; }
      .vi-plain strong { color: #e2e8f0; font-weight: 600; }
      /* Caja de código: fondo sólido y borde (v0.19.0, rama estructura-color: antes era
         transparente y se mezclaba con el fondo del panel / la web al aparecer cambios) */
      /* v0.19.1 (rama ui-ajustes): sin borde en las cajas de texto (el fondo sólido ya las separa) */
      /* v0.19.2 (rama ui-caret-fix): el wrap SIN padding — el padding va en los hijos
         (pre absolute + textarea en flujo). Si el wrap tuviera padding, el pre (inset:0)
         cubriría también ese padding y el textarea empezaría después → el texto pintado
         quedaría desplazado respecto al caret real (cursor "loco", 10px de desfase). */
      .vi-code-wrap { position: relative; flex: 1; display: flex; flex-direction: column; min-height: 0; background: #0b1220; border-radius: 8px; }
      .vi-highlight, .vi-textarea {
        width: 100%; min-height: 150px; margin: 0; padding: 8px 10px 6px; /* v0.19.2: padding horizontal AQUÍ (no en el wrap) para que pre y textarea compartan caja; aire bajo la cabecera */
        scrollbar-gutter: stable; /* v0.19.2: reserva la scrollbar en pre y textarea → el texto pintado no se desfase cuando aparece */
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 14px; font-weight: 600; line-height: 1.5;
        /* v0.13.15 (#10 corregido): wrap ENTRE clases (nunca partidas por la mitad salvo
           que una sola no quepa en la línea) y SIN scroll horizontal */
        white-space: pre-wrap; word-break: normal; overflow-wrap: break-word;
        box-sizing: border-box; border: none; outline: none;
        flex: 1;
      }
      .vi-highlight { position: absolute; inset: 0; overflow: hidden; pointer-events: none; color: #cbd5e1; }
      .vi-textarea { position: relative; background: transparent; color: transparent; caret-color: #e2e8f0; resize: none; }
      /* Colores por categoría de clase (paleta oscura) */
      .cls-variant { color: #c084fc; font-weight: 600; }              /* md:, hover:, lg: */
      .cls-layout  { color: #60a5fa; }                                  /* flex, grid, hidden, block... */
      .cls-space   { color: #34d399; }                                  /* p-4, m-2, gap-6... */
      .cls-size    { color: #22d3ee; }                                  /* w-, h-, max-w-... */
      .cls-typo    { color: #fbbf24; }                                  /* text-sm, font-bold... */
      .cls-color   { color: #f472b6; }                                  /* bg-, text color, border color... */
      .cls-border  { color: #a78bfa; }                                  /* rounded-, border-, shadow-... */
      .cls-other   { color: #cbd5e1; }                                  /* resto */
      .cls-component { color: #fb923c; font-weight: 700; }            /* nombre de componente: boton( */
      .cls-ellipsis  { color: #64748b; font-style: italic; }           /* … colapsado */
      .vi-actions { display: flex; gap: 8px; margin-top: 4px; }
      .vi-btn { flex: 1; padding: 8px 12px; border: 1px solid #334155; border-radius: 8px; background: #1e293b; color: #e2e8f0; font-weight: 600; font-size: 12px; cursor: pointer; }
      .vi-btn.sm { flex: none; padding: 4px 8px; font-size: 11px; }
      .vi-btn:hover { background: #334155; }
      .vi-btn.primary { background: #2563eb; color: #ffffff; border-color: #2563eb; }
      .vi-btn.primary:hover { background: #1d4ed8; }
      .vi-btn.success { background: #10b981; color: #ffffff; border-color: #10b981; }
      .vi-btn.success:hover { background: #059669; }
      .vi-toast {
        position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%);
        display: flex; align-items: center; gap: 10px; max-width: min(90vw, 560px);
        background: #1e293b; color: #e2e8f0; border: 1px solid #334155; padding: 10px 16px; border-radius: 8px;
        font-size: 12px; z-index: 2147483648; opacity: 0; pointer-events: none; transition: opacity 0.2s;
      }
      .vi-toast.show { opacity: 1; }
      .vi-toast.success { background: #10b981; color: #ffffff; border-color: #10b981; }
      .vi-toast.warn { background: #b45309; color: #ffffff; border-color: #b45309; } /* v0.13.10: avisos (p. ej. class="{{ … }}") */
      /* v0.13.14 (petición #8): warn/error quedan FIJOS con botón × hasta cerrarlos */
      .vi-toast.sticky { pointer-events: auto; }
      .vi-toast-x { display: none; flex: none; background: none; border: none; color: inherit; cursor: pointer; font-size: 15px; line-height: 1; padding: 2px 5px; border-radius: 5px; opacity: 0.85; }
      .vi-toast-x:hover { opacity: 1; background: rgb(255 255 255 / 0.18); }
      .vi-toast.sticky .vi-toast-x { display: inline-block; }
      #${FLOAT_BTN_ID} {
        position: fixed; right: 24px; bottom: 24px; width: 48px; height: 48px;
        background: #ef4444; border: 2px solid #dc2626; border-radius: 12px;
        box-shadow: 0 10px 15px -3px rgb(0 0 0 / 0.2);
        cursor: pointer; z-index: 2147483647; transition: all 0.2s ease;
      }
      #${FLOAT_BTN_ID}:hover { background: #dc2626; transform: scale(1.05); }
      #${FLOAT_BTN_ID}.active { background: #2563eb; border-color: #1d4ed8; }
      .vi-sep { border-top: 1px solid #1e293b; }
      .vi-block { display: flex; flex-direction: column; gap: 8px; flex: 1; min-height: 0; }
      .vi-block-title { font-weight: 700; font-size: 11px; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.05em; }
      /* v0.19.0 (rama estructura-color): el editor de Estructura lleva resaltado de sintaxis
         (pre detrás del textarea transparente, como en la pestaña Estilo). Métricas idénticas
         en pre y textarea para que el texto quede pixel-perfecto alineado. */
      .vi-emmet-hl, .vi-textarea-emmet {
        width: 100%; min-height: 280px; margin: 0; padding: 8px 10px 6px; border: none; outline: none; /* v0.19.2: padding horizontal aquí (no en el wrap) */
        scrollbar-gutter: stable; /* v0.19.2: misma reserva de scrollbar que el textarea → alineado */
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 14px; font-weight: 400; line-height: 1.7;
        white-space: pre-wrap; word-break: normal; overflow-wrap: break-word; /* v0.13.15 (#10): wrap entre tokens, sin scroll horizontal */
        box-sizing: border-box; flex: 1;
      }
      .vi-emmet-hl { position: absolute; inset: 0; overflow: hidden; pointer-events: none; color: #cbd5e1; }
      .vi-textarea-emmet { position: relative; z-index: 1; background: transparent; color: transparent; caret-color: #e2e8f0; resize: none; overflow-y: auto; }
      /* Paleta de sintaxis (fondo oscuro): HTML en azul, plantillas Hugo en ámbar,
         bloques de control en violeta, comentarios en gris */
      .sx-tag     { color: #bfdbfe; }                    /* <div> </section> nombre y signos — v0.19.1: azul más claro (contraste) */
      .sx-attr    { color: #7dd3fc; }                    /* class= href= … */
      .sx-str     { color: #86efac; }                    /* "valor" de atributo */
      .sx-tpl     { color: #fbbf24; }                    /* {{ .campo }} {{ $x }} {{ partial … }} */
      .sx-block   { color: #c084fc; font-weight: 600; }   /* {{ range }} {{ end }} {{ if }} {{ with }} */
      .sx-comment { color: #64748b; font-style: italic; } /* {{/* … */}} <!-- … --> */
      .vi-classes-toggle { display: flex; align-items: center; gap: 4px; font-size: 11px; font-weight: 600; color: #94a3b8; cursor: pointer; white-space: nowrap; padding: 0 2px; user-select: none; }
      .vi-classes-toggle:hover { color: #e2e8f0; }
      .vi-classes-toggle input { accent-color: #3b82f6; margin: 0; }
      .vi-select { width: 100%; padding: 7px 10px; border: 1px solid #334155; border-radius: 8px; font-size: 12px; background: #1e293b; color: #e2e8f0; box-sizing: border-box; }
      /* v0.19.1: sin borde (fondo sólido #0b1220 ya separa la caja) */
      .vi-preview { margin: 0; padding: 10px 12px; background: #0b1220; border-radius: 8px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; line-height: 1.5; white-space: pre-wrap; word-break: normal; overflow-wrap: break-word; max-height: 170px; overflow-y: auto; color: #cbd5e1; } /* v0.13.15 (#10): wrap suave */
      .vi-diff { position: relative; z-index: 2; margin: 8px 0 0; padding: 10px 12px; background: #0b1220; border-radius: 8px 8px 0 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; line-height: 1.5; white-space: pre-wrap; word-break: normal; overflow-wrap: break-word; max-height: 220px; overflow-y: auto; color: #cbd5e1; } /* v0.15.0: diff; v0.19.1: sin borde; v0.20.1: opaca, separada del editor (margin-top) y POR ENCIMA del pre del highlight (z-index: el pre es absolute y se pintaba encima del diff → se mezclaba) */
      /* v0.20.1 (rama diff-opaco): la fila de botones del diff (Descartar / Aplicar de verdad)
         era transparente (rgba(0,0,0,0)) y se mezclaba con lo de detrás → fondo sólido */
      #vi-diff-actions { position: relative; z-index: 2; background: #0b1220; border-top: 1px solid #1e293b; border-radius: 0 0 8px 8px; padding: 8px 12px 10px; margin: 0; flex: none; }
      .vi-preview { position: relative; z-index: 2; } /* v0.20.1: igual que el diff, por encima del pre */
      .vi-diff .add { color: #34d399; }
      .vi-diff .del { color: #f87171; }
      .vi-diff .vi-block-title { font-weight: 700; font-size: 10px; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.05em; margin-top: 6px; }
      /* Pestañas del panel */
      .vi-head { display: flex; flex-direction: column; gap: 6px; }
      .vi-ref-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding-right: 22px; /* hueco para la × de cerrar */ }
      .vi-ref { flex: 0 1 auto; min-width: 0; font-family: ui-monospace, monospace; font-size: 12px; color: #f1f5f9; font-weight: 600; word-break: break-all; }
      .vi-warn { display: none; font-size: 11px; color: #fbbf24; line-height: 1.4; }
      .vi-loop-actions { display: none; flex-wrap: wrap; gap: 6px; margin-top: 4px; } /* v0.14.1: acciones de la plantilla del bucle */
      .vi-hint { display: none; font-size: 11px; color: #64748b; line-height: 1.4; }
      .vi-hint b { color: #fb923c; font-weight: 700; }
      #vi-typo-hint { color: #f87171; }
      .cls-invalid { text-decoration: underline wavy #f87171 1px; text-underline-offset: 3px; }
      .vi-tabs { display: flex; gap: 4px; border-bottom: 1px solid #1e293b; margin-top: 4px; }
      .vi-tab { flex: 1; padding: 6px 10px; font-size: 12px; font-weight: 600; background: none; border: none; border-bottom: 2px solid transparent; cursor: pointer; color: #94a3b8; }
      .vi-tab:hover { color: #e2e8f0; }
      .vi-tab.active { color: #60a5fa; border-bottom-color: #60a5fa; }
      .vi-tab-page { display: none; flex-direction: column; gap: 12px; }
      .vi-tab-page.show { display: flex; flex: 1; min-height: 0; }
      /* Dropdown "⋯ info" de la cabecera */
      .vi-info-wrap { position: relative; flex: none; }
      .vi-info-menu {
        display: none; position: absolute; top: calc(100% + 6px); right: 0; min-width: 250px;
        background: #1e293b; border: 1px solid #334155; border-radius: 8px;
        box-shadow: 0 10px 25px rgb(0 0 0 / 0.55); padding: 6px; z-index: 10;
      }
      .vi-info-menu.open { display: block; }
      .vi-info-row { display: flex; flex-direction: column; gap: 2px; padding: 6px 8px; border-radius: 6px; }
      .vi-info-row .k { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b; }
      .vi-info-row .v { font-family: ui-monospace, monospace; font-size: 12px; color: #e2e8f0; word-break: break-all; line-height: 1.4; }
    `;
    shadow.appendChild(style);

    const panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.innerHTML = `
      <button class="vi-close" id="vi-close">×</button>
      <div class="vi-body">
        <div class="vi-head">
          <div class="vi-ref-row">
            <div class="vi-ref" id="vi-ref">—</div>
            <button class="vi-btn sm" id="vi-copy-ref" title="Copiar referencia (archivo+dv+selector+index+inRange) como JSON para una IA">Ref</button>
            <button class="vi-btn sm" id="vi-open-md" title="Abrir el editor del .md de esta página (content/)">MD</button>
            <div class="vi-info-wrap">
              <button class="vi-btn sm" id="vi-info" title="Info: layout y .md de esta página">...</button>
              <div class="vi-info-menu" id="vi-info-menu">
                <div class="vi-info-row"><span class="k">layout</span><span class="v" id="vi-info-file">—</span></div>
                <div class="vi-info-row"><span class="k">contenido (.md)</span><span class="v" id="vi-info-md">—</span></div>
                <div class="vi-info-row"><button class="vi-btn sm" id="vi-assign-all" title="Asignar data-dv a todos los elementos de esta página que no lo tengan (fuera de {{ range }}/{{ if }} y de strings {{ … }})">Etiquetar página sin data-dv</button></div>
              </div>
            </div>
          </div>
          <div class="vi-warn" id="vi-inrange"></div>
          <div class="vi-loop-actions" id="vi-loop-actions">
            <button class="vi-btn sm" id="vi-loop-estructura" title="Abrir la plantilla del bucle en la pestaña Estructura">Ver plantilla (Estructura)</button>
            <button class="vi-btn sm" id="vi-loop-append" style="display:none" title="Añadir las clases del editor como fijas junto a class=&quot;{{ … }}&quot; — aplican a TODOS los items del bucle">Añadir a la plantilla (todos)</button>
            <button class="vi-btn sm" id="vi-loop-md" title="Abrir el .md de la página para editar este item concreto (clase/texto por instancia)">Editar item en el .md</button>
          </div>
        </div>
        <div class="vi-tabs">
          <button class="vi-tab active" data-tab="estilo">Estilo</button>
          <button class="vi-tab" data-tab="estructura">Estructura</button>
        </div>
        <div class="vi-tab-page show" data-tab="estilo">
          <div class="vi-code-wrap">
          <pre class="vi-highlight" id="vi-highlight" aria-hidden="true"></pre>
          <textarea class="vi-textarea" id="vi-classes" spellcheck="false"></textarea>
        </div>
          <div class="vi-hint" id="vi-comp-hint">clic en <b>nombre(…)</b> para desplegar y editar el componente — el cambio afecta a todos los elementos que lo usan</div>
          <div class="vi-hint" id="vi-typo-hint"></div>
          <div class="vi-actions">
            <button class="vi-btn" id="vi-undo">Deshacer</button>
            <button class="vi-btn" id="vi-copy">Copiar</button>
            <button class="vi-btn primary" id="vi-save" title="Guardar (⌘S / Ctrl+S)">Guardar</button>
          </div>
        </div>
        <div class="vi-tab-page" data-tab="estructura">
        <div class="vi-block">
          <div class="vi-code-wrap">
            <pre class="vi-emmet-hl" id="vi-emmet-highlight" aria-hidden="true"></pre>
            <textarea class="vi-textarea-emmet" id="vi-emmet-input" maxlength="65536" spellcheck="false" placeholder="selecciona un elemento de la página…&#10;&#10;&lt;section&gt;&#10;  &lt;h2&gt;{{ .Params.titulo }}&lt;/h2&gt;&#10;  &lt;p&gt;texto&lt;/p&gt;&#10;&lt;/section&gt;&#10;&#10;(línea suelta tipo  sec  = emmet: Tab la expande)"></textarea>
          </div>
          <pre class="vi-preview" id="vi-emmet-html" style="display:none"></pre>
          <pre class="vi-diff" id="vi-diff" style="display:none"></pre>
          <div class="vi-actions" id="vi-diff-actions" style="display:none">
            <button class="vi-btn" id="vi-diff-cancel" title="Descartar el cambio propuesto (no escribe)">Descartar</button>
            <button class="vi-btn success" id="vi-diff-ok" title="Escribir de verdad lo que muestra el diff">Aplicar de verdad</button>
          </div>
          <div class="vi-actions">
            <button class="vi-btn" id="vi-emmet-preview">Previsualizar</button>
            <button class="vi-btn success" id="vi-emmet-apply" title="Aplicar (⌘S / Ctrl+S) — antes muestra el diff, nada se escribe hasta confirmar">Aplicar</button>
            <label class="vi-classes-toggle" id="vi-emmet-classes-label" title="mostrar las clases en el HTML"><input type="checkbox" id="vi-emmet-classes"> clases</label>
          </div>
        </div>
        </div>
      </div>
      <div class="vi-toast" id="vi-toast" role="status"><span id="vi-toast-msg">Guardado en disco</span><button class="vi-toast-x" id="vi-toast-x" type="button" aria-label="Cerrar aviso" title="Cerrar">×</button></div>
    `;
    shadow.appendChild(panel);

    const $ = (sel) => shadow.querySelector(sel);

    const panelEl = $('#' + PANEL_ID);
    const infoFileEl = $('#vi-info-file');
    const infoMdEl = $('#vi-info-md');
    const btnInfo = $('#vi-info');
    const infoMenu = $('#vi-info-menu');
    const textarea = $('#vi-classes');
    const highlightEl = $('#vi-highlight');
    const btnUndo = $('#vi-undo');
    const btnCopy = $('#vi-copy');
    const btnSave = $('#vi-save');
    const btnClose = $('#vi-close');
    const toast = $('#vi-toast');
    const toastMsg = $('#vi-toast-msg');
    const toastX = $('#vi-toast-x');
    const refEl = $('#vi-ref');
    const btnCopyRef = $('#vi-copy-ref');
    const inrangeEl = $('#vi-inrange');
    const loopActionsEl = $('#vi-loop-actions'); // v0.14.1
    const btnLoopEstructura = $('#vi-loop-estructura'); // v0.14.1
    const btnLoopAppend = $('#vi-loop-append'); // v0.14.1
    const btnLoopMd = $('#vi-loop-md'); // v0.14.1
    const compHintEl = $('#vi-comp-hint');
    const typoHintEl = $('#vi-typo-hint');

    const emmetInput = $('#vi-emmet-input');
    const emmetHighlightEl = $('#vi-emmet-highlight'); // v0.19.0: pre de resaltado detrás del textarea
    const emmetHtmlPre = $('#vi-emmet-html');
    const btnEmmetPreview = $('#vi-emmet-preview');
    const btnEmmetApply = $('#vi-emmet-apply');
    const emmetClassesChk = $('#vi-emmet-classes');
    const emmetClassesLabel = $('#vi-emmet-classes-label');
    const btnOpenMd = $('#vi-open-md');
    const diffEl = $('#vi-diff');            // v0.15.0: diff antes de aplicar
    const diffActionsEl = $('#vi-diff-actions');
    let pendingApply = null;                 // v0.15.0: { } tras el dryRun, esperando confirmar

    // v0.13.6: escribe el valor del editor SIN perder el caret. Cualquier asignación
    // programática de textarea.value manda el caret al final (eso rompía la escritura
    // dentro de nombre(…)); aquí se restaura selectionStart/End (clamp al nuevo largo).
    // caretPos fuerza una posición concreta (Tab, despliegue de componente).
    function setEditorValue(v, caretPos) {
      // OJO: el editor vive en shadow DOM → document.activeElement es el host;
      // el foco real se comprueba en getRootNode().activeElement
      const root = textarea.getRootNode();
      const hadFocus = (root && root.activeElement === textarea) || document.activeElement === textarea;
      const s = textarea.selectionStart;
      const e = textarea.selectionEnd;
      if (textarea.value !== v) textarea.value = v;
      if (hadFocus) {
        const c1 = caretPos != null ? caretPos : (s == null ? v.length : s);
        const c2 = caretPos != null ? caretPos : (e == null ? v.length : e);
        try { textarea.setSelectionRange(Math.min(c1, v.length), Math.min(c2, v.length)); } catch { /* sin foco */ }
      }
    }

    // v0.13.0: hooks para re-pintar tras refrescar el set de clases conocidas
    panelIsOpen = () => panelEl.style.display === 'flex';
    onKnownRefreshed = () => { syncHighlight(); updateTypoHint(); };
    let structRootDv = '';        // data-dv de la raíz de la sección cargada (interno, no se muestra)
    let structLoadedText = '';    // último emmet cargado del puente (para saber si hay edición pendiente)
    let emmetDirty = false;       // true si el textarea difiere de lo cargado (cambios sin aplicar)
    let structLocalVars = [];     // variables locales del layout ({{ $hero := … }}): se quita el $ en la vista
    let structLiteralVars = {};   // texto hardcodeado migrado a variable: { nombre: "texto original" }
    let structPreviewNodes = [];  // nodos puestos en vivo por la previsualización
    let structOriginal = null;    // nodo original guardado para restaurar al quitar la previsualización
    let structParent = null;
    let structNext = null;
    let structHtmlCache = '';     // último HTML expandido (para Aplicar sin re-expandir)

    /* ------------------------------------------------------------------ */
    /* Resaltado de clases por categoría                                */
    /* ------------------------------------------------------------------ */

    const LAYOUT = /^(flex|inline-flex|grid|inline-grid|block|inline-block|inline|hidden|contents|table|flow-root)$/;
    const SPACE = /^(p|px|py|pt|pr|pb|pl|m|mx|my|mt|mr|mb|ml|gap|gap-x|gap-y|space-x|space-y)-/;
    const SIZE = /^(w|h|min-w|min-h|max-w|max-h|size)-/;
    const TYPO = /^(text|font|leading|tracking|whitespace|break|indent|align|list)-/;
    const BORDER = /^(rounded|border|shadow|ring|outline|divide)-/;

    function classCategory(cls) {
      // Variante (md:, hover:, lg:...) va en span separado
      const parts = cls.split(':');
      const variant = parts.length > 1 ? parts.slice(0, -1).join(':') + ':' : '';
      const base = parts[parts.length - 1];
      let cat = 'cls-other';
      // color: bg-*, text-<color>, border-<color>, from-, to-, via-
      if (/^(bg|text|border|from|to|via|ring|outline|fill|stroke|decoration|caret|accent|placeholder)-/.test(base) && !/^text-(xs|sm|base|lg|xl|[2-9]xl)$/.test(base)) cat = 'cls-color';
      else if (TYPO.test(base) || /^text-(xs|sm|base|lg|xl|[2-9]xl)$/.test(base)) cat = 'cls-typo';
      else if (SPACE.test(base)) cat = 'cls-space';
      else if (SIZE.test(base)) cat = 'cls-size';
      else if (BORDER.test(base)) cat = 'cls-border';
      else if (LAYOUT.test(base)) cat = 'cls-layout';
      return { variant, base, cat };
    }

    function escapeHtml(s) {
      return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    // Tokenizador que respeta paréntesis: `boton(px-6 py-2)` es UN token;
    // un paréntesis suelto (m[3]) se pinta tal cual para no romper el alineado.
    function renderHighlight(text, caret) {
      const re = /(\s+)|([^\s()]+(?:\([^()]*\))?)|([()])/g;
      let m;
      let html = '';
      while ((m = re.exec(text)) !== null) {
        if (m[1] !== undefined) { html += escapeHtml(m[1]); continue; }
        if (m[3] !== undefined) { html += `<span class="cls-ellipsis">${escapeHtml(m[3])}</span>`; continue; }
        const tok = m[2];
        const cm = tok.match(/^([A-Za-z][A-Za-z0-9_-]*)\(([^()]*)\)$/);
        if (cm) {
          // componente: nombre( … ) — nombre en naranja, interior coloreado por categoría
          const inner = cm[2].trim();
          // sólo se validan las clases internas si el token nombre(…) está terminado
          const complete = tokenComplete(text, m.index, m.index + tok.length, caret);
          html += `<span class="cls-component">${escapeHtml(cm[1])}(</span>`;
          if (inner === '' || /^(…|\.\.\.)$/.test(inner)) {
            html += `<span class="cls-ellipsis">${escapeHtml(inner === '' ? '…' : inner)}</span>`;
          } else {
            const parts = [];
            for (const cls of inner.split(/\s+/)) {
              if (!cls) continue;
              const { variant, base, cat } = classCategory(cls);
              const bad = (complete && !isTokenValid(cls)) ? ' cls-invalid' : '';
              parts.push((variant ? `<span class="cls-variant">${escapeHtml(variant)}</span>` : '') +
                         `<span class="${cat}${bad}">${escapeHtml(base)}</span>`);
            }
            html += parts.join(' ');
          }
          html += `<span class="cls-component">)</span>`;
        } else {
          const { variant, base, cat } = classCategory(tok);
          // v0.13.0: typos subrayados, pero sólo cuando el token está terminado
          // (espacio antes y después, o el caret ya salió); mientras se escribe no se marca
          const complete = tokenComplete(text, m.index, m.index + tok.length, caret);
          const bad = (complete && !isTokenValid(tok)) ? ' cls-invalid' : '';
          html += (variant ? `<span class="cls-variant">${escapeHtml(variant)}</span>` : '') +
                  `<span class="${cat}${bad}">${escapeHtml(base)}</span>`;
        }
      }
      // espacio extra final para que el alto cuadre con el textarea
      highlightEl.innerHTML = html + '\n';
    }

    function syncHighlight() {
      renderHighlight(textarea.value, textarea.selectionStart);
      highlightEl.scrollTop = textarea.scrollTop;
      highlightEl.scrollLeft = textarea.scrollLeft;
    }

    /* ------------------------------------------------------------------ */
    /* v0.19.0 (rama estructura-color): resaltado de sintaxis del editor de */
    /* Estructura (HTML plano). Mismo mecanismo que el de clases: pre detrás */
    /* del textarea transparente, con métricas idénticas para alinear.      */
    /* Paleta: tags HTML en azul, atributos sky, strings verde, {{ … }}     */
    /* ámbar, bloques de control (range/end/if…) violeta, comentarios gris */
    /* ------------------------------------------------------------------ */

    function paintTag(tag) {
      let h = '';
      let i = 0;
      const open = tag.match(/^<\/?/);
      h += `<span class="sx-tag">${escapeHtml(open ? open[0] : '<')}</span>`;
      i = open ? open[0].length : 1;
      const name = tag.slice(i).match(/^[a-zA-Z][\w-]*/);
      if (name) { h += `<span class="sx-tag">${escapeHtml(name[0])}</span>`; i += name[0].length; }
      while (i < tag.length) {
        const rest = tag.slice(i);
        if (rest[0] === '>') { h += '<span class="sx-tag">&gt;</span>'; break; }
        let m = rest.match(/^\s+/);
        if (m) { h += escapeHtml(m[0]); i += m[0].length; continue; }
        m = rest.match(/^("[^"]*"|'[^']*')/);
        if (m) { h += `<span class="sx-str">${escapeHtml(m[0])}</span>`; i += m[0].length; continue; }
        m = rest.match(/^[^\s=>\/"']+/);
        if (m) {
          const eq = tag.slice(i + m[0].length).startsWith('=');
          h += `<span class="sx-attr">${escapeHtml(m[0])}</span>` + (eq ? '<span class="sx-tag">=</span>' : '');
          i += m[0].length + (eq ? 1 : 0);
          continue;
        }
        h += escapeHtml(rest[0]); i++;
      }
      return h;
    }

    function renderEmmetHighlight(text) {
      const re = /\{\{-?\s*\/\*[\s\S]*?\*\/\s*-?\}\}|\{\{-?[\s\S]*?-?\}\}|<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>|<[^>]*>?/g;
      let last = 0, m, html = '';
      while ((m = re.exec(text)) !== null) {
        html += escapeHtml(text.slice(last, m.index));
        const tok = m[0];
        if (tok.startsWith('{{/*') || tok.startsWith('<!--')) {
          html += `<span class="sx-comment">${escapeHtml(tok)}</span>`;
        } else if (tok.startsWith('{{')) {
          const inner = tok.replace(/^\{\{-?\s*/, '').replace(/\s*-?\}\}$/, '').trim();
          const cls = /^(range|end|if|with|block|define|else)\b/.test(inner) ? 'sx-block' : 'sx-tpl';
          html += `<span class="${cls}">${escapeHtml(tok)}</span>`;
        } else if (tok.startsWith('<')) {
          html += paintTag(tok);
        } else {
          html += escapeHtml(tok);
        }
        last = m.index + tok.length;
      }
      html += escapeHtml(text.slice(last));
      emmetHighlightEl.innerHTML = html + '\n'; // '\n' final para que el alto cuadre con el textarea
    }

    function syncEmmetHighlight() {
      if (!emmetHighlightEl) return;
      renderEmmetHighlight(emmetInput.value);
      emmetHighlightEl.scrollTop = emmetInput.scrollTop;
      emmetHighlightEl.scrollLeft = emmetInput.scrollLeft;
    }

    // v0.14.1: si el elemento seleccionado es un item de un bucle (matchCount>1),
    // la preview se aplica a TODOS los items (currentLoopSelector), no sólo al clicado.
    function previewTargets() {
      if (currentLoopSelector) {
        try {
          const t = [...document.querySelectorAll(currentLoopSelector)];
          if (t.length > 1) return t;
        } catch { /* selector no aplicable */ }
      }
      return currentTarget ? [currentTarget] : [];
    }

    // Aplica la preview en vivo al elemento (componentes: nombre(…) → nombre, etc.)
    function applyLivePreview() {
      const val = previewClasses(textarea.value);
      const targets = previewTargets();
      if (!previewOriginals) previewOriginals = new Map(targets.map(t => [t, t.getAttribute('class') || '']));
      for (const t of targets) t.className = val;
    }

    // v0.14.1: restaura las clases originales de la preview (al cerrar el panel o deshacer)
    function restorePreview() {
      if (previewOriginals) {
        for (const [t, c] of previewOriginals) {
          if (t.isConnected) t.setAttribute('class', c);
        }
      }
      previewOriginals = null;
    }

    // Muestra la pista sólo si hay algún componente conocido en el editor
    function updateCompHint() {
      const re = /([A-Za-z][A-Za-z0-9_-]*)\(/g;
      let has = false;
      let m;
      while ((m = re.exec(textarea.value)) !== null) {
        if (componentsMap[m[1]] !== undefined) { has = true; break; }
      }
      compHintEl.style.display = has ? 'block' : 'none';
    }

    // v0.13.0 — pista de typos: "X no existe — ¿quizás Y?" (la clase conocida más parecida)
    //Sólo tokens terminados (espacio antes y después, o caret fuera): mientras se escribe no se avisa
    function invalidTokensIn(text, caret) {
      const out = [];
      const re = /(\s+)|([^\s()]+(?:\([^()]*\))?)|([()])/g;
      let m;
      text = String(text);
      while ((m = re.exec(text)) !== null) {
        if (m[1] !== undefined || m[3] !== undefined) continue;
        const tok = m[2];
        if (!tokenComplete(text, m.index, m.index + tok.length, caret)) continue; // aún se está escribiendo
        const cm = tok.match(/^([A-Za-z][A-Za-z0-9_-]*)\(([^()]*)\)$/);
        if (cm) {
          const inner = cm[2].trim();
          if (inner === '' || /^(…|\.\.\.)$/.test(inner)) continue; // componente colapsado: nada que validar dentro
          for (const cls of inner.split(/\s+/)) {
            if (cls && !isTokenValid(cls)) out.push(cls);
          }
        } else if (!isTokenValid(tok)) {
          out.push(tok);
        }
      }
      return out;
    }

    function updateTypoHint() {
      const inv = invalidTokensIn(textarea.value, textarea.selectionStart);
      if (!inv.length) { typoHintEl.style.display = 'none'; typoHintEl.textContent = ''; return; }
      const first = inv[0];
      const base = first.split(':').pop();
      let best = null, bestD = Infinity;
      const pool = [...knownClasses, ...Object.keys(componentsMap)];
      for (const c of pool) {
        const d = levenshtein(base, c.split(':').pop());
        if (d < bestD) { bestD = d; best = c; }
      }
      const maxD = Math.max(2, Math.floor(base.length / 3));
      typoHintEl.textContent = (best && bestD <= maxD)
        ? `${first} no existe — ¿quizás ${best}?`
        : `${first} no existe en el build de Tailwind`;
      typoHintEl.style.display = 'block';
    }

    // v0.13.0 — autocompletado con Tab: completa el token del caret con clases
    // conocidas de la web (+ componentes + variantes); Tab repetido cicla.
    let tabCycle = null; // { start, matches, index }

    function candidatesFor(token) {
      let prefix = '', base = token;
      const idx = token.lastIndexOf(':');
      if (idx >= 0 && !token.includes('[')) { prefix = token.slice(0, idx + 1); base = token.slice(idx + 1); }
      if (!base && !prefix) return [];
      let pool;
      if (prefix) {
        pool = [
          ...[...knownClasses].filter(c => !c.includes(':') && c.startsWith(base)).map(c => prefix + c),
          ...Object.keys(componentsMap).filter(n => n.startsWith(base)).map(n => prefix + n)
        ];
      } else {
        pool = [
          ...[...knownClasses].filter(c => c.startsWith(base)),
          ...Object.keys(componentsMap).filter(n => n.startsWith(base)),
          ...VARIANTS.filter(v => v.startsWith(base) && v !== base).map(v => v + ':')
        ];
      }
      const uniq = [...new Set(pool)].filter(c => c !== token && c !== prefix);
      uniq.sort((a, b) => a.length - b.length || a.localeCompare(b));
      return uniq;
    }

    function completeWithTab(shiftKey) {
      const value = textarea.value;
      const pos = textarea.selectionStart;
      if (pos == null) return;
      let cur = currentToken(value, pos);
      // ¿ciclando sobre una completar anterior? (caret justo después de "match "):
      // entonces el token anterior es el que acabamos de completar
      if (!cur.token && tabCycle && pos > 0) {
        const prev = currentToken(value, pos - 1);
        if (prev.token && prev.token === tabCycle.matches[tabCycle.index] && prev.start === tabCycle.start) cur = prev;
      }
      if (!cur.token) { tabCycle = null; return; }
      if (tabCycle && cur.token === tabCycle.matches[tabCycle.index] && cur.start === tabCycle.start) {
        if (tabCycle.matches.length === 1) { tabCycle = null; return; } // un único match ya puesto → no-op
        tabCycle.index = shiftKey
          ? (tabCycle.index - 1 + tabCycle.matches.length) % tabCycle.matches.length
          : (tabCycle.index + 1) % tabCycle.matches.length;
      } else {
        const matches = candidatesFor(cur.token).filter(c => c !== cur.token);
        if (!matches.length) { tabCycle = null; return; } // sin match (o ya aplicado): Tab no hace nada
        tabCycle = { start: cur.start, matches, index: shiftKey ? matches.length - 1 : 0 };
      }
      const chosen = tabCycle.matches[tabCycle.index];
      const insert = chosen + (chosen.endsWith(':') ? '' : ' '); // variante → sin espacio, para seguir tecleando
      // al reemplazar, tragamos los espacios que queden detrás para no acumularlos al ciclar
      let end = cur.end;
      while (end < value.length && /\s/.test(value[end])) end++;
      // v0.13.2: caret DESPUÉS del espacio → seguir escribiendo empieza un token nuevo
      // (antes quedaba dentro de la clase completada y las letras la corrompían)
      const caret = cur.start + insert.length;
      setEditorValue(value.slice(0, cur.start) + insert + value.slice(end), caret); // v0.13.6: sin perder el caret
      applyLivePreview();
      syncHighlight();
      updateCompHint();
      updateTypoHint();
      scheduleKnownRefresh();
    }

    // Clic DENTRO de un componente colapsado nombre(…) → se despliega
    // con sus clases internas dentro del paréntesis, caret DENTRO del paréntesis
    // (justo antes del ")"), para seguir escribiendo ahí mismo.
    // v0.13.2: sólo si el clic cae estrictamente dentro del token (no en los bordes:
    // justo antes o después es donde se clica para escribir otra clase) y sólo con
    // clic: las flechas nunca mutan el texto (antes el caret "se enganchaba").
    // v0.13.6: el despliegue pasa por setEditorValue → el caret no salta al final.
    function expandComponentAtCaret() {
      if (!currentTarget) return;
      const pos = textarea.selectionStart;
      if (pos == null) return;
      const val = textarea.value;
      const re = /([A-Za-z][A-Za-z0-9_-]*)\(\s*(?:…|\.\.\.)\s*\)/g;
      let m;
      while ((m = re.exec(val)) !== null) {
        if (pos > m.index && pos < m.index + m[0].length) {
          const name = m[1];
          if (componentsMap[name] === undefined) return;
          const expanded = name + '(' + componentsMap[name] + ')';
          const caret = m.index + expanded.length - 1; // dentro del paréntesis, antes de ")"
          setEditorValue(val.slice(0, m.index) + expanded + val.slice(m.index + m[0].length), caret);
          syncHighlight();
          applyLivePreview();
          updateCompHint();
          updateTypoHint();
          scheduleKnownRefresh();
          return;
        }
      }
    }

    console.log('[visual-inspector] Elementos del panel obtenidos:', {
      panelEl: !!panelEl, infoFileEl: !!infoFileEl, infoMenu: !!infoMenu,
      btnInfo: !!btnInfo, btnOpenMd: !!btnOpenMd,
      textarea: !!textarea, btnClose: !!btnClose, btnSave: !!btnSave
    });

    let toastTimer = null;
    function hideToast() {
      if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
      toast.classList.remove('show', 'sticky');
    }
    function showToast(msg, cls, ms) {
      // v0.13.14 (petición #8): warn/error quedan FIJOS con botón × (da tiempo a leerlos);
      // success/info se auto-ocultan (ms por defecto 2000). ms=0 fuerza fijo.
      hideToast();
      toastMsg.textContent = msg;
      toast.className = 'vi-toast' + (cls ? ' ' + cls : '');
      toast.classList.add('show');
      if (cls === 'warn' || cls === 'error' || ms === 0) toast.classList.add('sticky');
      else toastTimer = setTimeout(hideToast, ms || 2000);
    }
    toastX.addEventListener('click', hideToast);

    // Muestra una pestaña y oculta las demás (.vi-tab-page.show)
    function showTab(name) {
      shadow.querySelectorAll('.vi-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
      shadow.querySelectorAll('.vi-tab-page').forEach(p => p.classList.toggle('show', p.dataset.tab === name));
      // v0.14.0: panel ancho en Estructura (HTML plano), normal en Estilo
      panelEl.classList.toggle('vi-wide', name === 'estructura');
    }

    function hidePanel() {
      restorePreview(); // v0.14.1: deshace la preview en vivo (también en bucles)
      panelEl.style.display = 'none';
      currentTarget = null;
      navStack = []; navIndex = -1; // v0.14.4
      currentIntraOverride = null; // v0.15.0
      currentDv = '';
      currentInRange = false;
      currentLoop = null;
      currentMatchCount = 1;
      currentLoopSelector = '';
      inrangeEl.style.display = 'none';
      loopActionsEl.style.display = 'none';
      btnLoopAppend.style.display = 'none';
      infoMenu.classList.remove('open');
      setEditorValue('');
      clearEmmetPreview();
      hideDiff(); // v0.15.0
      document.documentElement.style.pointerEvents = 'auto';
      undockButton();
      // Al cerrar el panel se reanuda el modo inspección (si estaba activo)
      if (inspectorEnabled) resumeInspection();
    }

    function showPanel() {
      panelEl.style.display = 'flex';
      document.documentElement.style.pointerEvents = 'none';
      panelEl.style.pointerEvents = 'auto';
      dockButton();
    }

    // Con el panel abierto, el botón se oculta (no cumple función)
    function dockButton() {
      if (!floatBtn) return; // v0.20.0: sin botón flotante (ui.floatButton=false)
      floatBtn.style.display = 'none';
    }

    function undockButton() {
      if (!floatBtn) return; // v0.20.0
      floatBtn.style.display = 'flex';
      floatBtn.style.top = '50%';
      floatBtn.style.right = '24px';
      floatBtn.style.transform = 'translateY(-50%)';
      setBtnVisual(inspectorEnabled ? 'inspect' : 'idle');
    }

    // v0.14.4: cadena de ancestros del elemento hasta <body> inclusive, sin entrar
    // en el host del inspector ni sus overlays: [body, main, …, el]. <html> queda
    // fuera a propósito (el puente edita body/html por regex, pero html no se
    // selecciona desde la UI).
    function buildNavStack(el) {
      const stack = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
        if (cur === host || (host && host.contains(cur))) break;
        stack.unshift(cur);
        if (cur === document.body) break;
        cur = cur.parentElement;
      }
      return stack;
    }

    function openInspector(el, opts) {
      const fromNav = !!(opts && opts.fromNav); // v0.14.4: navegación con ↑/↓ (no reconstruye el stack)
      currentTarget = el;
      if (!fromNav) {
        navStack = buildNavStack(el);
        navIndex = navStack.length - 1;
        currentIntraOverride = null; // v0.15.0
      }
      originalClasses = el.getAttribute('class') || '';
      currentFilePath = detectCurrentFile(el);
      currentSelector = getStrictSelector(el);
      currentIndex = getElementIndex(el);
      currentDv = el.getAttribute('data-dv') || '';
      currentInRange = false;
      currentLoop = null;
      // v0.14.3: matchCount se cuenta sobre el selector BASE (sin nth en segmentos sin
      // data-dv): >1 ⇒ el elemento está dentro de un {{ range }} (los items comparten ruta).
      currentLoopSelector = loopBaseSelector(currentSelector);
      currentMatchCount = 1;
      currentLoopIndex = 0;
      previewOriginals = null;
      try {
        const all = [...document.querySelectorAll(currentLoopSelector)];
        currentMatchCount = Math.max(1, all.length);
        currentLoopIndex = Math.max(0, all.indexOf(el));
      } catch { /* selector no aplicable */ }
      inrangeEl.style.display = 'none';
      loopActionsEl.style.display = 'none';
      btnLoopAppend.style.display = 'none';

      infoFileEl.textContent = currentFilePath;
      refEl.textContent = shortLabel(el);
      infoMenu.classList.remove('open');
      clearEmmetPreview();
      hideDiff(); // v0.15.0: al seleccionar otro elemento se descarta cualquier diff pendiente

      // ¿El elemento vive dentro de {{ range }}/{{ if }}/{{ with }}? (plantilla compartida:
      // no puede llevar data-dv estático; los textos/url/clases por instancia van en el .md)
      fetch(BRIDGE_BASE + '/locate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filePath: currentFilePath,
          dv: currentDv || undefined,
          selector: currentSelector,
          index: currentIndex,
          matchCount: currentMatchCount, // v0.14.1
          loopIndex: currentLoopIndex,    // v0.14.1
          ...(currentIntraOverride != null ? { intraIndex: currentIntraOverride } : {}) // v0.15.0
        })
      })
        .then(r => r.json())
        .then(j => {
          if (!currentTarget || !j || !j.ok) return;
          // v0.13.8 (issue #5): el nodo viene de una plantilla {{ … }} (p. ej. svg servido
          // desde assets/ vía partial): no es editable desde el inspector
          if (j.fromTemplate) {
            inrangeEl.textContent = (j.hint || 'Este nodo no está escrito en el layout (viene de {{ … }}, p. ej. assets/ vía partial).') + ' Archivo: ' + (j.file || '—') + '.';
            inrangeEl.style.display = '';
            return;
          }
          currentLoop = j.loop || null; // v0.14.1: { expr, index, count } si se resolvió a la plantilla del bucle
          currentInRange = !!j.inRange || !!currentLoop;
          if (currentLoop && currentLoop.expr) {
            // v0.14.1: elemento de un bucle resuelto a su plantilla — editar aplica a TODOS
            // v0.15.0: si el item tiene varios hermanos idénticos (anchors con sus {{ … }}),
            // un select permite elegir a mano QUÉ nodo de la plantilla se edita (prima sobre g%k)
            const anchors = Array.isArray(currentLoop.anchors) ? currentLoop.anchors : null;
            const baseTxt = `Plantilla compartida de {{ range ${currentLoop.expr} }} — item ${currentLoop.index + 1} de ${currentLoop.count}. Al guardar, el cambio aplica a los ${currentLoop.count} elementos del bucle (${j.file || currentFilePath}).`;
            if (anchors && anchors.length > 1) {
              const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
              const opts = anchors.map(a => {
                const label = `${a.tag}${a.tpls && a.tpls.length ? ' · ' + a.tpls.join(' ') : ''}`;
                return `<option value="${a.intra}"${a.intra === currentLoop.intra ? ' selected' : ''}>${esc(label)} (${a.intra + 1}/${anchors.length})</option>`;
              }).join('');
              inrangeEl.innerHTML = esc(baseTxt) + `<br>Nodo de la plantilla: <select class="vi-select" id="vi-loop-anchor" style="width:auto;display:inline-block;margin-top:4px;max-width:100%">${opts}</select>`;
              inrangeEl.querySelector('#vi-loop-anchor').addEventListener('change', (ev) => {
                currentIntraOverride = Number(ev.target.value);
                showToast('Anchor fijado: se editará el nodo ' + (Number(ev.target.value) + 1) + ' de la plantilla');
              });
            } else {
              inrangeEl.textContent = baseTxt;
            }
            inrangeEl.style.display = '';
            loopActionsEl.style.display = '';
          } else if (currentInRange) {
            inrangeEl.textContent = 'dentro de {{ range }}: plantilla compartida — no lleva data-dv. Textos/url/clases por instancia: ' + guessContentFile() + '. Cambiar la plantilla afecta a todos los elementos del bucle.';
            inrangeEl.style.display = '';
            loopActionsEl.style.display = '';
          } else if (j.loopAmbiguous && j.loopAmbiguous.length) {
            // v0.14.1: el selector matchea en varios bucles y no trae data-dv de ancestro
            inrangeEl.textContent = `AMBIGUO: ese selector matchea dentro de varios bucles (${j.loopAmbiguous.join(', ')}) y sin data-dv de ancestro no se puede saber cuál editas. Recarga la página (el inspector nuevo incluye [data-dv] en el selector) o etiqueta el contenedor del bucle con data-dv.`;
            inrangeEl.style.display = '';
          } else if (j.loopSuspected) {
            // v0.14.1: hay varios elementos en el DOM pero el match no cayó en ningún bucle
            inrangeEl.textContent = `Hay ${currentMatchCount} elementos con este selector en el DOM pero la plantilla no está dentro de ningún {{ range }} (cayó en ${j.file || '—'}). Etiqueta el contenedor con data-dv para editarlo sin riesgo.`;
            inrangeEl.style.display = '';
          }
        })
        .catch(() => { /* el puente puede no estar; el resto del panel sigue funcionando */ });
      loadStructure(emmetClassesChk.checked); // pestaña Estructura: emmet de la sección del elemento
      infoMdEl.textContent = guessContentFile();
      setEditorValue(displayClasses(originalClasses)); // componentes conocidos → nombre(…) (v0.13.6: setEditorValue)
      originalClasses = textarea.value;
      const shownAtOpen = textarea.value;
      refreshKnownClasses();
      syncHighlight();
      updateCompHint();
      updateTypoHint();
      // Si el mapa de componentes llega después (primera carga), re-pintar colapsado
      // sin pisar lo que el usuario haya escrito mientras tanto (v0.13.6: sin mover el
      // caret: setEditorValue preserva la selección si el foco ya está en el editor)
      loadComponents().then(() => {
        if (currentTarget === el && textarea.value === shownAtOpen) {
          setEditorValue(displayClasses(el.getAttribute('class') || ''));
          originalClasses = textarea.value;
          syncHighlight();
          updateCompHint();
          updateTypoHint();
        }
      });
      if (!fromNav) textarea.focus(); // v0.14.4: al navegar con ↑/↓ el foco se queda donde estaba
      showPanel();
      if (!fromNav) showTab('estilo'); // al seleccionar un elemento nuevo, siempre se abre en Estilo
      // Al abrirse el panel, el modo inspección queda oculto/pausado
      pauseInspection();
      console.log('[visual-inspector] Clases cargadas:', originalClasses, '| selector:', currentSelector, '| dv:', currentDv, '| archivo:', currentFilePath);
    }

    btnClose.addEventListener('click', hidePanel);
    panel.addEventListener('click', (e) => e.stopPropagation());

    // Pestañas del panel
    shadow.querySelectorAll('.vi-tab').forEach(t => {
      t.addEventListener('click', () => showTab(t.dataset.tab));
    });

    // Copiar referencia (archivo + dv + selector + index…) como JSON para una IA externa.
    // dv es la identidad estable; selector/index quedan como fallback para elementos sin etiquetar.
    btnCopyRef.addEventListener('click', () => {
      if (!currentTarget) { showToast('Selecciona antes un elemento de la página'); return; }
      let matchCount = 1;
      try { matchCount = Math.max(1, document.querySelectorAll(currentSelector).length); } catch { /* selector no aplicable al DOM */ }
      const payload = {
        url: window.location.pathname,
        filePath: currentFilePath,
        dv: currentDv || null,
        inRange: currentInRange,
        selector: currentSelector,
        index: currentIndex,
        matchCount,
        contentFile: guessContentFile(),
        outerHTML: (currentTarget.outerHTML || '').slice(0, 1500)
      };
      navigator.clipboard.writeText(JSON.stringify(payload, null, 2))
        .then(() => showToast('Referencia copiada'))
        .catch(() => showToast('Error al copiar'));
    });

    // (El botón "Fijar id" desapareció en v0.10.0: el data-dv se fija solo al
    // guardar — POST /save devuelve assignedDv. POST /assign-id queda como
    // endpoint manual en el puente.)

    // Todo handler del editor a prueba de errores (v0.13.2): un fallo interno nunca
    // rompe la escritura ni el caret del textarea. v0.13.6: se captura la selección
    // antes y se re-afirma después, por si cualquier handler interno tocara el valor
    // (con el foco dentro de nombre(…) el caret se descontrolaba al escribir).
    textarea.addEventListener('input', () => {
      const s = textarea.selectionStart;
      const e = textarea.selectionEnd;
      try {
        applyLivePreview();
        syncHighlight();
        updateCompHint();
        updateTypoHint();
        scheduleKnownRefresh(); // la preview puede haber generado clases nuevas en el build vivo
      } catch (err) { console.error('[visual-inspector] input:', err); }
      if (document.activeElement === textarea && s != null) {
        try { textarea.setSelectionRange(Math.min(s, textarea.value.length), Math.min(e == null ? s : e, textarea.value.length)); } catch { /* sin foco */ }
      }
    });

    // v0.13.0 — Tab completa el token del caret con clases conocidas (cicla con Tab repetido)
    textarea.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      e.preventDefault();
      try { completeWithTab(e.shiftKey); } catch (err) { console.error('[visual-inspector] Tab:', err); }
    });

    // Clic DENTRO de un componente colapsado nombre(…) → se despliega (sin flechas)
    textarea.addEventListener('click', () => {
      try { expandComponentAtCaret(); } catch (err) { console.error('[visual-inspector] expand:', err); }
    });

    textarea.addEventListener('scroll', () => {
      highlightEl.scrollTop = textarea.scrollTop;
      highlightEl.scrollLeft = textarea.scrollLeft;
    });

    btnUndo.addEventListener('click', () => {
      restorePreview(); // v0.14.1: vuelve a las clases originales antes de re-aplicar
      setEditorValue(originalClasses); // v0.13.6: conserva el caret
      applyLivePreview();
      syncHighlight();
      updateCompHint();
      updateTypoHint();
    });

    btnCopy.addEventListener('click', () => {
      navigator.clipboard.writeText(textarea.value).then(() => showToast('Clases copiadas'));
    });

    // v0.14.1: appendTpl=true → POST /save con appendToTemplateClass (añade clases fijas
    // junto a class="{{ … }}"; aplican a todo el bucle). Devuelve el result del puente.
    async function saveClasses(appendTpl) {
      if (!currentTarget) return null;
      const newClasses = textarea.value.trim();
      try {
        const response = await fetch(BRIDGE_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filePath: currentFilePath,
            dv: currentDv || undefined,
            selector: currentSelector,
            index: currentIndex,
            newClasses: newClasses,
            matchCount: currentMatchCount, // v0.14.1
            loopIndex: currentLoopIndex,   // v0.14.1
            ...(currentIntraOverride != null ? { intraIndex: currentIntraOverride } : {}), // v0.15.0
            ...(appendTpl ? { appendToTemplateClass: true } : {}) // v0.14.1
          })
        });
        const result = await response.json();
        if (response.ok && result.ok) {
          // Si el elemento no tenía data-dv, el puente se lo ha fijado al guardar
          if (result.assignedDv) {
            currentDv = String(result.assignedDv);
            if (currentTarget) currentTarget.setAttribute('data-dv', currentDv);
            if (currentTarget) refEl.textContent = shortLabel(currentTarget);
          }
          // v0.12.0: operaciones de clases componente (nombre(…), nombre(eliminar)…)
          const comps = Array.isArray(result.components)
            ? result.components.filter(c => c.action !== 'collapsed')
            : [];
          const parts = [];
          if (result.loop && result.loop.expr) {
            // v0.14.1: guardado en la plantilla del bucle → aplica a todos los items
            parts.push(`plantilla de {{ range ${result.loop.expr} }}: aplica a los ${result.loop.count} elementos del bucle (item ${result.loop.index + 1})`);
          } else if (result.inRange || currentInRange) parts.push('plantilla compartida: afecta a todos los elementos del bucle');
          else if (result.assignedDv) parts.push('data-dv=' + result.assignedDv + ' fijado automáticamente');
          if (result.appendedToTemplateClass) parts.push('clases fijas añadidas junto a class="{{ … }}": aplican a todo el bucle');
          for (const c of comps) {
            if (c.action === 'created') parts.push(`componente ${c.name} creado (${c.usage || 0} uso${c.usage === 1 ? '' : 's'} en la web)`);
            else if (c.action === 'updated') parts.push(`componente ${c.name} actualizado — afecta a ${c.usage || 0} elemento${c.usage === 1 ? '' : 's'}`);
            else if (c.action === 'deleted') parts.push(`componente ${c.name} eliminado del CSS` + (c.usage ? ` — quedan ${c.usage} elemento${c.usage === 1 ? '' : 's'} con la clase pero sin estilo` : ''));
          }
          showToast(parts.length ? 'Guardado en disco · ' + parts.join(' · ') : 'Guardado en disco', 'vi-toast success', result.loop ? 6000 : undefined);
          if (result.warning) showToast(result.warning, 'warn', 6000); // v0.13.11 (issue #3): p. ej. tailwind sin soporte de @apply en @utility
          if (comps.length) await loadComponents(); // refrescar el mapa (creado/borrado)
          if (result.savedClasses !== undefined) {
            // lo que quedó en el layout, otra vez colapsado para mostrar: nombre(…)
            setEditorValue(displayClasses(result.savedClasses)); // v0.13.6: conserva el caret
            originalClasses = textarea.value;
          } else {
            originalClasses = newClasses;
          }
          syncHighlight();
          updateCompHint();
          updateTypoHint();
          btnLoopAppend.style.display = 'none';
        } else {
          // v0.13.10 (issue #2): el 500 de class="{{ … }}" (u otros) se muestra como aviso
          // ámbar visible con el hint del puente (qué hacer: editar la variable en el .md)
          showToast('Error: ' + (result.error || 'desconocido') + (result.hint ? ' — ' + result.hint : ''), 'warn', 5000);
          if (result.loopAmbiguous) {
            // v0.14.1: el selector sin data-dv de ancestro es ambiguo entre varios bucles
            inrangeEl.textContent = 'AMBIGUO: el selector matchea en varios bucles (' + (result.files || []).join(', ') + '). Nada se ha guardado. Recarga la página para que el selector lleve [data-dv] de los ancestros.';
            inrangeEl.style.display = '';
          }
          // v0.14.1: si estamos en un bucle y el class es plantilla, ofrecer añadir las
          // clases como fijas a la plantilla (aplican a todos los items del bucle)
          if ((currentInRange || currentLoop) && result.hint && /class="\{\{/.test(result.error || '')) {
            btnLoopAppend.style.display = '';
            if (loopActionsEl.style.display === 'none') loopActionsEl.style.display = '';
          }
        }
        return result;
      } catch (err) {
        showToast('No se pudo contactar con el puente (puerto 3000)');
        console.error(err);
        return null;
      }
    }

    btnSave.addEventListener('click', () => saveClasses(false));

    // v0.14.1: botones de la plantilla del bucle
    btnLoopEstructura.addEventListener('click', () => showTab('estructura'));
    btnLoopMd.addEventListener('click', () => {
      window.open(BRIDGE_BASE + '/content?path=' + encodeURIComponent(guessContentFile()), '_blank');
    });
    btnLoopAppend.addEventListener('click', () => saveClasses(true));

    /* ------------------------------------------------------------------ */
    /* Estructura (Emmet): el puente lee la sección (POST /structure) y   */
    /* la aplica (POST /structure-apply); aquí se previsualiza en vivo    */
    /* reemplazando el nodo raíz en el DOM.                                */
    /* ------------------------------------------------------------------ */

    function clearEmmetPreview() {
      // restaurar el nodo original si la previsualización lo quitó
      if (structOriginal && structParent) {
        for (const n of structPreviewNodes) n.remove();
        structParent.insertBefore(structOriginal, (structNext && structNext.parentNode === structParent) ? structNext : null);
      }
      structPreviewNodes = [];
      structOriginal = null;
      structHtmlCache = '';
      emmetHtmlPre.style.display = 'none';
      emmetHtmlPre.textContent = '';
    }

    async function loadStructure(showClasses) {
      if (!currentTarget) return;
      try {
        const r = await fetch(BRIDGE_BASE + '/structure', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filePath: currentFilePath,
            dv: currentDv || undefined,
            selector: currentSelector,
            index: currentIndex,
            matchCount: currentMatchCount, // v0.14.1
            loopIndex: currentLoopIndex,   // v0.14.1
            ...(currentIntraOverride != null ? { intraIndex: currentIntraOverride } : {}), // v0.15.0
            classes: !!showClasses,
            format: 'html' // v0.14.0 (rama estructura-html): vista HTML plano; emmet sólo inline (líneas sueltas)
          })
        });
        const j = await r.json();
        if (!currentTarget) return;
        if (r.ok && j.ok) {
          emmetInput.value = j.htmlView != null ? j.htmlView : j.abbreviation;
          structLoadedText = emmetInput.value;
          emmetDirty = false;
          structRootDv = j.rootDv ? String(j.rootDv) : '';
          structLocalVars = Array.isArray(j.localVars) ? j.localVars : [];
          structLiteralVars = (j.literalVars && typeof j.literalVars === 'object') ? j.literalVars : {};
          emmetClassesChk.checked = !!j.classes;
          emmetClassesLabel.title = j.classCount
            ? 'mostrar las ' + j.classCount + ' clases de la sección en el HTML'
            : 'mostrar las clases en el HTML';
          if (j.loop && j.loop.expr) showToast(`plantilla de {{ range ${j.loop.expr} }} — item ${j.loop.index + 1} de ${j.loop.count}: el cambio afecta a los ${j.loop.count} elementos del bucle`, undefined, 6000); // v0.14.1
          else if (j.inRange) showToast('dentro de {{ range }}: el cambio afecta a toda la plantilla compartida');
          if (j.hasHtmlComments) showToast('Aviso: la sección contiene comentarios HTML <!-- -->');
          // v0.13.7 (issue #6): en vista emmet el puente valida el round-trip
          if (j.viewFormat !== 'html' && j.roundTrip && j.roundTrip.ok === false) showToast('Aviso round-trip: ' + j.roundTrip.error + ' — esa parte habrá que editarla a mano');
        } else {
          emmetInput.value = '';
          structLoadedText = '';
          emmetDirty = false;
          structRootDv = '';
          showToast((j && j.error) || 'no se pudo cargar la estructura');
        }
        syncEmmetHighlight(); // v0.19.0: pintar el resaltado de lo servido
      } catch (err) {
        showToast('puente no disponible (puerto 3000)');
      }
    }

    // v0.14.0: línea emmet inline = no vacía, no empieza con '<' (tag/comentario HTML), no contiene '{{'
    function isEmmetLine(line) {
      const t = String(line).trim();
      return !!t && !t.startsWith('<') && !t.includes('{{');
    }

    // Expande las líneas emmet del HTML plano vía POST /emmet (el resto va tal cual).
    // Devuelve el HTML listo para previsualizar, o null si hubo error / está vacío.
    async function expandInlineClient(text) {
      if (!String(text).trim()) { showToast('Estructura vacía: al aplicar se borraría la sección'); return null; }
      const lines = String(text).split('\n');
      const parts = [];
      for (const ln of lines) {
        if (!isEmmetLine(ln)) { parts.push(ln); continue; }
        try {
          const r = await fetch(BRIDGE_BASE + '/emmet', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ abbreviation: ln.trim(), localVars: structLocalVars })
          });
          const j = await r.json();
          if (!r.ok || !j.ok) { showToast('Error: ' + (j.error || 'desconocido')); return null; }
          const indent = (ln.match(/^\s*/) || [''])[0];
          parts.push(j.html.split('\n').map((l, i) => (l.trim() || i === 0 ? indent + l : l)).join('\n'));
        } catch (err) {
          showToast('No se pudo contactar con el puente (puerto 3000)');
          console.error(err);
          return null;
        }
      }
      return parts.join('\n');
    }

    // v0.14.0: Tab expande la línea emmet bajo el caret in situ (vía /emmet)
    emmetInput.addEventListener('keydown', async (e) => {
      if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      const v = emmetInput.value;
      const pos = emmetInput.selectionStart;
      const lineStart = v.lastIndexOf('\n', Math.max(0, pos - 1)) + 1;
      const nl = v.indexOf('\n', pos);
      const lineEnd = nl === -1 ? v.length : nl;
      const line = v.slice(lineStart, lineEnd);
      if (!isEmmetLine(line)) return;
      e.preventDefault();
      try {
        const r = await fetch(BRIDGE_BASE + '/emmet', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ abbreviation: line.trim(), localVars: structLocalVars })
        });
        const j = await r.json();
        if (!r.ok || !j.ok) { showToast('Error: ' + (j.error || 'desconocido'), 'warn', 5000); return; }
        const indent = (line.match(/^\s*/) || [''])[0];
        const expanded = j.html.split('\n').map((l, i) => (l.trim() || i === 0 ? indent + l : l)).join('\n');
        emmetInput.value = v.slice(0, lineStart) + expanded + v.slice(lineEnd);
        emmetInput.selectionStart = emmetInput.selectionEnd = lineStart + expanded.length;
        emmetInput.dispatchEvent(new Event('input'));
      } catch (err) {
        showToast('No se pudo contactar con el puente (puerto 3000)');
      }
    });

    // v0.16.0 (rama estructura-fiable): pegar en Estructura quita los data-dv del
    // portapapeles (el puente también los reasigna solos al aplicar, pero así la
    // vista queda limpia y no se pega un id ajeno por accidente)
    emmetInput.addEventListener('paste', (e) => {
      const t = (e.clipboardData || window.clipboardData).getData('text');
      if (!/data-dv\s*=/.test(t)) return;
      e.preventDefault();
      const clean = t.replace(/\s+data-dv\s*=\s*("[^"]*"|'[^']*')/g, '');
      const pos = emmetInput.selectionStart;
      const v = emmetInput.value;
      emmetInput.value = v.slice(0, pos) + clean + v.slice(emmetInput.selectionEnd);
      emmetInput.selectionStart = emmetInput.selectionEnd = pos + clean.length;
      emmetInput.dispatchEvent(new Event('input'));
      showToast('data-dv del portapapeles quitados (se asignarán nuevos al aplicar)');
    });

    btnEmmetPreview.addEventListener('click', async () => {
      if (!currentTarget) { showToast('Selecciona antes un elemento de la página'); return; }
      const html = await expandInlineClient(emmetInput.value);
      if (html == null) return;
      clearEmmetPreview();
      // reemplazar en vivo el nodo raíz por lo expandido (se deshace al cerrar/editar)
      structOriginal = currentTarget;
      structParent = currentTarget.parentNode;
      structNext = currentTarget.nextSibling;
      const holder = new DOMParser().parseFromString('<div>' + html + '</div>', 'text/html').body;
      const nodes = Array.from(holder.childNodes);
      for (const n of nodes) structParent.insertBefore(n, structOriginal);
      structOriginal.remove();
      structPreviewNodes = nodes.filter(n => n.nodeType === 1);
      structHtmlCache = html;
      emmetHtmlPre.textContent = html;
      emmetHtmlPre.style.display = 'block';
      showToast('Previsualizado en vivo — "Aplicar" lo guarda en el layout');
    });

    // v0.15.0: diff antes de aplicar — Aplicar primero hace dryRun y muestra el diff;
    // con diff pendiente, Aplicar (o "Aplicar de verdad") confirma y escribe de verdad.
    function renderDiffLines(text) {
      const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      return String(text || '').split('\n').map(l => {
        if (l.startsWith('+')) return `<span class="add">${esc(l)}</span>`;
        if (l.startsWith('-')) return `<span class="del">${esc(l)}</span>`;
        return esc(l);
      }).join('\n');
    }
    function showDiff(j) {
      const blocks = [];
      if (j.diff) blocks.push(`<div class="vi-block-title">${j.file}</div>` + renderDiffLines(j.diff));
      if (j.mdDiff) blocks.push(`<div class="vi-block-title">${j.contentFile || 'content/'}</div>` + renderDiffLines(j.mdDiff));
      diffEl.innerHTML = blocks.join('\n') || '(sin cambios)';
      diffEl.style.display = 'block';
      diffActionsEl.style.display = 'flex';
      diffEl.scrollTop = 0;
      if (j.warnings && j.warnings.length) showToast(j.warnings.join(' '), 'warn', 0);
      // v0.16.0: avisar de data-dv reasignados al aplicar la estructura
      if (j.strippedDvs && j.strippedDvs.length) showToast('data-dv pegados quitados/reasignados: ' + j.strippedDvs.join(', '), 'warn', 6000);
      if (j.dvMoves && j.dvMoves.length) showToast('data-dv movidos de nodo: ' + j.dvMoves.map(m => `${m.dv} (${m.from}→${m.to})`).join(', '), 'warn', 6000);
    }
    function hideDiff() {
      pendingApply = null;
      diffEl.style.display = 'none';
      diffActionsEl.style.display = 'none';
      diffEl.innerHTML = '';
    }
    $('#vi-diff-cancel').addEventListener('click', hideDiff);
    $('#vi-diff-ok').addEventListener('click', () => btnEmmetApply.click());

    async function postStructureApply(dryRun) {
      if (!currentTarget) { showToast('Selecciona antes un elemento de la página'); return null; }
      const html = await expandInlineClient(emmetInput.value);
      if (html == null) return null; // vacío o hubo error
      structHtmlCache = html;
      try {
        const r = await fetch(BRIDGE_BASE + '/structure-apply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filePath: currentFilePath,
            dv: currentDv || undefined,
            selector: currentSelector,
            index: currentIndex,
            matchCount: currentMatchCount, // v0.14.1
            loopIndex: currentLoopIndex,   // v0.14.1
            ...(currentIntraOverride != null ? { intraIndex: currentIntraOverride } : {}), // v0.15.0
            rootDv: structRootDv || undefined,
            html: emmetInput.value, // v0.14.0: vista HTML plano; las líneas emmet inline se expanden en el puente
            contentFile: guessContentFile(),
            ...(dryRun ? { dryRun: true } : {}) // v0.15.0: primero diff, nada escrito
          })
        });
        return { status: r.status, body: await r.json() };
      } catch (err) {
        showToast('No se pudo contactar con el puente (puerto 3000)');
        console.error(err);
        return null;
      }
    }

    function onApplyOk(j) {
      const parts = [];
      parts.push(j.deleted ? 'Sección eliminada de ' + (j.file || currentFilePath) : 'Estructura aplicada en ' + (j.file || currentFilePath));
      if (j.assignedDvs && j.assignedDvs.length) parts.push('data-dv nuevo: ' + j.assignedDvs.join(', '));
      if (j.strippedDvs && j.strippedDvs.length) parts.push('data-dv pegados reasignados: ' + j.strippedDvs.join(', ')); // v0.16.0
      if (j.dvMoves && j.dvMoves.length) parts.push('data-dv movidos: ' + j.dvMoves.map(m => `${m.dv} (${m.from}→${m.to})`).join(', ')); // v0.16.0
      if (j.insertedVars && j.insertedVars.length) parts.push('añadidas al .md: ' + j.insertedVars.join(', '));
      if (j.loop && j.loop.expr) parts.push(`plantilla de {{ range ${j.loop.expr} }}: afecta a los ${j.loop.count} elementos del bucle`); // v0.14.1
      else if (j.inRange) parts.push('afecta a toda la plantilla compartida ({{ range }})');
      if (j.warnings && j.warnings.length) showToast(j.warnings.join(' '), 'warn', 0);
      showToast(parts.join(' · ') + ' — Hugo recarga solo', 'vi-toast success');
      hideDiff(); // v0.15.0
      clearEmmetPreview();
      loadStructure(emmetClassesChk.checked); // refrescar el editor con lo que quedó en disco
    }

    btnEmmetApply.addEventListener('click', async () => {
      // v0.15.0: con diff pendiente, el botón confirma la escritura real
      if (pendingApply) {
        const res = await postStructureApply(false);
        if (!res) return;
        if (res.status === 200 && res.body.ok) onApplyOk(res.body);
        else showToast('Error: ' + (res.body.error || 'desconocido') + (res.body.hint ? ' — ' + res.body.hint : ''), 'warn', 5000);
        return;
      }
      // primer paso: dryRun → mostrar el diff (nada se escribe todavía)
      const res = await postStructureApply(true);
      if (!res) return;
      const j = res.body;
      if (res.status !== 200 || !j.ok || !j.dryRun) {
        showToast('Error: ' + (j.error || 'desconocido') + (j.hint ? ' — ' + j.hint : ''), 'warn', 5000);
        return;
      }
      pendingApply = { html: emmetInput.value };
      showDiff(j);
      showToast('Diff listo — nada escrito todavía; revisa y pulsa "Aplicar de verdad"');
    });

    emmetInput.addEventListener('input', () => {
      emmetDirty = emmetInput.value !== structLoadedText;
      if (structPreviewNodes.length || structHtmlCache) clearEmmetPreview();
      if (pendingApply) hideDiff(); // v0.15.0: editar tras el diff descarta la propuesta pendiente
      syncEmmetHighlight(); // v0.19.0: repintar el resaltado de sintaxis
    });
    emmetInput.addEventListener('scroll', syncEmmetHighlight); // v0.19.0: el pre sigue al textarea

    // Toggle "clases": recarga la estructura con/sin clases; si hay edición pendiente, avisa y no recarga
    emmetClassesChk.addEventListener('change', () => {
      if (emmetDirty) {
        emmetClassesChk.checked = !emmetClassesChk.checked; // revertir
        showToast('Aplica o recarga los cambios antes de cambiar la vista de clases');
        return;
      }
      loadStructure(emmetClassesChk.checked);
    });

    /* Editor de content/ (botón ✎ de la cabecera): abre el .md asociado a la
       página actual en otra pestaña */
    btnOpenMd.addEventListener('click', () => {
      window.open(BRIDGE_BASE + '/content?path=' + encodeURIComponent(guessContentFile()), '_blank');
    });

    /* Dropdown "⋯ info": toggle al clicar el botón; se cierra al clicar en
       cualquier otro sitio (dentro del shadow e.target es el nodo real; fuera
       del host el evento llega a document con e.target re-targeteado al host) */
    btnInfo.addEventListener('click', () => {
      infoMenu.classList.toggle('open');
    });
    // v0.16.0 (rama estructura-fiable): etiquetar de golpe toda la página sin data-dv
    // (adopta los nodos puestos a mano en VSCode: un clic y ya son seleccionables)
    $('#vi-assign-all').addEventListener('click', async () => {
      const fp = ($('#vi-info-file').textContent || '').trim();
      infoMenu.classList.remove('open');
      if (!fp || fp === '—') { showToast('no hay layout destino en info'); return; }
      try {
        const r = await fetch(BRIDGE_BASE + '/assign-all', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filePath: fp })
        });
        const j = await r.json();
        if (r.ok && j.ok) {
          showToast(j.count ? `data-dv asignado a ${j.count} elemento(s) — Hugo recarga solo` : (j.message || 'todos tenían data-dv'), 'vi-toast success');
        } else {
          showToast('Error: ' + (j.error || 'desconocido'), 'warn', 0);
        }
      } catch (err) {
        showToast('puente no disponible (puerto 3000)');
      }
    });
    // Ojo: el panel hace stopPropagation (línea de arriba), así que el listener
    // de cierre va en el propio panel (mismo nodo: stopPropagation no bloquea
    // otros listeners del mismo nodo) para ver e.target real dentro del shadow.
    panel.addEventListener('click', (e) => {
      if (infoMenu.classList.contains('open') && e.target !== btnInfo && !infoMenu.contains(e.target)) {
        infoMenu.classList.remove('open');
      }
    });
    document.addEventListener('click', (e) => {
      if (e.target !== host && infoMenu.classList.contains('open')) infoMenu.classList.remove('open');
    }, true);

    /* ------------------------------------------------------------------ */
    /* Modo inspección                                                    */
    /* ------------------------------------------------------------------ */

    // position: fixed → las coordenadas de getBoundingClientRect valen tal cual,
    // no generan scroll horizontal y no se desacoplan al hacer scroll.
    let hoverOverlay = document.createElement('div');
    hoverOverlay.style.position = 'fixed';
    hoverOverlay.style.border = '2px solid #2563eb';
    hoverOverlay.style.borderRadius = '4px';
    hoverOverlay.style.pointerEvents = 'none';
    hoverOverlay.style.zIndex = '2147483646';
    hoverOverlay.style.boxSizing = 'border-box';
    hoverOverlay.style.width = '0';
    hoverOverlay.style.height = '0';
    document.body.appendChild(hoverOverlay);

    let hoverTooltip = document.createElement('div');
    hoverTooltip.style.position = 'fixed';
    hoverTooltip.style.background = '#0f172a';
    hoverTooltip.style.color = '#ffffff';
    hoverTooltip.style.padding = '4px 8px';
    hoverTooltip.style.borderRadius = '6px';
    hoverTooltip.style.fontSize = '11px';
    hoverTooltip.style.whiteSpace = 'nowrap';
    hoverTooltip.style.zIndex = '2147483647';
    hoverTooltip.style.opacity = '0';
    hoverTooltip.style.pointerEvents = 'none';
    document.body.appendChild(hoverTooltip);

    let hoveredEl = null;

    function updateOverlay(el) {
      // v0.14.4: <body> SÍ se resalta (es seleccionable y editable → baseof.html);
      // sólo <html> queda fuera de la UI.
      if (!el || el === document.documentElement) {
        hoverOverlay.style.width = '0';
        hoverOverlay.style.height = '0';
        hoverTooltip.style.opacity = '0';
        return;
      }
      const rect = el.getBoundingClientRect();
      hoverOverlay.style.left = rect.left + 'px';
      hoverOverlay.style.top = rect.top + 'px';
      hoverOverlay.style.width = rect.width + 'px';
      hoverOverlay.style.height = rect.height + 'px';
      hoverTooltip.textContent = '<' + el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + '>';
      // tooltip siempre dentro del viewport (nunca provoca scroll)
      let tx = rect.left + 6;
      if (tx + 120 > window.innerWidth) tx = window.innerWidth - 126;
      let ty = rect.top - 22;
      if (ty < 4) ty = rect.top + 4;
      hoverTooltip.style.left = tx + 'px';
      hoverTooltip.style.top = ty + 'px';
      hoverTooltip.style.opacity = '0.95';
    }

    function onMouseMove(e) {
      if (!inspectorEnabled) return;
      hoveredEl = e.target;
      updateOverlay(e.target);
    }

    // Al hacer scroll, el contorno sigue al elemento (fixed no se mueve solo)
    window.addEventListener('scroll', () => {
      if (inspectorEnabled && hoveredEl) updateOverlay(hoveredEl);
    }, { passive: true });

    function onClick(e) {
      if (!inspectorEnabled) return;
      // Si el clic ocurrió dentro del panel (Shadow DOM) o en el botón flotante, ignorar
      if (host && host.contains(e.target)) return;
      if (e.target.closest('#' + FLOAT_BTN_ID)) return;
      if (e.target === document.documentElement) return; // v0.14.4: <html> fuera; <body> sí se puede clicar
      e.preventDefault();
      e.stopPropagation();
      updateOverlay(null);
      openInspector(e.target);
    }

    // Visual del botón: 'idle' (negro flotante), 'inspect' (verde flotante), 'docked' (negro adocado al panel)
    function setBtnVisual(mode) {
      if (!floatBtn) return;
      // Esfera con gradiente radial: verde cuando el modo inspección está activo, negra en idle
      if (mode === 'inspect') floatBtn.style.background = 'radial-gradient(circle at 32% 28%, #6ee7b7 0%, #10b981 45%, #065f46 100%)';
      else floatBtn.style.background = 'radial-gradient(circle at 32% 28%, #64748b 0%, #1e293b 45%, #020617 100%)';
    }

    function resumeInspection() {
      document.body.style.cursor = 'crosshair';
      document.addEventListener('mousemove', onMouseMove, true);
      document.addEventListener('click', onClick, true);
    }

    function pauseInspection() {
      document.body.style.cursor = '';
      hoveredEl = null;
      updateOverlay(null);
      document.removeEventListener('mousemove', onMouseMove, true);
      document.removeEventListener('click', onClick, true);
    }

    function enableInspector() {
      inspectorEnabled = true;
      resumeInspection();
      setBtnVisual('inspect');
      console.log('[visual-inspector] Modo inspección ACTIVADO');
    }

    function disableInspector() {
      inspectorEnabled = false;
      pauseInspection();
      if (panelEl.style.display === 'flex') hidePanel();
      setBtnVisual('idle');
      console.log('[visual-inspector] Modo inspección DESACTIVADO');
    }

    /* ------------------------------------------------------------------ */
    /* Botón flotante                                                     */
    /* ------------------------------------------------------------------ */

    // v0.20.0 (rama sin-boton-flotante): el botón flotante es OPCIONAL — el puente sirve
    // GET /ui-config y, si devtools.config.json trae {"ui":{"floatButton":false}}, no
    // se crea (el modo inspección queda sólo con ⌥E/Alt+E). Sin puente → botón por defecto.
    let floatBtn = null;
    function createFloatButton() {
    floatBtn = document.createElement('div');
    floatBtn.id = FLOAT_BTN_ID;
    floatBtn.title = 'Inspector (⌥E) · panel abierto: ↑ padre, ↓ hijo (hasta body)';
    // Esfera 28x28: gradiente radial + sombras (exterior e inset) para efecto 3D;
    // negra en idle, verde cuando el modo inspección está activo (setBtnVisual)
    floatBtn.style.cssText = `
      position: fixed !important;
      right: 24px !important;
      top: 50% !important;
      transform: translateY(-50%) !important;
      width: 28px !important;
      height: 28px !important;
      background: radial-gradient(circle at 32% 28%, #64748b 0%, #1e293b 45%, #020617 100%) !important;
      border: none !important;
      border-radius: 50% !important;
      box-shadow: 0 4px 10px rgb(0 0 0 / 0.35), inset 0 2px 3px rgb(255 255 255 / 0.15), inset 0 -3px 5px rgb(0 0 0 / 0.55) !important;
      cursor: pointer !important;
      z-index: 2147483647 !important;
      display: flex !important;
      transition: background 0.2s ease, box-shadow 0.2s ease !important;
    `;
    floatBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      // Si el panel está abierto, el botón sirve para cerrarlo (y vuelve a flotar)
      if (panelEl.style.display === 'flex') {
        hidePanel();
        return;
      }
      if (inspectorEnabled) disableInspector();
      else enableInspector();
    });
    document.body.appendChild(floatBtn);
    console.log('[visual-inspector] Botón flotante creado:', !!document.getElementById(FLOAT_BTN_ID));
    }
    fetch(BRIDGE_BASE + '/ui-config')
      .then(r => r.json())
      .then(cfg => { if (!cfg || cfg.floatButton !== false) createFloatButton(); })
      .catch(() => createFloatButton()); // sin puente: botón por defecto

    /* ------------------------------------------------------------------ */
    /* Atajo Alt + E                                                      */
    /* ------------------------------------------------------------------ */

    // En window con capture: así el atajo llega aunque otro handler de la página
    // haga stopPropagation en un nodo intermedio.
    window.addEventListener('keydown', (e) => {
      // ⌥E (Alt+E; en Mac Option+E) alterna el modo inspección, igual que el botón.
      // Se detecta por e.code físico ('KeyE') porque con Option pulsado e.key llega
      // como carácter compuesto (´) según el layout del teclado.
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.code === 'KeyE') {
        e.preventDefault();
        if (inspectorEnabled) disableInspector();
        else enableInspector();
      }
      // v0.13.14 (petición #9): ⌘S / Ctrl+S guarda la pestaña activa del panel
      // (Estilo → Guardar, Estructura → Aplicar). Sólo si el foco está dentro
      // del panel (shadow DOM: getRootNode().activeElement); si no, se deja
      // al navegador (no se secuestra el atajo de la página).
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.code === 'KeyS') {
        const ae = shadow.getRootNode().activeElement;
        if (panelEl.style.display === 'flex' && ae && panelEl.contains(ae)) {
          e.preventDefault();
          const activeTab = shadow.querySelector('.vi-tab.active');
          if (activeTab && activeTab.dataset.tab === 'estructura') btnEmmetApply.click();
          else btnSave.click();
        }
      }
      // v0.14.4: ↑ sube al padre, ↓ vuelve al hijo (sobre navStack, hasta <body>).
      // v0.14.5: al llegar al final del stack, ↓ baja al PRIMER HIJO elemento (el stack
      // crece con push, así que luego ↑ vuelve al padre y ↓ repite ese hijo).
      // Sólo con el panel abierto. Si el foco está dentro de un editor del panel
      // (textarea/input), las flechas solas mueven el caret: ahí se navega con ⌥+↑/⌥+↓.
      if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
        if (panelEl.style.display !== 'flex' || !currentTarget || !navStack.length) return;
        const ae = shadow.getRootNode().activeElement;
        const inEditor = !!(ae && panelEl.contains(ae) && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT'));
        if (!(e.altKey || !inEditor)) return; // con ⌥ siempre navega; sin ⌥, sólo fuera del editor
        const up = e.code === 'ArrowUp';
        let next = navIndex + (up ? -1 : 1);
        if (up && next < 0) return; // en <body> ya no se sube (html queda fuera)
        if (!up && next >= navStack.length) {
          // hoja del stack: explorar hacia abajo al primer hijo elemento
          const cur = navStack[navIndex];
          const child = Array.from(cur.children || []).find(c => !(host && host.contains(c)));
          if (!child) return; // sin hijos: no se baja más
          navStack.push(child);
          next = navStack.length - 1;
        }
        e.preventDefault();
        navIndex = next;
        openInspector(navStack[navIndex], { fromNav: true });
        updateOverlay(currentTarget);
      }
      if (e.key === 'Escape') {
        if (panelEl.style.display === 'flex') hidePanel();
        else if (inspectorEnabled) disableInspector();
      }
    }, true);

    window.addEventListener('resize', () => {
      if (inspectorEnabled && currentTarget) {
        updateOverlay(currentTarget);
      }
      if (panelEl.style.display === 'flex') {
        dockButton();
      }
    });

    console.log('[visual-inspector] Inicialización completa (botón flotante: pendiente de /ui-config)');
  }

  ready(function () {
    try {
      buildUI();
    } catch (err) {
      console.error('[visual-inspector] Error fatal:', err);
    }
  });

})();
