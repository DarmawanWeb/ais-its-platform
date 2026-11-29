# ADR-0002: PostgreSQL + TimescaleDB + PostGIS with a schema and role per service

- Status: accepted
- Decided: 2026-11-20 (spec 1.0, §6)
- Related: [ADR-0003](0003-nats-jetstream-outbox-and-consumers.md), [ADR-0009](0009-drizzle-and-forward-only-sql-migrations.md),
  [ADR-0011](0011-mongodb-migration-strategy.md), [ARCHITECTURE — Data ownership](../ARCHITECTURE.md#data-ownership)

## Context and problem statement

The MVP stored everything in MongoDB. v2 data is a mix of high-volume time series (AIS positions,
fuel readings, voyage segments, detector events, alerts, audit logs), geospatial data (zones,
pipelines, distances, point-in-polygon, pair searches within metres) and relational master data
(vessels, organizations, memberships). It needs retention and compression, continuous aggregates
(CII per day and year, positions per minute), spatial indexes, transactions that cover a change and
its outbox event, and isolation between services — without operating nine database clusters.

## Decision drivers

- Time-series features (hypertables, compression, retention, continuous aggregates).
- Correct geodesic queries (`ST_DWithin` on geography, GiST indexes, validation with `ST_IsValid`).
- Transactions spanning a change and its event (transactional outbox).
- Service isolation enforced by the database, not by convention.
- One operational footprint for a small team.

## Considered options

1. **One PostgreSQL 17 cluster with TimescaleDB and PostGIS, one schema and login role per service** (chosen).
2. Keep MongoDB.
3. A separate database cluster per service.
4. PostgreSQL for relational data plus a dedicated time-series store (InfluxDB, ClickHouse).

## Decision outcome

Chosen option 1:

- Database `aisits` with the schemas `auth`, `fleet`, `ais`, `telemetry`, `emission`, `geo`,
  `safety`, `surveillance`, `notify`, each owned by the login role `<schema>_svc`
  (`search_path = <schema>, public`). [`infra/postgres/bootstrap.sql`](../../infra/postgres/bootstrap.sql)
  creates roles, schemas and the extensions `timescaledb`, `postgis`, `pgcrypto` once; it is
  idempotent and also works as a non-superuser admin on managed clusters. Services never run
  `CREATE EXTENSION` and cannot touch another schema (proven by `infra/postgres/test/isolation.sql`).
- Cross-service data arrives by events and is kept as local projections (`vessels`, `zones`,
  `vessel_profiles`, …) or is read through the owner's API.
- Time series are hypertables with compression (`segmentby` = entity key) and explicit retention;
  aggregations are continuous aggregates, hierarchical where useful (`cii_daily → cii_annual`).
- A read-only role `tiles_ro` serves map layers to Martin from dedicated `*_tiles` views that only
  contain rows every signed-in user may see.

### Consequences

- Good: SQL with joins, window functions, PostGIS and TimescaleDB in one engine; continuous
  aggregates make CII and traffic statistics cheap.
- Good: isolation is enforced by privileges; a compromised service role cannot read another schema.
- Good: outbox rows commit atomically with the data they announce.
- Bad: one cluster is a shared failure domain and a noisy-neighbour risk; size `max_connections`
  for the sum of the pools and watch per-schema load.
- Bad: TimescaleDB _community_ features (compression, continuous aggregates, policies) are required,
  which rules out providers that ship only the Apache edition or no TimescaleDB (e.g. Amazon RDS).
- Bad: projections duplicate data and are eventually consistent (seconds behind the owner).

## Pros and cons of the other options

- **MongoDB**: familiar from the MVP, but no continuous aggregates or hypertable retention,
  weaker geodesic analysis, and the relational identity/tenancy model fits poorly.
- **Cluster per service**: strongest isolation, but nine clusters to back up, upgrade and monitor.
- **Separate time-series store**: specialised ingest performance, but two query languages, no
  transactions across stores and more operations; TimescaleDB covers the measured load (10 000
  vessels, `/ais/latest` p95 below 200 ms).
