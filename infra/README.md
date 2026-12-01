# AIS Maritime Intelligence infrastructure

Local infrastructure for AIS Maritime Intelligence v2 development (`ais-its-*`), the gateway
configuration, and the Helm charts for Kubernetes. Normative source:
[`docs/PLATFORM_SPEC.md`](../docs/PLATFORM_SPEC.md) (ports §3, environment §4, database §6,
streams §7, metrics §10, routes §12, services §13).

```
infra/
├── compose/
│   ├── docker-compose.yml     infra stack (project "aisits") + profiles "tiles" and "legacy"
│   ├── docker-compose.stack.yml  overlay: stack mode (every service + web in containers)
│   ├── .env.example           every variable compose reads, with dev defaults
│   └── s3-seaweedfs.yml       override: SeaweedFS instead of RustFS (fallback)
├── docker/
│   ├── Dockerfile             stack-mode images built from the pnpm workspace (targets service, web)
│   └── Dockerfile.dockerignore   its build context (allow-list)
├── postgres/
│   ├── bootstrap.sql          database, extensions, roles, schemas (idempotent, transactional; also for managed PG)
│   ├── bootstrap.sh           container glue: applies bootstrap.sql on every start, healthcheck probe
│   └── test/                  isolation.sql (per service role), tiles_ro.sql, managed.sh (non-superuser admin)
├── nats/nats.conf             JetStream + MQTT gateway (+ commented production section)
├── traefik/
│   ├── traefik.yml            static config (entrypoints, file provider, JSON access log, metrics, tracing)
│   └── dynamic/routes.yml     §12 routes for both local modes (upstreams: host processes or compose services)
├── observability/
│   ├── otelcol-aisits.yaml    collector overlay: scrape every service's /metrics (dev mode: host)
│   ├── otelcol-aisits.stack.yaml  the same for stack mode (container hostnames)
│   └── grafana/               dashboard provider + "AIS Maritime Intelligence overview" dashboard
├── helm/                      ais-its-service (reusable) + ais-its-platform (umbrella) — see helm/README.md
└── scripts/
    ├── smoke.sh               end-to-end check of the running infrastructure (acceptance gate)
    └── routes-test.sh/.mjs    the §12 route table against an echo backend (run by smoke.sh)
```

## Architecture (dev mode)

The platform services and the web app run on the host with `pnpm dev`; compose runs only the
backing services. Containers that must reach host processes (gateway, collector) use
`host.docker.internal` (mapped to the host gateway on Linux).

```
 browser ─► :8000 gateway (Traefik) ─┬─ /api/v2/…, /ws, /.well-known ─► host.docker.internal:3001…3011 ┐
                                     ├─ /            ─────────────────► host.docker.internal:5173 (Vite)│ pnpm dev
                                     ├─ /tiles ──► martin:3010 ──(tiles_ro)──┐   forwardAuth ► auth     │ on the
                                     └─ /api/v1 ─► legacy-be:3020 ──► mongo  │   (both need a login)    │ host
 services (host) ─► localhost:5432 postgres ◄────────────────────────────────┘                          ┘
                    localhost:4222 nats (JetStream) · :6379 valkey · :9000 s3 · :1025 mailpit · :4318 OTLP
 devices ─► :1883 MQTT topic aisits/telemetry/<deviceId> → NATS subject aisits.telemetry.<deviceId> → telemetry
 observability ─► scrapes host.docker.internal:3001…3011/metrics and gateway:8090/metrics
```

All containers share the network `aisits` (fixed name), are named `aisits-<service>`, restart
`unless-stopped`, have a healthcheck, a memory limit and rotated logs. Published ports bind to
`127.0.0.1` by default. Measured footprint of the default profile at idle: ~0.7 GiB RAM.

## Start, stop, reset

Requirements: Docker Engine 24+ or Docker Desktop, Docker Compose ≥ 2.30 (`post_start` hooks),
curl ≥ 7.75 for the smoke test, ~3 GB free RAM.

```bash
cp infra/compose/.env.example infra/compose/.env       # optional: every value is also the default

C="docker compose -f infra/compose/docker-compose.yml"
$C up -d --wait                       # postgres nats valkey s3 mailpit gateway observability
$C --profile tiles up -d --wait martin
$C --profile legacy up -d --build --wait               # mongo + MVP API (needs legacy/be/Dockerfile)
infra/scripts/smoke.sh                # verify everything (exit code = failed checks)

$C ps                                 # status / health
$C logs -f gateway                    # logs of one service
$C stop                               # stop, keep containers and data
$C --profile tiles --profile legacy down               # remove containers, keep volumes
$C --profile tiles --profile legacy down -v            # full reset: also wipes all data volumes
```

