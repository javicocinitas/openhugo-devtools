# AGENTS.md — <NOMBRE_DEL_PROYECTO>

> **Plantilla servida por openhugo-devtools.** Para usarla en un proyecto Hugo nuevo:
> `cp node_modules/openhugo-devtools/AGENTS.template.md AGENTS.md` (desde la raíz del proyecto)
> y rellena la sección 1 ("Datos de este proyecto").
>
> Web hecha con **Hugo + Tailwind CSS v4 + openhugo-devtools**: inspector visual "quirúrgico" pensado para agentes de código — editas clases Tailwind en vivo en el navegador y se guardan directo en tus `layouts/`, sin romper las plantillas Hugo `{{ ... }}`.

Cualquier IA/agente que trabaje en este proyecto debe leer primero esta guía y la documentación del paquete (sección 0).

## 0. Documentación de openhugo-devtools (leer antes de tocar layouts o el inspector)

- `node_modules/openhugo-devtools/README.md` — arquitectura (navegador → puente en :3000 → splice quirúrgico en `layouts/**/*.html` → rebuild de Hugo + LiveReload), uso, panel (3 pestañas), `data-dv`, Emmet enriquecido, editor de `content/`.
- `node_modules/openhugo-devtools/DECISIONS.md` — registro de decisiones técnicas (ADR): por qué `data-dv`, por qué splice con offsets de parse5, por qué nunca una IA escribe archivos directamente, por qué los textos viven en `content/`…
- `node_modules/openhugo-devtools/CHANGELOG.md` — versiones.

Nota: si instalaste el paquete con `file:../openhugo-devtools`, `node_modules/openhugo-devtools` es un **symlink** al repo real; esta plantilla (`AGENTS.template.md`) vive en la raíz de ese repo y está commiteada.

## 1. Datos de este proyecto (RELLENAR AL COPIAR LA PLANTILLA)

- Nombre del proyecto: `<NOMBRE_DEL_PROYECTO>`
- Raíz del proyecto: `<RUTA_ABSOLUTA_O_RELATIVA>`
- Web en desarrollo: `http://localhost:1313` (hugo server)
- Puente del inspector: `http://localhost:3000` (endpoints de escritura, **solo localhost**)
- Arranque recomendado: `npm run dev` (= `npx devtools dev`: bridge + hugo server + css watch si hay tailwind), o `npx devtools bridge` solo el puente
- Puertos configurables en `devtools.config.json` (`port`, `hugoPort`) o con `DEVTTOOLS_PORT`
- Otros detalles específicos del proyecto: `<LO QUE SEA>`

## 2. Servidor siempre corriendo: Hugo en 1313 + bridge en 3000 (el agente gestiona los procesos; el usuario no toca el terminal)

**La web debe estar SIEMPRE accesible en `http://localhost:1313` y el puente del inspector en `http://localhost:3000`. El usuario no quiere tener que abrir el terminal: tú, el agente, arrancas, paras y relanzas los procesos.**

Arranque (desde la raíz del proyecto, en segundo plano):

```bash
cd <RUTA_RAIZ_DEL_PROYECTO>
nohup npm run dev >/tmp/openhugo-dev.log 2>&1 &
```

**Antes de arrancar (o reanudar), mata los procesos anteriores que hayan quedado vivos.** Es frecuente que queden `hugo server` / bridge zombis ocupando los puertos: entonces el bridge falla con `EADDRINUSE` en el 3000 o Hugo no puede abrir el 1313:

```bash
# matar por puerto (lo más fiable):
lsof -ti tcp:1313 -sTCP:LISTEN | xargs -r kill
lsof -ti tcp:3000 -sTCP:LISTEN | xargs -r kill
# red de seguridad, por nombre:
pkill -f "hugo server"; pkill -f "bridge.js"; pkill -f "devtools dev"
sleep 1
```

**Comprueba que todo está vivo antes de cualquier cambio** (y tras arrancar):

```bash
curl -s -o /dev/null -w '%{http_code}' http://localhost:1313/        # → 200
curl -s http://localhost:3000/health                               # → {"ok":true,...,"port":3000}
curl -s http://localhost:1313/ | grep -c 'localhost:3000/visual-inspector.js'  # → 1 en cualquier página: 0 = falta la inyección, 2 = está duplicada
```

