# DECISIONS — registro de decisiones técnicas (ADR ligero)

Cada entrada: fecha, decisión, motivo, consecuencia.

## 2026-12-12 — Splice con offsets de parse5 en vez de re-serializar con cheerio
- **Decisión:** localizar el elemento con cheerio + `sourceCodeLocationInfo` y reemplazar solo los bytes del atributo `class` en el texto original.
- **Motivo:** `$.html()` envolvía los layouts en `<html><body>` y corrompía las plantillas `{{ }}` de Hugo (pantalla blanca). Con splice el resto del archivo queda byte-idéntico.
- **Consecuencia:** no hay guardas de serialización; la verificación pasa a ser `count({{) igual antes/después`.

## 2026-12-12 — Selector solo con `tag:nth-child(n)`, sin clases
- **Decisión:** el selector generado por el cliente nunca incluye clases.
- **Motivo:** clases como `md:py-28` hacen que css-select lance "Unknown pseudo-class" y tumbe el proceso. Con tag+nth-child el selector es único y seguro.
- **Consecuencia:** el puente envuelve la consulta en try/catch y devuelve 400 si el selector es inválido.

## 2026-12-12 — Overlay del modo inspección con `position: fixed`
- **Decisión:** contorno y tooltip usan `fixed` con coordenadas de `getBoundingClientRect()`.
- **Motivo:** con `absolute` + coordenadas de viewport se desacoplaban al hacer scroll y provocaban scroll horizontal.
- **Consecuencia:** hay que reubicar el contorno en el evento `scroll` para que siga al elemento.

## 2026-12-12 — `body`/`html` por regex, el resto por cheerio
- **Decisión:** en modo fragmento parse5 no crea nodo `<body>`; en modo documento no da offsets.
- **Motivo:** compatibilidad total sin re-serializar.
- **Consecuencia:** dos caminos de localización en el puente (regex para raíz, offsets para el resto).

## 2026-12-12 — Componentes como `@utility` de Tailwind v4, tokens en `@theme`
- **Decisión:** no mezclar CSS plano con Tailwind; los componentes (btn, card, badge…) son `@utility` que consumen `var(--token)`.
- **Motivo:** coherencia con la filosofía utility-first y un único sistema de tokens.
- **Consecuencia:** `@apply` dentro de `@utility` no se usa (v4 no lo soporta con custom utilities); las variantes de color (btn-primary…) son utilidades que se componen con la base (`class="btn btn-primary"`).

## 2026-12-12 — Previsualización en vivo con `@tailwindcss/browser` solo en dev
- **Decisión:** en `{{ if hugo.IsServer }}` se inyecta el browser build con el `@theme` inline; en producción solo el CSS compilado.
- **Motivo:** el watch solo compila clases presentes en archivos; en el inspector las clases nuevas no existen aún. El modo navegador las genera en vivo.
- **Consecuencia:** el cliente se sirve desde el puente (`/visual-inspector.js`) para no duplicar archivos.

## 2026-12-12 — Paquete aparte con versionado semántico
- **Decisión:** `_devtools` sale a repo propio `openhugo-devtools` con tags v0.x.y; los proyectos lo consumen como devDependency.
- **Motivo:** reutilizar la herramienta en otros proyectos sin copiar código suelto.
- **Consecuencia:** los cambios en la herramienta se versionan con tag; los proyectos actualizan con `npm update`.
