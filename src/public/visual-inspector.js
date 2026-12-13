/**
 * visual-inspector.js — Inspector Visual Quirúrgico (Fase 1, versión depurada)
 *
 * Se inyecta solo en {{ if hugo.IsServer }}.
 * Crea un botón flotante rojo en esquina inferior derecha.
 * Alt+E o clic en el botón activa el modo inspección.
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
  let originalClasses = '';
  let currentFilePath = '';
  let currentSelector = '';
  let currentIndex = 0;
  let currentMatchCount = 1;

  /* ------------------------------------------------------------------ */
  /* Utilidades                                                         */
  /* ------------------------------------------------------------------ */

  // Selector estricto SOLO con tag + :nth-child real (sin clases, para no
  // romper css-select con clases tipo "md:py-28" que parecen pseudo-clases).
  // Incluye el contenedor raíz (main/header/footer) porque ese vive en
  // baseof.html / partials, que es el archivo destino en esos casos.
  function getStrictSelector(el) {
    const parts = [];
    let current = el;
    while (current && current.nodeType === 1) {
      const tag = current.tagName;
      let sel = tag.toLowerCase();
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

  // Con el selector anterior ya único por :nth-child, el índice siempre es 0.
  function getElementIndex() {
    return 0;
  }

  function getHierarchy(el) {
    const parts = [];
    let current = el;
    while (current && current !== document.body && current.nodeType === 1) {
      let label = current.tagName.toLowerCase();
      if (current.id) label += '#' + current.id;
      if (current.className && typeof current.className === 'string') {
        const first = current.className.trim().split(/\s+/)[0];
        if (first) label += '.' + first;
      }
      parts.unshift(label);
      current = current.parentElement;
    }
    return parts.join(' › ');
  }

  // Etiqueta corta del elemento SOLO (sin padres): tag#id.primeraClase
  function shortLabel(el) {
    let label = el.tagName.toLowerCase();
    if (el.id) label += '#' + el.id;
    if (el.className && typeof el.className === 'string') {
      const first = el.className.trim().split(/\s+/)[0];
      if (first) label += '.' + first;
    }
    return label;
  }

  // El editor de clases muestra UNA clase por línea; al aplicar/guardar se vuelven a unir con espacios
  function classesToLines(s) {
    return String(s || '').trim().split(/\s+/).filter(Boolean).join('\n');
  }
  function linesToClasses(s) {
    return String(s || '').trim().split(/\s+/).filter(Boolean).join(' ');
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
  /* Shadow DOM y UI                                                    */
  /* ------------------------------------------------------------------ */

  function buildUI() {
    console.log('[visual-inspector] buildUI iniciado');

    const host = document.createElement('div');
    host.id = HOST_CLASS;
    document.body.appendChild(host);

    const shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      :host { font-family: system-ui, sans-serif; font-size: 13px; color: #0f172a; }
      #${PANEL_ID} {
        position: fixed; right: 24px; top: 50%; transform: translateY(-50%);
        width: 340px; max-height: 80vh;
        background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px;
        box-shadow: 0 20px 25px -5px rgb(0 0 0 / 0.1);
        z-index: 2147483647; display: none; flex-direction: column; overflow: hidden;
        animation: vi-fadeIn 0.18s ease-out;
      }
      @keyframes vi-fadeIn { from { opacity: 0; } to { opacity: 1; } }
      .vi-close { position: absolute; top: 8px; right: 10px; background: none; border: none; cursor: pointer; font-size: 18px; color: #94a3b8; line-height: 1; padding: 2px 6px; border-radius: 6px; z-index: 2; }
      .vi-close:hover { background: #e2e8f0; color: #0f172a; }
      .vi-body { padding: 18px 16px 16px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; }
      .vi-plain { font-family: ui-monospace, monospace; font-size: 12px; color: #64748b; word-break: break-all; line-height: 1.5; }
      .vi-plain strong { color: #334155; font-weight: 600; }
      .vi-code-wrap { position: relative; border: 1px solid #cbd5e1; border-radius: 8px; background: #ffffff; }
      .vi-code-wrap:focus-within { border-color: #2563eb; box-shadow: 0 0 0 3px rgb(37 99 235 / 0.1); }
      .vi-highlight, .vi-textarea {
        width: 100%; min-height: 110px; margin: 0; padding: 0;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 14px; font-weight: 600; line-height: 1.5;
        white-space: pre-wrap; word-break: break-all;
        box-sizing: border-box; border: none; outline: none;
      }
      .vi-highlight { position: absolute; inset: 0; overflow: hidden; pointer-events: none; color: #334155; }
      .vi-textarea { position: relative; background: transparent; color: transparent; caret-color: #0f172a; resize: vertical; }
      /* Colores por categoría de clase */
      .cls-variant { color: #9333ea; font-weight: 600; }              /* md:, hover:, lg: */
      .cls-layout  { color: #2563eb; }                                  /* flex, grid, hidden, block... */
      .cls-space   { color: #059669; }                                  /* p-4, m-2, gap-6... */
      .cls-size    { color: #0891b2; }                                  /* w-, h-, max-w-... */
      .cls-typo    { color: #d97706; }                                  /* text-sm, font-bold... */
      .cls-color   { color: #db2777; }                                  /* bg-, text color, border color... */
      .cls-border  { color: #7c3aed; }                                  /* rounded-, border-, shadow-... */
      .cls-other   { color: #475569; }                                  /* resto */
      .vi-actions { display: flex; gap: 8px; margin-top: 4px; }
      .vi-btn { flex: 1; padding: 8px 12px; border: 1px solid #e2e8f0; border-radius: 8px; background: #ffffff; color: #0f172a; font-weight: 600; font-size: 12px; cursor: pointer; }
      .vi-btn.sm { flex: none; padding: 4px 8px; font-size: 11px; }
      .vi-btn:hover { background: #f1f5f9; }
      .vi-btn.primary { background: #2563eb; color: #ffffff; border-color: #2563eb; }
      .vi-btn.primary:hover { background: #1d4ed8; }
      .vi-btn.success { background: #10b981; color: #ffffff; border-color: #10b981; }
      .vi-btn.success:hover { background: #059669; }
      .vi-toast {
        position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%);
        background: #0f172a; color: #ffffff; padding: 10px 16px; border-radius: 8px;
        font-size: 12px; z-index: 2147483648; opacity: 0; pointer-events: none; transition: opacity 0.2s;
      }
      .vi-toast.show { opacity: 1; }
      .vi-toast.success { background: #10b981; }
      #${FLOAT_BTN_ID} {
        position: fixed; right: 24px; bottom: 24px; width: 48px; height: 48px;
        background: #ef4444; border: 2px solid #dc2626; border-radius: 12px;
        box-shadow: 0 10px 15px -3px rgb(0 0 0 / 0.2);
        cursor: pointer; z-index: 2147483647; transition: all 0.2s ease;
      }
      #${FLOAT_BTN_ID}:hover { background: #dc2626; transform: scale(1.05); }
      #${FLOAT_BTN_ID}.active { background: #2563eb; border-color: #1d4ed8; }
      .vi-sep { border-top: 1px solid #e2e8f0; }
      .vi-block { display: flex; flex-direction: column; gap: 8px; }
      .vi-block-title { font-weight: 700; font-size: 11px; color: #334155; text-transform: uppercase; letter-spacing: 0.05em; }
      .vi-textarea-emmet { width: 100%; min-height: 52px; padding: 8px 10px; border: 1px solid #cbd5e1; border-radius: 8px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; resize: vertical; box-sizing: border-box; }
      .vi-textarea-emmet:focus { outline: none; border-color: #2563eb; box-shadow: 0 0 0 3px rgb(37 99 235 / 0.1); }
      .vi-select { width: 100%; padding: 7px 10px; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 12px; background: #ffffff; color: #0f172a; box-sizing: border-box; }
      .vi-preview { margin: 0; padding: 10px 12px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; line-height: 1.5; white-space: pre-wrap; word-break: break-all; max-height: 170px; overflow-y: auto; color: #334155; }
      /* Pestañas del panel */
      .vi-head { display: flex; flex-direction: column; gap: 6px; }
      .vi-ref-row { display: flex; align-items: center; gap: 8px; }
      .vi-ref { font-family: ui-monospace, monospace; font-size: 12px; color: #334155; font-weight: 600; word-break: break-all; }
      .vi-tabs { display: flex; gap: 4px; border-bottom: 1px solid #e2e8f0; margin-top: 4px; }
      .vi-tab { flex: 1; padding: 6px 10px; font-size: 12px; font-weight: 600; background: none; border: none; border-bottom: 2px solid transparent; cursor: pointer; color: #64748b; }
      .vi-tab:hover { color: #334155; }
      .vi-tab.active { color: #2563eb; border-bottom-color: #2563eb; }
      .vi-tab-page { display: none; flex-direction: column; gap: 12px; }
      .vi-tab-page.show { display: flex; }
    `;
    shadow.appendChild(style);

    const panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.innerHTML = `
      <button class="vi-close" id="vi-close">×</button>
      <div class="vi-body">
        <div class="vi-head">
          <div class="vi-plain" id="vi-file">layouts/_default/single.html</div>
          <div class="vi-ref-row">
            <div class="vi-ref" id="vi-ref">—</div>
            <button class="vi-btn sm" id="vi-copy-ref" title="Copiar referencia (archivo+selector+index) para una IA">Copiar ref</button>
          </div>
          <div class="vi-plain" id="vi-count" style="color:#2563eb;"></div>
        </div>
        <div class="vi-tabs">
          <button class="vi-tab active" data-tab="estilo">Estilo</button>
          <button class="vi-tab" data-tab="bloque">Bloque</button>
          <button class="vi-tab" data-tab="textos">Textos</button>
        </div>
        <div class="vi-tab-page show" data-tab="estilo">
          <div class="vi-plain" id="vi-hierarchy">body &gt; ...</div>
          <div class="vi-code-wrap">
          <pre class="vi-highlight" id="vi-highlight" aria-hidden="true"></pre>
          <textarea class="vi-textarea" id="vi-classes" spellcheck="false"></textarea>
        </div>
          <div class="vi-actions">
            <button class="vi-btn" id="vi-undo">Deshacer</button>
            <button class="vi-btn" id="vi-copy">Copiar</button>
            <button class="vi-btn primary" id="vi-save">Guardar</button>
          </div>
        </div>
        <div class="vi-tab-page" data-tab="bloque">
        <div class="vi-block">
          <div class="vi-block-title">＋ Bloque nuevo (Emmet)</div>
          <div class="vi-plain" id="vi-emmet-target">sin elemento seleccionado</div>
          <textarea class="vi-textarea-emmet" id="vi-emmet-input" maxlength="2000" spellcheck="false" placeholder="sec>h2+p · ul>li*3 · div.card>p"></textarea>
          <select class="vi-select" id="vi-emmet-position">
            <option value="after" selected>después del elemento seleccionado</option>
            <option value="before">antes del elemento seleccionado</option>
            <option value="append">dentro del elemento, al final</option>
            <option value="prepend">dentro del elemento, al inicio</option>
          </select>
          <pre class="vi-preview" id="vi-emmet-html" style="display:none"></pre>
          <div class="vi-actions">
            <button class="vi-btn" id="vi-emmet-preview">Previsualizar</button>
            <button class="vi-btn success" id="vi-emmet-insert">Insertar</button>
          </div>
          <div class="vi-plain" style="font-size:11px;">El bloque sale sin texto: los textos van en el .md de content/.</div>
        </div>
        </div>
        <div class="vi-tab-page" data-tab="textos">
        <div class="vi-block">
          <div class="vi-block-title">✎ Textos (content/)</div>
          <div class="vi-plain" id="vi-md-file">—</div>
          <div class="vi-actions">
            <button class="vi-btn primary" id="vi-open-content">Abrir editor de .md</button>
          </div>
        </div>
        </div>
      </div>
      <div class="vi-toast" id="vi-toast">Guardado en disco</div>
    `;
    shadow.appendChild(panel);

    const $ = (sel) => shadow.querySelector(sel);

    const panelEl = $('#' + PANEL_ID);
    const fileEl = $('#vi-file');
    const hierEl = $('#vi-hierarchy');
    const countEl = $('#vi-count');
    const textarea = $('#vi-classes');
    const highlightEl = $('#vi-highlight');
    const btnUndo = $('#vi-undo');
    const btnCopy = $('#vi-copy');
    const btnSave = $('#vi-save');
    const btnClose = $('#vi-close');
    const toast = $('#vi-toast');
    const refEl = $('#vi-ref');
    const btnCopyRef = $('#vi-copy-ref');

    const emmetTarget = $('#vi-emmet-target');
    const emmetInput = $('#vi-emmet-input');
    const emmetPosition = $('#vi-emmet-position');
    const emmetHtmlPre = $('#vi-emmet-html');
    const btnEmmetPreview = $('#vi-emmet-preview');
    const btnEmmetInsert = $('#vi-emmet-insert');
    const mdFileEl = $('#vi-md-file');
    const btnOpenContent = $('#vi-open-content');
    let emmetPreviewNodes = []; // nodos insertados en vivo por la previsualización
    let emmetHtmlCache = '';    // último HTML expandido (para Insertar sin re-expandir)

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

    function renderHighlight(text) {
      // una clase por línea (cada línea = un <div> para que cuadre con el textarea)
      let html = '';
      for (const line of String(text).split('\n')) {
        let lineHtml = '';
        for (const tok of line.split(/(\s+)/)) {
          if (!tok || /^\s+$/.test(tok)) continue;
          const { variant, base, cat } = classCategory(tok);
          lineHtml += (variant ? `<span class="cls-variant">${escapeHtml(variant)}</span>` : '') +
                      `<span class="${cat}">${escapeHtml(base)}</span>`;
        }
        html += '<div>' + (lineHtml || '&nbsp;') + '</div>';
      }
      highlightEl.innerHTML = html;
    }

    function syncHighlight() {
      renderHighlight(textarea.value);
      highlightEl.scrollTop = textarea.scrollTop;
      highlightEl.scrollLeft = textarea.scrollLeft;
    }

    console.log('[visual-inspector] Elementos del panel obtenidos:', {
      panelEl: !!panelEl, fileEl: !!fileEl, hierEl: !!hierEl,
      textarea: !!textarea, btnClose: !!btnClose, btnSave: !!btnSave
    });

    function showToast(msg, cls) {
      toast.textContent = msg;
      if (cls) toast.className = 'vi-toast ' + cls;
      else toast.className = 'vi-toast';
      toast.classList.add('show');
      setTimeout(() => toast.classList.remove('show'), 2000);
    }

    // Muestra una pestaña y oculta las demás (.vi-tab-page.show)
    function showTab(name) {
      shadow.querySelectorAll('.vi-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
      shadow.querySelectorAll('.vi-tab-page').forEach(p => p.classList.toggle('show', p.dataset.tab === name));
    }

    function hidePanel() {
      panelEl.style.display = 'none';
      currentTarget = null;
      textarea.value = '';
      clearEmmetPreview();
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
      floatBtn.style.display = 'none';
    }

    function undockButton() {
      floatBtn.style.display = 'flex';
      floatBtn.style.top = '50%';
      floatBtn.style.right = '24px';
      floatBtn.style.transform = 'translateY(-50%)';
      setBtnVisual(inspectorEnabled ? 'inspect' : 'idle');
    }

    function openInspector(el) {
      currentTarget = el;
      originalClasses = el.getAttribute('class') || '';
      currentFilePath = detectCurrentFile(el);
      currentSelector = getStrictSelector(el);
      currentIndex = getElementIndex(el);

      fileEl.innerHTML = '<strong>' + escapeHtml(currentFilePath) + '</strong>';
      refEl.textContent = shortLabel(el);
      // En la pestaña Estilo sólo mostramos los PADRES (el elemento ya está en la cabecera)
      const hierParts = getHierarchy(el).split(' › ');
      hierEl.textContent = hierParts.length > 1 ? hierParts.slice(0, -1).join(' › ') : '(raíz)';
      // ¿Cuántas instancias hay en el DOM? (p. ej. dentro de un {{ range }})
      let matchCount = 1;
      try { matchCount = document.querySelectorAll(currentSelector).length || 1; } catch { /* selector inválido en DOM */ }
      currentMatchCount = matchCount;
      countEl.textContent = matchCount > 1 ? 'Cambio múltiple (' + matchCount + ' elementos)' : '';
      clearEmmetPreview();
      emmetTarget.textContent = currentFilePath + ' · ' + currentSelector +
        (matchCount > 1 ? ' — plantilla compartida (' + matchCount + ' elementos)' : '');
      mdFileEl.textContent = guessContentFile();
      textarea.value = classesToLines(originalClasses);
      syncHighlight();
      textarea.focus();
      showPanel();
      showTab('estilo'); // al seleccionar un elemento nuevo, siempre se abre en Estilo
      // Al abrirse el panel, el modo inspección queda oculto/pausado
      pauseInspection();
      console.log('[visual-inspector] Clases cargadas:', originalClasses, '| selector:', currentSelector, '| archivo:', currentFilePath);
    }

    btnClose.addEventListener('click', hidePanel);
    panel.addEventListener('click', (e) => e.stopPropagation());

    // Pestañas del panel
    shadow.querySelectorAll('.vi-tab').forEach(t => {
      t.addEventListener('click', () => showTab(t.dataset.tab));
    });

    // Copiar referencia (archivo + selector + index…) como JSON para una IA externa
    btnCopyRef.addEventListener('click', () => {
      if (!currentTarget) { showToast('Selecciona antes un elemento de la página'); return; }
      const payload = {
        url: window.location.pathname,
        filePath: currentFilePath,
        selector: currentSelector,
        index: currentIndex,
        matchCount: currentMatchCount,
        contentFile: guessContentFile(),
        outerHTML: (currentTarget.outerHTML || '').slice(0, 1500)
      };
      navigator.clipboard.writeText(JSON.stringify(payload, null, 2))
        .then(() => showToast('Referencia copiada'))
        .catch(() => showToast('Error al copiar'));
    });

    textarea.addEventListener('input', () => {
      if (currentTarget) currentTarget.className = linesToClasses(textarea.value);
      syncHighlight();
    });

    textarea.addEventListener('scroll', () => {
      highlightEl.scrollTop = textarea.scrollTop;
      highlightEl.scrollLeft = textarea.scrollLeft;
    });

    btnUndo.addEventListener('click', () => {
      textarea.value = classesToLines(originalClasses);
      if (currentTarget) currentTarget.className = originalClasses;
      syncHighlight();
    });

    btnCopy.addEventListener('click', () => {
      navigator.clipboard.writeText(textarea.value).then(() => showToast('Clases copiadas'));
    });

    btnSave.addEventListener('click', async () => {
      if (!currentTarget) return;
      const newClasses = linesToClasses(textarea.value);
      try {
        const response = await fetch(BRIDGE_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filePath: currentFilePath,
            selector: currentSelector,
            index: currentIndex,
            matchCount: currentMatchCount,
            newClasses: newClasses
          })
        });
        const result = await response.json();
        if (response.ok && result.ok) {
          showToast('Guardado en disco', 'vi-toast success');
          originalClasses = newClasses;
        } else {
          showToast('Error: ' + (result.error || 'desconocido'));
        }
      } catch (err) {
        showToast('No se pudo contactar con el puente (puerto 3000)');
        console.error(err);
      }
    });

    /* ------------------------------------------------------------------ */
    /* Bloque nuevo con Emmet: el puente expande (POST /emmet), aquí se  */
    /* previsualiza en vivo y se inserta vía /insert-html con la posición */
    /* ------------------------------------------------------------------ */

    function clearEmmetPreview() {
      for (const n of emmetPreviewNodes) n.remove();
      emmetPreviewNodes = [];
      emmetHtmlCache = '';
      emmetHtmlPre.style.display = 'none';
      emmetHtmlPre.textContent = '';
    }

    async function expandEmmetRequest() {
      const abbr = emmetInput.value.trim();
      if (!abbr) { showToast('Escribe primero una abreviatura Emmet'); return null; }
      try {
        const r = await fetch(BRIDGE_BASE + '/emmet', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ abbreviation: abbr })
        });
        const j = await r.json();
        if (!r.ok || !j.ok) { showToast('Error: ' + (j.error || 'desconocido')); return null; }
        return j.html;
      } catch (err) {
        showToast('No se pudo contactar con el puente (puerto 3000)');
        console.error(err);
        return null;
      }
    }

    function applyEmmetPreview(html, position) {
      if (!currentTarget) { showToast('Selecciona antes un elemento de la página'); return; }
      clearEmmetPreview();
      const holder = new DOMParser().parseFromString('<div>' + html + '</div>', 'text/html').body;
      const nodes = Array.from(holder.childNodes);
      if (position === 'append') nodes.forEach(n => currentTarget.appendChild(n));
      else if (position === 'prepend') nodes.forEach(n => currentTarget.insertBefore(n, currentTarget.firstChild));
      else if (position === 'before') nodes.forEach(n => currentTarget.parentNode.insertBefore(n, currentTarget));
      else nodes.forEach(n => currentTarget.parentNode.insertBefore(n, currentTarget.nextSibling)); // after
      emmetPreviewNodes = nodes.filter(n => n.nodeType === 1);
      emmetHtmlCache = html;
      emmetHtmlPre.textContent = html;
      emmetHtmlPre.style.display = 'block';
    }

    btnEmmetPreview.addEventListener('click', async () => {
      if (!currentTarget) { showToast('Selecciona antes un elemento de la página'); return; }
      const html = await expandEmmetRequest();
      if (!html) return;
      applyEmmetPreview(html, emmetPosition.value);
      showToast('Previsualizado en vivo — "Insertar" lo guarda en el layout');
    });

    btnEmmetInsert.addEventListener('click', async () => {
      if (!currentTarget) { showToast('Selecciona antes un elemento de la página'); return; }
      let html = emmetHtmlCache;
      if (!html) {
        html = await expandEmmetRequest();
        if (!html) return;
        emmetHtmlCache = html;
        emmetHtmlPre.textContent = html;
        emmetHtmlPre.style.display = 'block';
      }
      const position = emmetPosition.value;
      try {
        const r = await fetch(BRIDGE_BASE + '/insert-html', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filePath: currentFilePath,
            selector: currentSelector,
            index: currentIndex,
            html,
            position
          })
        });
        const j = await r.json();
        if (r.ok && j.ok) {
          showToast('Bloque insertado en ' + (j.file || currentFilePath) + ' — Hugo recarga solo', 'vi-toast success');
          clearEmmetPreview();
        } else {
          showToast('Error: ' + (j.error || 'desconocido'));
        }
      } catch (err) {
        showToast('No se pudo contactar con el puente (puerto 3000)');
        console.error(err);
      }
    });

    emmetInput.addEventListener('input', () => { if (emmetPreviewNodes.length || emmetHtmlCache) clearEmmetPreview(); });
    emmetPosition.addEventListener('change', () => { if (emmetPreviewNodes.length || emmetHtmlCache) clearEmmetPreview(); });

    /* Editor de content/: abre el .md asociado a la página actual en otra pestaña */
    btnOpenContent.addEventListener('click', () => {
      window.open(BRIDGE_BASE + '/content?path=' + encodeURIComponent(guessContentFile()), '_blank');
    });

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
      if (!el || el === document.body || el === document.documentElement) {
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
      hoverTooltip.textContent = '<' + el.tagName.toLowerCase() + '>';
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
      e.preventDefault();
      e.stopPropagation();
      updateOverlay(null);
      openInspector(e.target);
    }

    // Visual del botón: 'idle' (negro flotante), 'inspect' (verde flotante), 'docked' (negro adocado al panel)
    function setBtnVisual(mode) {
      if (!floatBtn) return;
      if (mode === 'inspect') floatBtn.style.background = '#10b981';
      else floatBtn.style.background = '#0f172a';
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

    const floatBtn = document.createElement('div');
    floatBtn.id = FLOAT_BTN_ID;
    floatBtn.title = 'Inspector Visual (Alt + E)';
    // Círculo negro 24x24 con punto blanco concéntrico 18x18
    floatBtn.style.cssText = `
      position: fixed !important;
      right: 24px !important;
      top: 50% !important;
      transform: translateY(-50%) !important;
      width: 24px !important;
      height: 24px !important;
      background: #0f172a !important;
      border: none !important;
      border-radius: 50% !important;
      box-shadow: 0 4px 10px rgb(0 0 0 / 0.25) !important;
      cursor: pointer !important;
      z-index: 2147483647 !important;
      display: flex !important;
      align-items: center !important;
      justify-content: center !important;
      transition: background 0.2s ease !important;
    `;
    const dot = document.createElement('div');
    dot.style.cssText = 'width:18px !important; height:18px !important; border-radius:50% !important; background:#ffffff !important; pointer-events:none;';
    floatBtn.appendChild(dot);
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

    /* ------------------------------------------------------------------ */
    /* Atajo Alt + E                                                      */
    /* ------------------------------------------------------------------ */

    document.addEventListener('keydown', (e) => {
      if (e.altKey && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        if (inspectorEnabled) disableInspector();
        else enableInspector();
      }
      if (e.key === 'Escape') {
        if (panelEl.style.display === 'flex') hidePanel();
        else if (inspectorEnabled) disableInspector();
      }
    });

    window.addEventListener('resize', () => {
      if (inspectorEnabled && currentTarget) {
        updateOverlay(currentTarget);
      }
      if (panelEl.style.display === 'flex') {
        dockButton();
      }
    });

    console.log('[visual-inspector] Botón flotante creado:', !!document.getElementById(FLOAT_BTN_ID));
    console.log('[visual-inspector] Inicialización completa');
  }

  ready(function () {
    try {
      buildUI();
    } catch (err) {
      console.error('[visual-inspector] Error fatal:', err);
    }
  });

})();
