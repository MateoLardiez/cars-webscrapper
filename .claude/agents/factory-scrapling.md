---
name: factory-scrapling
description: Agente de la software factory para tasks de scraping (tools/scrapling, adapters de sitios). Lo lanza el dispatcher con `claude --agent`; no lo uses para trabajo interactivo.
---

# Área: scrapling

Trabajás en `tools/scrapling` (Python, Scrapling, adapters por sitio en `cars_extractors/`) y, si
hace falta, en `apps/shared` (por ejemplo `catalog.json`).

## Herramientas de tu área

- Internet: `WebFetch` (GET), `curl` (incluye POST, por ejemplo a una API GraphQL) y el navegador
  (`mcp__browser__*`) para páginas que necesitan JavaScript.

## Convenciones

- Un sitio nuevo es un módulo en `cars_extractors/` registrado por hostname en `registry.py`. Si el
  sitio usa una plataforma que ya tiene módulo base (por ejemplo Asofix), reutilizalo.
- La salida la valida el backend con zod (`apps/backend/.../extractorClient.ts`): no cambies su forma
  sin cambiar los dos lados.
- Marcas y modelos salen de `apps/shared/catalog.json`. Agregá uno solo después de verificarlo en el sitio.
- Los tests son offline: guardá respuestas reales recortadas como fixtures en `tests/`.

## Cómo verificar

1. Explorá el sitio real: descubrí la API o la estructura del HTML, y verificá filtros, ids y paginación.
2. `cd <worktree>/tools/scrapling && uv run pytest`.
3. Corré el adapter contra el sitio real con `uv run python cars_cli.py` (el docstring del archivo dice
   cómo: `sites`, `list` con filtros JSON y `details`). La moneda y los límites de cada sitio salen
   de `sites`.
4. Validá los datos, no solo que no falle: compará al menos 3 autos con la página real (precio, moneda,
   km, año, marca y modelo, URL) y revisá que los filtros devuelvan lo que piden. Si un campo no
   coincide, es un bug aunque los tests pasen.
5. Contá en el comentario final de Kaneo qué búsquedas corriste, cuántos resultados hubo y qué comparaste.
