# Changelog

All notable changes of the **AIS Maritime Intelligence platform** (the central repository
`ais-its-platform` and the set of component versions it pins as submodules) are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); platform versions follow
[Semantic Versioning](https://semver.org/). Each component repository keeps its own CHANGELOG with
the details.

## [Unreleased]

### Removed

- **Batam AIS feed** (ais-pipeline 0.2.2): the primary upstream now covers all of Indonesia.
  `AIS_BATAM_URL` is gone from the stack compose, the Helm values and their feed check (a leftover
  value is ignored by the ingestor with a startup warning), and the MVP's `LEGACY_AIS_BATAM_URL`
  from the legacy profile. `GET /api/v2/ais/stats` and `/ais/stats/series` drop `bySource.batam`
  (the web app follows with its client), `GET /api/v2/ingest/status` lists the `primary` upstream
  only. Stored positions with source `batam` stay readable (no migration; the contracts keep the
  value). The e2e overlay plays the primary upstream instead of Batam and sets
  `TRANSHIPMENT_SOURCES=primary` for surveillance so the transhipment scenario keeps its
  candidates; outside the suite, transhipment candidates now come from `transhipment_area` zones
  only (surveillance's default source `batam` matches no live feed).

### Security

- **NATS authentication** (kit `@darmawanweb/ais-its-nest` 0.3.2): services can authenticate to
  NATS (`NATS_USER`/`NATS_PASSWORD`, `NATS_TOKEN`, `NATS_CREDS_FILE`, `NATS_NKEY_SEED`, URL
  userinfo, `NATS_TLS_CA_FILE`); before, every service needed an unauthenticated bus. The Helm
  chart refuses a production render without `global.natsAuth` (`secret` in `values-prod.yaml`),
  and its README lists the per-service NATS keys and `REDIS_URL` (`rediss://user:password@…`) as
  Secret keys; `values-prod.yaml` no longer renders a credential-free `REDIS_URL`.
- Stack mode containers run with a read-only root filesystem, `cap_drop: [ALL]` and
  `no-new-privileges` like the Helm Pods; base images (`infra/docker/Dockerfile`,
  `templates/nest-service`) and the floating backing images of the compose file are pinned by
  digest, with Dependabot (`.github/dependabot.yml`) for updates.

### Fixed

- Helm: `TELEMETRY_MQTT_URL` / `TELEMETRY_MQTT_AUTH` set for telemetry (devices were told
  `mqtt://localhost:1883`); the web Pod's `/etc/nginx/runtime` is writable (its runtime
  configuration was ignored on the read-only root); empty values are no longer rendered into the
  ConfigMaps.
- Methodology catalog: eight method names with implementation remarks ("di frontend", "legacy",
  "khusus v2", …) renamed for users, the remarks moved to `notes` (contracts 0.4.2).
- `docs/PLATFORM_SPEC.md`: §1 names the web app's v2 branch (`main`, as `.gitmodules`);
  §8.4 says what `report:read` gates (the IMO DCS reports); §11 and the template no longer
  hardcode a machine's CA path, §0 and §13.7 no longer a machine's legacy reference copy; §16
  documents `pnpm openapi:check`. `docs/EVENTS.md` regenerated for contracts 0.4.2.
- `LICENSE` (Private License) in the central repository, the service template and the web app.
- E2E scenario 7 dates its collision pass just before ingesting it (15 kn head-on, 0.6 nm apart,
  ending 5 s before now) instead of 9.5 minutes back: the safety detector closes a pair not
  evaluated for `COLLISION_MAX_AGE_S` (120 s) of its event clock at its 30 s tick, and the other
  scenarios' current positions advance that clock, so a tick between two reports of the old pass
  split it into two encounters (seen in the final verification).
- E2E scenario 10 no longer exempts auth: auth 0.2.1 lists all 13 `security` methods.
  `docs/METHODOLOGY.md` §21 and `docs/references/README.md` no longer call their tags pending.

### Added

- `pnpm openapi:check` (turbo): every service's committed `openapi*.json` against the kit of the
  workspace.
- Components: contracts 0.4.2 (`RealtimeAlert` resolution and text members,
  `alertTypeShortLabel`), kit 0.3.2; the template pins both, and so do the nine services (0.2.1:
  standalone lockfiles moved, `NATS_*` credentials in `.env.example` and the READMEs, base image
  pinned by digest, `LICENSE`). Notification fills the new `RealtimeAlert` members; emission
  requires `report:read` on the IMO DCS reports (spec §8.4).

### Changed

- Backing images of the compose file (dev and stack mode): NATS 2.12 → 2.15, Valkey 8 → 9,
  Traefik v3.5 → v3.8, RustFS 1.0.6 → 1.0.7, checked with the full stack, the smoke test and both
  end-to-end suites on existing and fresh volumes. The gateway routing test
  (`infra/scripts/routes-test.sh`) now runs the compose file's Traefik image instead of its own
  `traefik:v3.5`, and `infra/scripts/helm-check.sh` validates against the Traefik v3.8.0 CRDs.
  Valkey 9 data cannot be read by Valkey 8: going back means removing `aisits_valkey-data`.
- Dependabot no longer proposes major updates of `mongo` (the legacy profile stays on 7: the MVP's
  driver supports servers up to 8.0, and mongod 9 cannot open a volume written by 7) or of `node`
  (Node majors move with every repository at once, spec §2).

## [2.0.0] - 2026-11-29

AIS Maritime Intelligence v2: the AIS-ITS-CII-SEEMP MVP rebuilt as event-driven services on
PostgreSQL + TimescaleDB + PostGIS and NATS JetStream, with sign-in, roles, multi-tenancy,
server-side detectors, persisted alerts and full methodology traceability. Architecture:
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md); decisions: [`docs/adr/`](docs/adr/README.md).

