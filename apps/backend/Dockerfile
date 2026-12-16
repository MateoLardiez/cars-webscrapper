# syntax=docker/dockerfile:1
# Build from the repo root: docker build -f apps/backend/Dockerfile .
# The image keeps the repo layout: the backend and the Python adapters find each
# other (and apps/shared/catalog.json) through relative paths.

# openssl lets Prisma pick the engines that match the final Debian image
FROM node:24-bookworm-slim AS node-base
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# npm ci needs the manifest of every workspace to match the lockfile
COPY package.json package-lock.json ./
COPY apps/backend/package.json apps/backend/
COPY apps/frontend/package.json apps/frontend/
COPY apps/shared/package.json apps/shared/
COPY tools/factory/package.json tools/factory/
COPY tools/factory/ui/package.json tools/factory/ui/

# Runtime npm dependencies. Optional ones are only the Claude binary of the agent
# SDK (hundreds of MB), which no search uses. typescript is a devDependency here,
# but npm still installs it because the frontend lists it as a dependency
FROM node-base AS node-deps
RUN npm ci --omit=dev --omit=optional --workspace @cars-webscrapper/backend \
  && rm -rf node_modules/typescript node_modules/.bin/tsc node_modules/.bin/tsserver \
  && mkdir -p apps/backend/node_modules

# Compile to JavaScript. The tsconfig only checks types, so emission is turned on
# here. tsc has no outDir, so each .js lands next to its .ts and the relative paths
# stay the same
FROM node-base AS build
RUN npm ci --workspace @cars-webscrapper/backend
COPY apps/shared apps/shared
COPY apps/backend apps/backend
RUN cd apps/backend \
  && npx prisma generate \
  && npm run build -- --noEmit false \
  && find src \( -name '*.ts' -o -name '*.map' \) -delete

FROM python:3.12-slim-bookworm AS python-base

FROM ghcr.io/astral-sh/uv:0.13.5 AS uv

# The virtualenv is built at the path it has in the final image
FROM python-base AS python-deps
COPY --from=uv /uv /usr/local/bin/uv
WORKDIR /app/tools/scrapling
COPY tools/scrapling/pyproject.toml tools/scrapling/uv.lock ./
# Playwright and patchright each ship their own copy of Node (about 120 MB each):
# both use the image's one instead (PLAYWRIGHT_NODEJS_PATH below)
RUN UV_PYTHON_DOWNLOADS=never UV_LINK_MODE=copy uv sync --frozen --no-dev --compile-bytecode --no-cache \
  && rm .venv/lib/python3.12/site-packages/playwright/driver/node \
    .venv/lib/python3.12/site-packages/patchright/driver/node

FROM python-base AS runtime
COPY --from=node-base /usr/local/bin/node /usr/local/bin/node
WORKDIR /app/tools/scrapling
COPY --from=python-deps /app/tools/scrapling/.venv .venv
# The heaviest layer: it is rebuilt only when the Python dependencies change.
# StealthyFetcher launches the full Chromium (channel "chromium"), so the
# headless shell is left out
ENV PLAYWRIGHT_NODEJS_PATH=/usr/local/bin/node \
  PLAYWRIGHT_BROWSERS_PATH=/app/tools/scrapling/.browsers
RUN .venv/bin/python -m playwright install-deps chromium \
  && .venv/bin/python -m patchright install --no-shell chromium \
  && rm -rf /var/lib/apt/lists/* /var/cache/apt/* /root/.cache /tmp/*

WORKDIR /app
COPY --from=node-deps /app/node_modules node_modules
COPY --from=node-deps /app/apps/backend/node_modules apps/backend/node_modules
COPY --from=build /app/apps/backend/package.json apps/backend/package.json
COPY --from=build /app/apps/backend/prisma apps/backend/prisma
COPY --from=build /app/apps/backend/src apps/backend/src
COPY apps/shared apps/shared
COPY tools/scrapling/cars_cli.py tools/scrapling/
COPY tools/scrapling/cars_extractors tools/scrapling/cars_extractors

RUN useradd --create-home app \
  && mkdir -p apps/backend/data \
  && chown app:app apps/backend/data

# The backend listens on loopback by default, but here nginx reaches it over the Docker network
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3001 CHECKPOINT_DISABLE=1
USER app
WORKDIR /app/apps/backend
EXPOSE 3001
CMD ["sh", "-c", "/app/node_modules/.bin/prisma migrate deploy && exec node src/index.js"]
