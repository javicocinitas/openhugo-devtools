# PLAN — Replantear la pestaña "Estructura" de openhugo (abrir en sesión nueva en MODO PLAN)

Fecha: 2026-12-18. Estado base: v0.13.14 (tag pusheado). Objetivo decidido por el usuario: **abordar la escritura HTML de la pestaña Estructura de otro modo** — la sintaxis actual (emmet "limpio" con `=var`/`=expr`, cero llaves) se queda corta; hay que rediseñarla en plan antes de tocar código.

## Contexto y dolor acumulado (ver CHANGELOG.md y NOTAS-DEVTOOLS.md de osteo)

- La vista actual es emmet enriquecido "sin llaves": `h1=titulo` → `{{ .Params.titulo }}` (+ clave autoinsertada en el `.md`), `h1=hero.titulo` → `{{ $hero.titulo }}`, `=end`, `---` separa secciones, `data-dv` se re-inyecta por matching.
- Problemas vividos (issues #1–#7): round-trip emmet roto varias veces (#6, v0.13.7), auto-assign de `data-dv` en archivo equivocado con partials (#1, v0.13.9), 500 al guardar sobre `class="{{ … }}"` (#2, v0.13.10), texto literal dentro de `{{ range }}` migrado a `.Params` y home rota en 500 (#7, v0.13.14: se sirve como `="·"` → `{{ "·" }}`, el .md no si se toca en range, render check con revert).
- La externalización automática texto→`.md` es potente pero peligrosa: cambia el dot-context y escribe en `content/` desde un guardado de layout.

## Preguntas abiertas para el plan (a decidir ANTES de implementar)

1. ¿La vista sigue siendo emmet (quizá con llaves permitidas) o pasamos a **HTML plano editable** (más familiar, cero sintaxis nueva) con atajos para envolver en `{{ }}`? ¿O un híbrido: HTML plano + botones/atajos para "hacer variable del .md" / "hacer plantilla"?
2. ¿Qué pasa con la regla "cero texto hardcodeado → todo al .md"? ¿Se mantiene la migración automática (con guardas de dot-context) o pasa a ser **opt-in** (el usuario elige migrar un texto a variable con un botón/atajo)? El issue #7 sugiere opt-in o al menos bloquearla dentro de range/with.
3. ¿`data-dv` se sigue ocultando y re-inyectando por matching, o se muestra explícito en la vista?
4. ¿Cómo se representan los bloques `{{ range }}/{{ if }}/{{ partial … }}` en la nueva vista y cómo se garantiza el round-trip (issue #6)? ¿Validación con render check post-apply (ya existe en v0.13.14) como red de seguridad definitiva?
5. ¿Scope de v0.14.0: solo Estructura, o también se tocan las otras pestañas (Estilo con `nombre(…)`, editor de content)?

## Restricciones que NO se tocan

- Nunca escribir en `content/**` desde un apply dentro de un bloque que cambia el dot; render check + revert automático si Hugo falla.
- `data-dv` único global en `layouts/**`, nunca dentro de `range`/`if`/`with`.
- Los guardados deben ser quirúrgicos (splice por offsets), con backup y revert; nada de reescribir el archivo entero salvo que el usuario lo pida.
- Tests en verde antes de taggear (node --test); E2E sobre un proyecto real (osteo) antes de push.

## Proyectos de referencia

- Web real: `/Users/javi/Documents/Hugo/osteo` (corre en :1313 con el bridge en :3000 vía `npm run dev`; NOTAS-DEVTOOLS.md tiene los hallazgos).
- Esta herramienta: `/Users/javi/Documents/Proyecto predeterminado/openhugo-devtools` (v0.13.14, 114 tests).