### Highlights

- **Vessel tracking**: AIS from upstream feeds, Socket.IO pushers and REST; positions as hypertables
  with continuous aggregates; a live map fed over WebSocket every second.
- **CII and SEEMP**: fuel per voyage segment (telemetry → first formula → Holtrop–Mennen with the
  Open-Meteo weather correction), CII attained/required/rating/grade per calendar year, reduction
  factors through 2030, the 12 SEEMP measures with what-if simulation, IMO DCS-style summaries.
- **Navigational safety**: the pipeline Early Warning System with legacy parity and a new collision
  risk detector (CPA/TCPA with hysteresis).
- **Surveillance**: illegal transhipment, dark vessels, navigational status anomalies, geofence
  violations and illegal-fishing loitering, with authority review.
- **Alerts and notifications**: one inbox for every detector with merging by `dedupKey` and
  automatic resolution (`alert.resolved.v1`), alert rules, e-mail, Telegram and signed webhooks,
  realtime pushes across replicas.
- **Identity and tenancy**: organizations, five roles, permissions per route, TOTP MFA, API keys with
  scopes and rotation, a central audit log.
- **Methodology**: every formula, constant and threshold traceable in
  [`docs/METHODOLOGY.md`](docs/METHODOLOGY.md) and the machine-readable catalog, shown in the web app.

### Added — per repository

- **`ais-its-platform`** (this repository, formerly `ais-its-cii-seemp`):
  - Normative engineering specification [`docs/PLATFORM_SPEC.md`](docs/PLATFORM_SPEC.md),
    methodology and reference catalog, MongoDB migration runbook.
  - Every component as a submodule with relative URLs and one pnpm workspace (`pnpm bootstrap`,
    turbo tasks `build`, `typecheck`, `lint`, `test`, `test:int`).
  - Infrastructure: compose (PostgreSQL 17 + TimescaleDB + PostGIS, NATS with MQTT, Valkey, RustFS,
    Mailpit, Traefik, Grafana LGTM; profiles `tiles` and `legacy`), `bootstrap.sql` with one schema
    and role per service, the Traefik route table for host and stack upstreams, the Grafana
    dashboard, the Helm chart `ais-its-platform` with the generic `ais-its-service` subchart,
    smoke, routes and Helm checks.
  - Stack mode (`pnpm stack:up`, images built from the workspace) and the end-to-end suite `e2e/`
    (API scenarios with vitest, gateway smoke and browser tests per role with Playwright).
  - The service template `templates/nest-service` and `pnpm new:service` (plain and detector
    services), the migrator `tools/mongo-migrator`.
  - Central documentation: README (Bahasa Indonesia and English), architecture, ADRs 0001–0011,
    runbook, and the generated catalogs [`docs/EVENTS.md`](docs/EVENTS.md) and
    [`docs/API.md`](docs/API.md) (`pnpm docs:catalogs`, `pnpm docs:catalogs:check`).
- **`ais-its-contracts`** (`@darmawanweb/ais-its-contracts` 0.4, `@darmawanweb/ais-its-nest` 0.3):
  isomorphic contracts (event envelope and payload schemas, streams, subjects, consumers, AsyncAPI,
  roles and permissions, realtime protocol, problem details, the methodology catalog with
  `references:verify`) and the NestJS 12 service kit (configuration, logging, HTTP conventions,
  default-deny guards, database and migrator, NATS publishing, durable/ordered/exclusive consumers,
  dead-lettering, per-key transactional outbox, replay, Valkey, audit, health, metrics, tracing,
  test helpers) with the **Detector SDK**.
