/**
 * Scenario 8 — surveillance (surveillance README "Detectors"): transhipment
 * (two vessels of the primary feed close and slow for 40 minutes, made
 * candidates by the e2e overlay's TRANSHIPMENT_SOURCES, analysed by the
 * legacy score), dark vessel (an AIS gap of more than DARK_GAP_MIN before
 * the feed's event-time watermark) and zone violation (geofence of an
 * organization's restricted zone). Each alert is raised and resolved
 * (alert.resolved.v1): the events API, the notification inbox and the socket
 * show both; authorities review events.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  waitForAlert,
  waitForStatus,
  type InboxAlert,
} from './support/alerts.js';
import {
  FixClock,
  ingestAll,
  interleave,
  track,
  type Fix,
} from './support/ais.js';
import { createVessel } from './support/fleet.js';
import { offset, squareAround } from './support/geo.js';
import { expectStatus } from './support/http.js';
import { RealtimeClient } from './support/realtime.js';
import { emitUpstream } from './support/upstream.js';
import { eventually } from './support/wait.js';
import { useWorld } from './support/world.js';

const kit = useWorld(8);
const { world, as } = kit;
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

/** Pushes the feed's event-time watermark to now with an unregistered, stationary vessel far away. */
async function advanceWatermark(): Promise<void> {
  const at = offset(kit.area, -25_000, 0);
  await ingestAll(world.aisIngestKey, [
    {
      mmsi: kit.mmsi(9),
      time: new Date(),
      lat: at.lat + Math.random() * 1e-4,
      lon: at.lon,
      sog: 0,
      cog: 0,
      hdg: 511,
      navstatus: 1,
    },
  ]);
}

