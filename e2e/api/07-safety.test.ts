/**
 * Scenario 7 — safety (safety README): two vessels on a collision course raise
 * a CPA/TCPA alert that resolves (alert.resolved.v1) once they have passed;
 * the pipeline EWS detector raises a danger alert for a vessel predicted at
 * anchor near an organization's pipeline and resolves it when the vessel
 * leaves; the notification inbox shows both resolved and the socket pushes
 * alert:raised / alert:updated to the owner organization only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { waitForAlert, waitForStatus } from './support/alerts.js';
import {
  anchored,
  FixClock,
  ingestAll,
  interleave,
  track,
  type Fix,
} from './support/ais.js';
import { createVessel } from './support/fleet.js';
import { bboxAround, destination, NM, offset } from './support/geo.js';
import { expectStatus } from './support/http.js';
import { RealtimeClient } from './support/realtime.js';
import { eventually } from './support/wait.js';
import { useWorld } from './support/world.js';

const kit = useWorld(7);
const { world, as } = kit;

describe('scenario 7: safety detectors', () => {
  const [mmsiA, mmsiB, mmsiAnchor, mmsiOther] = [
    kit.mmsi(0),
    kit.mmsi(1),
    kit.mmsi(2),
    kit.mmsi(3),
  ];
  let socketA: RealtimeClient;
  let socketB: RealtimeClient;

  beforeAll(async () => {
    await Promise.all([
      createVessel(as.fleetManagerA, world, {
        mmsi: mmsiA,
        name: kit.name('Collision A'),
      }),
      createVessel(as.fleetManagerA, world, {
        mmsi: mmsiB,
        name: kit.name('Collision B'),
      }),
      createVessel(as.fleetManagerA, world, {
        mmsi: mmsiAnchor,
        name: kit.name('Anchored A'),
      }),
      createVessel(as.orgAdminB, world, {
        mmsi: mmsiOther,
        name: kit.name('Anchored B'),
      }),
    ]);
    socketA = await RealtimeClient.connect(as.viewerA.token!);
    socketB = await RealtimeClient.connect(as.viewerB.token!);
    // Safety knows the owners before the first position (FLEET projection).
    await eventually(
      async () => {
        const list = await as.fleetManagerA.ok('/api/v2/telemetry/vessels', {
          pageSize: 100,
        });
        return [mmsiA, mmsiB, mmsiAnchor].every((m) =>
          list.data.some((v: { mmsi: number }) => v.mmsi === m),
        );
      },
      { what: 'the vessels in the FLEET projections' },
    );
  });

  afterAll(() => {
    socketA?.close();
    socketB?.close();
  });

  describe('collision (CPA/TCPA)', () => {
    // Head-on, 0.6 nm apart, 15 kn each, 0.03 nm abeam: CPA ≈ 0.03 nm in 72 s (band high).
    // The pass is dated just before it is ingested (planPass): the detector ages its
    // pairs on its event clock, which the other scenarios' current positions advance,
    // and closes a pair not evaluated for COLLISION_MAX_AGE_S (120 s) at its 30 s tick
    // (safety README). A pass dated minutes back was split into two encounters whenever
    // a tick fell between two of its reports.
    const pair = [Math.min(mmsiA, mmsiB), Math.max(mmsiA, mmsiB)];
    /** Collision events of this pair (other runs' vessels may pass nearby at the same event time). */
    const pairEvents = async () =>
      (
        await as.viewerA.ok('/api/v2/safety/events', {
          mmsi: mmsiA,
          detector: 'collision',
        })
      ).data.filter(
        (e: { mmsi: number; relatedMmsi: number | null }) =>
          Math.min(e.mmsi, e.relatedMmsi ?? 0) === pair[0] &&
          Math.max(e.mmsi, e.relatedMmsi ?? 0) === pair[1],
      );
    let approach: Fix[] = [];
    let passing: Fix[] = [];
    /**
     * The pass, its last reports 5 s before now: the approach (first 60 s, the
     * alert) ends 45 s before now, so the pair stays within the detector's
     * 120 s window while the first test waits (up to 75 s); the passing reports
     * (CPA at 72 s, then no risk) are all in the past.
     */
    function planPass(): void {
      const start = Date.now() - 95_000;
      const a = track({
        mmsi: mmsiA,
        start: kit.area,
        from: new Date(start),
        count: 10,
        stepS: 10,
        sogKn: 15,
        cogDeg: 90,
      });
      const bStart = offset(destination(kit.area, 90, 0.6 * NM), 0.03 * NM, 0);
      const b = track({
        mmsi: mmsiB,
        start: bStart,
        from: new Date(start),
        count: 10,
        stepS: 10,
        sogKn: 15,
        cogDeg: 270,
      });
      const timeline = interleave(a, b);
      approach = timeline.filter((f) => f.time.getTime() < start + 60_000);
      passing = timeline.filter((f) => f.time.getTime() >= start + 60_000);
    }
    let alertId: string;

    it('raises a critical collision alert for the closing pair', async () => {
      const viewport = await socketA.emit('viewport:set', {
        bbox: bboxAround(kit.area, 20_000),
        zoom: 10,
      });
      expect(viewport.ok).toBe(true);
      planPass();
      await ingestAll(world.aisIngestKey, approach);
      const dedupKey = `collision:${Math.min(mmsiA, mmsiB)}:${Math.max(mmsiA, mmsiB)}`;
      const alert = await waitForAlert(as.viewerA, {
        mmsi: mmsiA,
        type: 'collision',
        dedupKey,
      });
      alertId = alert.id;
      expect(alert).toMatchObject({
        domain: 'safety',
        severity: 'critical',
        status: 'open',
        methodId: 'collision.cpa_tcpa',
        orgId: world.orgs.a.id,
      });
      expect(alert.relatedMmsi).toBe(Math.max(mmsiA, mmsiB));
      expect(alert.messageKey).toBe('safety.collision.risk');
      expect((alert.data as any).risk).toBe('high');
      expect((alert.data as any).cpaNm).toBeLessThan(0.25);
      expect((alert.data as any).tcpaMin).toBeLessThan(6);

      const state = await as.viewerB.ok(`/api/v2/safety/vessels/${mmsiA}`);
      expect(state.collisionRisk).toBe('high');
      const event = await eventually(async () => (await pairEvents())[0], {
        what: 'the collision event',
      });
      expect(event).toMatchObject({ status: 'open', severity: 'critical' });
      // Another tenant does not see the events of A's vessels (states are shared).
      expect(
        (await as.viewerB.ok('/api/v2/safety/events', { mmsi: mmsiA })).data,
      ).toEqual([]);
      expect(
        (
          await as.authority.ok('/api/v2/safety/events', {
            mmsi: mmsiA,
            detector: 'collision',
          })
        ).data.length,
      ).toBeGreaterThan(0);

      // Safety states are pushed in batches to the viewport (spec §9).
      await socketA.waitFor(
        'safety:states',
        (p) =>
          p.items.some(
            (i: { mmsi: number; collisionRisk: string }) =>
              i.mmsi === mmsiA && i.collisionRisk === 'high',
          ),
        'safety:states with the high collision risk',
      );
      const pushed = await socketA.waitFor(
        'alert:raised',
        (p) => p.id === alertId,
        'alert:raised of the collision',
      );
      expect(pushed.payload).toMatchObject({
        type: 'collision',
        severity: 'critical',
        status: 'open',
        mmsi: alert.mmsi,
      });
    });

    it('resolves the alert once the vessels have passed (alert.resolved.v1)', async () => {
      await ingestAll(world.aisIngestKey, passing);
      const resolved = await waitForStatus(as.viewerA, alertId, 'resolved');
      expect(resolved.resolvedBy).toBeNull();
      expect(resolved.resolutionEventId).toBeTruthy();
      expect(resolved.resolutionMessageKey).toMatch(
        /^safety\.collision\.resolved_/,
      );
      await socketA.waitFor(
        'alert:updated',
        (p) => p.id === alertId && p.status === 'resolved',
        'alert:updated (resolved)',
      );

      const state = await as.viewerA.ok(`/api/v2/safety/vessels/${mmsiA}`);
      expect(state.collisionRisk).toBe('none');
      const encounters = (
        await as.viewerA.ok('/api/v2/safety/encounters', { mmsi: mmsiA })
      ).data.filter(
        (e: { mmsiA: number; mmsiB: number }) =>
          Math.min(e.mmsiA, e.mmsiB) === pair[0] &&
          Math.max(e.mmsiA, e.mmsiB) === pair[1],
      );
      // One passage: one encounter, one occurrence, one inbox alert (a
      // vessel's reports handled after its partner's never reopen the pair).
      expect(encounters).toHaveLength(1);
      expect(encounters[0]).toMatchObject({ peakRisk: 'high' });
      expect(encounters[0].minCpaNm).toBeLessThan(0.25);
      const events = await pairEvents();
      expect(events.map((e: { status: string }) => e.status)).toEqual([
        'resolved',
      ]);
      const inbox = (
        await as.viewerA.ok('/api/v2/alerts', {
          mmsi: mmsiA,
          type: 'collision',
        })
      ).data.filter(
        (a: { dedupKey: string }) =>
          a.dedupKey === `collision:${pair[0]}:${pair[1]}`,
      );
      expect(inbox.map((a: { id: string }) => a.id)).toEqual([alertId]);
      // B's members never got A's alert pushes.
      expect(socketB.events('alert:raised').some((p) => p.id === alertId)).toBe(
        false,
      );
    });
  });

  describe('pipeline EWS', () => {
    const spot = offset(kit.area, 16_000, 0);
    let zoneId: string;
    let alertId: string;
    const clock = new FixClock();
    let n = 0;

    it("raises a danger alert for A's vessel predicted at anchor 300 m from A's pipeline, not for B's vessel", async () => {
      const line = {
        type: 'LineString',
        coordinates: [offset(spot, -300, -2000), offset(spot, -300, 2000)].map(
          (p) => [p.lon, p.lat],
        ),
      };
      zoneId = expectStatus(
        await as.orgAdminA.post('/api/v2/zones', {
          code: `pl-${world.runId}`,
          name: kit.name('Pipeline'),
          kind: 'pipeline',
          geometry: line,
        }),
        201,
      ).body.id;

      const other = offset(spot, 0, 150);
      // Keep reporting at anchor until the detector (zone projection) answers.
      const alert = await eventually(
        async () => {
          const time = clock.next();
          const fixes: Fix[] = [
            anchored(mmsiAnchor, spot, time, n),
            anchored(mmsiOther, other, time, n),
          ];
          n++;
          await ingestAll(world.aisIngestKey, fixes);
          return (
            await as.viewerA.ok('/api/v2/alerts', {
              mmsi: mmsiAnchor,
              type: 'ews',
            })
          ).data[0];
        },
        { what: 'the EWS alert of the anchored vessel', intervalMs: 2000 },
      );
      alertId = alert.id;
      expect(alert).toMatchObject({
        severity: 'critical',
        status: 'open',
        zoneId,
        dedupKey: `ews:${mmsiAnchor}:${zoneId}`,
        methodId: 'ews.pipeline_distance_status',
      });
      expect(alert.messageKey).toBe('safety.ews.anchored_near_pipeline');

      const own = await as.viewerA.ok(`/api/v2/safety/vessels/${mmsiAnchor}`);
      expect(own).toMatchObject({
        ewsStatus: 0,
        nearestPipelineZoneId: zoneId,
      });
      expect(own.pipelineDistanceM).toBeGreaterThan(250);
      expect(own.pipelineDistanceM).toBeLessThan(350);
      // The org-owned pipeline is private: other tenants see the shared status only.
      const foreign = await as.viewerB.ok(
        `/api/v2/safety/vessels/${mmsiAnchor}`,
      );
      expect(foreign).toMatchObject({
        ewsStatus: 0,
        nearestPipelineZoneId: null,
        pipelineDistanceM: null,
      });
      // B's vessel at the same spot: A's pipeline does not apply to it.
      const otherState = await as.viewerB.ok(
        `/api/v2/safety/vessels/${mmsiOther}`,
      );
      expect(otherState.ewsStatus).toBe(3);
      expect(
        (
          await as.viewerB.ok('/api/v2/alerts', {
            mmsi: mmsiOther,
            type: 'ews',
          })
        ).data,
      ).toEqual([]);
      const stats = await as.viewerA.ok('/api/v2/safety/stats', {
        bbox: [
          spot.lon - 0.05,
          spot.lat - 0.05,
          spot.lon + 0.05,
          spot.lat + 0.05,
        ].join(','),
      });
      expect(stats.ews.danger).toBeGreaterThanOrEqual(1);
      await socketA.waitFor(
        'alert:raised',
        (p) => p.id === alertId,
        'alert:raised of the EWS alert',
      );
    });

    it('resolves the alert when the vessel gets under way', async () => {
      const leave = track({
        mmsi: mmsiAnchor,
        start: spot,
        from: clock.next(),
        count: 3,
        stepS: 1,
        sogKn: 8,
        cogDeg: 0,
      });
      await ingestAll(world.aisIngestKey, leave);
      const resolved = await waitForStatus(as.viewerA, alertId, 'resolved');
      expect(resolved.resolutionMessageKey).toBe('safety.ews.resolved_safe');
      await socketA.waitFor(
        'alert:updated',
        (p) => p.id === alertId && p.status === 'resolved',
        'alert:updated (EWS resolved)',
      );
      expect(
        (await as.viewerA.ok(`/api/v2/safety/vessels/${mmsiAnchor}`)).ewsStatus,
      ).toBe(3);
      expect(socketB.events('alert:raised').some((p) => p.id === alertId)).toBe(
        false,
      );
      expect(
        (await as.orgAdminA.delete(`/api/v2/zones/${zoneId}`)).status,
      ).toBe(204);
    });
  });
});
