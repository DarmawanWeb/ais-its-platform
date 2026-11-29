/**
 * Scenario 3 — fleet master data (fleet README): reference data, a vessel per
 * organization, and the FLEET snapshot reaching every service that projects
 * it (ais-processor, safety, telemetry, emission), proven through their APIs:
 * creation, a rename and a deletion (tombstone).
 */
import { describe, expect, it } from 'vitest';

import { ingestAll, track } from './support/ais.js';
import { config } from './support/config.js';
import { createVessel, DIMENSIONS, type Vessel } from './support/fleet.js';
import { describe as show, expectStatus } from './support/http.js';
import { eventually } from './support/wait.js';
import { useWorld } from './support/world.js';

const kit = useWorld(3);
const { world, as } = kit;

describe('scenario 3: fleet master data and the FLEET projections', () => {
  let vesselA: Vessel;
  let vesselB: Vessel;
  let doomed: Vessel;

  it('serves the seeded reference data and lets only the platform admin write it', async () => {
    const types = await as.viewerA.ok('/api/v2/vessel-types', {
      pageSize: 100,
    });
    expect(
      types.data.find((t: { code: string }) => t.code === 'bulk_carrier'),
    ).toMatchObject({ capacityUnit: 'DWT' });
    const fuels = await as.viewerA.ok('/api/v2/fuels', { pageSize: 100 });
    const hfo = fuels.data.find(
      (f: { code: string }) => f.code === 'heavy_fuel_oil',
    );
    expect(hfo.conversionFactor).toBeCloseTo(3.114, 3);
    const engines = await as.viewerA.ok('/api/v2/engines', { kind: 'main' });
    expect(engines.data.map((e: { id: string }) => e.id)).toContain(
      world.reference.mainEngineId,
    );
    // Tenants never see the cross-tenant usage counts.
    expect(types.data[0].vesselCount).toBeUndefined();

    const code = `E2E${world.runId.slice(-6).toUpperCase()}`;
    const port = {
      name: kit.name('port'),
      code,
      location: { type: 'Point', coordinates: [kit.area.lon, kit.area.lat] },
    };
    expect((await as.orgAdminA.post('/api/v2/ports', port)).status).toBe(403);
    const created = expectStatus(
      await as.superAdmin.post('/api/v2/ports', port),
      201,
    ).body;
    expect((await as.superAdmin.post('/api/v2/ports', port)).body.code).toBe(
      'CODE_ALREADY_EXISTS',
    );
    const near = await as.viewerA.ok('/api/v2/ports', {
      bbox: [
        kit.area.lon - 0.01,
        kit.area.lat - 0.01,
        kit.area.lon + 0.01,
        kit.area.lat + 0.01,
      ].join(','),
    });
    expect(near.data.map((p: { id: string }) => p.id)).toContain(created.id);
    expect(
      (await as.superAdmin.delete(`/api/v2/ports/${created.id}`)).status,
    ).toBe(204);

    const valid = await as.viewerA.post('/api/v2/fuel-formulas/validate', {
      formula: '0.05 * speedKnot ^ 2 + 1',
    });
    expect(valid.body).toEqual({ valid: true, problem: null });
    const unsafe = await as.viewerA.post('/api/v2/fuel-formulas/validate', {
      formula: 'process.exit(1)',
    });
    expect(unsafe.body.valid).toBe(false);
    expect(unsafe.body.problem.code).toBe('UNKNOWN_IDENTIFIER');
  });

  it('creates a vessel in each organization; others see the identity only', async () => {
    vesselA = await createVessel(as.fleetManagerA, world, {
      mmsi: kit.mmsi(0),
      name: kit.name('Fleet A'),
    });
    vesselB = await createVessel(as.orgAdminB, world, {
      mmsi: kit.mmsi(1),
      name: kit.name('Fleet B'),
    });
    doomed = await createVessel(as.orgAdminA, world, {
      mmsi: kit.mmsi(2),
      name: kit.name('Doomed'),
    });
    expect(vesselA).toMatchObject({
      view: 'detail',
      orgId: world.orgs.a.id,
      mmsi: kit.mmsi(0),
    });
    expect((vesselA as any).dimensions.capacity).toBe(DIMENSIONS.capacity);

    const duplicate = await as.orgAdminB.post('/api/v2/vessels', {
      mmsi: kit.mmsi(0),
      name: kit.name('Duplicate'),
      annualVoyagePercentage: 50,
      typeId: world.reference.typeId,
      fuelId: world.reference.fuelId,
      dimensions: DIMENSIONS,
    });
    expect(duplicate.status, show(duplicate)).toBe(409);
    expect(duplicate.body.code).toBe('MMSI_ALREADY_EXISTS');

    const seenByB = await as.viewerB.ok(
      `/api/v2/vessels/by-mmsi/${kit.mmsi(0)}`,
    );
    expect(seenByB.view).toBe('summary');
    expect(seenByB.name).toBe(vesselA.name);
    expect(seenByB.dimensions).toBeUndefined();
    expect(seenByB.engines).toBeUndefined();

    const batch = await as.viewerA.ok('/api/v2/vessels', {
      mmsi: [kit.mmsi(0), kit.mmsi(1)],
      pageSize: 10,
    });
    const views = Object.fromEntries(
      batch.data.map((v: Vessel) => [v.mmsi, v.view]),
    );
    expect(views).toEqual({
      [kit.mmsi(0)]: 'detail',
      [kit.mmsi(1)]: 'summary',
    });
  });

  it('stores a vessel photo in object storage and hands out a presigned URL', async () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    );
    const upload = async (token: string, bytes: Buffer, type: string) => {
      const form = new FormData();
      form.set(
        'file',
        new Blob([new Uint8Array(bytes)], { type }),
        'photo.png',
      );
      return fetch(`${config.baseUrl}/api/v2/vessels/${vesselA.id}/photo`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: form,
      });
    };
    expect((await upload(as.orgAdminB.token!, png, 'image/png')).status).toBe(
      403,
    );
    expect(
      (
        await upload(
          as.fleetManagerA.token!,
          Buffer.from('not an image'),
          'image/png',
        )
      ).status,
    ).toBe(415);
    const response = await upload(as.fleetManagerA.token!, png, 'image/png');
    expect(response.status).toBe(201);
    const detail = (await response.json()) as { photoUrl: string };
    expect(detail.photoUrl).toMatch(/^https?:\/\//);
    const photo = await fetch(detail.photoUrl);
    expect(photo.status, detail.photoUrl).toBe(200);
    expect(Buffer.from(await photo.arrayBuffer()).equals(png)).toBe(true);
    // Every tenant sees the photo of the shared identity.
    expect(
      (await as.viewerB.ok(`/api/v2/vessels/${vesselA.id}`)).photoUrl,
    ).toMatch(/^https?:\/\//);
    expect(
      (await as.fleetManagerA.delete(`/api/v2/vessels/${vesselA.id}/photo`))
        .status,
    ).toBe(204);
    expect(
      (await as.viewerA.ok(`/api/v2/vessels/${vesselA.id}`)).photoUrl,
    ).toBeNull();
  });

  it('ais-processor, safety, telemetry and emission project the snapshots', async () => {
    const fixes = [vesselA, vesselB, doomed].flatMap((vessel, i) =>
      track({
        mmsi: vessel.mmsi,
        start: { lat: kit.area.lat + i * 0.01, lon: kit.area.lon },
        from: new Date(Date.now() - 4 * 60_000),
        count: 3,
        stepS: 60,
        sogKn: 9,
        cogDeg: 90,
      }),
    );
    await ingestAll(world.aisIngestKey, fixes);

    // ais-processor: vessel_refs (fleet → AIS latest identity).
    await eventually(
      async () => {
        const latest = await as.viewerB.ok(
          `/api/v2/ais/vessels/${vesselA.mmsi}/latest`,
        );
        return (
          latest.vessel?.id === vesselA.id &&
          latest.vessel.name === vesselA.name &&
          latest.vessel.typeCode === 'bulk_carrier'
        );
      },
      { what: 'ais-processor to show the fleet identity' },
    );
    // safety: vessels projection (identity of the safety state).
    await eventually(
      async () =>
        (await as.viewerB.get(`/api/v2/safety/vessels/${vesselA.mmsi}`)).body
          ?.vessel?.id === vesselA.id,
      { what: 'safety to show the fleet identity' },
    );
    // telemetry: the organization's vessels.
    await eventually(
      async () => {
        const list = await as.fleetManagerA.ok('/api/v2/telemetry/vessels', {
          pageSize: 100,
        });
        return (
          list.data.some((v: { mmsi: number }) => v.mmsi === vesselA.mmsi) &&
          !list.data.some((v: { mmsi: number }) => v.mmsi === vesselB.mmsi)
        );
      },
      { what: 'telemetry to list the vessel of organization A only' },
    );
    // emission: the organization's fleet and the types of the projected vessels.
    await eventually(
      async () => {
        const fleet = await as.viewerA.ok('/api/v2/cii/fleet/summary', {
          pageSize: 100,
        });
        return fleet.items.some(
          (item: { mmsi: number }) => item.mmsi === vesselA.mmsi,
        );
      },
      { what: 'emission to list the vessel in the fleet summary' },
    );
    const methodology = await as.viewerA.ok('/api/v2/emission/methodology');
    expect(JSON.stringify(methodology.vesselTypes)).toContain('bulk_carrier');
  });

  it('a rename reaches the projections', async () => {
    const renamed = kit.name('Fleet A renamed');
    expectStatus(
      await as.fleetManagerA.patch(`/api/v2/vessels/${vesselA.id}`, {
        name: renamed,
      }),
      200,
    );
    expect(
      (
        await as.orgAdminB.patch(`/api/v2/vessels/${vesselA.id}`, {
          name: 'hijack',
        })
      ).status,
    ).toBe(403);
    await eventually(
      async () =>
        (await as.viewerA.ok(`/api/v2/ais/vessels/${vesselA.mmsi}/latest`))
          .vessel?.name === renamed,
      { what: 'ais-processor to show the new name' },
    );
    await eventually(
      async () =>
        (await as.viewerA.ok(`/api/v2/safety/vessels/${vesselA.mmsi}`)).vessel
          ?.name === renamed,
      { what: 'safety to show the new name' },
    );
    await eventually(
      async () => {
        const list = await as.fleetManagerA.ok('/api/v2/telemetry/vessels', {
          pageSize: 100,
        });
        return (
          list.data.find((v: { mmsi: number }) => v.mmsi === vesselA.mmsi)
            ?.name === renamed
        );
      },
      { what: 'telemetry to show the new name' },
    );
  });

  it('a deletion (tombstone) removes the vessel from the projections', async () => {
    expect(
      (await as.viewerA.delete(`/api/v2/vessels/${doomed.id}`)).status,
    ).toBe(403);
    expect(
      (await as.orgAdminA.delete(`/api/v2/vessels/${doomed.id}`)).status,
    ).toBe(204);
    expect((await as.viewerA.get(`/api/v2/vessels/${doomed.id}`)).status).toBe(
      404,
    );
    await eventually(
      async () => {
        const list = await as.fleetManagerA.ok('/api/v2/telemetry/vessels', {
          pageSize: 100,
        });
        return !list.data.some((v: { mmsi: number }) => v.mmsi === doomed.mmsi);
      },
      { what: 'telemetry to drop the deleted vessel' },
    );
    await eventually(
      async () =>
        (await as.viewerA.ok(`/api/v2/ais/vessels/${doomed.mmsi}/latest`))
          .vessel == null,
      { what: 'ais-processor to drop the identity of the deleted vessel' },
    );
    // Positions are not master data: the AIS history stays.
    expect(
      (
        await as.viewerA.ok(`/api/v2/ais/vessels/${doomed.mmsi}/track`, {
          from: new Date(Date.now() - 3_600_000).toISOString(),
        })
      ).points?.length ?? 1,
    ).toBeGreaterThan(0);
  });
});
