---
name: review-new-tasks
description: Revisa las tasks nuevas de Kaneo (en to-do, sin `agent-task` ni `human-revision`), valida contra el código si están bien definidas y recomienda si las toma un agente (`agent-task`) o las mira el usuario (`human-revision`). Muestra una tabla y espera el OK antes de tocar Kaneo. Usala cuando el usuario pida "revisar las tasks nuevas", "triage de tickets", "qué tasks puede tomar un agente" o invoque /review-new-tasks.
---

# review-new-tasks

Segunda revisión de las tasks que todavía nadie clasificó, sobre todo las que crean los agentes de la
factory. Usa las herramientas `mcp__kaneo__*`. Si no están disponibles, **frená y avisale al usuario**
(probablemente Kaneo no está levantado).

**No apliques ningún cambio en Kaneo antes del OK del usuario.** Apenas una task recibe `agent-task`,
el dispatcher puede tomarla, implementarla y mergearla.

## 1. Buscar las tasks

- Proyecto **Cars Webscrapper** (slug `CW`): sacá los ids con `mcp__kaneo__list_workspaces` y
  `mcp__kaneo__list_projects`, no los hardcodees.
- Listá **todas** las tasks con `mcp__kaneo__list_tasks` (revisá la paginación).
- Entran las que están en `to-do` y no tienen `agent-task` **ni** `human-revision`. Las que tienen
  `human-revision` ya están en manos del usuario: entre ellas hay tasks en las que un agente falló, y
  volver a mandarlas las haría fallar de nuevo.
- Si no hay ninguna, decilo y terminá.

## 2. Evaluar cada una

Leé la task, sus comentarios y sus relaciones (`mcp__kaneo__get_task`,
`mcp__kaneo__list_task_comments`, `mcp__kaneo__get_task_relations`). Después **contrastala con el
código**: que la task esté bien escrita no alcanza, lo que describe tiene que ser cierto hoy.

Recomendá `agent-task` solo si se cumple todo:

- Está claro qué hay que cambiar y cuál es el resultado esperado, sin decisiones pendientes.
- Tiene criterios de aceptación que se pueden verificar (tests, comando, comportamiento observable).
- Los archivos y el problema que nombra existen y sigue haciendo falta.
- No está duplicada ni ya resuelta (mirá las otras tasks, incluidas las `done`).
- El alcance entra en un solo PR.

Si algo falla, recomendá `human-revision`. También si es una decisión de producto, toca datos o
secretos de forma difícil de revertir, o hace falta algo fuera del repo (cuentas, permisos,
configuración de GitHub).

Una task bloqueada por otra puede ser `agent-task` igual: el dispatcher espera a que se libere.

**Área:** si no tiene ningún label de área, proponé al menos uno según las carpetas que se tocan:
`backend` (`apps/backend`), `frontend` (`apps/frontend`), `scrapling` (`tools/scrapling`), `infra`
(`.github/`, `tools/factory`, `.crysk`, Docker y config de la raíz). Si toca `.github/`, solo el área
`infra` se lo permite al agente, y los PRs que cambian `.github/` o `tools/factory/` los mergea el
usuario: aclaralo en la tabla.

## 3. Mostrar la tabla y esperar

| Task | Descripción | Recomendación |
|---|---|---|
| CW-N: título | Qué pide, en una oración | `agent-task` o `human-revision`, el área que falta, y el motivo en pocas palabras |

Ordená por prioridad. Debajo de la tabla no repitas su contenido: solo preguntá si aplicás todo o si
quiere cambiar alguna.

## 4. Aplicar lo aprobado

Solo lo que el usuario aprobó, con sus cambios. Antes de cada task volvé a leerla: si ya no está en
`to-do` o alguien le puso un label, no la toques y avisá.

1. Si falta el área, creala.
2. Si va `human-revision`, dejá un comentario con el motivo y **qué habría que definir** para que la
   pueda tomar un agente, y creá el label (color `#dc2626`).
3. Si va `agent-task`, creá el label **al final**.

Kaneo tiene una copia de cada label por task: creala con `mcp__kaneo__create_label` (`name`,
`taskId`, y el `workspaceId` y `color` que ves en `mcp__kaneo__list_workspace_labels`).

No cambies título, descripción, prioridad ni estado. Terminá con una línea de qué se aplicó.