`down` only removes the services of the profiles it is named with: without both profiles the
Martin/MVP containers keep running and the networks and their volumes survive. The root
workspace wraps these (spec §16): `pnpm infra:up` (`up -d --wait`), `pnpm infra:down` (both
profiles, keep volumes), `pnpm infra:reset` (also `-v`) and `pnpm infra:smoke`. Everything in
containers instead: [Stack mode](#stack-mode).

Compose loads `infra/compose/.env` automatically. Role passwords are (re)applied every time
compose starts Postgres: change one in `.env`, run `$C up -d --wait`, and the container is
recreated and re-bootstrapped (see PostgreSQL).

## URLs and default credentials (development only)

| Component | URL / address | Credentials |
|---|---|---|
| Gateway (Traefik, spec §12) | http://localhost:8000 | — |
| Traefik dashboard / API | http://localhost:8090/dashboard/ | none (dev only) |
| Grafana (LGTM) | http://localhost:3000 — *AIS Maritime Intelligence › AIS Maritime Intelligence overview* | anonymous Viewer; `admin` / `admin` to edit |
| OTLP | gRPC `localhost:4317`, HTTP http://localhost:4318 | — |
| PostgreSQL 17 + TimescaleDB 2.32 + PostGIS 3.7 | `localhost:5432`, database `aisits` | superuser `postgres` / `postgres`; `<schema>_svc` / `<schema>_svc`; `tiles_ro` / `tiles_ro` |
| NATS | `nats://localhost:4222`, monitoring http://localhost:8222, MQTT `tcp://localhost:1883` | none |
| Valkey 9 | `redis://localhost:6379` | none |
| S3 API (RustFS) | http://localhost:9000 (path-style, region `us-east-1`) | `aisits-dev` / `aisits-dev-secret` |
| S3 console | http://localhost:9001/rustfs/console/ | same as the API |
| Mailpit | UI http://localhost:8025, SMTP `localhost:1025` | none (any SMTP auth accepted) |
| Martin (profile `tiles`) | http://localhost:3010; via gateway http://localhost:8000/tiles/… with a v2 access token | — |
| MongoDB 7 (profile `legacy`) | `mongodb://aisits:aisits-dev@localhost:27017/aisits_legacy?authSource=admin` | `aisits` / `aisits-dev` |
| MVP API `/api/v1` (profile `legacy`) | http://localhost:8000/api/v1 only (gateway, v2 access token) | — |

Only the gateway may be opened to other devices: `GATEWAY_BIND_ADDRESS=0.0.0.0` (and
`S3_BIND_ADDRESS` for presigned photo URLs). `BIND_ADDRESS` moves every other port — databases,
brokers and consoles without authentication — and must stay `127.0.0.1` on shared networks.

## How services connect (dev mode, values for `.env` of each service)

Common to every service (spec §4):

```dotenv
HOST=0.0.0.0                      # required: the gateway reaches you through the bridge, not loopback
NATS_URL=nats://localhost:4222
REDIS_URL=redis://localhost:6379
AUTH_JWKS_URL=http://localhost:3001/.well-known/jwks.json
AUTH_INTERNAL_URL=http://localhost:3001
AUTH_ISSUER=ais-its-auth
AUTH_AUDIENCE=ais-its-api
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318   # optional: traces to Grafana Tempo
```

| Service | `PORT` | `DATABASE_URL` | `DATABASE_SCHEMA` | Service-specific |
|---|---|---|---|---|
| auth | 3001 | `postgres://auth_svc:auth_svc@localhost:5432/aisits` | `auth` | `COOKIE_SECURE=false` |
| fleet | 3002 | `postgres://fleet_svc:fleet_svc@localhost:5432/aisits` | `fleet` | `S3_ENDPOINT=http://localhost:9000` `S3_REGION=us-east-1` `S3_ACCESS_KEY=aisits-dev` `S3_SECRET_KEY=aisits-dev-secret` `S3_BUCKET_PHOTOS=vessel-photos` `S3_FORCE_PATH_STYLE=true` `S3_PUBLIC_ENDPOINT=http://localhost:9000` |
| ais-ingestor | 3003 | — (stateless) | — | `AIS_PRIMARY_URL` (all of Indonesia; empty = off) |
| ais-processor | 3004 | `postgres://ais_svc:ais_svc@localhost:5432/aisits` | `ais` | |
| telemetry | 3005 | `postgres://telemetry_svc:telemetry_svc@localhost:5432/aisits` | `telemetry` | MQTT devices arrive on core subject `aisits.telemetry.>` |
| emission | 3006 | `postgres://emission_svc:emission_svc@localhost:5432/aisits` | `emission` | |
| surveillance | 3007 | `postgres://surveillance_svc:surveillance_svc@localhost:5432/aisits` | `surveillance` | `DETECTORS=transhipment,anomaly,dark,geofence,fishing` |
| notification | 3008 | `postgres://notify_svc:notify_svc@localhost:5432/aisits` | `notify` | `SMTP_URL=smtp://localhost:1025` `SMTP_FROM="AIS Maritime Intelligence <no-reply@ais-its.local>"` |
| geo | 3009 | `postgres://geo_svc:geo_svc@localhost:5432/aisits` | `geo` | |
| safety | 3011 | `postgres://safety_svc:safety_svc@localhost:5432/aisits` | `safety` | `DETECTORS=ews,collision` |
| web (Vite) | 5173 | — | — | run Vite with `--host` (`server.host: true`); API base = same origin via http://localhost:8000 |

Integration tests (testcontainers) start their own containers and do not need this stack.

## Stack mode

Every platform process and the web app in containers, on top of the infrastructure above —
same compose project `aisits`, same network and volumes. The root workspace wraps it (spec §16):

```bash
pnpm stack:up          # build the images, start everything, wait until healthy, seed (below)
pnpm stack:up -- --e2e # the same with the e2e overlay (see "End-to-end tests")
pnpm e2e               # end-to-end suite through the gateway (e2e/: API scenarios, then Playwright)
infra/scripts/smoke.sh # infrastructure checks; in stack mode also every container healthy + scraped
pnpm stack:ps          # status · pnpm stack:logs -- auth notification (last 200 lines)
pnpm stack:down        # remove the containers, keep the data · pnpm stack:down -- --volumes wipes it
```

`scripts/stack.mjs` runs `docker compose -f compose/docker-compose.yml -f
compose/docker-compose.stack.yml up -d --build --wait` and then `pnpm stack:seed`. Options:
`pnpm stack:up -- --no-build` (reuse the images), `-- --no-seed`, `-- --e2e` (adds
`compose/docker-compose.e2e.yml`, also with `AISITS_STACK_E2E=1`). Back to dev mode: `pnpm
stack:down`, then `pnpm infra:up` (the gateway is recreated with `host` upstreams).

| Container | Image (local tag) | Port | Notes |
|---|---|---|---|
| `aisits-auth` | `aisits/auth:stack` | 3001 | signing key and platform admin created at first start |
| `aisits-fleet` | `aisits/fleet:stack` | 3002 | photos in the `vessel-photos` bucket (`S3_PUBLIC_ENDPOINT` for browsers) |
| `aisits-ais-ingestor`, `aisits-ais-processor` | `aisits/ais-pipeline:stack` | 3003, 3004 | one image, two commands; no upstream feed unless `AIS_PRIMARY_URL` |
| `aisits-telemetry` | `aisits/telemetry:stack` | 3005 | MQTT through `mqtt://nats:1883` |
| `aisits-emission` | `aisits/emission:stack` | 3006 | `EMISSION_WEATHER_ENABLED=false` without internet |
| `aisits-surveillance` | `aisits/surveillance:stack` | 3007 | |
| `aisits-notification` | `aisits/notification:stack` | 3008 | e-mail to Mailpit, realtime `/ws` |
| `aisits-geo` | `aisits/geo:stack` | 3009 | |
| `aisits-safety` | `aisits/safety:stack` | 3011 | |
| `aisits-web` | `aisits/web:stack` | — (8080 inside) | nginx with the SPA, reached through the gateway only |

- **Hardening** — as the Helm Pods: every container runs with a read-only root filesystem
  (`/tmp` on tmpfs; the web also `/var/cache/nginx`, `/var/run` and `/etc/nginx/runtime`, where
  its runtime `config.js` and CSP are written), `cap_drop: [ALL]` and `no-new-privileges`, as the
  images' non-root users (node uid 1000, nginx uid 101). Base images (`docker/Dockerfile`
  `NODE_IMAGE` / `NGINX_IMAGE`) and the floating backing images of `compose/docker-compose.yml`
  are pinned by digest; Dependabot (`.github/dependabot.yml`) proposes updates.
