/**
 * Scenario 4 — AIS (ais-pipeline README): positions through the three ingest
 * paths (REST with an `ais:ingest` API key, the pusher socket `ais:data`, the
 * primary upstream feed), read back from the processor (latest, batch lookup,
 * track, out-of-order handling, statistics) and pushed in realtime batches
 * over the notification socket to a viewport subscription (spec §9).
 */
import { io } from 'socket.io-client';
import { afterAll, describe, expect, it } from 'vitest';

import {
  ingest,
  ingestAll,
  legacyMessage,
  track,
  type Fix,
} from './support/ais.js';
import { config } from './support/config.js';
import { bboxAround } from './support/geo.js';
import { RealtimeClient } from './support/realtime.js';
import { emitUpstream } from './support/upstream.js';
import { eventually } from './support/wait.js';
import { useWorld } from './support/world.js';

const kit = useWorld(4);
const { world, as } = kit;
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

describe('scenario 4: AIS ingest, processing, queries and realtime', () => {
  const rest = kit.mmsi(0);
  const pusher = kit.mmsi(1);
  const upstream = kit.mmsi(2);
  const live = kit.mmsi(3);
  let restTrack: Fix[];
  let socket: RealtimeClient | undefined;

  afterAll(() => socket?.close());

  it('REST: accepts plausible reports and lists the implausible ones on their own', async () => {
    restTrack = track({
      mmsi: rest,
      start: kit.area,
      from: minutesAgo(10),
      count: 10,
      stepS: 60,
      sogKn: 11,
      cogDeg: 45,
    });
    const result = await ingest(world.aisIngestKey, [
      ...restTrack,
      { ...restTrack[0]!, mmsi: 12345 },
      {
        ...restTrack[0]!,
        mmsi: kit.mmsi(9),
        time: new Date(Date.now() + 10 * 60_000),
      },
      {
        ...restTrack[0]!,
        mmsi: kit.mmsi(9),
        time: new Date(Date.now() - 25 * 3_600_000),
      },
    ]);
    expect(result.accepted).toBe(10);
    expect(result.rejected).toBe(3);
    expect(result.errors.map((e) => e.code).sort()).toEqual([
      'FUTURE_TIMESTAMP',
      'INVALID_MMSI',
      'STALE_TIMESTAMP',
    ]);
  });

  it('processor: latest position, batch lookup and track of the REST reports', async () => {
    const last = restTrack.at(-1)!;
    const latest = await eventually(
      async () => {
        const response = await as.viewerB.get(
          `/api/v2/ais/vessels/${rest}/latest`,
        );
        return response.status === 200 &&
          response.body.time === last.time.toISOString()
          ? response.body
          : undefined;
      },
      { what: 'the latest REST position' },
    );
    expect(latest).toMatchObject({
      mmsi: rest,
      lat: last.lat,
      lon: last.lon,
      sog: 11,
      cog: 45,
      source: 'pusher',
      navstatus: 0,
      predictedNavstatus: 0,
    });
    const batch = await as.viewerA.ok('/api/v2/ais/latest', {
      mmsi: [rest, kit.mmsi(8)],
    });
    expect(batch.map((p: { mmsi: number }) => p.mmsi)).toEqual([rest]);
    const inBox = await as.viewerA.ok('/api/v2/ais/latest', {
      bbox: bboxAround(kit.area, 20_000).join(','),
      since: minutesAgo(30).toISOString(),
    });
    expect(inBox.map((p: { mmsi: number }) => p.mmsi)).toContain(rest);

    const trackBody = await as.viewerA.ok(`/api/v2/ais/vessels/${rest}/track`, {
      from: minutesAgo(30).toISOString(),
    });
    expect(trackBody.points.map((p: { time: string }) => p.time)).toEqual(
      restTrack.map((f) => f.time.toISOString()),
    );
    expect(trackBody.truncated).toBe(false);

    expect(
      (await as.viewerA.get('/api/v2/ais/vessels/12345/latest')).status,
    ).toBe(400);
    expect(
      (await as.viewerA.get(`/api/v2/ais/vessels/${kit.mmsi(8)}/latest`)).body
        .code,
    ).toBe('AIS_POSITION_NOT_FOUND');
  });

  it('an older report joins the track but never replaces the latest position', async () => {
    const late: Fix = {
      ...restTrack[0]!,
      time: new Date(restTrack[0]!.time.getTime() - 30_000),
      lat: restTrack[0]!.lat - 0.001,
    };
    expect((await ingest(world.aisIngestKey, [late])).accepted).toBe(1);
    await eventually(
      async () => {
        const body = await as.viewerA.ok(`/api/v2/ais/vessels/${rest}/track`, {
          from: minutesAgo(30).toISOString(),
        });
        return body.points[0]?.time === late.time.toISOString();
      },
      { what: 'the out-of-order report in the track' },
    );
    const latest = await as.viewerA.ok(`/api/v2/ais/vessels/${rest}/latest`);
    expect(latest.time).toBe(restTrack.at(-1)!.time.toISOString());
  });

  it('pusher socket: ais:data with an API key, refused without one', async () => {
    const fixes = track({
      mmsi: pusher,
      start: { lat: kit.area.lat + 0.05, lon: kit.area.lon },
      from: minutesAgo(5),
      count: 3,
      stepS: 60,
      sogKn: 8,
      cogDeg: 180,
    });
    const client = io(config.baseUrl, {
      path: '/api/v2/ingest/socket',
      auth: { apiKey: world.aisIngestKey },
      transports: ['websocket'],
      reconnection: false,
    });
    try {
      await new Promise<void>((resolve, reject) => {
        client.once('connect', () => resolve());
        client.once('connect_error', reject);
      });
      const ack = await client
        .timeout(10_000)
        .emitWithAck('ais:data', fixes.map(legacyMessage));
      expect(ack).toMatchObject({ accepted: 3, rejected: 0 });
    } finally {
      client.close();
    }
    await eventually(
      async () =>
        (await as.viewerA.get(`/api/v2/ais/vessels/${pusher}/latest`)).body
          ?.time === fixes.at(-1)!.time.toISOString(),
      { what: 'the pusher position' },
    );

    const anonymous = io(config.baseUrl, {
      path: '/api/v2/ingest/socket',
      auth: { apiKey: 'sk_AAAAAAAAAA_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB' },
      transports: ['websocket'],
      reconnection: false,
    });
    const refused = await new Promise<unknown>((resolve) => {
      anonymous.once('connect', () => resolve('connected'));
      anonymous.once('connect_error', (error: Error & { data?: unknown }) =>
        resolve(error.data ?? error.message),
      );
    });
    anonymous.close();
    expect(refused).not.toBe('connected');
  });

  it('primary upstream feed: reports arrive with source primary; no Batam feed any more', async () => {
    const fixes = track({
      mmsi: upstream,
      start: { lat: kit.area.lat - 0.05, lon: kit.area.lon },
      from: minutesAgo(4),
      count: 3,
      stepS: 60,
      sogKn: 7,
      cogDeg: 270,
    });
    await emitUpstream(fixes);
    const latest = await eventually(
      async () => {
        const response = await as.viewerA.get(
          `/api/v2/ais/vessels/${upstream}/latest`,
        );
        return response.body?.time === fixes.at(-1)!.time.toISOString()
          ? response.body
          : undefined;
      },
      { what: 'the upstream position' },
    );
    expect(latest.source).toBe('primary');
    const status = await as.superAdmin.ok('/api/v2/ingest/status');
    // ais-pipeline 0.2.2: the primary upstream (all of Indonesia) is the only one.
    expect(status.upstreams.map((u: { source: string }) => u.source)).toEqual([
      'primary',
    ]);
    const primary = status.upstreams[0];
    expect(primary.state).toBe('connected');
    expect(primary.activity.published).toBeGreaterThanOrEqual(3);
    const stats = await as.viewerA.ok('/api/v2/ais/stats');
    expect(Object.keys(stats.bySource)).toEqual(['primary', 'pusher']);
    expect(stats.bySource.primary.activeVessels).toBeGreaterThanOrEqual(1);
  });

  it('traffic statistics: current counters and the sampled history', async () => {
    const stats = await as.viewerA.ok('/api/v2/ais/stats');
    expect(stats.activeVessels).toBeGreaterThanOrEqual(3);
    expect(stats.bySource.pusher.activeVessels).toBeGreaterThanOrEqual(2);
    const series = await as.viewerA.ok('/api/v2/ais/stats/series', {
      bucket: '1m',
    });
    expect(series).toMatchObject({ bucket: '1m', bucketMinutes: 1 });
    expect(Array.isArray(series.points)).toBe(true);
    const truncated = await as.viewerA.get('/api/v2/ais/latest', {
      limit: 1,
      since: minutesAgo(30).toISOString(),
    });
    expect(truncated.body.length).toBe(1);
    expect(truncated.headers.get('x-truncated')).toBe('true');
  });

  it('realtime: a viewport subscription receives position batches, a vessel subscription its position', async () => {
    socket = await RealtimeClient.connect(as.viewerA.token!);
    const bbox = bboxAround(kit.area, 30_000);
    const ack = await socket.emit('viewport:set', { bbox, zoom: 9 });
    expect(ack).toMatchObject({ ok: true, data: { mode: 'tiles' } });
    expect(ack.data.tileCount).toBeGreaterThanOrEqual(1);

    // Live reports (now) inside the viewport, one every second.
    const start = { lat: kit.area.lat + 0.02, lon: kit.area.lon + 0.02 };
    for (let i = 0; i < 3; i++) {
      await ingestAll(
        world.aisIngestKey,
        track({
          mmsi: live,
          start,
          from: new Date(Date.now() - 1000),
          count: 1,
          stepS: 1,
          sogKn: 10 + i,
          cogDeg: 10,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    const batch = await socket.waitFor(
      'positions',
      (payload) =>
        payload.items.some((item: { mmsi: number }) => item.mmsi === live),
      'a batch with the live vessel',
    );
    const item = batch.payload.items.find(
      (i: { mmsi: number }) => i.mmsi === live,
    );
    expect(Object.keys(item).sort()).toEqual(
      [
        'cog',
        'hdg',
        'lat',
        'lon',
        'mmsi',
        'navstatus',
        'predictedNavstatus',
        'sog',
        'source',
        'time',
      ].sort(),
    );
    expect(typeof batch.payload.at).toBe('string');

    const subscribed = await socket.emit('vessel:subscribe', { mmsi: live });
    expect(subscribed.ok).toBe(true);
    await socket.waitFor(
      'vessel:position',
      (p) => p.mmsi === live,
      'the subscribed vessel position',
    );
    expect(
      (await socket.emit('viewport:set', { bbox: [200, 0, 1, 1], zoom: 3 })).ok,
    ).toBe(false);
  });

  it('a socket without a valid token is refused', async () => {
    await expect(RealtimeClient.connect('not-a-token')).rejects.toMatchObject({
      data: { code: 'UNAUTHORIZED' },
    });
  });
});
