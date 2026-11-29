# ADR-0011: MongoDB → v2 migration: APIs for master data, direct SQL for history, read-only MVP cut-over

- Status: accepted
- Decided: November 2026 (stage 5d of the v2 build, [`tools/mongo-migrator`](../../tools/mongo-migrator/README.md))
- Related: [ADR-0002](0002-postgresql-timescaledb-postgis-schema-per-service.md),
  [ADR-0003](0003-nats-jetstream-outbox-and-consumers.md), runbook [`MONGO_TO_V2.md`](../migration/MONGO_TO_V2.md)

## Context and problem statement

The MVP (`ais-its-mvp-api`) holds vessels and reference data, annual CII records, reduction
factors, AIS positions, fuel readings and transhipment results in MongoDB. v2 spreads these over
services with their own schemas, projections fed by events, detectors that raise alerts from
positions, and audit logs. Moving the data must not flood the event streams with history (which
would raise historic alerts and rebuild projections in the wrong order), must not overwrite what
users already changed in v2, and must be repeatable until sign-off.

## Decision drivers

- Master data must go through the owners' validation, outbox and audit like production writes.
- History must land in the history tables without becoming live events or alerts.
- Idempotent, resumable runs; a dry run with a reviewable plan; verification afterwards.
- A simple rollback while no tenant works live on v2.

## Considered options

1. **A one-off migrator: master data through the services' APIs, history by direct SQL as a
   least-privilege role, the MVP read-only during the cut-over** (chosen).
2. A database-level dump/transform/restore of everything.
3. Replaying the history as events through NATS.
4. Dual writes from the MVP to v2 for a transition period.

## Decision outcome

Chosen option 1, implemented by [`tools/mongo-migrator`](../../tools/mongo-migrator/README.md):

- **Master and reference data** (vessel types, fuels, engines, fuel formulas, ports, vessels,
  reduction factors, annual CII) are written through the owning services' REST APIs as a platform
  administrator, so FLEET snapshots, outbox events and audit records flow exactly as in production.
  Registry particulars use the fleet service's own importer.
- **History** (AIS positions, fuel readings, legacy transhipment results) is written with direct SQL
  by the role `mongo_migrator`, enabled only for the migration, never through an outbox or the
  telemetry publication queue.
- Commands `plan` (dry run and review), `run` (idempotent, resumable, checkpoints and a ledger with
  fingerprints so records edited in v2 are not reverted without `--overwrite-v2-edits`), `verify`
  (must exit 0; conflicts signed off by the data owner) and reports. A shadow-mode top-up is
  `run --fresh --since <first run startedAt − 24 h>`.
- Cut-over: MVP read-only → final MongoDB backup and PostgreSQL snapshot → `run` → `verify` →
  post-migration checks → disable `mongo_migrator` → MVP stays read-only until sign-off, then the
  `legacy` profile is turned off. Daily CII, the transhipment queue and users are deliberately not
  migrated (recomputed or re-invited).

### Consequences

- Good: no historic alerts or event storms; projections stay consistent because master data takes
  the production path.
- Good: repeatable runs and a conflict report give the data owner control.
- Good: rollback is restoring the PostgreSQL snapshot taken right before the run.
- Bad: two write paths to maintain in the migrator (HTTP and SQL) and a temporary privileged role.
- Bad: derived data (daily CII, positions per minute) must be refreshed after the run.
- Bad: users must be invited again in v2 (passwords and roles are not migrated).

## Pros and cons of the other options

- **Dump/restore**: fast, but bypasses validation, outboxes and audit, and leaves projections empty.
- **Replay as events**: reuses the live paths, but triggers detectors and alerts for history and
  floods the streams.
- **Dual writes**: smooth transition, but changes the MVP deeply and doubles the failure modes.
