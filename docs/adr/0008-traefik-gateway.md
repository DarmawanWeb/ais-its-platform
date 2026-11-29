# ADR-0008: Traefik as the gateway

- Status: accepted
- Decided: 2026-11-20 (spec 1.0, §12)
- Related: [ADR-0005](0005-authentication-tokens-jwks-refresh-api-keys.md), [API.md](../API.md),
  [`infra/traefik/dynamic/routes.yml`](../../infra/traefik/dynamic/routes.yml)

## Context and problem statement

Browsers, pushers and devices need one origin for the web app, ten backend processes, the realtime
socket, vector tiles and the MVP API during the migration. Internal endpoints (`/internal`,
`/metrics`, `/docs`, `/openapi.json`) must never be reachable from outside. The same routing has to
work in dev mode (services on the host), stack mode (containers) and Kubernetes.

## Decision drivers

- One route table for every environment, tested end to end.
- WebSocket and Socket.IO long polling support.
- Rate limits for anonymous credential endpoints.
- Protection for components without their own authentication (Martin, the MVP API).
- Native Kubernetes integration (CRDs) and Docker friendliness.

## Considered options

1. **Traefik v3** with a file-provider route table and a Helm IngressRoute (chosen).
2. NGINX (or Kubernetes ingress-nginx).
3. Envoy / an API gateway with JWT validation (Kong, Tyk).
4. A backend-for-frontend service.

## Decision outcome

Chosen option 1:

- One router per prefix row of spec §12 in [`routes.yml`](../../infra/traefik/dynamic/routes.yml),
  rendered as a Go template: `AISITS_GATEWAY_UPSTREAMS=host` (dev mode) or `stack` (containers);
  production uses the same routers from the Helm values (`gateway.routes`) as an IngressRoute on
  `websecure` with TLS and HSTS.
- A `blocked` router (priority 1000) answers 403 for `/internal`, `/metrics`, `/docs`,
  `/openapi.json`; sub-routers (priority 300) add per-IP rate limits for login, password and MFA
  endpoints (`auth-rate-limit`) and for refresh/logout/verify (`session-rate-limit`); the web SPA is
  the catch-all (priority 1) and is not access-logged (reset and invitation links).
- `forwardAuth` to `GET /api/v2/auth/verify` protects `/tiles` (Martin) and `/api/v1` (MVP API, with
  spoofed identity headers stripped). Every other backend authenticates requests itself.
- Security headers and compression on every router; [`infra/scripts/routes-test.sh`](../../infra/scripts/routes-test.sh)
  checks the table end to end; [`API.md`](../API.md) maps every OpenAPI operation to its router.

### Consequences

- Good: identical routing in all modes; adding a prefix is one rule (and the Helm values and the
  routes test).
- Good: internal endpoints are unreachable by construction; the gateway is not a trust boundary for
  authentication.
- Bad: a service's new route prefix must be added to the gateway before the endpoint ships
  (spec §12); [`API.md`](../API.md) flags operations that fall through to the web app.
- Bad: rate limits are per client IP and depend on `forwardedHeaders.trustedIPs` behind a load
  balancer; per-account throttling stays in auth.

## Pros and cons of the other options

- **NGINX**: ubiquitous and fast, but configuration reloads, no CRDs of its own, and templating two
  modes is clumsier.
- **Envoy / Kong**: rich policies and JWT validation, but heavier to run, and validating tokens at
  the edge would duplicate the services' own checks.
- **BFF**: tailored API for the web, but another service in the hot path and a second API surface.
