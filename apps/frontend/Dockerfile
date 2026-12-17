# syntax=docker/dockerfile:1
# Build from the repo root: docker build -f apps/frontend/Dockerfile .

FROM node:24-bookworm-slim AS build
WORKDIR /app
# npm ci needs the manifest of every workspace to match the lockfile
COPY package.json package-lock.json ./
COPY apps/backend/package.json apps/backend/
COPY apps/frontend/package.json apps/frontend/
COPY apps/shared/package.json apps/shared/
COPY tools/factory/package.json tools/factory/
COPY tools/factory/ui/package.json tools/factory/ui/
RUN npm ci --workspace @cars-webscrapper/frontend
COPY apps/shared apps/shared
COPY apps/frontend apps/frontend
# Only bundles: `npm run build` also typechecks the tests, and their test runner is
# not installed here. CI typechecks the frontend on every PR.
RUN npm exec --workspace @cars-webscrapper/frontend -- vite build

FROM nginx:alpine AS runtime
COPY apps/frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/frontend/dist /usr/share/nginx/html
# Fails the build on a broken config, or on an upstream that is resolved only once
# at startup ("backend" does not resolve during the build)
RUN nginx -t
EXPOSE 80
