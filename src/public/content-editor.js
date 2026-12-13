/**
 * content-editor.js — editor de los .md de content/ servido por el puente
 * en http://localhost:3000/content (?path=content/x.md para abrir uno concreto).
 *
 * Lista: GET /content-list · Leer: GET /content-file · Guardar: POST /save-markdown
 * (el puente valida el frontmatter TOML antes de escribir) · Deshacer: POST /undo-markdown
 * Vista previa del cuerpo markdown con marked + DOMPurify (frontmatter aparte).
 */

(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const listEl = $('#ce-list');
  const filterEl = $('#ce-filter');
  const fileEl = $('#ce-file');
  const editorEl = $('#ce-editor');
  const previewEl = $('#ce-preview');
  const toastEl = $('#ce-toast');
  const btnSave = $('#ce-save');
  const btnUndo = $('#ce-undo');
  const btnPreview = $('#ce-preview-btn');
  const btnNew = $('#ce-new');

  let files = [];
  let currentPath = null;
  let original = '';
  let previewOn = false;

  function toast(msg, kind) {
    toastEl.textContent = msg;
    toastEl.className = 'show ' + (kind || '');
    setTimeout(() => { toastEl.className = ''; }, 3500);
  }

  async function api(pathName, opts) {
    const r = await fetch(pathName, opts);
    let body = {};
    try { body = await r.json(); } catch { /* respuesta no JSON */ }
    return { status: r.status, body };
  }

  function splitFm(md) {
    const s = String(md);
    const m = s.match(/^(---|\+\+\+)[ \t]*\r?\n/);
    if (!m) return { body: s };
    const rest = s.slice(m[0].length);
    const end = rest.indexOf('\n' + m[1]);
    if (end === -1) return { body: s };
    return { body: rest.slice(end + m[1].length + 1) };
  }

  async function loadList(selectPath) {
    const { body } = await api('/content-list');
    files = (body && body.files) || [];
    renderList();
    const fromUrl = selectPath || new URLSearchParams(location.search).get('path');
    if (fromUrl && files.some(f => f.path === fromUrl)) openFile(fromUrl);
    else if (files.length) openFile(files[0].path);
  }

  function renderList() {
    const q = filterEl.value.trim().toLowerCase();
    listEl.innerHTML = '';
    for (const f of files) {
      if (q && !f.path.toLowerCase().includes(q) && !(f.title || '').toLowerCase().includes(q)) continue;
      const b = document.createElement('button');
      b.className = 'ce-item' + (f.path === currentPath ? ' active' : '');
      const t = document.createElement('span');
      t.className = 'ce-title';
      t.textContent = f.title;
      const p = document.createElement('span');
      p.className = 'ce-path';
      p.textContent = f.path;
      b.appendChild(t);
      b.appendChild(p);
      b.addEventListener('click', () => openFile(f.path));
      listEl.appendChild(b);
    }
    if (!listEl.children.length) {
      listEl.innerHTML = '<div class="ce-empty">sin resultados</div>';
    }
  }

  async function openFile(p) {
    const { status, body } = await api('/content-file?path=' + encodeURIComponent(p));
    if (status !== 200 || !body.ok) { toast(body.error || 'Error al leer', 'err'); return; }
    currentPath = body.path;
    original = body.markdown;
    editorEl.value = body.markdown;
    fileEl.textContent = body.path;
    updateDirty();
    renderList();
    renderPreview();
  }

  function updateDirty() {
    btnSave.textContent = (editorEl.value !== original ? '● Guardar' : 'Guardar');
  }

  async function save() {
    if (!currentPath) { toast('Selecciona un archivo primero', 'err'); return; }
    const markdown = editorEl.value;
    const { status, body } = await api('/save-markdown', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath: currentPath, markdown })
    });
    if (status === 200 && body.ok) {
      original = markdown;
      updateDirty();
      toast(body.message + ' — la web se recarga sola' + (body.warning ? ' · ⚠ ' + body.warning : ''), 'ok');
      loadList(currentPath); // el título pudo cambiar
    } else {
      toast(body.error || 'Error al guardar', 'err');
    }
  }

  btnSave.addEventListener('click', save);
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
  });

  btnUndo.addEventListener('click', async () => {
    const { status, body } = await api('/undo-markdown', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    if (status === 200 && body.ok) {
      toast(body.message, 'ok');
      await loadList(currentPath);
    } else {
      toast(body.error || 'Nada que deshacer', 'err');
    }
  });

  btnPreview.addEventListener('click', () => {
    previewOn = !previewOn;
    btnPreview.classList.toggle('active', previewOn);
    renderPreview();
  });

  editorEl.addEventListener('input', () => { updateDirty(); if (previewOn) renderPreview(); });

  function renderPreview() {
    if (!previewOn) {
      previewEl.style.display = 'none';
      editorEl.style.display = 'block';
      return;
    }
    const { body } = splitFm(editorEl.value);
    previewEl.innerHTML = DOMPurify.sanitize(marked.parse(body));
    previewEl.style.display = 'block';
    editorEl.style.display = 'none';
  }

  btnNew.addEventListener('click', async () => {
    const name = prompt('Ruta del nuevo archivo dentro de content/ (ej: blog/nueva-entrada.md):');
    if (!name) return;
    let p = name.trim().replace(/^\/+/, '');
    if (!p.startsWith('content/')) p = 'content/' + p;
    if (!p.endsWith('.md')) p += '.md';
    const base = p.split('/').pop().replace(/\.md$/, '').replace(/[-_]+/g, ' ');
    const tpl = '+++\ntitle = "' + base + '"\ndate = "' + new Date().toISOString() + '"\ndraft = true\n+++\n\n# ' + base + '\n\n';
    const { status, body } = await api('/save-markdown', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath: p, markdown: tpl })
    });
    if (status === 200 && body.ok) {
      toast('Creado ' + body.file + ' (draft=true)', 'ok');
      await loadList(body.file);
    } else {
      toast(body.error || 'Error al crear', 'err');
    }
  });

  filterEl.addEventListener('input', renderList);

  loadList();
})();