describe('scenario 8: surveillance detectors', () => {
  const [ship1, ship2, dark, intruder] = [
    kit.mmsi(0),
    kit.mmsi(1),
    kit.mmsi(2),
    kit.mmsi(3),
  ];
  let socket: RealtimeClient;

  beforeAll(async () => {
    await Promise.all([
      createVessel(as.fleetManagerA, world, {
        mmsi: ship1,
        name: kit.name('Mother ship'),
      }),
      createVessel(as.fleetManagerA, world, {
        mmsi: ship2,
        name: kit.name('Feeder'),
      }),
      createVessel(as.fleetManagerA, world, {
        mmsi: dark,
        name: kit.name('Dark'),
      }),
      createVessel(as.fleetManagerA, world, {
        mmsi: intruder,
        name: kit.name('Intruder'),
      }),
    ]);
    socket = await RealtimeClient.connect(as.viewerA.token!);
    await eventually(
      async () => {
        const list = await as.fleetManagerA.ok('/api/v2/telemetry/vessels', {
          pageSize: 100,
        });
        return [ship1, ship2, dark, intruder].every((m) =>
          list.data.some((v: { mmsi: number }) => v.mmsi === m),
        );
      },
      { what: 'the vessels in the FLEET projections' },
    );
  });

  afterAll(() => socket?.close());

  it('dashboards: statistics, series, heat maps and the historical fishing layer', async () => {
    const from = new Date(Date.now() - 24 * 3_600_000).toISOString();
    const series = await as.authority.ok('/api/v2/surveillance/stats/series', {
      from,
      bucket: 'hour',
      tz: 'Asia/Jakarta',
    });
    expect(series.timeZone).toBe('Asia/Jakarta');
    expect(series.buckets.length).toBeGreaterThanOrEqual(24);
    const heatmap = await as.authority.ok('/api/v2/surveillance/heatmap', {
      from,
      cellKm: 50,
    });
    expect(heatmap.cellKm).toBe(50);
    const violations = await as.viewerA.ok(
      '/api/v2/surveillance/fishing-violations',
      { pageSize: 1 },
    );
    // Seeded by `pnpm stack:seed` (historical apprehensions 2015–2017).
    expect(violations.meta.total).toBe(403);
    const years = await as.viewerA.ok(
      '/api/v2/surveillance/fishing-violations/years',
    );
    expect(years.years.map((y: { year: number }) => y.year)).toEqual([
      2015, 2016, 2017,
    ]);
    expect(
      (
        await as.viewerA.get('/api/v2/surveillance/stats/series', {
          tz: '+07:00',
        })
      ).status,
    ).toBe(400);
  });

  describe('transhipment (primary feed)', () => {
    let alert: InboxAlert;

    it('raises a transhipment alert for two vessels side by side for 40 minutes', async () => {
      // 20 m apart, same speed (0.3 kn) and course: every check scores the
      // maximum priority 27 (3 × 3 × 3), accuracy 100 % (critical).
      const from = minutesAgo(130);
      const common = {
        from,
        count: 41,
        stepS: 60,
        sogKn: 0.3,
        cogDeg: 45,
        hdg: 45,
        navstatus: 1,
      } as const;
      const a = track({ ...common, mmsi: ship1, start: kit.area });
      const b = track({
        ...common,
        mmsi: ship2,
        start: offset(kit.area, 20, 0),
      });
      await emitUpstream(interleave(a, b));
      await eventually(
        async () =>
          (await as.viewerA.get(`/api/v2/ais/vessels/${ship2}/latest`)).body
            ?.time === b.at(-1)!.time.toISOString(),
        { what: 'the encounter in ais-processor' },
      );
      await advanceWatermark();

      const dedupKey = `transhipment:${Math.min(ship1, ship2)}:${Math.max(ship1, ship2)}`;
      alert = await waitForAlert(as.viewerA, {
        mmsi: ship1,
        type: 'transhipment',
        dedupKey,
      });
      expect(alert).toMatchObject({
        domain: 'surveillance',
        severity: 'critical',
        relatedMmsi: Math.max(ship1, ship2),
        methodId: 'transhipment.accuracy',
      });
      expect(alert.messageKey).toBe('surveillance.transhipment.suspected');

      const results = await as.authority.ok(
        '/api/v2/surveillance/transhipments',
        { mmsi: ship1 },
      );
      const result = results.data.find(
        (r: { ship1MMSI: number; ship2MMSI: number }) =>
          r.ship1MMSI === Math.min(ship1, ship2) &&
          r.ship2MMSI === Math.max(ship1, ship2),
      );
      expect(result).toMatchObject({ isIllegal: true });
      expect(result.accuracy).toBeGreaterThanOrEqual(90);
      await socket.waitFor(
        'alert:raised',
        (p) => p.id === alert.id,
        'alert:raised of the transhipment',
      );
    });

    it('resolves it once the pair is no longer observed together (pair_separated)', async () => {
      // The encounter ended more than TRANSHIPMENT_PAIR_EXPIRY_MIN (60) before the watermark.
      await advanceWatermark();
      const resolved = await waitForStatus(as.viewerA, alert.id, 'resolved');
      expect(resolved.resolvedBy).toBeNull();
      const event = (
        await as.viewerA.ok('/api/v2/surveillance/events', {
          mmsi: ship1,
          type: 'transhipment',
        })
      ).data.find(
        (e: { relatedMmsi: number }) =>
          e.relatedMmsi === Math.max(ship1, ship2),
      );
      expect(event.resolvedAt).toBeTruthy();
      expect(event.resolution.code).toBe('pair_separated');
      await socket.waitFor(
        'alert:updated',
        (p) => p.id === alert.id && p.status === 'resolved',
        'alert:updated (transhipment resolved)',
      );
      // Organization B does not see A's events.
      expect(
        (await as.viewerB.ok('/api/v2/surveillance/events', { mmsi: ship1 }))
          .data,
      ).toEqual([]);
    });
  });

  describe('dark vessel (AIS gap)', () => {
    let alert: InboxAlert;

    it('raises a dark alert for a vessel under way that went silent', async () => {
      const gap = track({
        mmsi: dark,
        start: offset(kit.area, 10_000, 0),
        from: minutesAgo(50),
        count: 4,
        stepS: 60,
        sogKn: 10,
        cogDeg: 0,
      });
      await ingestAll(world.aisIngestKey, gap);
      await advanceWatermark();
      alert = await eventually(
        async () => {
          await advanceWatermark();
          return (
            await as.viewerA.ok('/api/v2/alerts', { mmsi: dark, type: 'dark' })
          ).data[0] as InboxAlert | undefined;
        },
        { what: 'the dark alert', intervalMs: 2000 },
      );
      expect(alert).toMatchObject({
        severity: 'warning',
        dedupKey: `dark:${dark}`,
        methodId: 'dark.ais_gap',
      });
      expect(alert.messageKey).toBe('surveillance.dark.ais_gap');
      await socket.waitFor(
        'alert:raised',
        (p) => p.id === alert.id,
        'alert:raised of the dark vessel',
      );
    });

    it('resolves it when the vessel reports again (ais_resumed)', async () => {
      const back = track({
        mmsi: dark,
        start: offset(kit.area, 12_000, 0),
        from: new Date(),
        count: 1,
        stepS: 1,
        sogKn: 10,
        cogDeg: 0,
      });
      await ingestAll(world.aisIngestKey, back);
      const resolved = await waitForStatus(as.viewerA, alert.id, 'resolved');
      expect(
        resolved.resolutionMessageKey ?? resolved.resolutionReason,
      ).toBeTruthy();
      const event = (
        await as.viewerA.ok('/api/v2/surveillance/events', {
          mmsi: dark,
          type: 'dark',
        })
      ).data[0];
      expect(event.resolution.code).toBe('ais_resumed');
      await socket.waitFor(
        'alert:updated',
        (p) => p.id === alert.id && p.status === 'resolved',
        'alert:updated (dark resolved)',
      );
    });
  });

  describe('zone violation (geofence)', () => {
    const centre = offset(kit.area, 0, 20_000);
    const clock = new FixClock();
    let zoneId: string;
    let alert: InboxAlert;
    let eventId: string;

    it("raises a critical geofence alert when a vessel enters A's restricted zone", async () => {
      zoneId = expectStatus(
        await as.orgAdminA.post('/api/v2/zones', {
          code: `restricted-${world.runId}`,
          name: kit.name('Restricted'),
          kind: 'restricted',
          alertOnEnter: true,
          geometry: squareAround(centre, 1000),
        }),
        201,
      ).body.id;
      let step = 0;
      alert = await eventually(
        async () => {
          const at = offset(centre, -400 + step * 20, 0);
          step++;
          await ingestAll(world.aisIngestKey, [
            {
              mmsi: intruder,
              time: clock.next(),
              lat: at.lat,
              lon: at.lon,
              sog: 5,
              cog: 0,
              hdg: 0,
              navstatus: 0,
            },
          ]);
          return (
            await as.viewerA.ok('/api/v2/alerts', {
              mmsi: intruder,
              type: 'geofence',
            })
          ).data[0] as InboxAlert | undefined;
        },
        { what: 'the geofence alert', intervalMs: 2000 },
      );
      expect(alert).toMatchObject({
        severity: 'critical',
        zoneId,
        dedupKey: `geofence:${intruder}:${zoneId}`,
        methodId: 'geo.geofence_enter',
        status: 'open',
      });
      expect(alert.messageKey).toBe('surveillance.geofence.entered');
      await socket.waitFor(
        'alert:raised',
        (p) => p.id === alert.id,
        'alert:raised of the geofence',
      );
      const event = (
        await as.viewerA.ok('/api/v2/surveillance/events', {
          mmsi: intruder,
          type: 'geofence',
        })
      ).data[0];
      eventId = event.id;
      expect(event).toMatchObject({
        zoneId,
        severity: 'critical',
        resolvedAt: null,
      });
    });

    it('authorities review the event; organization members may not', async () => {
      expect(
        (
          await as.orgAdminA.patch(`/api/v2/surveillance/events/${eventId}`, {
            status: 'confirmed',
          })
        ).status,
      ).toBe(403);
      const reviewed = expectStatus(
        await as.authority.patch(`/api/v2/surveillance/events/${eventId}`, {
          status: 'confirmed',
          note: 'e2e review',
        }),
        200,
      ).body;
      expect(reviewed).toMatchObject({ status: 'confirmed' });
      const stats = await as.authority.ok('/api/v2/surveillance/stats');
      expect(JSON.stringify(stats)).toContain('geofence');
    });

    it('resolves the alert when the vessel leaves the zone (left_zone)', async () => {
      const outside = offset(centre, 3000, 0);
      await ingestAll(world.aisIngestKey, [
        {
          mmsi: intruder,
          time: clock.next(),
          lat: outside.lat,
          lon: outside.lon,
          sog: 5,
          cog: 0,
          hdg: 0,
          navstatus: 0,
        },
        // Stops there (no dark alert for this vessel later).
        {
          mmsi: intruder,
          time: clock.next(),
          lat: outside.lat + 1e-5,
          lon: outside.lon,
          sog: 0,
          cog: 0,
          hdg: 511,
          navstatus: 1,
        },
      ] satisfies Fix[]);
      const resolved = await waitForStatus(as.viewerA, alert.id, 'resolved');
      expect(resolved.resolutionEventId).toBeTruthy();
      const event = await as.viewerA.ok(
        `/api/v2/surveillance/events/${eventId}`,
      );
      expect(event.resolution.code).toBe('left_zone');
      await socket.waitFor(
        'alert:updated',
        (p) => p.id === alert.id && p.status === 'resolved',
        'alert:updated (geofence resolved)',
      );
      expect(
        (await as.orgAdminA.delete(`/api/v2/zones/${zoneId}`)).status,
      ).toBe(204);
    });
  });
});