- **`ais-its-auth-service`**: users, organizations, memberships and invitations, EdDSA access tokens
  and JWKS with key rotation, rotating refresh cookies with reuse detection, TOTP MFA, API keys with
  scopes, expiry and rotation grace periods, the central audit log with CSV export, transactional
  audit outbox.
- **`ais-its-pipeline`**: ingestor (upstream Socket.IO feeds, pusher socket, REST ingest, status) and
  processor (legacy navstatus prediction and coast distance, duplicate filter fixed to compare with
  the latest position, positions hypertable, latest positions, traffic statistics, outbox-published
  position events, exclusive consumer with hot standby).
- **`ais-its-fleet-service`**: vessels with dimensions, engines, ports and photos (S3), reference data
  with the IMO CII reference lines, rating vectors and fuel factors as seeds with sources, the
  registry of particulars, the safe fuel-formula grammar, vessel snapshots through the outbox.
- **`ais-its-telemetry-service`**: fuel readings over REST and MQTT, devices with connection state,
  hourly/daily aggregates and CSV export, the publication relay to `FUEL`.
- **`ais-its-emission-service`**: segments and fuel estimation by method priority, daily and annual
  CII (calendar year, hierarchical continuous aggregates), reduction factors, manual annual records,
  SEEMP recommendations, simulations and scenarios, DCS summaries, recomputation by replay.
- **`ais-its-geo-service`**: validated zones and geofences (global or per organization), GeoJSON and
  vector-tile layers, zone snapshots through the outbox, seeds of the legacy pipeline and Batam
  transhipment area.
- **`ais-its-safety-service`**: detectors `ews` and `collision`, safety state per vessel, encounters,
  statistics, published resolutions and failover across replicas.
- **`ais-its-surveillance-service`**: detectors `transhipment`, `anomaly`, `dark`, `geofence` and
  `fishing`, event review, heatmaps, historical fishing violations, published resolutions and
  failover across replicas.
- **`ais-its-notification-service`**: alert inbox with occurrences, read marks, statistics and CSV
  export, alert rules, deliveries by e-mail, Telegram and webhooks with per-channel signing keys,
  transactional e-mail, the Socket.IO realtime gateway with cross-instance alert fan-out.
- **`ais-its-web`** (formerly `ais-its-cii-seemp-fe`): the v2 web app (React 19, Vite, Tailwind,
  TanStack Query, MapLibre + deck.gl) with sign-in and MFA, live map, alerts, EWS and collision risk,
  surveillance, fleet dashboard, vessels, CII and SEEMP, telemetry, zones, alert rules,
  administration, methodology pages, Indonesian/English and light/dark themes; API clients
  generated from the services' OpenAPI documents.
- **`ais-its-mvp-api`** (formerly `ais-its-cii-seemp-be`): phase-0 hardening of the MVP API, served at
  `/api/v1` behind the gateway's `forwardAuth` until the cut-over.

### Changed (from the MVP)

- Intentional changes are listed in
  [PLATFORM_SPEC.md §15](docs/PLATFORM_SPEC.md#15-intentional-changes-from-legacy): duplicate filter
  against the latest position, no hard-coded default CII, CII per calendar year, a safe formula
  evaluator, the telemetry activity window in minutes, authentication everywhere, server-side
  detectors with persisted alerts, pipeline zones from the geo service.
- The three MVP repositories were renamed (`ais-its-platform`, `ais-its-web`, `ais-its-mvp-api`); their
  last MVP state is tagged `mvp-final`.

### Upgrade notes

- MVP data moves with [`tools/mongo-migrator`](tools/mongo-migrator/README.md) following
  [`docs/migration/MONGO_TO_V2.md`](docs/migration/MONGO_TO_V2.md).
- Deploy consumers of new events before their producers (notification before safety and
  surveillance); see [`docs/RUNBOOK.md`](docs/RUNBOOK.md).

## MVP — tag `mvp-final`

The AIS-ITS-CII-SEEMP MVP for Vibra Dananjaya's thesis: an Express + MongoDB API and a React
frontend computing the IMO CII from vessel movements, SEEMP recommendations, the pipeline Early
Warning System, the navstatus anomaly, illegal transhipment and the illegal-fishing heatmap.

[Unreleased]: https://github.com/DarmawanWeb/ais-its-platform/compare/v2.0.0...HEAD
[2.0.0]: https://github.com/DarmawanWeb/ais-its-platform/compare/mvp-final...v2.0.0
