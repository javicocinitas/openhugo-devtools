# openhugo-devtools

Inspector visual quirúrgico para proyectos **Hugo** (pensado para trabajar con agentes de código tipo OpenCode): editas clases Tailwind **en vivo** en el navegador y las guardas directamente en tus archivos `layouts/`, sin romper las plantillas Hugo `{{ ... }}`.

> Solo para desarrollo. Nunca expongas el puerto del puente fuera de localhost.

## Arquitectura (3 bloques)

```
Navegador ──clic en elemento──▶ visual-inspector.js (Shadow DOM)
                                        │ POST /save         { filePath, selector, index, newClasses }
                                         │ POST /insert-html  { filePath, selector, index, html, position }
                                         │ POST /delete       { filePath, selector, index }
                                         │ POST /save-markdown { filePath, markdown }   (content/**/*.md)
                                         │ POST /emmet         { abbreviation } → HTML expandido
                                        ▼
                              bridge.js (Node, :3000, CORS *)
                                        │ splice quirúrgico con offsets de parse5
                                        ▼
                              layouts/**/*.html  ──▶ hugo server rebuild + LiveReload
```

1. **Cliente** (`src/public/visual-inspector.js`): se inyecta solo en dev, encapsulado en Shadow DOM. Botón flotante (círculo 24 px; verde = modo inspección). Panel con archivo fuente, jerarquía, editor de clases con resaltado por color y previsualización en vivo.
2. **Puente** (`src/bridge.js`): `POST /save` localiza el elemento con cheerio + `sourceCodeLocationInfo` y reemplaza **solo el atributo `class`** en el texto original (splice por offsets). `body`/`html` se tratan por regex. Bloquea path traversal y verifica que `{{ }}` no cambie.
3. **Inyección en Hugo**: en `baseof.html`, dentro de `{{ if hugo.IsServer }}`:

```html
{{ if hugo.IsServer }}
<script id="hugo-dev-meta" type="application/json">
  {"currentLayout": "{{ if .IsHome }}layouts/index.html{{ else if eq .Kind "section" }}layouts/_default/list.html{{ else }}layouts/_default/single.html{{ end }}"}
</script>
<script src="http://localhost:3000/visual-inspector.js"></script>
{{ end }}
```

Para previsualizar clases **nuevas** al instante (modo navegador de Tailwind v4, solo en dev):

```html
{{ if hugo.IsServer }}
{{ $tw := resources.Get "css/tailwind.css" }}
<script src="{{ "js/tailwind-browser.js" | relURL }}"></script>
<style type="text/tailwindcss">{{ $tw.Content | replaceRE "(?m)^@source[^;]*;\\s*" "" | safeCSS }}</style>
{{ end }}
```

(`tailwind-browser.js` = `@tailwindcss/browser` servido en local.)

## Uso

```bash
# en tu proyecto Hugo:
npm i -D openhugo-devtools        # o file:../openhugo-devtools en local
npx devtools dev                   # bridge + hugo server + css watch (si hay tailwind)
# o solo el puente:
npx devtools bridge
```

Luego abre `http://localhost:1313`, pulsa el botón flotante (círculo negro, centrado a la derecha) y haz clic en cualquier elemento para editar sus clases. **Guardar** escribe en el `layouts/` correspondiente.

## Bloques nuevos con Emmet

En el panel, sección **＋ Bloque nuevo (Emmet)**:

1. Selecciona en la página el elemento de referencia (clic en modo inspección).
2. Escribe la abreviatura (`sec>h2+p`, `ul>li*3`, `div.card>p`…).
3. Elige la posición: **después del elemento** (por defecto), antes, dentro al final o dentro al inicio.
4. **Previsualizar** inserta el HTML en vivo (se deshace al cerrar el panel o al cambiar la abreviatura); **Insertar** lo escribe en el layout vía `POST /insert-html` con las mismas guardas de siempre (rechaza `{{ }}`, plantillas intactas, sin path traversal).

La expansión ocurre en el puente (`POST /emmet`, librería `emmet` en Node), no en el navegador. Los **snippets propios** son abreviaturas Emmet: por defecto `sec` → `section.container-max.section-py` (el tag `section` no se sobreescribe, para que tus snippets puedan usar `<section>` libremente), y el proyecto puede añadir los suyos en `devtools.config.json`:

```json
{ "emmet": { "snippets": { "hero": "section.container-max.section-py>h1+p" } } }
```

Si el elemento seleccionado está dentro de un `{{ range }}`, el panel avisa: el bloque se insertará en la plantilla compartida (afecta a todos los elementos del bucle). Regla de contenido: el bloque nuevo no lleva texto hardcodeado; los textos se editan en el `.md` de `content/`.

## Mapeo DOM → archivo

| Seleccionas | Archivo destino |
|---|---|
| `<body>`, `<main>` | `layouts/_default/baseof.html` |
| dentro de `<header>` / `<footer>` | `layouts/partials/header.html` / `footer.html` |
| contenido de página | `layouts/index.html`, `_default/list.html` o `_default/single.html` |

## Tests

```bash
npm test
```

## Ver

- [DECISIONS.md](DECISIONS.md) — por qué se tomó cada decisión técnica.
- [CHANGELOG.md](CHANGELOG.md) — versiones.
