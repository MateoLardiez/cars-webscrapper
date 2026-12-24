# cars-webscrapper
Web scrappet for used cars

## Running with Docker

Requirements: Docker with Compose. From the repo root:

The site asks for a user and password. Create the file once (it is not committed; replace `admin` with your user name):

```bash
mkdir -p secrets
printf 'admin:%s\n' "$(openssl passwd -apr1)" > secrets/.htpasswd
chmod 644 secrets/.htpasswd
```

```bash
docker compose up --build
```

Open http://localhost:8080 (published only on this machine). The backend applies the database migrations on start, and the search history is kept in the `backend-data` volume across `docker compose down` and `up` (`docker compose down -v` deletes it). No env file is needed. At most 2 searches run at the same time (a third gets a 429); to change that, set `MAX_CONCURRENT_SEARCHES` on the backend service.

The first build downloads Chromium and its system libraries. That layer is rebuilt only when the Python dependencies change.

## Production

The site runs on an AWS Lightsail Ubuntu server. `docker-compose.prod.yml` adds Caddy, which serves HTTPS in front of nginx and gets and renews the certificate on its own.

### New server

1. Give the instance a static IP, point the domain's DNS `A` record to it, and open ports 80 and 443 in the Lightsail firewall.
2. [Install Docker Engine with the Compose plugin](https://docs.docker.com/engine/install/ubuntu/), then let `ubuntu` run it without `sudo` (`sudo usermod -aG docker ubuntu`, and log in again).
3. Clone the repo into `~/cars-webscrapper`.
4. Create `.env` in that folder (it is not committed):

   ```bash
   DOMAIN=cars.example.com
   # So that commands typed on the server (logs, ps) include the production file
   COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml
   ```

5. Create the site's user and password, `secrets/.htpasswd`, as in [Running with Docker](#running-with-docker). Running that command again changes the password, with no restart needed.
6. Start it with a [manual deploy](#manual-deploy), then check it: `curl -I https://<domain>` must answer `401`.

### Deploying from GitHub

`gh workflow run deploy.yml` connects to the server over SSH, pulls `main` and rebuilds. Add the public half of a deploy key to the server's `~/.ssh/authorized_keys`, and set these secrets in the `production` environment of the GitHub repository:

| Secret | Value |
| --- | --- |
| `DEPLOY_HOST` | The server's static IP or host name |
| `DEPLOY_SSH_KEY` | The private half of the deploy key |
| `DEPLOY_KNOWN_HOSTS` | Output of `ssh-keyscan <DEPLOY_HOST>`, after checking the fingerprint against the server's |

### Manual deploy

On the server:

```bash
cd ~/cars-webscrapper
git pull --ff-only origin main
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build --wait
```

### Back to a previous version

Going back to older code **does not undo database migrations**: the backend only applies them forward. If the versions in between added one (`apps/backend/prisma/migrations`), the older code may not work with the database.

Save a copy of the database first:

```bash
cd ~/cars-webscrapper
docker compose stop backend
docker compose cp backend:/app/apps/backend/data ~/backup-$(date +%F-%H%M)
docker compose start backend
```

Then check out the commit that worked and rebuild:

```bash
git log --oneline
git checkout <commit>
docker compose up -d --build --wait
```

If the older code fails with the newer database, restore a copy (searches saved after it are lost):

```bash
docker compose stop backend
docker compose run --rm --no-deps --user root -v ~/backup-<date>:/backup:ro backend \
  sh -c 'rm -f data/* && cp /backup/* data/ && chown app:app data/*'
docker compose up -d --wait
```

The next deploy brings `main` back, so revert the bad change there before deploying again. To leave the old version by hand, run `git switch main` and deploy.

## Running locally

Requirements: Node.js 24 (the version in `.nvmrc`, used by CI and the Docker images), npm and [uv](https://docs.astral.sh/uv/) (for the Scrapling browser tools).

1. Install dependencies (from the repo root):

   ```bash
   npm install
   npm run setup:scrapling
   ```

   `setup:scrapling` creates a Python environment and downloads the browsers inside `tools/scrapling/` (about 1 GB, gitignored). Nothing is installed globally. On Linux you may also need system libraries once: `sudo tools/scrapling/.venv/bin/python -m playwright install-deps chromium`.

2. Create the backend env file:

   ```bash
   cp apps/backend/.env.example apps/backend/.env
   ```

   Then edit `apps/backend/.env`:

   ```
   PORT=3001
   ```

   The frontend proxies `/searches` and `/catalog` to `http://localhost:3001`, so keep `PORT=3001`. Optionally, `MAX_CONCURRENT_SEARCHES` (default 2) caps how many searches run at once; an invalid value falls back to the default.

3. Set up the database (SQLite, stored in `apps/backend/data/dev.db`):

   ```bash
   cd apps/backend
   npx prisma migrate dev
   npx prisma generate
   cd ../..
   ```

4. Start the backend and the frontend together:

   ```bash
   npm run dev
   ```

   Or in two terminals:

   ```bash
   npm --workspace @cars-webscrapper/backend run dev    # http://localhost:3001
   npm --workspace @cars-webscrapper/frontend run dev   # http://localhost:5173
   ```

5. Open http://localhost:5173.

### Troubleshooting

If `npm install` fails with `ENOTEMPTY: directory not empty, rename ...`, a previous install was interrupted and left temporary folders (names starting with a dot, like `.fast-uri-hBpXM3Ee`) inside `node_modules`. Remove them and retry:

```bash
find node_modules -maxdepth 3 -name '.*-????????' -not -name '.bin' -not -name '.cache' -exec rm -rf {} +
npm install
```

If it still fails, delete `node_modules` and run `npm install` again.

### How a search works

The search form sends structured filters (price in USD, km, year, transmission, brand, model, colors). The backend runs the code pipeline on every site that has an adapter (`tools/scrapling/cars_extractors/registry.py`), at most 3 sites at a time. A site that fails is reported in the UI and the others keep going. No search calls Claude, so tokens and cost are 0.

Brands and models come from one catalog, `apps/shared/catalog.json`, used by the backend and by the Python adapters. Start small and add a brand or model only after checking it on each site.

The pages are read through Scrapling (`tools/scrapling`, pinned in `pyproject.toml` and `uv.lock`). If it is missing, the search fails with "Run: npm run setup:scrapling".

Tests: `npm --workspace @cars-webscrapper/backend test`, `npm --workspace @cars-webscrapper/frontend test` and `uv run pytest` in `tools/scrapling`.

## Software factory (agents that implement Kaneo tasks)

Tasks are planned in [Kaneo](https://kaneo.app) (self-hosted). A dispatcher picks a ready task and launches a headless Claude Code agent that implements it and opens a pull request.

```
Kaneo task (to-do + agent-task)
  -> dispatcher (tools/factory/dispatcher.ts) picks one (or several with --max-agents)
    -> agent (claude -p, prompt in tools/factory/agent-prompt.md)
         moves the task to in-progress, creates a worktree and a branch,
         implements, runs the tests, commits, pushes, opens the PR,
         moves the task to in-review
    -> dispatcher links the PR in Kaneo (or flags the task for a human)
```

### Requirements

- Kaneo running at `http://localhost:5173`. The frontend dev server also defaults to port 5173; when Kaneo is up, Vite moves the frontend to the next free port (5174) and prints it.
- The Claude Code CLI (`claude`) logged in.
- The Kaneo MCP server added to Claude Code **from the repo root** (local scope), and logged in:
  ```bash
  claude mcp add --transport http kaneo http://localhost:5173/api/mcp
  claude mcp list   # kaneo should show "Connected"
  ```
- The GitHub CLI (`gh`) and `uv` installed.
- A GitHub fine-grained token limited to this repo, so agents cannot push to your other repos. In GitHub, Settings, Developer settings, Fine-grained tokens: repository access "Only select repositories" (this one), permissions Contents, Pull requests, Issues and Workflows set to Read and write, and Actions set to Read (the `infra` agent edits CI and reads its runs). Store it outside the repo:
  ```bash
  printf 'GH_TOKEN=%s\n' 'YOUR_TOKEN' > ~/.config/factory/github.env
  chmod 600 ~/.config/factory/github.env
  ```
  The dispatcher runs the agent and its own `git`/`gh` calls with only that token: over HTTPS, without your SSH agent or SSH keys.
- A Kaneo API key for the dispatcher. Create it in Kaneo and store it outside the repo:
  ```bash
  mkdir -p ~/.config/factory
  printf 'KANEO_API_KEY=%s\n' 'YOUR_KEY' > ~/.config/factory/kaneo.env
  chmod 600 ~/.config/factory/kaneo.env
  ```

### Which tasks an agent takes

- The task is in the **To Do** column and has the **`agent-task`** label.
- No task it depends on is unfinished: a Kaneo "blocks" relation from a task that is not in Done makes the dispatcher skip it.
- At most `--max-agents` agents run at a time (default 1). An `agent-task` In Progress takes a slot, even one left by a dispatcher that was killed.
- Highest priority first, then lowest task number.

An area label picks a specialized agent (`.claude/agents/factory-<area>.md`), the folders it may change and its tools. The shared flow (claim, worktree, PR, Crysk loop) stays in `tools/factory/agent-prompt.md` for all of them.

| Label | May change | Extra tools |
|---|---|---|
| `frontend` | `apps/frontend`, `apps/shared` | browser, to open the app and check it; `curl` to localhost |
| `backend` | `apps/backend`, `apps/shared` | `curl` to localhost, to test the API |
| `scrapling` | `tools/scrapling`, `apps/shared` | internet (`curl`, browser), to explore sites and check the extracted data |
| `infra` | `.github/`, `tools/factory`, `.crysk`, Dockerfiles, root config | `docker build`, `docker compose config`, `gh run list/view` (never `docker run`) |

With no area label, or several, a general agent runs with the union of their folders and tools (no label: the whole repo except `.github/`, with internet and browser, without docker). Each agent gets its own ports (backend `4000 + task number`, frontend `6000 + task number`), so parallel agents can each run the app.

When the agent finds work outside the task, it creates a new Kaneo task in To Do, related to the original, **without** `agent-task`, so you decide whether an agent takes it.

### Running it

From the repo root:

```bash
npx tsx tools/factory/dispatcher.ts --dry-run       # show the task and the agent command, change nothing
npx tsx tools/factory/dispatcher.ts                 # run once: pick one task, run the agent, exit
npx tsx tools/factory/dispatcher.ts --interval 600  # loop: when a run ends, fill its slot at once; when idle, check again every 600 s (Ctrl+C to stop)
npx tsx tools/factory/dispatcher.ts --interval 600 --max-agents 3  # up to 3 agents in parallel
npx tsx tools/factory/dispatcher.ts --model opus     # agents use Haiku by default; pick another model for a run
```

To stop it safely, press **Ctrl+C once**: it takes no new task, lets the running agent finish (review and merge included) and then exits. A second Ctrl+C stops everything at once. `kill` (SIGTERM) behaves like the first Ctrl+C.

The agent can take a long time (the dispatcher kills it after 180 minutes). To run it once a day, schedule the one-shot command instead of a long `--interval`, for example with cron (cron has a minimal `PATH`, so set it to include `node`, `claude`, `gh` and `uv`):

```cron
0 9 * * * cd /path/to/cars-webscrapper && PATH=/usr/local/bin:/usr/bin:/bin:$HOME/.local/bin npx tsx tools/factory/dispatcher.ts >> $HOME/.local/state/factory.log 2>&1
```

The factory runs `crysk` and the Playwright MCP server with `npx`, at the exact versions in `tools/factory/lib/versions.ts`. To update one, find the latest with `npm view crysk version` (or `npm view @playwright/mcp version`), change it there, then run the factory tests and `--dry-run`, which prints the versions in use. The reviews in CI run the `cryskai/crysk` action in `.github/workflows/crysk.yml`, pinned to the commit of the release that matches `CRYSK` in `versions.ts`, so the two are updated together. To bump the action, resolve the release tag to a commit (`gh api repos/cryskai/crysk/git/ref/tags/v<version>`; the tag is annotated, so follow it with `gh api repos/cryskai/crysk/git/tags/<sha>` to get the commit) and put that SHA in `uses:` with the version as a trailing comment. Never use a moving tag there: the action receives the `CRYSK_*` secrets.

Optional environment variables: `KANEO_URL` (default `http://localhost:5173`) and `KANEO_PROJECT_ID` (default: the Cars Webscrapper project).

### Watching the running agents

A small separate app (`tools/factory/ui`, React + shadcn/ui) shows the agents that are running right now and the task each one took. It is independent from the cars app: start it on its own, in another terminal, from the repo root:

```bash
npm run factory:ui   # http://localhost:5180/agents
```

It refreshes every 3 seconds. The dispatcher writes one file per running agent in `tools/factory/runs/` (gitignored) and removes it when the agent ends; the app reads that folder and hides entries whose process is gone (for example, after the dispatcher was killed). Tests: `npm --workspace @cars-webscrapper/factory-ui test`.

### Code review and merge (Crysk)

Every pull request is reviewed by [Crysk](https://crysk.dev) in GitHub Actions (`.github/workflows/crysk.yml`, settings in `.crysk/config.json`). It posts every finding inline, minor suggestions included, and re-reviews at most 3 times per PR. It runs on your Claude subscription through the `CRYSK_CLAUDE_OAUTH_TOKEN` repository secret (create it with `claude setup-token`, then `gh secret set CRYSK_CLAUDE_OAUTH_TOKEN`). Comment `/crysk review` on a PR to force a review.

Crysk only reviews; it never edits code. The agent closes the loop in the same run: after opening the PR it follows Crysk's `crysk-loop` procedure, fixes every finding (or dismisses it with an argument), explains the fix in its reply on each thread, and pushes. At most 3 pushes of fixes.

Then the dispatcher decides, without an LLM, from `crysk status --json`:

- **The PR changes `.github/` or `tools/factory/`:** never merged automatically, a human reviews and merges it (it escalates like below). A PR runs its own branch's workflows with the repo secrets, and an agent must not change the rules that merge its own work.
- **No blocking finding left** (BLOCKER or CRITICAL): it squash-merges the PR, deletes the branch and the worktree, and moves the task to Done. Minor findings left unanswered do not block; they are listed in the Kaneo comment.
- **Blocking findings left, the merge fails, or the agent crashed with a PR open:** it does not merge. It comments in Kaneo, leaves the task In Review without `agent-task`, sends a desktop notification (`notify-send`) and mentions you on the PR. Add `agent-task` again to let an agent retry. The PR mention goes to the repo owner (or `FACTORY_NOTIFY_GITHUB_USER`); GitHub does not notify you about comments made with your own token, so rely on the desktop notification.

With several agents, two PRs can touch the same files. When a PR conflicts with `main` because another one was merged first, the dispatcher does not escalate right away: it sends an agent to merge `main` into the branch, and escalates only if the conflict is still there after that run.

On every run the dispatcher also checks agent PRs that are already open: merged by hand means the task goes to Done (also for tasks waiting for you with `human-revision`, which loses the label); findings still pending send the agent back to fix them before it takes any new task.

### After a run

- **Merged:** the task is Done, with the PR linked in Kaneo and a result comment.
- **Needs a human:** see above for PRs. If the agent stopped before opening a PR (unclear task, failing tests) or the run failed, the dispatcher comments "Necesita humano: ...", moves the task back to To Do and **removes `agent-task`**, so it is not retried in a loop. Read the comments, fix the task, and add the label again to retry.
- **Claude usage limit:** a run cut by the usage limit ("You've hit your 5-hour limit") is not treated as a failure. The task keeps `agent-task` and goes back to To Do, or to In Review if its branch already has an open PR, and the dispatcher launches no agent for 15 minutes. The next agent reuses the worktree, but not the previous conversation.
- **`human-revision` label:** every task the factory hands to you gets it, so you can filter them in Kaneo. It is removed when an agent takes the task again.
- **Logs:** the terminal prints one line per event (`15:28 CW-40 ▶ implementar ...`, `✓` done, `✗` needs you, `…` waiting) and a status line (`en curso: ... · esperan humano: N · en cola: N`). The agent's full answer and any denied commands are in `tools/factory/runs/logs/CW-N.log`.
- Each task gets its own worktree in `../cars-webscrapper-worktrees/CW-N` on branch `agent/CW-N-<slug>`. The dispatcher removes it after the merge.

Dispatcher tests: `npm --workspace @cars-webscrapper/factory test` (selection and merge rules in `tools/factory/lib/`).

### Known limits

- If you stop the dispatcher with a second Ctrl+C (or kill it) while an agent is running, the agent stops too and the task stays In Progress with `agent-task` until the next poll. Then the dispatcher recovers it (`lib/recovery.ts`): to In Review if it has a PR, or back to To Do once that process is gone.
- `main` is protected (the `crysk` check must pass, no force push), but admins are exempt and the token is yours, so it does not stop an agent. What keeps agents off `main` are the prompt and the deny rules.