- Inspector visual: `http://localhost:3000/visual-inspector.js` · Editor de textos: `http://localhost:3000/content` · Logs del arranque: `/tmp/openhugo-dev.log`.
- Si 1313 o 3000 no responden: mata los zombis (bloque de arriba) y relanza `npm run dev`. **No pidas al usuario que lo haga**; si tras reintentar sigue caído, dilo en tu respuesta con el `tail` del log.
- **Nunca expongas el 3000 fuera de localhost**: el puente tiene endpoints de escritura sobre `layouts/` y `content/`. El inspector solo se inyecta en dev; si cambias el puerto del bridge, actualiza también la inyección (nota siguiente).
- **Inyección del inspector: UNA sola vez, nunca duplicada.** Va dentro de un bloque `{{ if hugo.IsServer }}` en un único sitio — normalmente el partial del `<head>` (p. ej. `layouts/partials/head.html`, que `baseof.html` incluye con `{{ partial "head.html" . }}`, así llega a todas las páginas): `tailwind-browser.js` + `<style type="text/tailwindcss">` opcional + `<script id="hugo-dev-meta" type="application/json">{...}</script>` + `<script src="http://localhost:3000/visual-inspector.js"></script>`. **No la pongas también en `baseof.html` u otro partial**: probado en navegador real, con el script 2 veces se montan 2 hosts `div#visual-inspector-host` (id duplicado, HTML inválido) con doble botón/panel — cada evento se dispara dos veces. Fuera de `hugo server` (`hugo.IsServer` = false en build) no se inyecta nada.
- Evita que dos proyectos con devtools peleen por el 3000. Si está ocupado por otro bridge que no se puede matar, último recurso: `DEVTTOOLS_PORT=3001` — pero exige cambiar la inyección en `baseof.html`.

## 3. Convenciones del proyecto (derivan del README/DECISIONS de openhugo-devtools)

- **Textos en `content/`, no en los layouts**: los `.md` de `content/` llevan frontmatter + cuerpo; los layouts solo imprimen variables (`{{ .Params.x }}`, `{{ .Title }}`, `{{ .Content }}`). Edita los textos con el editor del puente (`http://localhost:3000/content`) o a mano; el frontmatter TOML (`+++`) se valida antes de escribir.
- **`data-dv="N"` como referencia estable**: todo elemento de `layouts/` que se vaya a editar lleva `data-dv` numérico, **único por archivo y monotónico**; el siguiente número lo marca el comentario Hugo `{{/* openhugo-devtools:dv-next=N */}}` (dentro de un `{{ define }}` va justo tras la primera línea; en el resto del archivo, al final; **nunca** como comentario HTML `<!-- -->`, que rompe el `baseof` y deja la home en blanco). **Nunca** pongas `data-dv` dentro de `{{ range }}`/`{{ if }}`/`{{ with }}` (se repetiría en el DOM; ahí los datos por instancia viven en el `.md`). Al guardar desde el panel, el `data-dv` se asigna solo en la misma escritura que las clases.
- **Inspector visual** (en `http://localhost:1313`, solo en dev): botón flotante o **⌥E / Alt+E** activan el modo inspección; clic en un elemento abre el panel (360×600, tema oscuro) con 2 pestañas — **Estilo** (clases Tailwind en vivo + Guardar) y **Estructura** (Emmet por secciones). Cabecera: ref del elemento (`tag#id`, sin `data-dv`) y botones **✎** (editor del `.md` de la página en `http://localhost:3000/content?path=…`), **⧉** (Copiar ref) y **⋯ info** (dropdown con el layout destino y el `.md`); **Esc** cierra el panel. Con el panel abierto, **↑ sube al elemento padre y ↓ vuelve al hijo** (hasta `body`, que también es seleccionable y se edita en `layouts/_default/baseof.html`; dentro de los editores del panel, ⌥+↑/⌥+↓). Ojo: con la consola de DevTools enfocada los atajos no llegan a la página (haz clic en la página antes).
- **Estructura (pestaña del panel, HTML plano)**: edita la sección como HTML; al Aplicar primero ves el **diff** (`dryRun`) y confirmas con «Aplicar de verdad» (nada se escribe antes). Dentro de un `{{ range }}` haz aquí los cambios de estructura (envolver/mover/borrar nodos de la plantilla); si hay varios hermanos idénticos, el aviso de bucle trae un select con los **anchors** (`{{ .campo }}`) para elegir cuál nodo editas. Los `data-dv` nunca van dentro de `{{ range }}/{{ if }}/{{ with }}`.
- **Mapeo DOM → archivo**: `body`/`main` → `layouts/_default/baseof.html`; `header`/`footer` → `layouts/partials/header.html` / `footer.html`; contenido de página → `layouts/index.html`, `_default/list.html` o `_default/single.html`.
- **Edición a mano (sin el panel)**: respeta `data-dv` + marcador `dv-next` y mantén las plantillas `{{ }}` balanceadas. El puente edita por *splice* quirúrgico (solo los bytes del atributo sobre el texto original), así que los layouts deben seguir siendo texto plano válido, nunca HTML re-serializado.
- **Tailwind v4** (si el proyecto lo usa): los componentes (`btn`, `card`…) son `@utility` que consumen tokens definidos en `@theme` (en `assets/css/main.css`); el CSS compilado lo genera el CLI de Tailwind (`npm run css:watch` en dev / `npm run css:build` en producción). La previsualización en vivo de clases nuevas usa `@tailwindcss/browser`, inyectado solo dentro de `{{ if hugo.IsServer }}`.

