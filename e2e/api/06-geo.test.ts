/**
 * Scenario 6 — geo (geo README): organization and global zones with their
 * permissions, versions (ETag / If-Match), validation and the map GeoJSON;
 * the detectors see the zones from the GEO stream: a vessel entering and
 * leaving a watched zone opens and closes a geofence event, and switching the
 * zone's alerting off ends an occurrence (zone update) — all through the
 * surveillance events API.
 */
import { describe, expect, it } from 'vitest';

import { FixClock, ingestAll, type Fix } from './support/ais.js';
import { createVessel } from './support/fleet.js';
import { offset, squareAround, type LatLon } from './support/geo.js';
import { describe as show, expectStatus } from './support/http.js';
import { eventually } from './support/wait.js';
import { useWorld } from './support/world.js';

const kit = useWorld(6);
const { world, as } = kit;

describe('scenario 6: geo zones and the detectors', () => {
  const centre = kit.area;
  const mmsi = kit.mmsi(0);
  const clock = new FixClock();
  let zone: { id: string; etag: string };

  const report = (at: LatLon): Fix => ({
    mmsi,
    time: clock.next(),
    lat: at.lat,
    lon: at.lon,
    sog: 4,
    cog: 0,
    hdg: 0,
    navstatus: 0,
  });

  it('creates an organization zone with a version; stale writes are refused', async () => {
    const created = expectStatus(
      await as.orgAdminA.post('/api/v2/zones', {
        code: `watch-${world.runId}`,
        name: kit.name('Watched area'),
        kind: 'custom',
        alertOnEnter: true,
        geometry: squareAround(centre, 1000),
        properties: {},
      }),
      201,
    );
    zone = { id: created.body.id, etag: created.headers.get('etag')! };
    expect(zone.etag).toBe(`"${created.body.updatedAt}"`);
    expect(created.body).toMatchObject({
      orgId: world.orgs.a.id,
      kind: 'custom',
      alertOnEnter: true,
      active: true,
    });

    const renamed = expectStatus(
      await as.orgAdminA.patch(
        `/api/v2/zones/${zone.id}`,
        { name: kit.name('Watched area 2') },
        { headers: { 'if-match': zone.etag } },
      ),
      200,
    );
    const stale = await as.orgAdminA.patch(
      `/api/v2/zones/${zone.id}`,
      { name: 'lost update' },
      { headers: { 'if-match': zone.etag } },
    );
    expect(stale.status, show(stale)).toBe(412);
    expect(stale.body.code).toBe('ZONE_VERSION_CONFLICT');
    zone = { id: zone.id, etag: renamed.headers.get('etag')! };
    expect(
      (await as.viewerA.get(`/api/v2/zones/${zone.id}`)).headers.get('etag'),
    ).toBe(zone.etag);

    const taken = await as.orgAdminA.post('/api/v2/zones', {
      code: `watch-${world.runId}`,
      name: 'again',
      kind: 'custom',
      geometry: squareAround(centre, 10),
    });
    expect(taken.body.code).toBe('ZONE_CODE_TAKEN');
    const wrongType = await as.orgAdminA.post('/api/v2/zones', {
      code: `line-${world.runId}`,
      name: 'x',
      kind: 'pipeline',
      geometry: squareAround(centre, 10),
    });
    expect(wrongType.status).toBe(422);
    expect(wrongType.body.code).toBe('ZONE_GEOMETRY_TYPE_NOT_ALLOWED');
    const bowtie = {
      type: 'Polygon',
      coordinates: [
        [
          [104, 1],
          [104.1, 1.1],
          [104.1, 1],
          [104, 1.1],
          [104, 1],
        ],
      ],
    };
    const dryRun = await as.orgAdminA.post('/api/v2/zones/validate', {
      kind: 'restricted',
      geometry: bowtie,
    });
    expect(dryRun.status).toBe(200);
    expect(dryRun.body).toMatchObject({
      valid: false,
      problem: { code: 'ZONE_GEOMETRY_INVALID' },
    });

    const geojson = await as.viewerA.ok('/api/v2/zones/geojson', {
      global: false,
      bbox: [
        centre.lon - 0.1,
        centre.lat - 0.1,
        centre.lon + 0.1,
        centre.lat + 0.1,
      ].join(','),
    });
    expect(JSON.stringify(geojson.features)).toContain(zone.id);
  });

  it('global zones: authorities and the platform admin write them, tenants read them', async () => {
    const square = squareAround(offset(centre, 30_000, 0), 300);
    const denied = await as.orgAdminA.post('/api/v2/zones', {
      code: `global-${world.runId}`,
      name: 'x',
      kind: 'mpa',
      global: true,
      geometry: square,
    });
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('GLOBAL_ZONE_WRITE_FORBIDDEN');
    expect(
      (
        await as.fleetManagerA.post('/api/v2/zones', {
          code: `fm-${world.runId}`,
          name: 'x',
          kind: 'mpa',
          geometry: square,
        })
      ).status,
    ).toBe(403);
    const global = expectStatus(
      await as.authority.post('/api/v2/zones', {
        code: `global-${world.runId}`,
        name: kit.name('Marine protected area'),
        kind: 'mpa',
        global: true,
        alertOnEnter: false,
        geometry: square,
      }),
      201,
    ).body;
    expect(global.orgId).toBeNull();
    expect((await as.viewerB.get(`/api/v2/zones/${global.id}`)).status).toBe(
      200,
    );
    expect(
      (await as.orgAdminB.patch(`/api/v2/zones/${global.id}`, { name: 'mine' }))
        .status,
    ).toBe(403);
    const onlyGlobal = await as.viewerB.ok('/api/v2/zones', {
      global: true,
      search: world.runId,
    });
    expect(onlyGlobal.data.map((z: { id: string }) => z.id)).toEqual([
      global.id,
    ]);
    expect(
      (await as.authority.delete(`/api/v2/zones/${global.id}`)).status,
    ).toBe(204);
    expect((await as.viewerB.get(`/api/v2/zones/${global.id}`)).status).toBe(
      404,
    );
  });

  it('the geofence detector sees the zone: entering opens an event, leaving closes it', async () => {
    await createVessel(as.fleetManagerA, world, {
      mmsi,
      name: kit.name('Visitor'),
    });
    const outside = offset(centre, -3000, 0);
    await ingestAll(world.aisIngestKey, [report(outside)]);
    let step = 0;
    const event = await eventually(
      async () => {
        await ingestAll(world.aisIngestKey, [
          report(offset(centre, -500 + 25 * step++, 0)),
        ]);
        return (
          await as.viewerA.ok('/api/v2/surveillance/events', {
            mmsi,
            type: 'geofence',
            zoneId: zone.id,
          })
        ).data[0];
      },
      { what: 'a geofence event of the zone', intervalMs: 2000 },
    );
    expect(event).toMatchObject({
      zoneId: zone.id,
      severity: 'warning',
      resolvedAt: null,
    });
    expect(event.data.messageParams.zoneKind).toBe('custom');

    await ingestAll(world.aisIngestKey, [report(offset(centre, 2500, 0))]);
    const closed = await eventually(
      async () => {
        const current = await as.viewerA.ok(
          `/api/v2/surveillance/events/${event.id}`,
        );
        return current.resolvedAt ? current : undefined;
      },
      { what: 'the geofence event to end' },
    );
    expect(closed.resolution.code).toBe('left_zone');
  });

  it('a zone update reaches the detector: alerting switched off ends the occurrence', async () => {
    let step = 0;
    const event = await eventually(
      async () => {
        await ingestAll(world.aisIngestKey, [
          report(offset(centre, 25 * step++, 0)),
        ]);
        return (
          await as.viewerA.ok('/api/v2/surveillance/events', {
            mmsi,
            type: 'geofence',
            zoneId: zone.id,
            active: true,
          })
        ).data[0];
      },
      { what: 'a second geofence event', intervalMs: 2000 },
    );
    const etag = (await as.viewerA.get(`/api/v2/zones/${zone.id}`)).headers.get(
      'etag',
    )!;
    expectStatus(
      await as.orgAdminA.patch(
        `/api/v2/zones/${zone.id}`,
        { alertOnEnter: false },
        { headers: { 'if-match': etag } },
      ),
      200,
    );
    const closed = await eventually(
      async () => {
        // A position inside lets the detector re-evaluate the vessel.
        await ingestAll(world.aisIngestKey, [
          report(offset(centre, 100 + 10 * step++, 0)),
        ]);
        const current = await as.viewerA.ok(
          `/api/v2/surveillance/events/${event.id}`,
        );
        return current.resolvedAt ? current : undefined;
      },
      { what: 'the event to end after the zone update', intervalMs: 2000 },
    );
    expect(closed.resolution.code).toBe('zone_no_longer_alerts');
    // Stop the vessel (no dark alert later) and delete the zone.
    await ingestAll(world.aisIngestKey, [
      { ...report(offset(centre, 3000, 0)), sog: 0, hdg: 511, navstatus: 1 },
    ]);
    expect((await as.orgAdminA.delete(`/api/v2/zones/${zone.id}`)).status).toBe(
      204,
    );
    expect((await as.viewerA.get(`/api/v2/zones/${zone.id}`)).status).toBe(404);
  });
});
