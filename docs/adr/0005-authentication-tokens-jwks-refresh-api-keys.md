# ADR-0005: Authentication with EdDSA access tokens, JWKS, rotating refresh tokens and API keys

- Status: accepted
- Decided: 2026-11-20 (spec 1.0, §8, §13.1); API key rotation with a grace period and expiry in
  auth 0.2.0 (2026-11-26)
- Related: [ADR-0008](0008-traefik-gateway.md), [ARCHITECTURE — Identity](../ARCHITECTURE.md#identity-permissions-and-tenancy),
  [RUNBOOK — key rotation](../RUNBOOK.md#rotasi-kunci--key-rotation)

## Context and problem statement

The MVP had no real authentication. v2 serves several organizations (shipping companies,
authorities, research) with five roles, machine clients (AIS pushers, fuel meters, partners) and ten
backend processes that must authorize every request without calling a central service each time.
Browser sessions must survive reloads without exposing long-lived credentials to scripts.

## Decision drivers

- Local verification in every service (no per-request round trip).
- Revocable long-lived sessions with theft detection.
- Machine credentials with scopes, shown once, rotatable without downtime.
- Works offline in development; no external identity provider required.

## Considered options

1. **Own auth service: EdDSA JWT access tokens + JWKS, opaque rotating refresh cookie, hashed API
   keys with introspection** (chosen).
2. An external identity provider (Keycloak, Auth0, Cognito).
3. Opaque session tokens introspected on every request.
4. HS256 tokens with a shared secret.

## Decision outcome

Chosen option 1, implemented by `auth` and the kit's `./auth` module:

- **Access token**: EdDSA (Ed25519) JWT with `kid`, 15 minutes, claims `sub`, `sid`, `org` (active
  organization), `roles`, `email`, `name`, `iss = ais-its-auth`, `aud = ais-its-api`. Public keys at
  `GET /.well-known/jwks.json` (active and retiring keys); services cache the remote JWKS and refetch
  on an unknown `kid`. Signing keys are generated at first boot, stored encrypted (AES-256-GCM,
  `KEY_ENCRYPTION_SECRET`) and rotated with `POST /api/v2/auth/keys/rotate`.
- **Refresh token**: opaque 256-bit value in the cookie `aisits_rt` (`HttpOnly`, `Secure`,
  `SameSite=Strict`, `Path=/api/v2/auth`, 30 days), stored as SHA-256 with a family id (the session);
  rotated on every refresh; presenting a used token revokes the whole family (reuse detection).
- **Passwords and MFA**: argon2id, TOTP MFA, login throttling per e-mail and per IP in Valkey,
  generic `INVALID_CREDENTIALS`.
- **API keys**: `sk_<10-char id>_<32-char secret>`, stored as SHA-256, shown once, scopes
  `ais:ingest`, `telemetry:ingest`, `ais:read`; accepted only on routes marked `@AllowApiKey`;
  verified through `POST /internal/api-keys/introspect` and cached 60 s; rotation keeps the replaced
  secret valid for a grace period; optional expiry.
- **Service-to-service**: `/internal/*` routes require `X-Internal-Token` (constant-time compare) and
  are blocked at the gateway.
- **Authorization**: the kit's global default-deny guard, `@RequirePermissions` from the contracts'
  `ROLE_PERMISSIONS`, tenancy helpers (`assertOrgAccess`), platform-wide operations for
  `super_admin` only. Services never trust the gateway for authentication; the gateway's
  `forwardAuth` (`GET /api/v2/auth/verify`) only protects components without their own
  authentication (Martin tiles, the MVP API).

### Consequences

- Good: no per-request dependency on auth; a stolen refresh cookie is detected on reuse; keys and
  MFA secrets are encrypted at rest.
- Good: machine clients get least-privilege scopes and zero-downtime rotation.
- Bad: an access token stays valid until it expires (≤ 15 min) after logout or role change; a
  revoked API key may pass for up to 60 s (introspection cache).
- Bad: losing `KEY_ENCRYPTION_SECRET` invalidates the stored signing keys and MFA secrets
  (procedure in the auth README); it must be backed up in the secret manager.
- Bad: the platform owns identity features (invitations, reset, MFA) instead of delegating them.

## Pros and cons of the other options

- **External IdP**: standard features (SSO, federation), but another critical system to run, harder
  offline development and multi-tenant role mapping in two places.
- **Opaque tokens introspected per request**: instant revocation, but every request depends on
  auth's latency and availability.
- **HS256**: simple, but every service holding the secret could mint tokens.
