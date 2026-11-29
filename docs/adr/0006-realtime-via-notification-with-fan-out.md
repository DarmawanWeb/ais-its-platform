# ADR-0006: Realtime through the notification service with cross-instance fan-out

- Status: accepted
- Decided: 2026-11-20 (spec 1.0, §9); cross-instance alert fan-out 2026-11-22 (spec 1.1.2)
- Related: [ADR-0003](0003-nats-jetstream-outbox-and-consumers.md), [ARCHITECTURE — Realtime fan-out](../ARCHITECTURE.md#realtime-fan-out)

## Context and problem statement

The live map shows thousands of vessels moving every few seconds, coloured by their safety state;
alerts and CII updates must appear without reloading. Clients must only receive what their role and
organization may see, and the realtime tier must scale horizontally. Where does the browser connect,
and how does an event reach every client connected to any replica?

## Decision drivers

- One realtime endpoint with the same authentication as the REST API.
- Bandwidth proportional to the viewport, not to global traffic.
- Tenancy enforced server-side (rooms per user, organization and authority).
- Several replicas without a shared session store.

## Considered options

1. **Socket.IO at `/ws` in the notification service; ordered consumers per instance for live feeds,
   alert pushes fanned out over a core NATS subject** (chosen).
2. A WebSocket endpoint in each service.
3. Socket.IO with a Valkey (Redis) adapter.
4. Browsers connect to NATS directly (NATS WebSocket).
5. Polling the REST API.

## Decision outcome

Chosen option 1:

- Handshake `auth: { token }` with the access token; rooms `user:<id>`, `org:<orgId>`, `authority`;
  `viewport:set` joins the zoom-6 slippy tiles covering the bounding box (`tile:all` beyond 64);
  `vessel:subscribe` joins `vessel:<mmsi>`.
- Positions (`AIS_POSITION`), safety states (`SAFETY`) and CII (`EMISSION`) reach **every instance**
  through ordered (ephemeral) consumers and are batched per tile room every second (latest per
  vessel; `tile:all` every 5 s).
- Alerts are consumed **once** by the shared durable `notification-alerts`; the instance that changed
  an alert publishes `RealtimeAlertFanout { event, rooms, alert }` on the core subject
  `aisits.notification.realtime.v1`, and every instance (no queue group) emits it to its own sockets.
- Initial state comes from REST (`/api/v2/ais/latest`, `/api/v2/safety/vessels`, `/api/v2/alerts`);
  the inbox stays authoritative.

### Consequences

- Good: one endpoint and one authentication path; tenancy and roles applied in one place.
- Good: replicas scale without a shared adapter store; WebSocket clients need no sticky sessions
  (only long polling does).
- Good: viewport batching bounds the bandwidth per client.
- Bad: each instance processes the whole position feed, so CPU grows with traffic, not only with
  clients.
- Bad: the alert fan-out is best effort (core NATS): an instance briefly cut off from NATS misses
  pushes; clients refresh the inbox on reconnect.
- Bad: `tile:all` batches for continental viewports of busy areas can be large (no paging).

## Pros and cons of the other options

- **WebSocket per service**: no relay, but many connections per client and duplicated auth and
  tenancy logic.
- **Valkey adapter**: standard Socket.IO scaling, but another dependency in the hot path; the
  notification service uses no Valkey.
- **NATS in the browser**: minimal server code, but exposes the broker and cannot filter per tenant.
- **Polling**: simplest, but latency and load grow with clients.
