# ADR-0003: NATS JetStream with a transactional outbox and durable, ordered and exclusive consumers

- Status: accepted
- Decided: 2026-11-20 (spec 1.0, §7); exclusive consumers and the per-key outbox relay with contracts
  0.4 / kit 0.3 (spec 1.1.2, 2026-11-22)
- Related: [ADR-0004](0004-domain-split-and-detector-sdk.md), [ADR-0006](0006-realtime-via-notification-with-fan-out.md),
  [EVENTS.md](../EVENTS.md), [ARCHITECTURE — Events](../ARCHITECTURE.md#events-and-the-transactional-outbox)

## Context and problem statement

Positions arrive continuously and must reach the processor, three analytics services and the
realtime gateway; vessel and zone changes must keep projections in five services consistent; alerts
must be delivered at least once; recomputations need to replay a time range; fuel meters speak MQTT.
Services must stay decoupled and independently deployable. Which messaging backbone and which
delivery guarantees?

## Decision drivers

- Persistent streams with replay, per-subject ordering and deduplication.
- "Latest snapshot per entity" streams to rebuild projections.
- No lost or phantom events when a database write and a publish disagree.
- Stateful detectors need exactly one active consumer with fast failover.
- MQTT for devices without another broker; light operations.

## Considered options

1. **NATS JetStream + transactional outbox + durable/ordered/exclusive consumers** (chosen).
2. Apache Kafka (+ Debezium CDC instead of an outbox).
3. RabbitMQ.
4. Redis/Valkey Streams.
5. Synchronous HTTP between services.

## Decision outcome

Chosen option 1, with everything declared in `@darmawanweb/ais-its-contracts` and implemented once
in the kit:

- **Envelope and schemas**: `{ id, type, source, time, subject?, traceparent?, data }`, zod payload
  schemas, AsyncAPI generated from the contracts; `Nats-Msg-Id` = event id (2 min dedup window).
- **Streams** (`AIS_RAW`, `AIS_POSITION`, `FUEL`, `FLEET`, `GEO`, `SAFETY`, `EMISSION`, `ALERTS`,
  `NOTIFY`, `AUDIT`, `DLQ`) are ensured by their producers; `FLEET`, `GEO` and `SAFETY` keep one
  message per subject (latest snapshot / state).
- **Durable consumers** (explicit ack) are ensured by their services: validation (invalid →
  `term`), unknown types acknowledged, idempotent handlers, `nak` with exponential backoff, and
  after `max_deliver` = 10 a copy to `dlq.<stream>.<consumer>` with `Ais-Its-Dlq-*` headers.
- **Transactional outbox** for events that feed other services' state (fleet and geo snapshots,
  recorded positions, security-relevant audit records): the event row commits with the change; every
  replica relays **per entity key** (`FOR UPDATE SKIP LOCKED`), so one failing key waits with backoff
  while the others flow; unpublishable rows are parked.
- **Exclusive consumers** for stateful processing (`ais-processor`, `safety-positions`,
  `surveillance-positions`): NATS ≥ 2.11 priority group `pinned_client`; one active replica, hot
  standbys, pin released on graceful stop, takeover after the pinned TTL on a crash.
- **Ordered (ephemeral) consumers** where every instance needs every message (notification's live
  feeds), **core subjects** for MQTT telemetry (queue group) and the realtime alert fan-out
  (every instance).
- `max_payload` ≥ 4 MB on the servers (zone snapshots of large geofences); the kit refuses larger
  messages (`EventTooLargeError`).

### Consequences

- Good: one small broker provides streams, compacted snapshots, replay (`StreamReplayer` for the
  emission recomputation), MQTT and core pub/sub.
- Good: at-least-once delivery with idempotent handlers and per-subject order; outbox rows make
  "written but not announced" impossible.
- Good: consumers can be added without touching producers (new durable on an existing stream).
- Bad: NATS ≥ 2.11 is required for exclusive consumers; exclusive replicas give failover, not
  throughput (split detectors over deployments for load).
- Bad: every producer with an outbox owns a table, a relay and its metrics.
- Bad: core subjects are best effort (no persistence); the realtime alert fan-out relies on the inbox
  as the source of truth.
- Bad: dead letters need an operator (see the [runbook](../RUNBOOK.md#dead-letter-dan-replay--dead-letters-and-replay)).

## Pros and cons of the other options

- **Kafka + CDC**: strong ordering and ecosystem, but heavy to operate (brokers, controllers,
  Connect), no MQTT, and partition counts fixed up front.
- **RabbitMQ**: mature routing, but queues are not a replayable log and snapshots per entity need
  extra stores.
- **Valkey Streams**: simple, but durability depends on persistence settings and consumer groups
  have no pinned/failover semantics.
- **HTTP calls**: simple to start, but temporal coupling, no replay, and fan-out to many consumers
  becomes the producer's problem.
