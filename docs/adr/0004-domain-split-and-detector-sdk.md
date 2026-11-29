# ADR-0004: Domain split and the Detector SDK

- Status: accepted
- Decided: 2026-11-21 (spec 1.1: safety, surveillance and geo split, Detector SDK); failover and
  resolution rules 2026-11-22 (spec 1.1.2, §18)
- Related: [ADR-0003](0003-nats-jetstream-outbox-and-consumers.md), [ADR-0007](0007-methodology-traceability.md),
  [ARCHITECTURE — Extension points](../ARCHITECTURE.md#extension-points)

## Context and problem statement

In the MVP, AIS processing, the pipeline Early Warning System, the navstatus anomaly and illegal
transhipment were mixed in the backend, partly in the frontend, and evaluated on demand. Spec 1.0 of
v2 had one `detection` service for all analytics. Safety (shared, navigational) and surveillance
(enforcement, reviewed by authorities) differ in audience, permissions and tenancy, and more
analytics are planned (grounding risk, anchor dragging, spoofing, TSS violations). Adding one must
not touch the AIS pipeline or require re-learning NATS, state handling and alerting every time.

## Decision drivers

- The AIS pipeline must stay a data pipeline: fast, simple, no domain rules.
- A new analytic should be one class plus its documentation.
- Uniform alerts (dedup, cooldown, escalation, resolution), metrics and configuration.
- Safe failover of in-memory detector state.

## Considered options

1. **Split by domain and build every movement analytic on a shared Detector SDK** (chosen).
2. One `detection` service (spec 1.0).
3. Detectors inside the AIS processor.
4. A stream-processing framework (e.g. Apache Flink) or SQL-only detection in PostGIS.

## Decision outcome

Chosen option 1. Services: `ais-pipeline` (AIS data only), `safety` (navigational safety: `ews`,
`collision`), `surveillance` (illegal activity: `transhipment`, `anomaly`, `dark`, `geofence`,
`fishing`), `geo` (zones and geofences), `emission` (CII and SEEMP), `telemetry`, `fleet`, `auth`,
`notification`. The **Detector SDK** (`@darmawanweb/ais-its-nest/analytics`) provides:

- the `Detector` interface (`id`, `domain`, `methodIds`, `alertTypes`, `configSchema`, `onPosition`,
  optional `onTick`, `onZoneChanged`, `onVesselChanged`, `onActivated` / `onDeactivated`) and
  `@RegisterDetector()` discovery;
- `DetectorRegistry`: `DETECTORS` selects the detectors per deployment, failures are isolated per
  detector, `<ID>_*` variables are validated with zod, metrics per detector;
- `VesselStateStore`, `TrackBuffer`, `PairSearch` (spatial grid), `ZoneIndex` (projection of `GEO`
  with geodesic helpers that agree with PostGIS), `FleetDirectory`;
- `AlertEmitter`: `AlertRaisedV1` with `dedupKey` and `methodId`, cooldown, escalation, and
  `alert.resolved.v1` published after the cooldown (a re-raise cancels it), persisted through the
  service's `AlertPersistence` hook;
- single active instance and failover (exclusive consumer, reload of open occurrences before the
  first position of a pin, ticks only on the active instance);
- `DetectorTestHarness` for unit tests without NATS.

Alert types live in the registry `ALERT_TYPES` of the contracts package (domain, default severity,
labels in Indonesian and English); consumers accept unknown future types.

### Consequences

- Good: a new analytic is one class, its alert type (contracts minor release) and its methodology
  entries; the inbox, rules, deliveries and the web app handle it without changes.
- Good: detectors scale by splitting `DETECTORS` over deployments (each with its own durable).
- Good: permissions and tenancy follow the domain (`safety:read` shared, `surveillance:review`
  for authorities).
- Bad: the kit is a coupling point; SDK changes ship as kit releases that every detector service
  adopts.
- Bad: in-memory state means one active instance per durable (failover, not throughput) and an
  activation reload on every takeover.
- Bad: safety and surveillance have similar structure (events tables, persistence hooks) that is
  duplicated per service.

## Pros and cons of the other options

- **One detection service**: fewer deployables, but mixes audiences, permissions and release
  cadence; one noisy detector affects all.
- **Detectors in the processor**: lowest latency, but couples ingest throughput to analytics and
  every analytic change redeploys the pipeline.
- **Flink / SQL detection**: powerful windowing or simple queries, but a new runtime to operate, or
  polling latency and awkward stateful patterns (CPA tracking, loitering, gaps).