- **Images** — `docker/Dockerfile` builds from the repository root and the pnpm workspace, so
  the `@darmawanweb` packages come from `packages/ais-its-contracts` and no registry token is
  needed. One install and one compilation of all services are shared by every image; each
  service image then gets a filtered production install (`pnpm install --prod --filter
  {./services/<name>}...`) with the service, the built kit and contracts, and its migrations,
  data and seeds (`/repo/services/<name>`, user `node`). The repositories' own Dockerfiles stay
  for their CI (registry packages, GHCR images).
- **Configuration** — spec §4 with development-only defaults, the §3 hostnames and the role
  passwords of `postgres/bootstrap.sql` (`<SCHEMA>_SVC_PASSWORD` in `compose/.env`, the same
  variables Postgres applies). `NODE_ENV=development`, JSON logs, traces to
  `observability:4318`; the collector scrapes the containers (`otelcol-aisits.stack.yaml`).
  Every `${VAR:-default}` of the overlay can be set in `compose/.env` (e.g. `INTERNAL_TOKEN`,
  `AUTH_KEY_ENCRYPTION_SECRET`, `BOOTSTRAP_ADMIN_EMAIL`/`_PASSWORD`, `STACK_LOG_LEVEL`).
- **Start-up** — every service applies its migrations at start (`DB_MIGRATE_ON_BOOT=true`, the
  READMEs' default) after Postgres, NATS and Valkey are healthy; the others wait for auth.
  Healthy = `GET /health/ready` (database, NATS consumers, Valkey). Service ports are published
  on `127.0.0.1` for `/docs` and direct calls; `/metrics` and `/internal` stay off the gateway.
- **Memory** — limits 256–512 MiB per service, 64 MiB for nginx; measured at idle right
  after `stack:up`: ~120 MiB per service process, ~2.2 GiB for the whole stack (infra + 10
  processes + web).

### Seeding (first run)

`pnpm stack:seed` (run by `stack:up`; idempotent, safe to repeat) executes inside the running
containers what the service READMEs prescribe for a new installation:

| What | Command | Source |
|---|---|---|
| platform admin (`super_admin`) | none: auth creates it on an empty database from `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` (dev default `admin@ais-its.local` / `ChangeMe123!`) | auth README, Configuration |
| IMO ship types, fuels, case-study engines/formula/ports | `docker compose … exec fleet node dist/seed.js` | fleet README, Seeds |
| MVP pipeline corridor and Batam transhipment area (global zones) | `… exec geo node dist/seed.js` | geo README, Seeds |
| historical illegal-fishing apprehensions | `… exec surveillance node dist/seed.js` | surveillance README |
| CII reduction factors | none: emission's migrations | emission README |

Optional demo data (organizations, one user per role, two API keys, printed once):
`docker compose -f compose/docker-compose.yml -f compose/docker-compose.stack.yml exec auth node
dist/seed-demo.js`.

### End-to-end tests

`pnpm e2e` (package `e2e/`) runs against a **running** stack: first the backend scenarios
(vitest, `e2e/api/*.test.ts`), then Playwright — the gateway smoke tests (`e2e/tests/*.spec.mjs`)
and the browser tests of the web app (`e2e/ui/*.spec.ts`, see "Browser tests" below); `pnpm
e2e:api` / `pnpm e2e:ui` run one part.
Every call goes through the gateway, the realtime socket (`/ws`), the ingestor's socket and
upstream paths, MQTT (`localhost:1883`) and Mailpit's API — no database access. Each run
provisions its own data through the APIs (three organizations, one user per role of spec §8.4
invited by e-mail and accepted, an `ais:ingest` key, a free block of 100 MMSIs, sea areas in the
Java Sea shifted per run), so the suite repeats on a stack that already holds data; it deletes
the zones and rules it creates. The ten scenario files run in parallel (`E2E_WORKERS`, 4) and take
about 20 s on a warm stack.

| Scenario (`e2e/api/`) | What it proves |
|---|---|
| `01-identity` | admin login (EdDSA claims, JWKS, cookie), refresh rotation + reuse detection + Origin check, logout, wrong password, invitation and password-reset e-mails, MFA (TOTP), switch-org, `/me` permissions per role, a role × service matrix (25 probes), §5 conventions, API keys (`ais:ingest` grant rule, scopes, revocation), audit log + CSV |
| `02-tenancy` | B cannot see/change A's vessels (summary view only), zones, alert rules, alerts, detector events, readings, CII, SEEMP; AIS and safety states stay shared |
| `03-fleet` | reference data, vessels per organization, photo upload to S3 (presigned URL), the FLEET snapshot in ais-processor, safety, telemetry and emission (create, rename, tombstone) |
| `04-ais` | REST ingest with an API key (implausible reports listed), pusher socket `ais:data`, the primary upstream, latest / batch / track / out-of-order, viewport `positions` batches and `vessel:position` |
| `05-telemetry-emission` | HTTP device (API key) and MQTT device readings, telemetry-method segments, CII year-to-date / daily / annual against the spec formulas and method ids, CSV, DCS, recomputation, SEEMP, `cii:updated` |
| `06-geo` | organization and global zones, ETag / If-Match, validation, GeoJSON; geofence enter/leave and a zone update seen by surveillance |
| `07-safety` | CPA/TCPA collision alert raised and resolved after the pass, pipeline EWS (org-owned zone, tenancy) raised and resolved; inbox, `safety:states`, `alert:raised` / `alert:updated` |
| `08-surveillance` | transhipment (primary feed, 40 min side by side), dark vessel (AIS gap), restricted-zone violation: raised and resolved; authority review |
| `09-notification` | rule with e-mail (Mailpit) and webhook (host receiver, HMAC verified) channels, delivery log, read marks, CSV export, acknowledge and resolve pushed as `alert:updated`, signed test notification |
| `10-methodology` | every service's methodology lists catalogued ids with the references of `docs/references/methods.json`, anchored in `docs/METHODOLOGY.md`; detectors' method ids |

**The e2e overlay** `compose/docker-compose.e2e.yml` (`pnpm stack:up -- --e2e`) sets documented
variables of the services so that no step waits for wall-clock minutes; the detection thresholds
stay the defaults:

| Service | Variable | Default → e2e | Why |
|---|---|---|---|
| safety | `ALERT_COOLDOWN_S` | 600 → 0 | `alert.resolved.v1` as soon as the condition ends (else 10 min after the raise) |
| surveillance | `ALERT_COOLDOWN_MIN` | 10 → 0 | the same |
| surveillance | `TRANSHIPMENT_ANALYSIS_INTERVAL_S` / `DARK_CHECK_INTERVAL_S` | 30 / 60 → 5 / 5 | analyser and dark scan run within seconds |
| surveillance | `TRANSHIPMENT_REANALYSIS_COOLDOWN_MIN` | 15 → 0 | a pair analysed while its positions were still arriving is analysed again |
| notification | `WEBHOOK_ALLOW_PRIVATE_TARGETS` (+ `host.docker.internal`) | false → true | the webhook receiver of the suite runs on the host |
| emission | `CII_PUBLISH_INTERVAL_S` | 60 → 5 | `cii:updated` within seconds |
| surveillance | `TRANSHIPMENT_SOURCES` | `batam` → `primary` | the simulated primary feed's vessels are transhipment candidates (the default `batam` matches no live feed since ais-pipeline 0.2.2; elsewhere candidates come from `transhipment_area` zones) |
| ais-ingestor | `AIS_PRIMARY_URL` (+ `AIS_UPSTREAM_RECONNECT_MAX_MS` 5000) | unset → `http://host.docker.internal:38181` | the suite plays the primary upstream (socket.io, `E2E_UPSTREAM_PORT`); without a suite the feed shows `connecting` in `GET /api/v2/ingest/status` |

Detectors work on event time, so the scenarios send reports dated in the past within the
ingestor's plausibility window (≤ 24 h old): the transhipment encounter took place 2 hours
earlier and a stationary vessel reporting now moves the feed's watermark past
`TRANSHIPMENT_PAIR_EXPIRY_MIN` and `DARK_GAP_MIN`.

Configuration of the suite (environment, local defaults): `E2E_BASE_URL`
(`http://localhost:8000`), `E2E_ADMIN_EMAIL` / `E2E_ADMIN_PASSWORD` (auth's bootstrap admin),
`E2E_MAILPIT_URL` (`http://localhost:8025`), `E2E_MQTT_URL` (`mqtt://localhost:1883`, `off`
posts those readings over REST), `E2E_WEBHOOK_HOST` (`host.docker.internal`; `localhost` in dev
mode), `E2E_WEBHOOK_BIND` (`0.0.0.0`), `E2E_UPSTREAM_PORT` (38181), `E2E_WAIT_MS` (deadline of
one asynchronous expectation, 120 000), `E2E_WORKERS` (4), `E2E_CHROMIUM_PATH` (Playwright),
`E2E_UI_WORKERS` (1), `E2E_UI_SCREENSHOTS` (`off` skips the screenshots).
In dev mode (`pnpm infra:up` + `pnpm dev`) set the variables of the table in the services'
`.env` (`AIS_PRIMARY_URL=http://localhost:38181`, `TRANSHIPMENT_SOURCES=primary`) and
`E2E_WEBHOOK_HOST=localhost`.

#### Browser tests (`e2e/ui`)

The web app against the real services (not the mock gateway of `apps/web/e2e`), through the
gateway like a user: `pnpm e2e:ui` (part of `pnpm e2e`). The Playwright project `ui-setup`
(`e2e/ui/setup.ts`) provisions a run through the APIs — a shipping company and an authority,
one user per role (invitation e-mail from Mailpit, accepted), the platform's `ais:ingest` key, a
block of 100 unused MMSIs (`53xxxxx00–99`, the API scenarios use `52…`), a sea area in the open
Java Sea, and the fleet vessel "Voyager" that sailed 60 minutes with six fuel readings, so
telemetry and emission have computed figures — and `ui-teardown` revokes the key. The data is
named after the run id, so the tests repeat on a stack that already holds data. The files run
one after the other by default (`E2E_UI_WORKERS`: the maps render with software WebGL, which is
CPU-bound); about 4 minutes on a warm stack.

| Spec (`e2e/ui/`) | What it proves |
|---|---|
| `01-roles` | each of the five roles signs in through the form, sees exactly the sidebar of its permissions (contracts `ROLE_PERMISSIONS`), opens every entry (one h1, no 403 state, no failed API call, no console error), sees permission-gated actions only with their permission, and gets the 403 page for every other page opened by URL |
| `02-live-map` | ingested positions reach the map through ais-processor, NATS and the socket: a new vessel in view raises the count without a reload, the selected vessel's panel follows its next position, its track plays |
| `03-vessel-detail` | registry search, the tabs (hull, CII grade, readings, alerts, last position) and the voyage on the map from "Lintasan di peta" |
| `04-alerts` | a real EWS alert (vessel at anchor 300 m from the organization's pipeline) appears live in the open inbox with a toast, is acknowledged, is read-only for a viewer, and shows "resolved by the detector" live once the vessel gets under way — pushed, not polled |
| `05-telemetry-cii` | the voyage's readings total (1,68 t) and the CII figures equal the APIs' values, each with its method source opening the methodology catalogue at the method |
| `06-zones` | a point zone drawn on the map, saved, its buffer changed (If-Match) and deleted; a viewer gets the registry read-only and the 403 page for the editor |
| `07-alert-rules` | a rule with an e-mail channel created in the editor receives a real EWS alert (Mailpit) and lists the delivery in its history; disabled and deleted |
| `08-admin` | organization created and deleted with its slug; a member invited, the invitation accepted in a browser and the new member signed in; an `ais:ingest` key shown once, accepted by the ingest API, refused once revoked (the ingestor caches a key up to 60 s) |
| `09-session` | profile and sessions, a new display name; the access token renewed when the browser clock passes its 15-minute TTL, when the server refuses it (401 → refresh → the request repeated) and on reload; sign-out revokes the refresh cookie on the server |
| `10-languages-themes` | dashboard, alerts and CII pages in Bahasa Indonesia and English, dark and light, kept across a reload, with the number format of the language |

The tests write documentation screenshots to `e2e/ui/screenshots/<name>.png` (1440 × 900,
dark theme and Bahasa Indonesia unless the name says otherwise; `E2E_UI_SCREENSHOTS=off` skips
them). The basemap tiles come from the internet: without it the sea is plain. The run's world
(users, ids) is written to `e2e/test-results/ui-world.json` (`E2E_UI_WORLD_FILE`) and is useful
to sign in by hand as one of the run's users.

### Building behind a proxy

The image builds download pnpm (corepack) and the npm packages. Behind a TLS-intercepting proxy
give the build its CA bundle and, if the proxy is only reachable from the host network, that
network — as environment variables, never in a file of the repository:

```bash
AISITS_BUILD_CA=/path/to/ca-bundle.crt AISITS_BUILD_NETWORK=host pnpm stack:up
```

`AISITS_BUILD_CA` becomes the optional BuildKit secret `ca` (`NODE_EXTRA_CA_CERTS` during the
build only; empty = none), `AISITS_BUILD_NETWORK` the build network (`default`, `host`).

## PostgreSQL

`bootstrap.sql` creates database `aisits`, the extensions `timescaledb`, `postgis`, `pgcrypto`
in `public`, and for each schema `auth`, `fleet`, `ais`, `telemetry`, `emission`, `geo`,
`safety`, `surveillance`, `notify` a LOGIN role `<schema>_svc` that owns the schema and has
`search_path = <schema>, public`. `CREATE` on `public` is revoked from `PUBLIC`, only the listed
roles may connect to `aisits` (service roles: `CONNECT` + `TEMPORARY`), and `PUBLIC` loses
`CONNECT`/`TEMPORARY` on the maintenance databases `postgres` and `template1`; no service role
can create schemas or extensions, touch another schema, create objects in `public`, or connect
to another database. The read-only role `tiles_ro` (Martin) starts sessions read-only, has a
30 s statement timeout, `CONNECT` on `aisits` and `USAGE` on the service schemas, and nothing
else (not even temporary tables).

In compose, `bootstrap.sh` applies it from a `post_start` hook on **every** start: it is
idempotent and runs in one transaction, so a failure changes nothing, makes `up` fail with
psql's error, and the next `up` retries. The healthcheck reports healthy only once the
bootstrap has committed (TCP, so never during first-start initialisation): dependents such as
Martin and `up --wait` never proceed on a half-initialised database.

Expose a map layer from a service migration (spec §6) — Martin publishes it on its next start.
Martin has no authentication and the gateway only checks that the caller is signed in, so a
`*_tiles` view may only contain rows that every signed-in user may see (spec §8.5): e.g. global
zones (`org_id IS NULL`), never org-owned zones or tenant-restricted events.

```sql
CREATE VIEW zones_tiles AS
  SELECT id, name, kind, geom::geometry(Geometry, 4326) AS geom FROM zones WHERE org_id IS NULL;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tiles_ro') THEN
    GRANT SELECT ON zones_tiles TO tiles_ro;
  END IF;
END $$;
```

Run `bootstrap.sql` against any cluster (managed or not), as often as needed — it also rotates
passwords and refuses to start if a password variable is missing or empty. On a managed service
run it as the provider's admin (`CREATEDB` + `CREATEROLE`, owner of the database); it then
skips (with a warning) what only a superuser or the owner of `postgres`/`template1` may do.

```bash
psql "postgres://<admin>@<host>:5432/postgres?sslmode=require" -f infra/postgres/bootstrap.sql \
  -v auth_svc_password=… -v fleet_svc_password=… -v ais_svc_password=… -v telemetry_svc_password=… \
  -v emission_svc_password=… -v geo_svc_password=… -v safety_svc_password=… \
  -v surveillance_svc_password=… -v notify_svc_password=… -v tiles_ro_password=…
```

Prove the role model (creates and drops a hypertable, compression/retention/cagg policies and
hierarchical continuous aggregates in the role's schema, then checks every forbidden
operation), and the managed-cluster path in a throwaway container:

```bash
docker exec -e PGPASSWORD=fleet_svc aisits-postgres psql -h postgres -U fleet_svc -d aisits \
  -v other=auth -f /opt/aisits/postgres/test/isolation.sql
psql postgres://tiles_ro:tiles_ro@localhost:5432/aisits -f infra/postgres/test/tiles_ro.sql
infra/postgres/test/managed.sh        # bootstrap.sql as a non-superuser admin
```

Inside the container only `127.0.0.1` is trusted by `pg_hba`; `-h postgres` (or the published
port) checks the SCRAM password like the services' connections. `timescaledb-tune` sizes the
server from the 2 GB container limit (`shared_buffers=512MB`, `max_connections=200`);
telemetry to Timescale is off. Clusters bootstrapped for spec 1.0 still have the
`detection` schema and role: drop them by hand once their data is no longer needed.

## NATS JetStream and MQTT

JetStream stores in the volume `aisits_nats-data` (caps: 256 MB memory, 8 GB file); streams and
consumers are created by the services (spec §7.2). `max_payload` is 4 MB for AIS batches.
Monitoring: http://localhost:8222/jsz, `/varz`, `/connz`, `/healthz?js-enabled-only=true`.

Devices publish to MQTT topic `aisits/telemetry/<deviceId>`, which NATS maps to core subject
`aisits.telemetry.<deviceId>` (no authentication in dev). Publish with **QoS 1**: a QoS 0
message sent right before the device closes its connection can be dropped (observed with
NATS 2.12; QoS 0 is at-most-once).

```bash
mosquitto_pub -h localhost -p 1883 -q 1 -t aisits/telemetry/dev-0001 -m '{"fuelMeTon":0.42,"fuelAeTon":0.05}'
nats sub 'aisits.telemetry.>'         # nats CLI, default server nats://localhost:4222
```

## Gateway

`traefik/dynamic/routes.yml` implements spec §12: one router per table row (plus sub-routes),
explicit priorities (blocked 1000 › sub-routes 300 › §12 rows 200 › `/` 1).

| Path | Backend |
|---|---|
| `/api/v2/auth`, `/me`, `/users`, `/organizations`, `/api-keys`, `/audit-logs`, `/.well-known/jwks.json` | auth 3001 |
| `/api/v2/vessels`, `/vessel-types`, `/fuels`, `/engines`, `/fuel-formulas`, `/ports`, `/registry` | fleet 3002 |
| `/api/v2/ingest` (socket.io `/api/v2/ingest/socket`) | ais-ingestor 3003 |
| `/api/v2/ais` | ais-processor 3004 |
| `/api/v2/telemetry` | telemetry 3005 |
| `/api/v2/cii`, `/seemp`, `/emission`, `/reduction-factors` | emission 3006 |
| `/api/v2/surveillance` | surveillance 3007 |
| `/api/v2/alerts`, `/alert-rules`, `/notifications`, `/ws` | notification 3008 |
| `/api/v2/zones` | geo 3009 |
| `/api/v2/safety` | safety 3011 |
| `/tiles` (prefix stripped) | martin 3010, signed-in users only |
| `/api/v1` | legacy-be 3020, signed-in users only |
| `/` | web |

- `/internal/*`, `/metrics`, `/docs*`, `/openapi.json` → **403** for every client.
- `/tiles/*` and `/api/v1/*` pass `forwardAuth` to auth `/api/v2/auth/verify` (401 without a
  valid access token). For `/api/v1` the identity headers `X-User-Id`, `X-Org-Id`, `X-Roles`
  come from auth only; client-supplied copies are removed first. The web app sends the token to
  `/tiles` with MapLibre's `transformRequest`.
- Per-IP rate limits for the anonymous auth endpoints (spec §5): login, password reset and MFA
  verify 30/min (burst 30); refresh, logout and verify 120/min (burst 60). HTTP 429 beyond;
  a spoofed `X-Forwarded-For` does not help (the gateway is the edge).
- `/ws` and `/api/v2/ingest/socket` are WebSocket/socket.io routes (no compression); Vite's HMR
  WebSocket also passes through `/`.
- Every response gets `nosniff`, `X-Frame-Options: DENY`, a referrer and a permissions policy;
  `Server`/`X-Powered-By` are stripped; bodies ≥ 1 KiB are compressed.
- JSON access log without request headers (no `Authorization`, cookies or API keys). Paths are
  logged with their query string, so APIs never take secrets in the query; the `/` (SPA) router,
  which receives the e-mailed reset and invite links (`/reset-password?token=…`, §13.1), is not
  access-logged at all.

Upstreams: `GATEWAY_UPSTREAMS=host` (default) sends requests to the `pnpm dev` processes on the
host; `stack` to containers on the `aisits` network named after their §3 hostname
(`auth:3001`, …, `web:8080`) — the stack mode of spec §16 (`pnpm stack:up`), whose overlay
`compose/docker-compose.stack.yml` sets it on the gateway (see [Stack mode](#stack-mode)).
The file provider watches the directory:
route edits are live. Keep `helm/ais-its-platform/values.yaml` (`gateway.routes`) in sync;
`infra/scripts/routes-test.sh` checks the table end to end against an echo backend.

A **502** on a route means its backend is not running (or listens on 127.0.0.1 only); a
**500** on `/tiles` or `/api/v1` means auth is down (forwardAuth).

## Observability

`grafana/otel-lgtm` bundles Grafana, Prometheus, Tempo, Loki, Pyroscope and an OpenTelemetry
collector. `observability/otelcol-aisits.yaml` is merged into the image's collector config and
scrapes `GET /metrics` of the ten platform processes on `host.docker.internal:<port>` (job =
service name) plus Traefik; names arrive unchanged in Prometheus (`aisits_http_requests_total`,
`…_bucket`). The dashboard **AIS Maritime Intelligence overview** (folder *AIS Maritime
Intelligence*) has rows for scrape status, HTTP RED, NATS event publishing/consumption/handler
latency/invalid events, AIS ingest, the safety and surveillance detectors
(`aisits_detector_evaluations_total`, `…_alerts_total`, `…_duration_seconds` per detector),
realtime/notifications/emission domain metrics and the gateway. Edit the JSON in
`observability/grafana/dashboards/`; Grafana reloads it within 30 s. Anonymous visitors are
Viewers. Services send traces to `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318`; the
gateway sends its spans itself.

## Object storage

RustFS speaks the S3 API on :9000 (path-style). A `post_start` hook creates the buckets in
`S3_BUCKETS` (default `vessel-photos`) on every start, retrying while a fresh volume
initialises. If RustFS misbehaves, switch to SeaweedFS with the same ports, keys and buckets:

```bash
docker compose -f infra/compose/docker-compose.yml -f infra/compose/s3-seaweedfs.yml up -d --wait
```

## Martin (profile `tiles`)

Martin connects as `tiles_ro` and auto-publishes the `*_tiles` views granted to it. The Docker
Hub image is the last one published there (v0.8.0); for a current release set
`MARTIN_IMAGE=ghcr.io/maplibre/martin:1.16.1` and `MARTIN_EXTRA_ARGS=--base-path /tiles`, so
that TileJSON advertises tile URLs under the gateway prefix (Helm does both). With v0.8.0
request tiles with the template `/tiles/{source}/{z}/{x}/{y}`.

## MVP API (profile `legacy`)

`mongo:7` plus the MVP backend (`ais-its-mvp-api`) built from `legacy/be` (`Dockerfile`
provided by that repository) on port 3020. It runs with `TRUST_PROXY=1` and
`TRUST_FORWARD_AUTH=true`, i.e. it trusts the identity headers of the gateway's forwardAuth.
Therefore it publishes no port and sits alone with the gateway and Mongo on the network
`aisits_legacy`: the gateway (which requires a v2 access token) is the only way in. Debug it
with `docker compose … --profile legacy exec legacy-be …`. Browser writes are accepted from
`LEGACY_ALLOWED_ORIGINS`. Without `LEGACY_AIS_*` it has no live AIS feed and logs a connection
error every few seconds. MongoDB is published on 27017 for the legacy data migration.

## Production

- **PostgreSQL** — PostgreSQL 17 with TimescaleDB *Community* (TSL) edition — compression,
  continuous aggregates and policies are required: Timescale Cloud, or self-managed (e.g. this
  `timescaledb-ha` image with Patroni on Kubernetes). Services that ship only the Apache-2
  edition, or no TimescaleDB at all (Amazon RDS), are not suitable. Run `bootstrap.sql` with
  passwords from the secret manager (or pre-hashed SCRAM verifiers), require TLS
  (`sslmode=verify-full`), and size `max_connections` for Σ pool sizes. A connection pooler
  must use session mode for the migrator (advisory locks).
- **Backups** — pgBackRest (shipped in the image) to an encrypted S3 repository: WAL archiving
  (`archive_command = 'pgbackrest --stanza=aisits archive-push %p'`), weekly full + daily
  differential backups, `repo1-retention-full=4`, `repo1-cipher-type=aes-256-cbc`; point-in-time
  recovery with `pgbackrest restore --type=time`. Restore into a scratch cluster on a schedule.
  Prefer physical backups for TimescaleDB (logical dumps need `timescaledb_pre_restore()`).
- **NATS** — 3-node JetStream cluster (official NATS Helm chart), streams with 3 replicas, TLS
  for clients and routes, accounts separating services (`AISITS`), devices (`DEVICES`) and
  system (see the commented section of `nats/nats.conf`), MQTT on 8883 with TLS and one user
  per device. Each service connects as its own user (kit ≥ 0.3.2): `NATS_USER` + `NATS_PASSWORD`
  (or `NATS_TOKEN`, `NATS_CREDS_FILE`, `NATS_NKEY_SEED`) from its Secret, `NATS_TLS_CA_FILE` for
  a private CA; the Helm chart refuses a production render without `global.natsAuth`
  ([helm/README.md](helm/README.md#prerequisites)).
- **Valkey** — managed Valkey/Redis or Valkey with Sentinel, ACL user + TLS (`rediss://`), the
  `REDIS_URL` with the user's password in the shared Secret (never in a ConfigMap). It
  holds caches, throttling windows and last AIS positions: availability matters more than
  durability.
- **S3** — any S3: private `vessel-photos` bucket, public access blocked, server-side encryption,
  versioning + lifecycle, CORS for browser GETs of presigned URLs (`S3_PUBLIC_ENDPOINT`), an IAM
  identity limited to the bucket, `S3_FORCE_PATH_STYLE=false` on AWS.
- **Secrets** — never in git or Helm values: secret manager → External Secrets (or Sealed
  Secrets/SOPS) → Kubernetes Secrets referenced by `existingSecret`. Rotate DB passwords with
  `bootstrap.sql` followed by a rolling restart.
- **Gateway** — `helm/ais-its-platform` IngressRoute on `websecure` with TLS (cert-manager),
  HSTS, stricter login rate limit, `forwardedHeaders.trustedIPs` / `ipStrategy.depth` set for
  the load balancer, Traefik API/dashboard not exposed, the access log configured like
  `traefik/traefik.yml` (request headers dropped; the SPA route opts out through the chart)
  and shipped to Loki.
- **Observability** — an OpenTelemetry collector scraping the pods' `prometheus.io/*`
  annotations and receiving OTLP; the dashboard JSON works with any Prometheus data source.
- **Images** — pinned by version or digest (`global.imageTag`, `image.digest`); the chart
  refuses `latest`.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `port is already allocated` | Another process uses the port: change it in `infra/compose/.env` (e.g. `POSTGRES_PORT=55432`) and in the services' `.env`. |
| `up` fails with `postgres hook exited with status 3` | `bootstrap.sql` failed (its psql error is printed); nothing was changed. Fix the cause and run `up` again. |
| Gateway 502 for a running service | The service listens on 127.0.0.1: set `HOST=0.0.0.0` (Vite: `--host`). On Linux with ufw/firewalld allow the Docker bridge to reach host ports 3001–3011/5173, e.g. `sudo ufw allow from 172.16.0.0/12 to any port 3001:3011 proto tcp`. |
| Gateway 401 on `/tiles` or `/api/v1` | No or expired v2 access token (forwardAuth); 500 = auth is not running. |
| Gateway 403 | Path is on the block list (`/internal`, `/metrics`, `/docs`, `/openapi.json`) — call the service directly on its port in dev. |
| Gateway 429 | Rate limit of the anonymous auth endpoints; wait a minute or raise it in `traefik/dynamic/routes.yml`. |
| `password authentication failed` | Service `.env` password differs from `infra/compose/.env` (applied on every `up`); URL-encode special characters in URLs. |
| `pnpm e2e`: timed out waiting for the ingestor to connect to the e2e primary upstream | The stack runs without the e2e overlay: `pnpm stack:up -- --e2e --no-build` (recreates the changed containers), or port 38181 is taken (`E2E_UPSTREAM_PORT` for both). |
| `pnpm e2e`: an alert is not resolved in time | The alert cooldowns are the defaults (10 min): start the stack with `--e2e`. |
| `insufficient resources` from JetStream | Dev cap reached (8 GB file store): purge streams (`nats stream purge AIS_RAW`) or `down -v`. |
| MQTT messages missing | Publish with QoS 1 (see NATS). |
| Valkey warns about `vm.overcommit_memory` | Host kernel setting; harmless in dev (`sysctl vm.overcommit_memory=1` silences it). |
| Martin catalog is empty | No `*_tiles` view granted to `tiles_ro` yet, or Martin started before the migration: `docker restart aisits-martin`. |
| Dashboard panels show "No data" | Service not running or not exposing `/metrics`: check the *Scrape targets up* panel (`up == 0`). |
| Grafana has no Drilldown apps | They are downloaded from grafana.com at first start; without internet Grafana works without them. |
| `post_start` not supported | Upgrade Docker Compose to ≥ 2.30. |
| `legacy-be` fails to build | `legacy/be/Dockerfile` is missing (provided by the MVP API repository). |
| `/api/v1` writes from the browser answer 403 | The page's origin is not in `LEGACY_ALLOWED_ORIGINS` (Helm: `global.env.CORS_ORIGINS`). |
| `pnpm stack:up` fails in `corepack install` / `pnpm install` with a TLS or network error | Behind a proxy: set `AISITS_BUILD_CA` (and `AISITS_BUILD_NETWORK=host`), see [Building behind a proxy](#building-behind-a-proxy). |
| `pnpm stack:up` ends with `dependency failed to start` / a container `unhealthy` | `pnpm stack:logs -- <service>`: usually a migration or configuration error printed at boot (the service refuses to start and lists every problem). |
| `port is already allocated` on 3001–3011 in stack mode | The `pnpm dev` processes still run on the host; stop them (stack and dev mode use the same ports). |
| Gateway 502 right after `stack:up` / after `stack:down` and `pnpm dev` | The gateway still has the other mode's upstreams: `pnpm stack:down` then `pnpm infra:up` (dev), or `pnpm stack:up` (stack) recreates it. |
| Map without background tiles in stack mode | The default OSM/satellite tiles need internet; set `WEB_MAP_STYLE_URL` / `WEB_MAP_OSM_TILES_URL` for a local tile server. |
| `valkey` restarts in a loop after going back to an older compose file (`Can't handle RDB format version`) | Data written by Valkey 9 cannot be read by Valkey 8, so there is no downgrade: remove the volume (`docker volume rm aisits_valkey-data`; dev cache and state only). |
| Reset everything | `docker compose -f infra/compose/docker-compose.yml --profile tiles --profile legacy down -v` |