## 4. Estructura de un proyecto Hugo (resumen breve, para portar a otros proyectos)

- **`hugo.toml`** (o `config/`): configuración del sitio — `baseURL`, `title`, idioma, `menu`, `params`.
- **`content/`**: páginas en Markdown con frontmatter; la URL sale de la ruta del archivo (`content/blog/bienvenido.md` → `/blog/bienvenido/`); `_index.md` es la home o el índice de una sección. `archetypes/` = plantillas para `hugo new`.
- **`layouts/`**: plantillas Go (HTML + `{{ ... }}`):
  - `_default/baseof.html` — envoltorio de todas las páginas (`{{ block "main" . }}{{ end }}`);
  - `_default/single.html` (página individual), `_default/list.html` (listado), `index.html` (home);
  - `partials/` — fragmentos reutilizables (`{{ partial "header.html" . }}`); `_shortcodes/` — bloques dentro del Markdown.
  - Hugo elige la plantilla más específica según su "lookup order".
- **`assets/`** — recursos que Hugo procesa (`resources.Get`, pipes, minify…); **`static/`** — archivos que se copian tal cual a la raíz del build.
- **`data/`** (toml/yaml/json), **`i18n/`** (cadenas traducidas), **`themes/`** (tema externo).
- **`public/`** — salida del build (`hugo` o `hugo --minify`); se genera, nunca se edita a mano.
- Comandos: `hugo server -D --port 1313` (desarrollo con LiveReload), `hugo new content/x.md`, `hugo` (build a `public/`).
- Típicamente también: `package.json` (openhugo-devtools + tailwind como devDependencies; scripts `dev`/`bridge`/`build`/`css:*`), `devtools.config.json` (puertos del bridge/hugo).

## 5. Flujo de trabajo del agente

1. **Asegura el servidor** (sección 2): `1313` → 200 y `3000/health` → ok. Si no, mata zombis y relanza `npm run dev` en background. Compruébalo al inicio de cualquier sesión que vaya a tocar la web, y otra vez si una edición no se refleja.
2. **Edita**: con el inspector en el navegador (clases / estructura / textos) o a mano en `layouts/` + `content/` siguiendo la sección 3.
3. **Verifica** en `http://localhost:1313` (LiveReload recarga solo al guardar desde el puente; con edición a mano, el watcher de `hugo server` también recarga).
4. **Build de producción solo cuando lo pidan** (`hugo --minify`, o el script `build` del proyecto). En producción no existen ni el inspector ni el puente (solo bajo `hugo.IsServer`).
