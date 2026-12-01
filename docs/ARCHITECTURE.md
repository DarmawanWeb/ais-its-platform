# Architecture — AIS Maritime Intelligence v2

> **Ringkasan (Bahasa Indonesia).** Dokumen ini menjelaskan arsitektur v2: konteks sistem, container
> (layanan, broker, basis data), alur data dari ingest AIS sampai push real-time ke aplikasi web,
> kepemilikan data (satu skema per layanan), event dan _transactional outbox_, konsumen eksklusif dan
> ketersediaan tinggi, identitas/izin/tenant, _fan-out_ real-time, observabilitas, deployment dengan
> Helm, serta titik ekstensi (detektor baru, layanan baru). Aturan normatifnya ada di
> [`PLATFORM_SPEC.md`](PLATFORM_SPEC.md); alasan setiap keputusan ada di [`adr/`](adr/README.md);
> katalog event dan API dihasilkan dari kode: [`EVENTS.md`](EVENTS.md), [`API.md`](API.md).

This document describes how the platform is built and why it hangs together. Normative rules live in
[`PLATFORM_SPEC.md`](PLATFORM_SPEC.md) (section numbers are cited as §n), the reasoning behind each
decision in the [Architecture Decision Records](adr/README.md), and every service README is the
handbook of its service.

## Contents

