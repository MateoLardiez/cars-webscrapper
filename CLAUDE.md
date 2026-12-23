# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

npm workspaces monorepo (`apps/backend`, `apps/frontend`, `apps/shared`) plus a Python tool in `tools/scrapling`. Setup steps (env file, Prisma migrate, `npm run setup:scrapling`) are in README.md.

- `npm run dev`: backend (:3001, `tsx watch`) and frontend (:5173, Vite) together. The frontend proxies `/searches` and `/catalog` to the backend, so `PORT=3001` must be set in `apps/backend/.env`.
- `npm test`: runs vitest in backend and frontend. Single file: `npm --workspace @cars-webscrapper/backend exec vitest run tests/filters.test.ts`. Single test: add `-t "name"`.
- Python tests: `cd tools/scrapling && uv run pytest` (single: `uv run pytest tests/test_kavak.py -k name`).
- `npm run build`: `tsc -p .` for the backend, and `tsc -p . && vite build` for the frontend (type-checks first, then bundles). The frontend Dockerfile only bundles (`vite build`, no type check) because CI already typechecks the frontend on every PR (`typecheck-frontend` in `.github/workflows/ci.yml`), so the image build skips that step.
- Prisma: `cd apps/backend && npx prisma migrate dev && npx prisma generate`.
- `npm run lint`: runs ESLint (`eslint .`) from the repo root.

## Architecture

A search is a structured filter form (price in USD, km, year, transmission, brand, model, colors), not natural language. **A search makes no LLM calls** (cost and tokens are 0).

Flow: `POST /searches` (SSE stream) -> `searchController` -> `searchService` -> `services/search/searchSites.ts` -> `pipeline.ts` -> `extractorClient.ts` -> `python tools/scrapling/cars_cli.py` (child process, prints one JSON object on stdout) -> site adapter in `tools/scrapling/cars_extractors/`.

- `searchSites` runs the pipeline on every site that has an adapter, at most `MAX_PARALLEL_SITES` (3) at a time. Within a site, result pages and detail batches run in sequence; inside a batch an adapter may read up to `DETAILS_CONCURRENCY` links at once, only if the site's `robots.txt` asks for no `Crawl-delay`. A failing site is reported as a `site_status` SSE event and does not stop the others. Cars saved before a failure stay saved.
- Layering in the backend: routers -> controllers -> services -> repositories (Prisma, SQLite at `apps/backend/data/dev.db`). Each search is stored as a snapshot with its filters, per-site status and cars.
- The TS side validates the Python JSON with zod schemas in `extractorClient.ts`. Changing the adapter output means changing both sides.
- Adding a site: write an adapter module in `tools/scrapling/cars_extractors/` and register it by hostname in `registry.py`. Sites without an adapter are reported as unsupported. There are 12 adapters today (Kavak, CarOne and others); the list is `_ADAPTERS` in `registry.py`.
- Pages are fetched through Scrapling, installed into `tools/scrapling/.venv` and `.browsers` (gitignored, about 1 GB) by `npm run setup:scrapling`. Paths to the venv/binaries are centralized in `apps/backend/src/lib/scrapling.ts`.
- `apps/shared` holds code shared by both sides: `types.ts` (SearchFilters, SseEvent, SiteStatus, shared between backend and frontend) and `catalog.json` (brands and models), which the backend, frontend form and Python adapters all read. Add a brand or model only after checking it on each site.
- Frontend (React 19, Vite, Tailwind 4, shadcn/ui in `components/ui`): `useSearchStream` consumes the SSE stream; pages are Search, History and HistoryDetail. `lib/searchForm.ts` converts form state to filters.
- `PLANNING.md` and `PRODUCT.md` still describe the original natural-language agent design, which no longer exists in the code, so trust the code and README over them.

## Tooling notes

Product management (tasks, projects, labels) lives in Kaneo, reachable through the `mcp__kaneo__*` tools. Use it, not Linear or GitHub issues, to look up or update tickets.

## Software factory

