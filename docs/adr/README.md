# Architecture Decision Records

Decisions that shape AIS Maritime Intelligence v2, recorded in the
[MADR](https://adr.github.io/madr/) format: context, decision drivers, considered options, the
decision and its consequences. The normative rules that follow from them are in
[`PLATFORM_SPEC.md`](../PLATFORM_SPEC.md); the resulting structure in
[`ARCHITECTURE.md`](../ARCHITECTURE.md).

| ADR                                                               | Decision                                                                                     | Status   |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------- |
| [0001](0001-multi-repo-with-central-repository.md)                | Multi-repo with a central repository and submodules, one pnpm workspace                      | accepted |
| [0002](0002-postgresql-timescaledb-postgis-schema-per-service.md) | PostgreSQL + TimescaleDB + PostGIS, one schema and login role per service                    | accepted |
| [0003](0003-nats-jetstream-outbox-and-consumers.md)               | NATS JetStream with a transactional outbox and durable, ordered and exclusive consumers      | accepted |
| [0004](0004-domain-split-and-detector-sdk.md)                     | Domain split (AIS pipeline carries data only) and the Detector SDK                           | accepted |
| [0005](0005-authentication-tokens-jwks-refresh-api-keys.md)       | Authentication: EdDSA access tokens, JWKS, rotating refresh tokens, API keys                 | accepted |
| [0006](0006-realtime-via-notification-with-fan-out.md)            | Realtime through the notification service with cross-instance fan-out                        | accepted |
| [0007](0007-methodology-traceability.md)                          | Methodology traceability: every formula with its references                                  | accepted |
| [0008](0008-traefik-gateway.md)                                   | Traefik as the gateway                                                                       | accepted |
| [0009](0009-drizzle-and-forward-only-sql-migrations.md)           | drizzle for queries, forward-only SQL migrations for the schema                              | accepted |
| [0010](0010-opentelemetry-and-lgtm.md)                            | Observability with OpenTelemetry traces, Prometheus metrics and Grafana LGTM                 | accepted |
| [0011](0011-mongodb-migration-strategy.md)                        | MongoDB → v2 migration: APIs for master data, direct SQL for history, read-only MVP cut-over | accepted |

New records take the next number, start as `proposed` and change status (`accepted`, `superseded by
NNNN`, `deprecated`) instead of being rewritten. The records were written down on 2026-11-29; the
date of each decision is the spec version that introduced it.