1. [System context](#system-context)
2. [Containers](#containers)
3. [Data flow: from an AIS report to a live alert](#data-flow-from-an-ais-report-to-a-live-alert)
4. [Data ownership](#data-ownership)
5. [Events and the transactional outbox](#events-and-the-transactional-outbox)
6. [Exclusive consumers and high availability](#exclusive-consumers-and-high-availability)
7. [Identity, permissions and tenancy](#identity-permissions-and-tenancy)
8. [Realtime fan-out](#realtime-fan-out)
9. [Observability](#observability)
10. [Deployment](#deployment)
11. [Extension points](#extension-points)

## System context

```mermaid
flowchart TB
  operators["Operators<br/>fleet managers, authorities,<br/>organization and platform admins"]
  partners["Partners and AIS pushers<br/>API key"]
  feeds["AIS upstream provider<br/>Socket.IO feed: primary (all of Indonesia)"]
  meters["Fuel meters<br/>MQTT or REST, API key"]
  platform["AIS Maritime Intelligence<br/>vessel tracking, CII and SEEMP,<br/>navigational safety, surveillance,<br/>alerts and notifications"]
  meteo["Open-Meteo<br/>weather API"]
  smtp["SMTP server"]
  telegram["Telegram Bot API"]
  hooks["Webhook receivers"]
  mvp["MVP API /api/v1<br/>read-only until the cut-over"]

  operators -- "web app over HTTPS and WebSocket" --> platform
  partners -- "REST and Socket.IO" --> platform
  feeds -- "AIS reports" --> platform
  meters -- "fuel readings" --> platform
  platform -- "wind at segment positions" --> meteo
  platform -- "invites, resets, alert e-mail" --> smtp
  platform -- "alert messages" --> telegram
  platform -- "signed alert POSTs" --> hooks
  platform -- "forwardAuth-protected proxy" --> mvp
```

Users work in the bilingual web app (Indonesian/English). Machines authenticate with API keys
(`sk_<id>_<secret>`, scopes `ais:ingest`, `telemetry:ingest`, `ais:read`). The MVP API stays
reachable behind the gateway at `/api/v1` (v2 access token required) until the MongoDB data is
migrated ([ADR-0011](adr/0011-mongodb-migration-strategy.md)).

## Containers

```mermaid
flowchart LR
  browser["Web app<br/>React 19, Vite, MapLibre + deck.gl<br/>nginx in containers"]
  gw["Traefik gateway<br/>path routing, rate limits, forwardAuth"]

  subgraph services["Services (NestJS 12 on Fastify 5, kit @darmawanweb/ais-its-nest)"]
    auth["auth :3001"]
    fleet["fleet :3002"]
    ingestor["ais-ingestor :3003"]
    processor["ais-processor :3004"]
    telemetry["telemetry :3005"]
    emission["emission :3006"]
    surveillance["surveillance :3007"]
    notification["notification :3008<br/>REST + Socket.IO /ws"]
    geo["geo :3009"]
    safety["safety :3011"]
  end

  martin["Martin vector tiles :3010"]
  nats[("NATS JetStream<br/>+ MQTT gateway")]
  pg[("PostgreSQL 17<br/>TimescaleDB + PostGIS<br/>database aisits")]
  valkey[("Valkey 9")]
  s3[("S3 object storage<br/>vessel photos")]
  lgtm["Grafana LGTM<br/>Prometheus, Tempo, Loki"]

  browser --> gw
  gw --> services
  gw --> martin
  services <--> nats
  services --> pg
  martin --> pg
  processor --> valkey
  auth --> valkey
  emission --> valkey
  fleet --> s3
  services -. "traces OTLP, /metrics scraped" .-> lgtm
```

| Container          | Role                                                                                                                        | Spec    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------- | ------- |
| `auth`             | users, organizations, memberships, sessions and refresh tokens, signing keys and JWKS, API keys, MFA, central audit log     | §13.1   |
| `ais-ingestor`     | upstream Socket.IO feeds, pusher socket `/api/v2/ingest/socket`, `POST /ingest/ais`; normalizes and publishes (no DB)       | §13.2   |
| `ais-processor`    | records positions (hypertable), latest position per vessel, predicted navstatus, coast distance; AIS query API              | §13.2   |
| `fleet`            | vessel master and reference data (types, fuels, engines, fuel formulas, ports, registry); vessel snapshots                  | §13.3   |
| `telemetry`        | fuel readings over REST and MQTT, device registry                                                                           | §13.4   |
| `emission`         | fuel and CO2 per segment, daily/annual CII and rating, reduction factors, SEEMP recommendations and simulation, DCS summary | §13.5   |
| `geo`              | zones and geofences (global or per organization), GeoJSON and vector tile layers; zone snapshots                            | §13.6   |
| `safety`           | navigational safety detectors `ews`, `collision`; safety state per vessel                                                   | §13.7   |
| `surveillance`     | illegal-activity detectors `transhipment`, `anomaly`, `dark`, `geofence`, `fishing`; event review                           | §13.8   |
| `notification`     | alert inbox, alert rules and deliveries (e-mail, Telegram, webhook), transactional e-mail, realtime gateway `/ws`           | §13.9   |
| Traefik            | the only public entrypoint; routes by path prefix (§12), blocks `/internal`, `/metrics`, `/docs`, `/openapi.json`           | §12     |
| PostgreSQL         | one database `aisits`, one schema and login role per service, extensions created once by the infrastructure                 | §6      |
| NATS               | JetStream streams of §7.2, core subjects, MQTT gateway for devices                                                          | §7      |
| Valkey             | caches and throttling windows: login throttles (auth), weather cache (emission), last AIS state (ais-processor)             | §2      |
| S3 (RustFS in dev) | private bucket `vessel-photos`, presigned GET URLs                                                                          | §13.3   |
| Martin             | vector tiles of `*_tiles` views as the read-only role `tiles_ro` (compose profile `tiles`)                                  | §6, §12 |
| Grafana LGTM       | dashboards, Prometheus (scrapes `GET /metrics`), Tempo (OTLP traces), Loki                                                  | §10     |

Ports and hostnames: [§3](PLATFORM_SPEC.md#3-local-topology-ports-and-hosts). Every endpoint:
[`API.md`](API.md).

## Data flow: from an AIS report to a live alert

```mermaid
sequenceDiagram
  autonumber
  participant Feed as AIS feed or pusher
  participant Ing as ais-ingestor
  participant JS as NATS JetStream
  participant Proc as ais-processor
  participant Det as safety / surveillance (active instance)
  participant Notif as notification
  participant Web as Web app (Socket.IO /ws)

  Feed->>Ing: report (legacy or normalized format)
  Ing->>Ing: validate, normalize, positionTime = timestamp − utc
  Ing->>JS: ais.raw.received.v1 on ais.raw.v1.<source> (Nats-Msg-Id = mmsi:time:source)
  JS->>Proc: durable ais-processor (exclusive)
  Proc->>Proc: drop moves < 0.1 m, predict navstatus, coast distance
  Proc->>Proc: one transaction: positions + vessel_latest + outbox row
  Proc->>JS: outbox relay: ais.position.recorded.v1 on ais.position.v1.<mmsi % 16>.<mmsi>
  JS->>Det: durables safety-positions / surveillance-positions (exclusive)
  JS->>Notif: ordered consumer per instance (positions)
  Notif-->>Web: positions batch per tile room every 1 s, vessel:position at once
  Det->>Det: detectors (EWS distance, CPA/TCPA, transhipment, dark, anomaly, geofence, fishing)
  Det->>Det: write the detector event (open row per dedupKey)
  Det->>JS: alert.raised.v1 on alert.v1.<type>.<mmsi>
  JS->>Notif: durable notification-alerts
  Notif->>Notif: store or merge the inbox alert, match alert rules, queue deliveries
  Notif->>JS: core aisits.notification.realtime.v1 (fan-out to every instance)
  Notif-->>Web: alert:raised to authority and org rooms
  Notif->>Notif: deliveries: e-mail (NOTIFY stream), Telegram, signed webhooks
  Det->>JS: alert.resolved.v1 on the same subject, after the alert cooldown
  JS->>Notif: notification-alerts resolves the inbox alert
  Notif-->>Web: alert:updated
```

In parallel, `emission` consumes the same positions (`emission-positions`), builds voyage segments
from `previous → current`, estimates fuel (telemetry readings from `FUEL`, else the vessel's first
formula, else Holtrop–Mennen with Open-Meteo weather), aggregates CII in continuous aggregates and
publishes `emission.cii.updated.v1` at most once per interval; `safety` publishes the safety state
per vessel to the compacted `SAFETY` stream. `notification` fans both out to the web app
(`safety:states`, `cii:updated`). The web app loads initial state through REST
(`GET /api/v2/ais/latest`, `GET /api/v2/safety/vessels`) and then applies the pushes.

## Data ownership

One PostgreSQL cluster and database `aisits`; **one schema per service, owned by its login role
`<schema>_svc`** (created by [`infra/postgres/bootstrap.sql`](../infra/postgres/bootstrap.sql), which
also creates the extensions `timescaledb`, `postgis`, `pgcrypto` once). A service only touches its
own schema; data of another service arrives by events and is kept as a **local projection**, or is
fetched through the owner's API ([ADR-0002](adr/0002-postgresql-timescaledb-postgis-schema-per-service.md)).

| Service       | Schema         | Owns (main tables)                                                                                                                                   | Projections (source)                              | Other stores               |
| ------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------------------------- |
| auth          | `auth`         | `organizations`, `users`, `memberships`, `sessions`, `refresh_tokens`, `signing_keys`, `api_keys`, `audit_logs` (hypertable), `outbox`               | —                                                 | Valkey (login throttles)   |
| ais-processor | `ais`          | `positions` (hypertable), `positions_1m` (continuous aggregate), `vessel_latest`, `traffic_minutes`, `outbox`                                        | `vessel_refs` (FLEET)                             | Valkey (`ais:last:<mmsi>`) |
| fleet         | `fleet`        | `vessels`, `vessel_dimensions`, `vessel_engines`, `vessel_ports`, reference tables, `registry_particulars`, `outbox`                                 | —                                                 | S3 `vessel-photos`         |
| telemetry     | `telemetry`    | `devices`, `fuel_readings` (hypertable), `fuel_hourly` / `fuel_daily` (continuous aggregates), `fuel_readings_unpublished`                           | `vessels` (FLEET)                                 | —                          |
| emission      | `emission`     | `segments` (hypertable), `cii_daily` → `cii_annual`, `reduction_factors`, `cii_annual_manual`, `seemp_measures`, `seemp_scenarios`, `recompute_jobs` | `vessel_profiles` (FLEET), `fuel_readings` (FUEL) | Valkey (weather cache)     |
| geo           | `geo`          | `zones`, `outbox`, view `zones_tiles` (global zones only, for Martin)                                                                                | —                                                 | —                          |
| safety        | `safety`       | `vessel_state`, `encounters` and `events` (hypertables)                                                                                              | `zones` (GEO), `vessels` (FLEET)                  | — (state in memory)        |
| surveillance  | `surveillance` | `vessel_state`, `track_points` and `events` (hypertables), `transhipment_pairs`, `transhipment_results`, `fishing_violations`                        | `zones` (GEO), `vessels` (FLEET)                  | — (state in memory)        |
| notification  | `notify`       | `alerts` (hypertable), `alert_occurrences`, `alert_rules`, `deliveries`, `webhook_keys`, `email_log`, `alert_read_marks`                             | `vessels` (FLEET)                                 | —                          |

- **Time series** are TimescaleDB hypertables with compression (`segmentby` = entity key) and
  explicit retention; aggregations are continuous aggregates, hierarchical where useful
  (`cii_daily → cii_annual`).
- **Geography** is `geography(…, 4326)` with GiST indexes; map layers expose geometry views to
  Martin only when every signed-in user may see every row (Martin has no tenancy).
- **Tenancy keys** (`org_id`) live with the data; services learn `mmsi → orgId` from the `FLEET`
  projection.
- **Schema changes** are forward-only SQL migrations applied at boot under an advisory lock
  ([ADR-0009](adr/0009-drizzle-and-forward-only-sql-migrations.md)).

## Events and the transactional outbox

All asynchronous communication uses **NATS JetStream** ([ADR-0003](adr/0003-nats-jetstream-outbox-and-consumers.md)).
Streams, subjects, event types, payload schemas and consumers are declared once in
`@darmawanweb/ais-its-contracts`; [`EVENTS.md`](EVENTS.md) is generated from them.

- **Envelope** `{ id (UUID v7), type, source, time, subject?, traceparent?, data }`; `id` is also the
  `Nats-Msg-Id` header (deduplication window 2 min). Types are versioned (`….v1`); consumers
  acknowledge types they do not know (forward compatibility) and validate `data` with the contracts
  schema (invalid messages are terminated and counted).
- **Streams** are ensured by their producers at boot; consumers ensure their durable consumers.
  `FLEET`, `GEO` and `SAFETY` keep the latest message per subject, so a new consumer rebuilds its
  projection from the stream alone.
- **Ordering**: subjects carry the entity key (`<mmsi>`, `<vesselId>`, `<zoneId>`); the kit runs
  messages of one subject one after the other even with concurrent handlers. `AIS_POSITION`
  subjects carry a partition `mmsi % 16` so a consumer could be split by partition.
- **Delivery**: handlers are idempotent (dedup by event id or natural keys); transient failures
  `nak` with exponential backoff; after `max_deliver` (10) the message is copied to
  `dlq.<stream>.<consumer>` (stream `DLQ`, 14 days) with `Ais-Its-Dlq-*` headers and acknowledged.
  A message that can never be handled is dead-lettered at once.

### Transactional outbox

A state change and the event announcing it must not diverge. Producers whose events are the source
of other services' projections write the event into an `outbox` table **in the same transaction**
as the change; the kit's `OutboxRelay` publishes committed rows with the row id as `Nats-Msg-Id`
(a retry after a lost ack is deduplicated).

```mermaid
flowchart LR
  req["API request or consumed event"] --> tx
  subgraph tx["One PostgreSQL transaction"]
    change["UPDATE vessels / INSERT positions …"]
    row["INSERT INTO outbox (type, entity_key, data)"]
  end
  tx -- "commit" --> relay["OutboxRelay (every replica)<br/>FOR UPDATE SKIP LOCKED, seq order"]
  relay -- "publish, Nats-Msg-Id = row id" --> js[("JetStream")]
  relay -- "mark published / backoff per key / park" --> tx
```

| Producer      | Outbox events                                                           |
| ------------- | ----------------------------------------------------------------------- |
| fleet         | `fleet.vessel.upserted.v1`, `fleet.vessel.deleted.v1`                   |
| geo           | `geo.zone.upserted.v1`, `geo.zone.deleted.v1`, `audit.recorded.v1`      |
| ais-processor | `ais.position.recorded.v1` (with the positions of the same write batch) |
| auth          | security-relevant `audit.recorded.v1` records                           |

The relay works **per key**: every replica relays, rows of one entity key are published in order,
and a failing key waits with backoff while the others keep flowing; a row that can never be
published (invalid payload, too large) is **parked** (`failed_at`). Metrics:
`aisits_outbox_pending`, `aisits_outbox_oldest_pending_seconds`, `aisits_outbox_retrying_rows`,
`aisits_outbox_failed_rows`. Telemetry uses the same idea with its own publication queue
(`fuel_readings_unpublished`, republished by a relay after `TELEMETRY_RELAY_AFTER_S`). Detector
services write their `events` row before publishing the alert and reconcile on activation;
emission throttles `emission.cii.updated.v1` through `cii_publication`. Other audit records are
published after the commit, best effort (`AuditService.record()`).

## Exclusive consumers and high availability

Detectors keep vessel state, neighbours and open occurrences in memory, so positions must reach
**one active instance per durable**. Exclusive durables use the NATS ≥ 2.11 priority group
`pinned_client`: the server pins one replica, further replicas are **hot standbys** (failover, not
throughput).

| Component                         | Consumers                                                                        | Replicas and HA model                                                                                        |
| --------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| ais-processor                     | `ais-processor` (exclusive), `ais-processor-fleet`                               | one active, hot standbys; query API and outbox relay on every replica                                        |
| safety                            | `safety-positions` (exclusive), `safety-zones`, `safety-fleet`                   | one active per `DETECTORS` set; ticks only on the active instance; split detectors over deployments for load |
| surveillance                      | `surveillance-positions` (exclusive), `surveillance-zones`, `surveillance-fleet` | as safety; the dark scan and the transhipment analyser run on the active instance only                       |
| emission, telemetry, notification | shared durables                                                                  | any number of replicas; per-vessel advisory locks (emission), queue group for MQTT (telemetry)               |
| auth, fleet, geo                  | shared durables, outbox relays                                                   | stateless HTTP, any number of replicas                                                                       |
| ais-ingestor                      | publisher only                                                                   | stateless; one replica per upstream account when a feed URL is set                                           |

**Activation.** An instance is inactive until the server pins it. Before the first position of a
pin is dispatched, the Detector SDK waits for running detector calls, publishes pending
resolutions, **reloads the open occurrences** from the service's `events` table (replace semantics),
re-seeds vessel states from the optional Valkey mirror (not used by safety and surveillance, whose
state lives in memory) and calls `onActivated`. **Graceful stop** releases the
pin at once, so rolling updates with `maxUnavailable: 0` hand over without a gap; a crashed or frozen
active instance is replaced after the pinned TTL (30 s). An instance that lost contact with the
server for half the TTL stops acting as active until it is pinned again. Details:
[nest kit README](../packages/ais-its-contracts/packages/nest/README.md) and
[ADR-0004](adr/0004-domain-split-and-detector-sdk.md).

## Identity, permissions and tenancy

```mermaid
sequenceDiagram
  participant Web as Web app
  participant Auth as auth
  participant Svc as any service
  Web->>Auth: POST /api/v2/auth/login (e-mail, password [+ TOTP])
  Auth-->>Web: access token (EdDSA JWT, 15 min) + refresh cookie aisits_rt (HttpOnly, path /api/v2/auth)
  Web->>Svc: Authorization: Bearer <jwt>
  Svc->>Svc: verify locally with the cached JWKS (kid), check permission and org
  Web->>Auth: POST /api/v2/auth/refresh (cookie)
  Auth-->>Web: new access token + rotated cookie (reuse of an old cookie revokes the session family)
```

- **Principals**: users (Bearer JWT; claims `sub`, `sid`, `org` = active organization, `roles`) and
  API keys (`X-API-Key`, only on routes marked `@AllowApiKey`; introspected at
  `POST /internal/api-keys/introspect` and cached 60 s). Service-to-service calls under
  `/internal/*` carry `X-Internal-Token` and are blocked at the gateway
  ([ADR-0005](adr/0005-authentication-tokens-jwks-refresh-api-keys.md)).
- **Roles → permissions** come from `ROLE_PERMISSIONS` in contracts (§8.4): `super_admin`
  (platform), `org_admin`, `fleet_manager`, `authority`, `viewer`. The kit's global guard is
  **default-deny**: every route needs a principal unless `@Public()`, and declares
  `@RequirePermissions(…)`; platform-wide operations require `super_admin`. Services never rely on
  the gateway for authentication. [`API.md`](API.md) lists the permission of every endpoint.
- **Tenancy** (§8.5): AIS positions, vessel identity, global zones and safety states are shared;
  technical vessel data, telemetry, CII/SEEMP, alert rules, devices, API keys, members, audit logs
  and org-owned zones are private to the vessel's organization (`super_admin` excepted).
  Safety/surveillance events and alerts are visible to `authority` and `super_admin`, otherwise only
  for the principal's own vessels (`mmsi` or `relatedMmsi`).
- **Keys**: signing keys are generated at first boot, encrypted at rest (AES-256-GCM with
  `KEY_ENCRYPTION_SECRET`) and rotated with `POST /api/v2/auth/keys/rotate`; the JWKS serves active
  and retiring keys. API keys are stored as SHA-256 hashes, shown once and rotated with a grace
  period. Procedures: [RUNBOOK](RUNBOOK.md#rotasi-kunci--key-rotation).

## Realtime fan-out

The notification service is the realtime gateway (Socket.IO at `/ws`, §9,
[ADR-0006](adr/0006-realtime-via-notification-with-fan-out.md)). A client authenticates in the
handshake (`auth: { token }`) and is joined to `user:<id>`, `org:<orgId>` and, for `authority` /
`super_admin`, `authority`.

```mermaid
flowchart LR
  subgraph js["JetStream"]
    live["AIS_POSITION, SAFETY, EMISSION<br/>live feeds"]
    alerts["ALERTS"]
  end
  subgraph n1["notification instance A"]
    oc1["ordered consumers<br/>positions, safety, cii"]
    dur["durable notification-alerts<br/>(shared, one instance per message)"]
    io1["Socket.IO server A"]
  end
  subgraph n2["notification instance B"]
    oc2["ordered consumers<br/>positions, safety, cii"]
    io2["Socket.IO server B"]
  end
  core(("core NATS<br/>aisits.notification.realtime.v1"))
  live --> oc1 & oc2
  alerts --> dur
  oc1 --> io1
  oc2 --> io2
  dur -- "RealtimeAlertFanout { event, rooms, alert }" --> core
  core -- "fanout: every instance" --> io1 & io2
  io1 --> c1["browsers on A"]
  io2 --> c2["browsers on B"]
```

- **Live feeds** (positions, safety states, CII) reach every instance through **ordered
  (ephemeral) consumers**: each instance needs every message for its own sockets.
- **Viewport rooms**: `viewport:set` joins the slippy-map tiles at zoom 6 covering the bounding box
  (`tile:6:<x>:<y>`, or `tile:all` beyond 64 tiles); `positions` and `safety:states` are batched per
  room every second (latest per vessel; `tile:all` every 5 s). `vessel:subscribe` joins
  `vessel:<mmsi>` for immediate `vessel:position` / `vessel:safety`.
- **Alerts** are consumed once (shared durable) but the sockets are spread over replicas, so the
  instance that changed an alert publishes `{ event, rooms, alert }` on the core subject
  `aisits.notification.realtime.v1` and **every** instance emits it to its own sockets in those
  rooms. The push is best effort; the inbox (`GET /api/v2/alerts`) stays authoritative and clients
  refresh it on reconnect.
- Sticky sessions are only needed for the long-polling transport; WebSocket clients need none.

## Observability

([ADR-0010](adr/0010-opentelemetry-and-lgtm.md))

- **Logs**: pino JSON with `service`, `version`, `requestId`, `traceId` and the principal id; a
  redaction list keeps tokens, passwords and API keys out. Database errors are sanitized (no bound
  values).
- **Metrics**: every process serves Prometheus metrics at `GET /metrics` (prefix `aisits_`): HTTP
  RED metrics, event metrics (`aisits_events_consumed_total{stream,consumer,outcome}`,
  `aisits_events_invalid_total`, handler durations, consumer activations), outbox metrics, detector
  metrics (`aisits_detector_evaluations_total`, `…_alerts_total`, `…_duration_seconds`,
  `…_alert_resolutions_total`) and domain metrics per service.
- **Traces**: OpenTelemetry traces over OTLP/HTTP when `OTEL_EXPORTER_OTLP_ENDPOINT` is set; context
  travels in HTTP headers, NATS headers and the envelope `traceparent`, so a trace follows an AIS
  report from the ingestor to the alert delivery.
- **Health**: `/health/live` and `/health/ready` (database, NATS consumers, Valkey); readiness
  turns `503` while shutting down or when a consumer stalls.
- **Local stack**: `grafana/otel-lgtm` scrapes every process and the gateway; the dashboard
  _AIS Maritime Intelligence overview_ ([JSON](../infra/observability/grafana/dashboards/aisits-overview.json))
  has rows for scrape status, HTTP, events, AIS ingest, detectors, realtime/notifications/emission and
  the gateway. Key signals and alert suggestions: [RUNBOOK](RUNBOOK.md#observabilitas--observability).

## Deployment

([ADR-0001](adr/0001-multi-repo-with-central-repository.md), [ADR-0008](adr/0008-traefik-gateway.md))

- **Images**: each service repository builds `ghcr.io/darmawanweb/<repository>` (multi-stage
  `node:24-alpine`, non-root, production dependencies only, `HEALTHCHECK` on `/health/live`); the
  pipeline image runs either process by command.
- **Local**: dev mode (`pnpm infra:up` + `pnpm dev`, services on the host) or stack mode
  (`pnpm stack:up`, images built from the workspace by
  [`infra/docker/Dockerfile`](../infra/docker/Dockerfile)); both behind the same Traefik routes
  ([`routes.yml`](../infra/traefik/dynamic/routes.yml), host or stack upstreams).
- **Production**: the Helm chart [`infra/helm/ais-its-platform`](../infra/helm/README.md) deploys
  every component through the generic `ais-its-service` subchart, the Traefik IngressRoute and
  middlewares, PodDisruptionBudgets and HPAs. Rolling updates with `maxSurge: 1`,
  `maxUnavailable: 0`, a 5 s pre-stop sleep and graceful shutdown; migrations run at start-up under
  the migrator's lock. External prerequisites: PostgreSQL 17 with TimescaleDB (community edition)
  and PostGIS, a NATS ≥ 2.11 JetStream cluster with `max_payload` ≥ 4 MB, Valkey, S3, secrets from a
  secret manager. Order, upgrades and incident procedures: [RUNBOOK](RUNBOOK.md).

## Extension points

### A new detector

Most new analytics are a **detector**: one class on the Detector SDK
(`@darmawanweb/ais-its-nest/analytics`, §18), inside `safety` or `surveillance` or a new detector
service.

```ts
@RegisterDetector()
@Injectable()
export class AnchorDraggingDetector implements Detector<AnchorDraggingConfig> {
  readonly id = "anchor_dragging"; // DETECTORS entry, ANCHOR_DRAGGING_* env, metrics label
  readonly domain = "safety"; // registry domain of the alert types it raises
  readonly methodIds = ["safety.anchor_dragging"]; // methodology catalog ids
  readonly alertTypes = ["anchor_dragging"] as const;
  readonly configSchema = anchorDraggingConfig; // zod schema of ANCHOR_DRAGGING_*

  async onPosition(
    context: DetectorContext<AnchorDraggingConfig>,
    position: VesselPosition,
  ) {
    // context.vessels (VesselStateStore), context.pairs (PairSearch), context.zones (ZoneIndex),
    // context.fleet (FleetDirectory), context.alerts (raise / resolve by dedupKey, with cooldown);
    // pattern detectors keep their own TrackBuffer
  }
}
```

1. Add the alert type to `ALERT_TYPES` in the contracts package (domain, default severity, labels in
   Indonesian and English) in a **minor release**; consumers already accept unknown types.
2. Document the method in [`METHODOLOGY.md`](METHODOLOGY.md) and `docs/references/methods.json`
   (status `implemented`, `implementedBy`), tag the domain function with `@method`; CI
   `references:verify` checks both.
3. Test with `DetectorTestHarness` (synthetic tracks and zones, no NATS); enable it with `DETECTORS`.
4. Nothing else changes: the alert flows through `ALERTS` to the inbox, the rules, the deliveries and
   the web app (which labels unknown types from the registry).

### A new service

`pnpm new:service --name <name> --schema <schema> --port <port> --title "…" --description "…"`
(add `--kind detector [--domain safety|surveillance]` for a detector service) generates a complete
repository from [`templates/nest-service`](../templates/nest-service/TEMPLATE.md): kit bootstrap,
config, migrations, drizzle schema, methodology endpoint, consumers, tests, Dockerfile, CI, README and
CHANGELOG. Then register it in the platform: spec §1 and the submodule, the §3 port and compose
service, its schema and role in `bootstrap.sql` (§6), its gateway route prefix in `routes.yml`, the
Helm values and the routes test (§12), its consumers in contracts `CONSUMERS` (and `SERVICE_NAMES`),
its method ids (§17), and regenerate the catalogs with `pnpm docs:catalogs`.

### A new event

Add the type, payload schema and catalog entry to the contracts package (minor release); deploy
**consumers before producers**; regenerate [`EVENTS.md`](EVENTS.md). Event types carry their
version (`….v1`): additive, optional fields keep the version, a breaking change needs a new type.
