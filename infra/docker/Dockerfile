# syntax=docker/dockerfile:1.7
#
# Images of the STACK MODE (docs/PLATFORM_SPEC.md §16 `pnpm stack:up`), built from
# the pnpm workspace of the central repository: the @darmawanweb packages come
# from packages/ais-its-contracts, so no registry token is needed. The
# Dockerfiles of the service repositories stay the ones of their own CI
# (registry packages, GHCR images); this file is for local stacks only.
#
# Build context: the repository root (infra/docker/Dockerfile.dockerignore
# limits it to manifests, sources, migrations and data). Targets:
#   service   one platform service; build arg SERVICE_DIR (e.g. services/auth),
#             ais-pipeline runs as ais-ingestor and ais-processor (two commands)
#   web       the SPA on nginx :8080 (apps/web/docker/*)
#
#   DOCKER_BUILDKIT=1 docker build -f infra/docker/Dockerfile --target service \
#     --build-arg SERVICE_DIR=services/auth -t aisits/auth:stack .
#
# Behind a TLS-intercepting proxy pass its CA bundle as the OPTIONAL BuildKit
# secret "ca" (corepack and pnpm download from the npm registry), and the build
# network the proxy needs, e.g. `--network host --secret id=ca,src=/path/ca.crt`
# (compose: AISITS_BUILD_CA and AISITS_BUILD_NETWORK, see infra/README.md).

ARG NODE_IMAGE=node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5
ARG NGINX_IMAGE=nginx:1.29-alpine@sha256:5616878291a2eed594aee8db4dade5878cf7edcb475e59193904b198d9b830de

# --- base: Node.js with the pnpm of the root package.json "packageManager" -------
FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    HUSKY=0 \
    CI=true
WORKDIR /repo
COPY package.json ./
RUN --mount=type=secret,id=ca,target=/tmp/build-ca.crt,required=false \
    if [ -s /tmp/build-ca.crt ]; then export NODE_EXTRA_CA_CERTS=/tmp/build-ca.crt; fi; \
    corepack enable && corepack install

# --- manifests: lockfile, workspace files and every member's package.json --------
# A stage of its own so that source edits do not invalidate the install below.
FROM base AS manifests
RUN --mount=type=bind,target=/ctx \
    mkdir -p /out && cd /ctx \
    && cp package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc .pnpmfile.cjs /out/ \
    && find . -name package.json -not -path '*/node_modules/*' \
         -exec sh -c 'mkdir -p "/out/$(dirname "$1")" && cp "$1" "/out/$1"' _ {} \;

# --- deps: the whole workspace, once for every image ------------------------------
FROM base AS deps
COPY --from=manifests /out ./
RUN --mount=type=cache,id=aisits-pnpm-store,target=/pnpm/store \
    --mount=type=secret,id=ca,target=/tmp/build-ca.crt,required=false \
    if [ -s /tmp/build-ca.crt ]; then export NODE_EXTRA_CA_CERTS=/tmp/build-ca.crt; fi; \
    pnpm config set store-dir /pnpm/store \
    && pnpm install --frozen-lockfile --ignore-scripts

# --- shared: @darmawanweb/ais-its-contracts and @darmawanweb/ais-its-nest ---------
FROM deps AS shared
COPY packages/ais-its-contracts ./packages/ais-its-contracts
RUN pnpm --filter @darmawanweb/ais-its-contracts --filter @darmawanweb/ais-its-nest run build

# --- services-build: every service compiled once, shared by the service images ---
FROM shared AS services-build
COPY services ./services
RUN pnpm --filter "./services/*" --workspace-concurrency=2 run build

# --- service-prod: production dependencies of one service and its workspace deps --
# A filtered, frozen install (same lockfile, packages from the store of "deps")
# keeps the workspace layout: the service's node_modules links the built
# contracts and kit packages of packages/ais-its-contracts. The kit's peer
# dependencies (@nestjs/*, class-validator, …) are dev dependencies of the kit
# in the workspace; hoisting them to /repo/node_modules lets the kit resolve
# the service's copies in a production install.
FROM base AS service-prod
ARG SERVICE_DIR
COPY --from=manifests /out ./
RUN --mount=type=cache,id=aisits-pnpm-store,target=/pnpm/store \
    --mount=type=secret,id=ca,target=/tmp/build-ca.crt,required=false \
    test -n "$SERVICE_DIR" || { echo "build arg SERVICE_DIR is required (e.g. services/auth)" >&2; exit 1; }; \
    if [ -s /tmp/build-ca.crt ]; then export NODE_EXTRA_CA_CERTS=/tmp/build-ca.crt; fi; \
    pnpm config set store-dir /pnpm/store \
    && pnpm install --frozen-lockfile --prod --ignore-scripts --prefer-offline --config.shamefully-hoist=true \
         --filter "{./${SERVICE_DIR}}..."
COPY --from=shared /repo/packages/ais-its-contracts/packages/contracts/dist ./packages/ais-its-contracts/packages/contracts/dist
COPY --from=shared /repo/packages/ais-its-contracts/packages/nest/dist ./packages/ais-its-contracts/packages/nest/dist
COPY --from=services-build /repo/${SERVICE_DIR}/dist ./${SERVICE_DIR}/dist
# Runtime files next to dist/ (as in the repositories' own images): SQL
# migrations, bundled data (coastline, MVP datasets) and seeds.
RUN --mount=type=bind,target=/ctx \
    for d in migrations data seeds; do \
      if [ -d "/ctx/${SERVICE_DIR}/$d" ]; then cp -R "/ctx/${SERVICE_DIR}/$d" "./${SERVICE_DIR}/$d"; fi; \
    done; \
    find . -path ./node_modules -prune -o -name '*.spec.*' -type f -print | xargs -r rm -f

# --- service: runtime image (non-root, production dependencies only) -------------
FROM ${NODE_IMAGE} AS service
ARG SERVICE_DIR
ENV NODE_ENV=production \
    NODE_OPTIONS=--enable-source-maps \
    HOST=0.0.0.0
COPY --from=service-prod --chown=node:node /repo /repo
WORKDIR /repo/${SERVICE_DIR}
USER node
# PORT comes from the environment (compose); liveness only, compose probes readiness.
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-3000}/health/live" || exit 1
CMD ["node", "dist/main.js"]

# --- web-build: the SPA (vite build, like apps/web/Dockerfile) --------------------
FROM shared AS web-build
COPY apps/web ./apps/web
ARG APP_VERSION=0.1.0
ENV VITE_APP_VERSION=$APP_VERSION \
    VITE_APP_ENV=production
RUN cd apps/web && pnpm exec vite build && find dist -name '*.map' -delete

# --- web: nginx :8080 with the web repository's configuration ---------------------
FROM ${NGINX_IMAGE} AS web
ENV NGINX_ENTRYPOINT_QUIET_LOGS=1
COPY apps/web/docker/nginx.conf /etc/nginx/nginx.conf
COPY apps/web/docker/default.conf /etc/nginx/conf.d/default.conf
COPY apps/web/docker/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --chmod=0755 apps/web/docker/40-runtime-config.sh /docker-entrypoint.d/40-runtime-config.sh
COPY --from=web-build --chown=nginx:nginx /repo/apps/web/dist /usr/share/nginx/html
RUN mkdir -p /etc/nginx/runtime \
    && AIS_CONFIG_PATH=/dev/null /docker-entrypoint.d/40-runtime-config.sh \
    && chown -R nginx:nginx /var/cache/nginx /usr/share/nginx/html /etc/nginx/runtime
USER nginx
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
CMD ["nginx", "-g", "daemon off;"]
