/**
 * Scenario 2 — tenancy (spec §8.5): organization B can neither see nor change
 * organization A's vessels (beyond the shared identity), zones, alert rules,
 * alerts and detector events, fuel readings, CII and SEEMP; AIS positions and
 * safety states stay shared; authorities and the platform admin see across
 * tenants where the spec says so.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import { ingestAll, track } from './support/ais.js';
import { createVessel, DIMENSIONS, type Vessel } from './support/fleet.js';
import { offset, squareAround } from './support/geo.js';
import { expectStatus } from './support/http.js';
import { eventually } from './support/wait.js';
import { useWorld } from './support/world.js';

const kit = useWorld(2);
const { world, as } = kit;
const UNKNOWN_ORG = world.orgs.a.id;

describe('scenario 2: tenancy between organizations A and B', () => {
  let vesselA: Vessel;
  let vesselB: Vessel;
  let zoneId: string;
  let ruleId: string;
  let alertId: string;

  beforeAll(async () => {
    vesselA = await createVessel(as.fleetManagerA, world, {
      mmsi: kit.mmsi(0),
      name: kit.name('Tenant A'),
    });
    vesselB = await createVessel(as.orgAdminB, world, {
      mmsi: kit.mmsi(1),
      name: kit.name('Tenant B'),
    });
    // A vessel under way that reports "at anchor": three mismatching positions
    // raise a navigational-status anomaly (an alert of A's vessel).
    await eventually(
      async () =>
        (
          await as.fleetManagerA.ok('/api/v2/telemetry/vessels', {
            pageSize: 100,
          })
        ).data.some((v: { mmsi: number }) => v.mmsi === vesselA.mmsi),
      { what: 'the FLEET projections' },
    );
    await ingestAll(
      world.aisIngestKey,
      track({
        mmsi: vesselA.mmsi,
        start: kit.area,
        from: new Date(Date.now() - 10 * 60_000),
        count: 5,
        stepS: 60,
        sogKn: 10,
        cogDeg: 0,
        navstatus: 1,
      }),
    );
    await ingestAll(
      world.aisIngestKey,
      track({
        mmsi: vesselB.mmsi,
        start: offset(kit.area, 0, 5000),
        from: new Date(Date.now() - 10 * 60_000),
        count: 5,
        stepS: 60,
        sogKn: 10,
        cogDeg: 0,
      }),
    );
  });

  it("vessels: B sees A's identity only and cannot change it", async () => {
    const seen = await as.orgAdminB.ok(`/api/v2/vessels/${vesselA.id}`);
    expect(seen.view).toBe('summary');
    expect(seen.annualVoyagePercentage).toBeUndefined();
    for (const [method, path, body] of [
      ['PATCH', `/api/v2/vessels/${vesselA.id}`, { name: 'taken over' }],
      // Valid bodies: the tenancy check follows the validation.
      ['PUT', `/api/v2/vessels/${vesselA.id}/dimensions`, DIMENSIONS],
      [
        'PUT',
        `/api/v2/vessels/${vesselA.id}/engines`,
        [{ engineId: world.reference.mainEngineId, role: 'main', quantity: 1 }],
      ],
      ['DELETE', `/api/v2/vessels/${vesselA.id}`, undefined],
    ] as const) {
      const response = await as.orgAdminB.request(
        method,
        path,
        body === undefined ? {} : { body },
      );
      expect(response.status, `${method} ${path}`).toBe(403);
    }
    const sneaky = await as.orgAdminB.post('/api/v2/vessels', {
      mmsi: kit.mmsi(2),
      name: kit.name('Planted'),
      annualVoyagePercentage: 50,
      typeId: world.reference.typeId,
      fuelId: world.reference.fuelId,
      dimensions: DIMENSIONS,
      orgId: UNKNOWN_ORG,
    });
    expect(sneaky.status).toBe(403);
    expect(['FORBIDDEN', 'PLATFORM_ADMIN_REQUIRED']).toContain(
      sneaky.body.code,
    );
    // Platform admins see the detail view of every tenant.
    expect((await as.superAdmin.ok(`/api/v2/vessels/${vesselA.id}`)).view).toBe(
      'detail',
    );
  });

  it("zones: A's organization zone is invisible and immutable for B, visible to authorities", async () => {
    zoneId = expectStatus(
      await as.orgAdminA.post('/api/v2/zones', {
        code: `tenancy-${world.runId}`,
        name: kit.name('Private zone'),
        kind: 'custom',
        alertOnEnter: false,
        geometry: squareAround(offset(kit.area, 20_000, 20_000), 500),
      }),
      201,
    ).body.id;
    expect((await as.viewerB.get(`/api/v2/zones/${zoneId}`)).status).toBe(404);
    expect(
      (await as.orgAdminB.patch(`/api/v2/zones/${zoneId}`, { name: 'mine' }))
        .status,
    ).toBe(404);
    expect((await as.orgAdminB.delete(`/api/v2/zones/${zoneId}`)).status).toBe(
      404,
    );
    const listB = await as.viewerB.ok('/api/v2/zones', {
      search: world.runId,
      pageSize: 100,
    });
    expect(listB.data.some((z: { id: string }) => z.id === zoneId)).toBe(false);
    const geojsonB = await as.viewerB.ok('/api/v2/zones/geojson', {
      global: false,
    });
    expect(
      geojsonB.features.some(
        (f: { id?: string; properties?: { id?: string } }) =>
          (f.id ?? f.properties?.id) === zoneId,
      ),
    ).toBe(false);
    expect((await as.viewerA.get(`/api/v2/zones/${zoneId}`)).status).toBe(200);
    expect((await as.authority.get(`/api/v2/zones/${zoneId}`)).status).toBe(
      200,
    );
    expect(
      (await as.orgAdminB.get('/api/v2/zones', { orgId: world.orgs.a.id }))
        .status,
    ).toBe(403);
  });

  it("alert rules: B cannot see or change A's rules", async () => {
    ruleId = expectStatus(
      await as.fleetManagerA.post('/api/v2/alert-rules', {
        name: kit.name('Private rule'),
        types: ['collision'],
        mmsi: [vesselA.mmsi],
        channels: [
          { type: 'email', target: `${world.runId}-rule@e2e.example.com` },
        ],
      }),
      201,
    ).body.id;
    expect(
      (await as.orgAdminB.get(`/api/v2/alert-rules/${ruleId}`)).status,
    ).toBe(404);
    expect(
      (
        await as.orgAdminB.patch(`/api/v2/alert-rules/${ruleId}`, {
          enabled: false,
        })
      ).status,
    ).toBe(404);
    expect(
      (await as.orgAdminB.delete(`/api/v2/alert-rules/${ruleId}`)).status,
    ).toBe(404);
    const rulesB = await as.orgAdminB.ok('/api/v2/alert-rules', {
      pageSize: 100,
    });
    expect(rulesB.data.some((r: { id: string }) => r.id === ruleId)).toBe(
      false,
    );
    expect((await as.orgAdminA.ok(`/api/v2/alert-rules/${ruleId}`)).orgId).toBe(
      world.orgs.a.id,
    );
  });

  it("alerts and detector events: only A, authorities and the platform admin see A's anomaly", async () => {
    const alert = await eventually(
      async () =>
        (
          await as.viewerA.ok('/api/v2/alerts', {
            mmsi: vesselA.mmsi,
            type: 'anomaly',
          })
        ).data[0],
      { what: "the anomaly alert of A's vessel" },
    );
    alertId = alert.id;
    expect(alert).toMatchObject({
      orgId: world.orgs.a.id,
      severity: 'info',
      domain: 'surveillance',
    });
    expect(
      (await as.viewerB.ok('/api/v2/alerts', { mmsi: vesselA.mmsi })).data,
    ).toEqual([]);
    expect((await as.viewerB.get(`/api/v2/alerts/${alertId}`)).status).toBe(
      404,
    );
    expect(
      (await as.orgAdminB.post(`/api/v2/alerts/${alertId}/ack`)).status,
    ).toBe(404);
    expect(
      (await as.orgAdminB.post(`/api/v2/alerts/${alertId}/resolve`)).status,
    ).toBe(404);
    expect((await as.authority.get(`/api/v2/alerts/${alertId}`)).status).toBe(
      200,
    );
    expect((await as.superAdmin.get(`/api/v2/alerts/${alertId}`)).status).toBe(
      200,
    );

    const event = (
      await as.viewerA.ok('/api/v2/surveillance/events', {
        mmsi: vesselA.mmsi,
        type: 'anomaly',
      })
    ).data[0];
    expect(event).toBeDefined();
    expect(
      (
        await as.viewerB.ok('/api/v2/surveillance/events', {
          mmsi: vesselA.mmsi,
        })
      ).data,
    ).toEqual([]);
    expect(
      (await as.viewerB.get(`/api/v2/surveillance/events/${event.id}`)).status,
    ).toBe(404);
    expect(
      (await as.authority.get(`/api/v2/surveillance/events/${event.id}`))
        .status,
    ).toBe(200);
    // B's own vessel raised nothing: B's inbox holds no alert of the run's vessels.
    expect(
      (await as.viewerB.ok('/api/v2/alerts', { mmsi: vesselB.mmsi })).data,
    ).toEqual([]);
  });

  it("fuel readings: B can neither read nor write A's telemetry", async () => {
    const time = new Date(Date.now() - 2 * 60_000).toISOString();
    expectStatus(
      await as.fleetManagerA.post('/api/v2/telemetry/readings', {
        mmsi: vesselA.mmsi,
        time,
        fuelMeTon: 0.1,
        fuelAeTon: 0.01,
      }),
      202,
    );
    expect(
      (
        await as.orgAdminB.post('/api/v2/telemetry/readings', {
          mmsi: vesselA.mmsi,
          time,
          fuelMeTon: 9,
          fuelAeTon: 9,
        })
      ).status,
    ).toBe(403);
    for (const path of ['readings', 'summary', 'status', 'devices']) {
      expect(
        (
          await as.orgAdminB.get(
            `/api/v2/telemetry/vessels/${vesselA.mmsi}/${path}`,
          )
        ).status,
        path,
      ).toBe(403);
    }
    const listB = await as.orgAdminB.ok('/api/v2/telemetry/vessels', {
      pageSize: 100,
    });
    expect(
      listB.data.some((v: { mmsi: number }) => v.mmsi === vesselA.mmsi),
    ).toBe(false);
    expect(
      (
        await as.orgAdminB.get('/api/v2/telemetry/devices', {
          orgId: world.orgs.a.id,
        })
      ).status,
    ).toBe(403);
  });

  it('CII and SEEMP are tenant-private', async () => {
    await eventually(
      async () =>
        (await as.viewerA.get(`/api/v2/cii/vessels/${vesselA.mmsi}/current`))
          .status === 200,
      {
        what: "A's CII",
      },
    );
    for (const path of [
      `/api/v2/cii/vessels/${vesselA.mmsi}/current`,
      `/api/v2/cii/vessels/${vesselA.mmsi}/daily`,
      `/api/v2/cii/vessels/${vesselA.mmsi}/annual`,
      `/api/v2/cii/vessels/${vesselA.mmsi}/segments`,
      `/api/v2/emission/vessels/${vesselA.mmsi}/dcs`,
      `/api/v2/seemp/vessels/${vesselA.mmsi}/recommendations`,
    ]) {
      expect((await as.viewerB.get(path)).status, path).toBe(403);
    }
    const fleetB = await as.viewerB.ok('/api/v2/cii/fleet/summary', {
      pageSize: 100,
    });
    expect(
      fleetB.items.some((i: { mmsi: number }) => i.mmsi === vesselA.mmsi),
    ).toBe(false);
    // `orgId` selects another fleet for platform admins only; others keep their own fleet.
    const asked = await as.viewerB.get('/api/v2/cii/fleet/summary', {
      orgId: world.orgs.a.id,
      pageSize: 100,
    });
    expect(
      asked.status === 403 ||
        !asked.body.items.some(
          (i: { mmsi: number }) => i.mmsi === vesselA.mmsi,
        ),
    ).toBe(true);
    const fleetAsAdmin = await as.superAdmin.ok('/api/v2/cii/fleet/summary', {
      orgId: world.orgs.a.id,
      pageSize: 100,
    });
    expect(
      fleetAsAdmin.items.some((i: { mmsi: number }) => i.mmsi === vesselA.mmsi),
    ).toBe(true);
  });

  it('AIS positions and safety states stay shared across tenants', async () => {
    expect(
      (await as.viewerB.ok(`/api/v2/ais/vessels/${vesselA.mmsi}/latest`)).mmsi,
    ).toBe(vesselA.mmsi);
    await eventually(
      async () =>
        (await as.viewerB.get(`/api/v2/safety/vessels/${vesselA.mmsi}`))
          .status === 200,
      {
        what: 'the shared safety state',
      },
    );
    expect((await as.orgAdminA.delete(`/api/v2/zones/${zoneId}`)).status).toBe(
      204,
    );
    expect(
      (await as.fleetManagerA.delete(`/api/v2/alert-rules/${ruleId}`)).status,
    ).toBe(204);
  });
});
