# ais-its-platform-e2e

End-to-end tests of a running AIS Maritime Intelligence stack (docs/PLATFORM_SPEC.md §16):

- `api/` — the backend scenarios (vitest, TypeScript): identity and roles, tenancy, fleet
  projections, AIS ingest and realtime, telemetry / CII / SEEMP, geo, the safety and
  surveillance detectors with their resolutions, notification channels, methodology. Every call
  goes through the gateway, the realtime socket, the ingestor's socket and upstream paths, MQTT
  and Mailpit's API.
- `tests/` — the Playwright smoke tests of the gateway and a first sign-in.
- `ui/` — the web app against the real services, per role and feature (Playwright): role
  walkthrough with the permission matrix, live map and track, alerts raised, acknowledged and
  resolved live by the detectors, vessel detail, telemetry and CII figures with their method
  sources, zones editor, alert rules delivering e-mail, administration (organizations,
  invitations accepted in the browser, API keys), profile and session renewal, both languages
  and themes. Documentation screenshots land in `ui/screenshots/`.

```bash
pnpm stack:up -- --e2e     # from the repository root: stack mode with the e2e overlay
pnpm e2e                   # both parts (API scenarios, then Playwright)
pnpm e2e:api               # API scenarios only
pnpm e2e:ui                # Playwright only (smoke + ui/)
```

Each run (API scenarios and `ui/` separately) provisions its own organizations, users (one per
role), API key, MMSIs and sea areas, so it repeats on a stack that already holds data. Configuration (`E2E_*` variables), the e2e
overlay of the stack and what each scenario proves: [`infra/README.md`](../infra/README.md),
"End-to-end tests".
