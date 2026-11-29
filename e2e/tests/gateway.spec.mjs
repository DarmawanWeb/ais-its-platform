// Every §12 route reaches its service, with a platform admin's access token.
import { expect, test } from '@playwright/test';

import { apiLogin } from './support.mjs';

/** One authenticated GET per backend of docs/PLATFORM_SPEC.md §12. */
const ROUTES = [
  ['auth', '/api/v2/me'],
  ['fleet', '/api/v2/vessel-types'],
  ['ais-ingestor', '/api/v2/ingest/status'],
  ['ais-processor', '/api/v2/ais/stats'],
  ['telemetry', '/api/v2/telemetry/devices'],
  ['emission', '/api/v2/reduction-factors'],
  ['surveillance', '/api/v2/surveillance/detectors'],
  ['notification', '/api/v2/alerts/unread-count'],
  ['geo', '/api/v2/zones'],
  ['safety', '/api/v2/safety/detectors'],
];

test.describe('gateway', () => {
  test('publishes the JWKS and blocks internal paths', async ({ request }) => {
    const jwks = await request.get('/.well-known/jwks.json');
    expect(jwks.status()).toBe(200);
    expect((await jwks.json()).keys.length).toBeGreaterThan(0);
    for (const path of ['/internal/x', '/metrics', '/docs', '/openapi.json']) {
      expect((await request.get(path)).status(), path).toBe(403);
    }
    expect((await request.get('/api/v2/me')).status()).toBe(401);
  });

  test('routes every service', async ({ request }) => {
    const token = await apiLogin(request);
    const headers = { authorization: `Bearer ${token}` };
    for (const [service, path] of ROUTES) {
      const response = await request.get(path, { headers });
      expect(
        response.status(),
        `${service} ${path}: ${await response.text()}`,
      ).toBe(200);
    }
  });

  test('serves reference data seeded by `pnpm stack:seed`', async ({
    request,
  }) => {
    const headers = { authorization: `Bearer ${await apiLogin(request)}` };
    const types = await (
      await request.get('/api/v2/vessel-types', { headers })
    ).json();
    expect(JSON.stringify(types)).toContain('bulk_carrier');
    const zones = await (
      await request.get('/api/v2/zones/geojson', { headers })
    ).json();
    expect(zones.features.length).toBeGreaterThan(0);
  });
});
