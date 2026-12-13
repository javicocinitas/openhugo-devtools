/**
 * emmet.js — openhugo-devtools
 *
 * Expansión de abreviaturas Emmet en el PUENTE (Node), no en el cliente:
 * un único sitio con la librería, snippets del proyecto vía config y tests
 * directos con node:test. El cliente solo llama a POST /emmet y recibe HTML.
 *
 * Snippets propios del paquete (abreviaturas, no HTML literal). Por ahora
 * solo "sec" con las utilidades del design system del proyecto. OJO: no
 * sobreescribimos el tag "section" a propósito: así los snippets del
 * proyecto pueden usar <section> libremente sin que se cuelen las clases
 * por defecto (emmet compone los snippets en cadena).
 * El proyecto puede ampliarlos con devtools.config.json:
 *   { "emmet": { "snippets": { "hero": "section.hero>h1+p" } } }
 */

const expandAbbreviation = require('emmet').default;

const DEFAULT_SNIPPETS = {
  sec: 'section.container-max.section-py'
};

/**
 * Expande una abreviatura Emmet a HTML.
 * Lanza Error si la abreviatura es inválida.
 */
function expandEmmet(abbr, extraSnippets) {
  const snippets = { ...DEFAULT_SNIPPETS, ...(extraSnippets || {}) };
  return expandAbbreviation(abbr, {
    syntax: 'html',
    snippets,
    options: { 'output.indent': '  ', 'output.newline': '\n' }
  });
}

module.exports = { expandEmmet, DEFAULT_SNIPPETS };
