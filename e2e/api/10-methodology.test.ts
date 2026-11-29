/**
 * Scenario 10 — methodology traceability (spec §17): the methodology endpoint
 * of every service lists catalogued method ids with the references of
 * docs/references/methods.json, each documented in docs/METHODOLOGY.md, and
 * covers the catalogue methods the service implements; the detectors'
 * method ids are among their service's methods.
 */
import { describe, expect, it } from 'vitest';

import {
  catalogMethods,
  catalogReferenceIds,
  documented,
  expectedReferenceIds,
  methodById,
} from './support/catalog.js';
import { useWorld } from './support/world.js';

const kit = useWorld(10);

/** Service → its methodology route (spec §12 prefixes). */
const ENDPOINTS: Record<string, string> = {
  auth: '/api/v2/auth/methodology',
  fleet: '/api/v2/fleet/methodology',
  'ais-pipeline': '/api/v2/ais/methodology',
  telemetry: '/api/v2/telemetry/methodology',
  emission: '/api/v2/emission/methodology',
  geo: '/api/v2/zones/methodology',
  safety: '/api/v2/safety/methodology',
  surveillance: '/api/v2/surveillance/methodology',
  notification: '/api/v2/notifications/methodology',
};

/**
 * Catalogue methods whose implementation tags are documented as pending
 * (docs/METHODOLOGY.md §21: the 12 `security.*` methods of auth arrive with
 * auth's upgrade to contracts 0.4.1 / nest 0.3.1).
 */
const PENDING: Record<string, string> = {
  auth: 'METHODOLOGY.md §21 (security.* tags pending)',
};

interface MethodSummary {
  readonly id: string;
  readonly catalogued: boolean;
  readonly status: string | null;
  readonly references: readonly { readonly id: string }[];
}

describe('scenario 10: methodology endpoints match the catalogue', () => {
  for (const [service, path] of Object.entries(ENDPOINTS)) {
    it(`${service}: ${path}`, async () => {
      const body = await kit.as.viewerA.ok<{
        service: string;
        methods: MethodSummary[];
      }>(path);
      for (const method of body.methods) {
        const entry = methodById.get(method.id);
        expect(
          entry,
          `${service} lists ${method.id}, unknown to methods.json`,
        ).toBeDefined();
        expect(method.catalogued, method.id).toBe(true);
        expect(method.status, method.id).toBe(entry!.status);
        expect(
          documented(method.id),
          `${method.id} has no anchor in METHODOLOGY.md`,
        ).toBe(true);
        expect(
          method.references.map((r) => r.id).sort(),
          `${service} ${method.id}: references`,
        ).toEqual(expectedReferenceIds(entry!));
        for (const reference of method.references) {
          expect(
            catalogReferenceIds.has(reference.id),
            `${method.id} cites unknown ${reference.id}`,
          ).toBe(true);
        }
      }
      const listed = new Set(body.methods.map((m) => m.id));
      const owned = catalogMethods
        .filter(
          (m) =>
            m.implementedBy?.service === service && m.status === 'implemented',
        )
        .map((m) => m.id);
      const missing = owned.filter((id) => !listed.has(id));
      if (PENDING[service] !== undefined) {
        // Documented gap: report it without failing until the owner ships it.
        if (missing.length > 0)
          console.warn(
            `${service}: ${missing.length} catalogue methods not listed yet — ${PENDING[service]}`,
          );
        return;
      }
      expect(
        missing,
        `${service} implements these catalogue methods but does not list them`,
      ).toEqual([]);
    });
  }

  it('detectors name only methods of their service', async () => {
    for (const [service, route] of [
      ['safety', '/api/v2/safety/detectors'],
      ['surveillance', '/api/v2/surveillance/detectors'],
    ] as const) {
      const detectors =
        await kit.as.authority.ok<{ id: string; methodIds: string[] }[]>(route);
      const methods = await kit.as.authority.ok<{ methods: MethodSummary[] }>(
        ENDPOINTS[service]!,
      );
      const listed = new Set(methods.methods.map((m) => m.id));
      expect(detectors.length).toBeGreaterThan(0);
      for (const detector of detectors) {
        for (const id of detector.methodIds) {
          expect(
            listed.has(id),
            `${service} detector ${detector.id} uses ${id}, not in its methodology`,
          ).toBe(true);
        }
      }
    }
  });

  it('emission methodology carries the Z table, vessel types and the weather attribution', async () => {
    const body = await kit.as.viewerA.ok<Record<string, any>>(
      ENDPOINTS.emission!,
    );
    expect(JSON.stringify(body.attribution)).toMatch(/Open-Meteo/);
    expect(body.reductionFactors.length).toBeGreaterThan(0);
    // The types of the vessels in emission's FLEET projection (scenario 3 checks a new one appears).
    expect(Array.isArray(body.vesselTypes)).toBe(true);
  });
});