`tools/factory/dispatcher.ts` picks the next Kaneo task in `to-do` with the `agent-task` label (skipping tasks blocked by unfinished ones) and launches a headless agent (`claude -p`, prompt in `tools/factory/agent-prompt.md`). That agent owns the task end to end: it moves it in Kaneo, works in its own worktree (`../cars-webscrapper-worktrees/CW-N`, branch `agent/CW-N-<slug>`), and **is allowed to commit, push its branch and open a PR**. It never pushes to `main`.

- Run: `npx tsx tools/factory/dispatcher.ts` (once), `--interval <seconds>` (loop), `--max-agents <n>` (parallel agents, default 1), `--model <alias>` (default `haiku`), `--dry-run` (print only). Ctrl+C once lets running agents finish, twice kills them.
- The task's area label (`frontend`, `backend`, `scrapling`, `infra`) picks the agent: `claude --agent factory-<area>` (`.claude/agents/factory-*.md`, area-only instructions) on top of the shared prompt. Scope and tools per area live in `tools/factory/lib/profiles.ts`; none or several labels run the general agent. Only `infra` may touch `.github/`, and the dispatcher never auto-merges a PR that changes `.github/` or `tools/factory/`.
- Agents get their own Playwright MCP server (`mcp__browser`, `--isolated`) so parallel runs do not share a browser profile.
- The Kaneo REST API key lives in `~/.config/factory/kaneo.env` (`KANEO_API_KEY`), outside the repo.
- The factory reaches GitHub only through a fine-grained token limited to this repo: `GH_TOKEN` in `~/.config/factory/github.env`. `lib/factoryEnv.ts` builds the env of every child process: no SSH agent or keys, git over HTTPS with `gh auth git-credential`.
- Crysk (`.github/workflows/crysk.yml`, `.crysk/config.json`) reviews every PR in CI; it never edits code. The agent runs the `crysk-loop` procedure (`skills load crysk-loop`, with the `CRYSK` version pinned in `tools/factory/lib/versions.ts`) to fix findings, max 3 fix pushes. The dispatcher then merges (squash, task to `done`) when no BLOCKER/CRITICAL is left, or escalates: Kaneo comment, task stays `in-review` without `agent-task`, `notify-send` and a PR mention. Only the dispatcher merges.
- Pure rules live in `tools/factory/lib/` (`select.ts`: which task; `review.ts`: merge/fix/escalate) with vitest tests (`npm --workspace @cars-webscrapper/factory test`).
- A cut run (suspend, power loss, second Ctrl+C) leaves its task in `in-progress` and its `runs/CW-N.json` behind. Each poll moves such a task to `in-review` (it has a PR, open or closed since that run started) or `to-do` once that process is gone (`lib/runs.ts`). An `in-progress` task without a run file is never touched.
- If a run ends without a PR, the dispatcher comments "Necesita humano", moves the task to `to-do` and removes `agent-task`. Re-add the label to retry.
- Every task handed to a human (no PR, or escalated) gets the `human-revision` label; the dispatcher removes it when an agent takes the task again, or when its PR was merged by hand (the task moves to `done`).
- Terminal output is one line per event (`lib/log.ts`) plus a status line. Each agent's full answer and its denied tool calls go to `tools/factory/runs/logs/CW-N.log`.
- Agents run with `--permission-mode dontAsk`: every part of a compound Bash command (`&&`, `|`, `;`) must match an allowed rule, or the whole command is denied. Add read-only helpers to `BASE_TOOLS` when a log shows a denial.
- A run cut by Claude's usage limit is not a failure (`lib/usageLimit.ts`): the task keeps `agent-task` and goes back to `to-do`, or to `in-review` if its branch has an open PR, and no agent is launched for 15 minutes.
- `tools/factory/ui` (npm workspace `@cars-webscrapper/factory-ui`, `npm run factory:ui`, port 5180) is a separate React + shadcn app that lists the running agents. It has no backend: a Vite middleware serves `/api/agents` from `tools/factory/runs/*.json`, which the dispatcher writes per running agent. The `RunningAgent` type in `ui/src/lib/runningAgent.ts` is shared by both sides.
