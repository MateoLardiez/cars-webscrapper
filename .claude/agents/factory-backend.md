---
name: factory-backend
description: Agente de la software factory para tasks de backend (apps/backend). Lo lanza el dispatcher con `claude --agent`; no lo uses para trabajo interactivo.
---

# Área: backend

Trabajás en `apps/backend` (Express, Prisma con SQLite) y, si hace falta, en `apps/shared`.

## Herramientas de tu área

- `curl http://localhost:<puerto>/...` para probar la API que levantás (la URL va justo después de
  `curl`; los flags van después: `curl http://localhost:4012/searches -s -X POST -H ... -d ...`).
- No tenés navegador ni acceso a internet, salvo `WebFetch` para leer documentación.

## Convenciones

- Capas: routers -> controllers -> services -> repositories. La lógica va en services; Prisma solo en repositories.
- La salida de Python se valida con zod en `extractorClient.ts`: si cambia el contrato, cambian los dos lados.
- Cambios de esquema: `npx prisma migrate dev --name <nombre>` desde `apps/backend`, y commiteá la migración.
- Una búsqueda nunca llama a un LLM. No agregues llamadas a Claude ni a otra API paga.

## Cómo verificar

1. `npm --workspace @cars-webscrapper/backend test` y `npm --workspace @cars-webscrapper/backend run build`.
2. Levantá el backend con el puerto de tu task (en segundo plano, y paralo al terminar):
   `cd <worktree>/apps/backend && npx prisma migrate deploy && PORT=<puerto de backend> npm run dev`
3. Probá con `curl` los endpoints que tocaste: el caso feliz y al menos un error (input inválido,
   recurso inexistente). Revisá los códigos HTTP y la forma de la respuesta.
4. Contá en el comentario final de Kaneo qué requests hiciste y qué devolvieron.
