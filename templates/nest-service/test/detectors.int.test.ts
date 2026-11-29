import {
  EVENT_TYPES,
  parseEnvelope,
  subjects,
} from '@darmawanweb/ais-its-contracts/events';
import {
  makeTestZone,
  toPositionPayload,
  ZoneIndex,
} from '@darmawanweb/ais-its-nest/analytics';
import { type Database, DRIZZLE_DB } from '@darmawanweb/ais-its-nest/db';
import { EventPublisher, NatsClient } from '@darmawanweb/ais-its-nest/nats';
import { waitFor } from '@darmawanweb/ais-its-nest/testing';
import { newId } from '@darmawanweb/ais-its-contracts/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import * as schema from '../src/db/schema.js';
import { DetectorEventsRepository } from '../src/detectors/detector-events.repository.js';
import {
  SPEEDING_ALERT,
  speedingKey,
} from '../src/detectors/speed-limit/speed-limit.detector.js';
import { SERVICE } from '../src/service.js';
import { startTestService, type TestService } from './support/test-service.js';

describe('detectors (Detector SDK wiring)', () => {
  let service: TestService;

  beforeAll(async () => {
    service = await startTestService();
  });

  afterAll(async () => {
    await service.app.close();
  });

  it('lists the detectors and their thresholds', async () => {
    const response = await service.app.inject({
      method: 'GET',
      url: `/api/v2/${SERVICE.routePrefix}/detectors`,
      headers: await service.authorization({ roles: ['viewer'] }),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([
      expect.objectContaining({
        id: 'speed_limit',
        domain: '__DOMAIN__',
        enabled: true,
        methodIds: ['speed_limit.max_sog_in_zone'],
      }),
    ]);
  });

  it('raises and stores an alert from published zone and position events', async () => {
    const publisher = service.app.get(EventPublisher);
    const zone = makeTestZone({
      kind: 'port',
      name: 'Test port',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [104, 1],
            [104.1, 1],
            [104.1, 1.1],
            [104, 1.1],
            [104, 1],
          ],
        ],
      },
    });
    await publisher.publishEvent(EVENT_TYPES.GEO_ZONE_UPSERTED, zone);
    await waitFor(() => service.app.get(ZoneIndex).has(zone.id));

    const mmsi = 200_000_000 + Math.floor(Math.random() * 700_000_000);
    const first = new Date(Date.now() - 5 * 60_000);
    await publisher.publishEvent(
      EVENT_TYPES.AIS_POSITION_RECORDED,
      toPositionPayload({
        mmsi,
        time: first,
        source: 'primary',
        lat: 1.05,
        lon: 104.05,
        sog: 15,
        cog: 90,
        hdg: 90,
        navstatus: 0,
        predictedNavstatus: 0,
        coastDistanceM: null,
        previous: null,
      }),
    );

    const { manager } = service.app.get(NatsClient);
    const stored = await waitFor(
      () =>
        manager.streams.getMessage('ALERTS', {
          last_by_subj: subjects.alert(SPEEDING_ALERT, mmsi),
        }),
      { timeoutMs: 15_000 },
    );
    const parsed = parseEnvelope(stored.data);
    expect(parsed.success && parsed.envelope.data).toMatchObject({
      type: SPEEDING_ALERT,
      severity: 'critical',
      mmsi,
      zoneId: zone.id,
      dedupKey: speedingKey(mmsi, zone.id),
    });

    // The persistence hook stored the event before the alert was published.
    const db = service.app.get<unknown, Database<typeof schema>>(DRIZZLE_DB);
    const rows = await db
      .select()
      .from(schema.events)
      .where(eq(schema.events.mmsi, mmsi));
    expect(rows).toEqual([
      expect.objectContaining({
        status: 'open',
        severity: 'critical',
        zoneId: zone.id,
        methodId: 'speed_limit.max_sog_in_zone',
        lastSeenAt: first,
      }),
    ]);

    // Two minutes later (event time) the vessel is still speeding: no new
    // alert, but onRepeated moves last_seen_at to the signal's event time.
    const later = new Date(first.getTime() + 120_000);
    await publisher.publishEvent(
      EVENT_TYPES.AIS_POSITION_RECORDED,
      toPositionPayload({
        mmsi,
        time: later,
        source: 'primary',
        lat: 1.051,
        lon: 104.051,
        sog: 15,
        cog: 90,
        hdg: 90,
        navstatus: 0,
        predictedNavstatus: 0,
        coastDistanceM: null,
        previous: null,
      }),
    );
    const seen = await waitFor(
      async () => {
        const [row] = await db
          .select()
          .from(schema.events)
          .where(eq(schema.events.mmsi, mmsi));
        return row?.lastSeenAt.getTime() === later.getTime() ? row : undefined;
      },
      { timeoutMs: 15_000 },
    );
    expect(seen).toMatchObject({ status: 'open', openedAt: first });
  });

  it('keeps a resolution unannounced until its alert.resolved.v1 is published (crash within the cooldown)', async () => {
    const repository = service.app.get(DetectorEventsRepository);
    const mmsi = 525_000_000 + Math.floor(Math.random() * 99_999);
    const alertId = newId();
    const at = new Date(Date.UTC(2026, 0, 1, 1, 0));
    const occurrence = {
      alertId,
      dedupKey: `${SPEEDING_ALERT}:${mmsi}`,
      type: SPEEDING_ALERT,
      mmsi,
      relatedMmsi: null,
      zoneId: null,
      severity: 'warning',
      publishedSeverity: 'warning',
      openedAt: at,
      publishedAt: at,
      lastSeenAt: at,
    } as const;
    await repository.onRaised(
      {
        id: alertId,
        type: SPEEDING_ALERT,
        domain: '__DOMAIN__',
        severity: 'warning',
        mmsi,
        relatedMmsi: null,
        zoneId: null,
        lat: null,
        lon: null,
        title: 'Speeding',
        message: 'Speeding',
        methodId: 'speed_limit.max_sog_in_zone',
        dedupKey: occurrence.dedupKey,
        occurredAt: at.toISOString(),
        data: {},
      },
      'raised',
    );
    const eventId = newId();
    const resolvedAt = new Date();
    await repository.onResolved({
      alert: occurrence,
      resolvedAt,
      reason: 'back under the limit',
      data: { sog: 7 },
      eventId,
    });
    const mine = async () =>
      (await repository.loadUnannounced()).filter(
        (resolution) => resolution.alert.alertId === alertId,
      );
    const [unannounced, ...others] = await mine();
    expect(others).toEqual([]);
    expect(unannounced).toMatchObject({
      eventId,
      resolvedAt,
      reason: 'back under the limit',
      data: { sog: 7 },
    });
    expect(unannounced?.alert).toMatchObject({
      alertId,
      methodId: 'speed_limit.max_sog_in_zone',
    });
    await repository.onResolutionPublished({
      dedupKey: occurrence.dedupKey,
      alertId,
      eventId,
    });
    expect(await mine()).toEqual([]);
  });
});
