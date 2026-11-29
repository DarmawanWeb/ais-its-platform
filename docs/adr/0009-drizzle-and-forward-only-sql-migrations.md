# ADR-0009: drizzle for queries, forward-only SQL migrations for the schema

- Status: accepted
- Decided: 2026-11-20 (spec 1.0, §2, §6)
- Related: [ADR-0002](0002-postgresql-timescaledb-postgis-schema-per-service.md), [RUNBOOK — migrations](../RUNBOOK.md#migrasi-skema--schema-migrations)

## Context and problem statement

Services use TimescaleDB and PostGIS features — hypertables, compression and retention policies,
continuous aggregates, geography columns, GiST indexes, views granted to `tiles_ro` — that ORM
migration generators model poorly or not at all. Queries should still be type-checked in
TypeScript. Several replicas boot at the same time during rolling updates and must not race on
schema changes.

## Decision drivers

- Full access to TimescaleDB/PostGIS DDL, reviewable as plain SQL.
- Type-safe queries without a heavy ORM runtime.
- Safe concurrent boots; detection of edited migrations.
- Rolling updates where old and new replicas share the schema.

## Considered options

1. **`pg` + drizzle-orm for queries; plain forward-only SQL migrations applied by the kit** (chosen).
2. drizzle-kit generated migrations.
3. Prisma or TypeORM with their migration systems.
4. A JVM migration tool (Flyway, Liquibase).

## Decision outcome

Chosen option 1:

- Migrations are files `migrations/NNNN_snake_case.sql` in each service repository, applied in
  order by the kit's migrator under a PostgreSQL advisory lock and recorded in
  `<schema>.schema_migrations(version, name, checksum, applied_at)`; a changed checksum of an applied
  file is a startup error. They run at boot (`DB_MIGRATE_ON_BOOT=true`, default) or with
  `pnpm migrate` / `node dist/migrate.js`.
- Migrations are **forward-only** and written to be **additive** for the previous release (expand,
  migrate, contract in a later release), so rolling updates can run both versions on one schema.
- Drizzle table definitions (`src/db/schema.ts`, `pgSchema('<schema>')`) mirror the SQL and give typed
  queries; TimescaleDB-specific objects are queried with typed raw SQL where needed.
- The kit sanitizes database errors (no bound values in logs, problem details or DLQ headers).

### Consequences

- Good: every TimescaleDB/PostGIS feature is available and reviewed as SQL; concurrent boots are
  safe; tampering with an applied migration is detected.
- Good: no ORM runtime magic; queries are explicit and typed.
- Bad: the drizzle schema duplicates the SQL and can drift (integration tests against real
  TimescaleDB catch mismatches).
- Bad: no down migrations — a rollback is a forward fix or a database restore; a migration that is
  not additive (e.g. emission 0.2.0 from the 0.1.0 release) needs a documented, one-off rollout.
- Bad: long migrations delay readiness (startup probes are sized for them; emission allows 30 min).

## Pros and cons of the other options

- **drizzle-kit migrations**: generated from the schema, but no hypertables, policies or continuous
  aggregates; generated SQL would be edited by hand anyway.
- **Prisma / TypeORM**: rich tooling, but heavier runtimes and weak support for TimescaleDB DDL.
- **Flyway / Liquibase**: proven, but a JVM tool in Node images and CI.
