/**
 * content.js — openhugo-devtools
 *
 * Utilidades para listar/leer/validar los .md de content/.
 * El frontmatter soportado para validación es TOML entre +++ (lo que usa
 * este proyecto); si es --- (YAML) se guarda sin validar en el puente y
 * Hugo dará el error al compilar si está mal.
 */

const fs = require('fs');
const path = require('path');
const { parse: parseToml } = require('smol-toml');

/** Lista recursiva de content/**.md → [{ path: 'content/...', title }] */
function listContentFiles(contentDir) {
  if (!fs.existsSync(contentDir)) return [];
  const out = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.md')) out.push(full);
    }
  })(contentDir);
  return out.sort().map(abs => {
    const rel = 'content/' + path.relative(contentDir, abs).split(path.sep).join('/');
    let md = '';
    try { md = fs.readFileSync(abs, 'utf8'); } catch { /* sin lectura */ }
    return { path: rel, title: titleFromMarkdown(md) || path.basename(rel, '.md') };
  });
}

/** Separa frontmatter (--- o +++) del cuerpo markdown. */
function splitFrontmatter(md) {
  const m = String(md).match(/^(---|\+\+\+)[ \t]*\r?\n/);
  if (!m) return { fm: null, body: String(md) };
  const delim = m[1];
  const rest = String(md).slice(m[0].length);
  const end = rest.indexOf('\n' + delim);
  if (end === -1) return { fm: null, body: String(md) };
  return {
    fm: { delim, body: rest.slice(0, end) },
    body: rest.slice(end + delim.length + 1)
  };
}

/** title del frontmatter (línea title = "..." o title = '...') */
function titleFromMarkdown(md) {
  const { fm } = splitFrontmatter(md);
  if (!fm) return null;
  const m = fm.body.match(/^title\s*=\s*"([^"]*)"/m) || fm.body.match(/^title\s*=\s*'([^']*)'/m);
  return m ? m[1] : null;
}

/**
 * Valida el frontmatter antes de escribir.
 * → { ok: true } | { ok: false, error } | { ok: true, warning } (YAML sin validar)
 */
function validateMarkdown(md) {
  const { fm } = splitFrontmatter(md);
  if (!fm) return { ok: true };
  if (fm.delim === '+++') {
    try {
      parseToml(fm.body);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: 'Frontmatter TOML inválido (no se ha guardado): ' + String(err.message).split('\n')[0] };
    }
  }
  return { ok: true, warning: 'Frontmatter YAML no validado en el puente; Hugo dará el error al compilar si está mal' };
}

module.exports = { listContentFiles, splitFrontmatter, titleFromMarkdown, validateMarkdown };
