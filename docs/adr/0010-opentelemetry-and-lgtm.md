# ADR-0010: Observability with OpenTelemetry traces, Prometheus metrics and Grafana LGTM

- Status: accepted
- Decided: 2026-11-20 (spec 1.0, §10); traces-only OTLP pipeline on the trace SDK with kit 0.3
  (2026-11-22)
- Related: [ARCHITECTURE — Observability](../ARCHITECTURE.md#observability), [RUNBOOK — observability](../RUNBOOK.md#observabilitas--observability)

## Context and problem statement

A position passes through the ingestor, NATS, the processor, the outbox relay, NATS again, three
analytics services and the notification service before an alert reaches a browser, an e-mail or a
webhook. Operators must see rates, errors, latencies, consumer lag and detector activity, and follow
one report across processes — locally on a laptop and in production with any vendor.

## Decision drivers

- Vendor-neutral instrumentation, the same in every service (kit).
- Trace context across HTTP and NATS.
- Low overhead and small images.
- A one-container local stack with dashboards.

## Considered options

1. **pino JSON logs, Prometheus metrics at `/metrics`, OpenTelemetry traces over OTLP/HTTP; Grafana
   LGTM locally** (chosen).
2. OpenTelemetry for traces, metrics and logs (OTLP push for everything).
3. A vendor agent (Datadog, New Relic) or the Elastic stack.

## Decision outcome

Chosen option 1:

- **Logs**: pino JSON with `service`, `version`, `requestId`, `traceId` and the principal id; a
  redaction list for secrets; sanitized database errors.
- **Metrics**: `prom-client` at `GET /metrics` with the prefix `aisits_` — HTTP RED, event
  (published, consumed by outcome, invalid, handler duration, consumer activations), outbox, detector
  and domain metrics.
- **Traces**: OpenTelemetry trace SDK (not `sdk-node`), OTLP/HTTP when
  `OTEL_EXPORTER_OTLP_ENDPOINT` is set, instrumentations `http`, `undici`, `pg`, `ioredis` and
  Fastify; context in HTTP headers, NATS headers and the envelope `traceparent`. Standard `OTEL_*`
  variables are honoured.
- **Local**: `grafana/otel-lgtm` (Grafana, Prometheus, Tempo, Loki, collector) scrapes every process
  and the gateway; the dashboard JSON lives in
  [`infra/observability/grafana/dashboards`](../../infra/observability/grafana/dashboards/aisits-overview.json).
- **Production**: any OpenTelemetry collector scraping the Pods' `prometheus.io/*` annotations and
  receiving OTLP; the dashboard works with any Prometheus data source.

### Consequences

- Good: one trace follows an AIS report to its alert delivery; metrics are standard Prometheus.
- Good: dropping `sdk-node` removed about 20 MB of gRPC/protobuf exporters from every image.
- Bad: metrics are pulled, so production needs scrape configuration; OTLP metrics and logs are not
  exported by the services.
- Bad: alerting rules are not shipped yet; the [runbook](../RUNBOOK.md#observabilitas--observability)
  lists the recommended expressions.

## Pros and cons of the other options

- **OTLP for everything**: one protocol, but heavier SDKs and immature log bridges at decision time;
  Prometheus scraping is simpler to operate.
- **Vendor agents / Elastic**: turnkey dashboards, but lock-in, cost and no offline development.
