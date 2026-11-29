/**
 * Scenario 5 — telemetry and emission (telemetry and emission READMEs): fuel
 * readings of a voyage from an HTTP device (REST with its API key) and an MQTT
 * device (MQTT gateway of NATS); the segments use the telemetry method, and
 * the CII (daily, annual, year to date) follows the spec formulas with method
 * ids from the catalogue; SEEMP measures, recommendations, simulation and
 * scenarios; `cii:updated` reaches the organization's sockets.
 */
import mqtt from 'mqtt';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ingestAll, track } from './support/ais.js';
import { methodById } from './support/catalog.js';
import { config } from './support/config.js';
import { createVessel, DIMENSIONS } from './support/fleet.js';
import { describe as show, expectStatus, request } from './support/http.js';
import { RealtimeClient } from './support/realtime.js';
import { eventually } from './support/wait.js';
import { useWorld } from './support/world.js';

const kit = useWorld(5);
const { world, as } = kit;
const MINUTE = 60_000;

describe('scenario 5: telemetry and emission', () => {
  const mmsi = kit.mmsi(0);
  // Voyage of 60 minutes ending two minutes ago, 12 kn east, a fix every 2 min.
  const voyageStart = new Date(
    Math.floor((Date.now() - 62 * MINUTE) / MINUTE) * MINUTE,
  );
  const readings = Array.from({ length: 6 }, (_, i) => ({
    mmsi,
    periodStart: new Date(
      voyageStart.getTime() + i * 10 * MINUTE,
    ).toISOString(),
    time: new Date(voyageStart.getTime() + (i + 1) * 10 * MINUTE).toISOString(),
    fuelMeTon: 0.25,
    fuelAeTon: 0.03,
  }));
  let socket: RealtimeClient;
  let deviceKey: string;
  let httpDeviceId: string;
  let mqttDevice: { id: string; mqttTopic: string };

  beforeAll(async () => {
    await createVessel(as.fleetManagerA, world, {
      mmsi,
      name: kit.name('Voyage'),
    });
    socket = await RealtimeClient.connect(as.fleetManagerA.token!);
    await eventually(
      async () =>
        (
          await as.fleetManagerA.ok('/api/v2/telemetry/vessels', {
            pageSize: 100,
          })
        ).data.some((v: { mmsi: number }) => v.mmsi === mmsi),
      { what: 'telemetry to know the vessel' },
    );
  });

  afterAll(() => socket?.close());

  it('registers an HTTP device bound to an API key and an MQTT device', async () => {
    const key = expectStatus(
      await as.orgAdminA.post('/api/v2/api-keys', {
        name: kit.name('fuel meter'),
        scopes: ['telemetry:ingest'],
      }),
      201,
    ).body.apiKey;
    deviceKey = key.key;
    const http = expectStatus(
      await as.orgAdminA.post('/api/v2/telemetry/devices', {
        mmsi,
        name: kit.name('HTTP meter'),
        kind: 'http',
        apiKeyId: key.id,
      }),
      201,
    ).body;
    httpDeviceId = http.id;
    expect(http).toMatchObject({
      kind: 'http',
      status: 'active',
      connectionState: 'never',
    });
    mqttDevice = expectStatus(
      await as.orgAdminA.post('/api/v2/telemetry/devices', {
        mmsi,
        name: kit.name('MQTT meter'),
        kind: 'mqtt',
      }),
      201,
    ).body;
    expect(mqttDevice.mqttTopic).toBe(`aisits/telemetry/${mqttDevice.id}`);
    const connection = await as.orgAdminA.ok(
      `/api/v2/telemetry/devices/${mqttDevice.id}/connection`,
    );
    expect(connection).toMatchObject({
      topic: mqttDevice.mqttTopic,
      qos: 1,
      protocolVersion: '3.1.1',
    });
    // Fleet managers read the vessel's devices without the registry permission.
    expect(
      (await as.fleetManagerA.get('/api/v2/telemetry/devices')).status,
    ).toBe(403);
    const ofVessel = await as.fleetManagerA.ok(
      `/api/v2/telemetry/vessels/${mmsi}/devices`,
    );
    expect(ofVessel.data.map((d: { id: string }) => d.id).sort()).toEqual(
      [http.id, mqttDevice.id].sort(),
    );
  });

  it('sails the voyage (AIS positions)', async () => {
    const fixes = track({
      mmsi,
      start: kit.area,
      from: voyageStart,
      count: 31,
      stepS: 120,
      sogKn: 12,
      cogDeg: 90,
    });
    await ingestAll(world.aisIngestKey, fixes);
    await eventually(
      async () =>
        (await as.viewerA.get(`/api/v2/ais/vessels/${mmsi}/latest`)).body
          ?.time === fixes.at(-1)!.time.toISOString(),
      { what: 'the voyage in ais-processor' },
    );
  });

  it('stores fuel readings from the HTTP device (REST, API key) and the MQTT device', async () => {
    const response = expectStatus(
      await request('POST', '/api/v2/telemetry/readings', {
        apiKey: deviceKey,
        body: readings.slice(0, 4),
      }),
      202,
    );
    expect(response.body).toMatchObject({
      received: 4,
      accepted: 4,
      duplicates: 0,
    });
    // Idempotent repeat.
    expect(
      (
        await request('POST', '/api/v2/telemetry/readings', {
          apiKey: deviceKey,
          body: readings.slice(0, 1),
        })
      ).body,
    ).toMatchObject({ duplicates: 1 });
    // A device key reports its own vessel only.
    const foreign = await request('POST', '/api/v2/telemetry/readings', {
      apiKey: deviceKey,
      body: { ...readings[0]!, mmsi: kit.mmsi(9) },
    });
    expect([403, 404]).toContain(foreign.status);

    if (config.mqttUrl !== 'off') {
      const client = await mqtt.connectAsync(config.mqttUrl, {
        clientId: `e2e-${world.runId}`,
        protocolVersion: 4,
        connectTimeout: 10_000,
      });
      try {
        const payload = readings
          .slice(4)
          .map(({ mmsi: _mmsi, ...reading }) => reading);
        await client.publishAsync(
          mqttDevice.mqttTopic,
          JSON.stringify(payload),
          { qos: 1 },
        );
      } finally {
        await client.endAsync();
      }
    } else {
      expectStatus(
        await as.fleetManagerA.post(
          '/api/v2/telemetry/readings',
          readings.slice(4),
        ),
        202,
      );
    }

    const series = await eventually(
      async () => {
        const page = await as.fleetManagerA.ok(
          `/api/v2/telemetry/vessels/${mmsi}/readings`,
          { from: new Date(voyageStart.getTime() - MINUTE).toISOString() },
        );
        return page.data.length === 6 ? page.data : undefined;
      },
      { what: 'six stored readings' },
    );
    const sources = series.map((r: { source: string }) => r.source);
    expect(sources.slice(0, 4)).toEqual([
      'device',
      'device',
      'device',
      'device',
    ]);
    expect(sources.slice(4)).toEqual(
      config.mqttUrl === 'off' ? ['manual', 'manual'] : ['mqtt', 'mqtt'],
    );
    const summary = await as.fleetManagerA.ok(
      `/api/v2/telemetry/vessels/${mmsi}/summary`,
      { from: new Date(voyageStart.getTime() - MINUTE).toISOString() },
    );
    expect(summary.readings).toBe(6);
    expect(summary.totalFuelTon).toBeCloseTo(6 * 0.28, 6);
    const devices = await as.orgAdminA.ok('/api/v2/telemetry/devices', {
      mmsi,
    });
    expect(
      devices.data.find((d: { id: string }) => d.id === httpDeviceId)
        .lastReadingAt,
    ).toBeTruthy();
    // Other tenants and roles without telemetry:read see nothing.
    expect(
      (await as.orgAdminB.get(`/api/v2/telemetry/vessels/${mmsi}/readings`))
        .status,
    ).toBe(403);
    expect(
      (await as.viewerA.get(`/api/v2/telemetry/vessels/${mmsi}/readings`))
        .status,
    ).toBe(403);
  });

  it('emission attributes the readings to the voyage segments (telemetry method)', async () => {
    const from = new Date(voyageStart.getTime() - MINUTE).toISOString();
    const segments = await eventually(
      async () => {
        const page = await as.fleetManagerA.ok(
          `/api/v2/cii/vessels/${mmsi}/segments`,
          { from, limit: 100 },
        );
        const counted = page.data.filter(
          (s: { method: string }) => s.method === 'telemetry',
        );
        const fuel = counted.reduce(
          (sum: number, s: { fuelMeTon: number; fuelAeTon: number }) =>
            sum + s.fuelMeTon + s.fuelAeTon,
          0,
        );
        return page.data.length === 30 &&
          counted.length === 30 &&
          Math.abs(fuel - 6 * 0.28) < 1e-6
          ? page.data
          : undefined;
      },
      { what: '30 telemetry segments carrying the 1.68 t of the readings' },
    );
    const hfo = 3.114;
    for (const segment of segments) {
      expect(segment.co2Ton).toBeCloseTo(
        (segment.fuelMeTon + segment.fuelAeTon) * hfo,
        6,
      );
      expect(segment.speedKn).toBeCloseTo(12, 0);
    }
  });

  it('CII of the year to date, daily and annual follow the spec formulas', async () => {
    const current = await eventually(
      async () => {
        const response = await as.fleetManagerA.get(
          `/api/v2/cii/vessels/${mmsi}/current`,
        );
        return response.status === 200 && response.body.segments >= 30
          ? response.body
          : undefined;
      },
      { what: 'the current CII' },
    );
    const type = await as.viewerA.ok(
      `/api/v2/vessel-types/${world.reference.typeId}`,
    );
    expect(current.capacity).toBe(DIMENSIONS.capacity);
    expect(current.attained).toBeCloseTo(
      (current.co2Ton * 1e6) / (current.capacity * current.distanceNm),
      4,
    );
    expect(current.required).toBeCloseTo(
      (1 - current.zPercent / 100) * type.a * current.capacity ** -type.c,
      4,
    );
    expect(current.rating).toBeCloseTo(current.attained / current.required, 6);
    // Grade by the boundaries d_i × required (legacy ddVector).
    const dd = current.ddVector;
    const expectedGrade =
      current.attained <= dd.d1
        ? 'A'
        : current.attained <= dd.d2
          ? 'B'
          : current.attained <= dd.d3
            ? 'C'
            : current.attained <= dd.d4
              ? 'D'
              : 'E';
    expect(current.grade).toBe(expectedGrade);
    expect(current.methods).toEqual({
      telemetry: 30,
      firstFormula: 0,
      holtrop: 0,
    });
    expect(current.fuelMeTon).toBeCloseTo(1.5, 6);
    expect(current.fuelAeTon).toBeCloseTo(0.18, 6);
    expect(current.co2Ton).toBeCloseTo(1.68 * 3.114, 6);
    expect(current.methodIds).toEqual(
      expect.arrayContaining([
        'cii.attained_accumulation',
        'cii.required',
        'cii.rating_grade',
      ]),
    );
    for (const id of current.methodIds)
      expect(methodById.has(id), `unknown method ${id}`).toBe(true);
    expect(current.distanceNm).toBeCloseTo(12, 0);

    const daily = await as.fleetManagerA.ok(
      `/api/v2/cii/vessels/${mmsi}/daily`,
    );
    // The voyage may straddle midnight UTC: its days add up to the year to date.
    const days = daily.points.filter(
      (p: { segments: number }) => p.segments > 0,
    );
    expect(
      days.reduce(
        (sum: number, p: { segments: number }) => sum + p.segments,
        0,
      ),
    ).toBe(30);
    const last = days.at(-1);
    expect(last.cumulativeAttained).toBeCloseTo(current.attained, 6);
    expect(last.cumulativeGrade).toBe(current.grade);
    expect(daily.methodIds).toEqual(
      expect.arrayContaining(['cii.attained_accumulation']),
    );

    const annual = await as.fleetManagerA.ok(
      `/api/v2/cii/vessels/${mmsi}/annual`,
    );
    const year = annual.years.find(
      (y: { year: number }) => y.year === current.year,
    );
    expect(year).toMatchObject({
      grade: current.grade,
      source: 'segments',
      segments: 30,
    });
    expect(year.attained).toBeCloseTo(current.attained, 6);
    for (const key of ['d1', 'd2', 'd3', 'd4'] as const) {
      expect(dd[key]).toBeCloseTo(annual.dVector[key] * current.required, 6);
    }

    // CII is tenant-private; the platform admin sees every vessel.
    expect(
      (await as.orgAdminB.get(`/api/v2/cii/vessels/${mmsi}/current`)).status,
    ).toBe(403);
    expect(
      (await as.superAdmin.get(`/api/v2/cii/vessels/${mmsi}/current`)).status,
    ).toBe(200);
    // The methodology endpoint names every method of the response with its references.
    const methodology = await as.viewerA.ok('/api/v2/emission/methodology');
    for (const id of current.methodIds) {
      const method = methodology.methods.find(
        (m: { id: string }) => m.id === id,
      );
      expect(method, id).toBeDefined();
      expect(method.references.length, id).toBeGreaterThan(0);
    }
  });

  it('exports CSV (readings, segments, DCS) and recomputes the voyage from the AIS stream', async () => {
    const from = new Date(voyageStart.getTime() - MINUTE).toISOString();
    const csv = await as.fleetManagerA.request(
      'GET',
      `/api/v2/telemetry/vessels/${mmsi}/readings.csv`,
      { query: { from }, headers: { accept: 'text/csv' } },
    );
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-type')).toMatch(/^text\/csv/);
    const lines = csv.text.trim().split('\r\n');
    expect(lines[0]).toBe(
      'time,periodStart,fuelMeTon,fuelAeTon,totalFuelTon,readings,source,deviceId',
    );
    expect(lines.length).toBe(7);
    const segments = await as.fleetManagerA.request(
      'GET',
      `/api/v2/cii/vessels/${mmsi}/segments`,
      { query: { from }, headers: { accept: 'text/csv' } },
    );
    expect(segments.status).toBe(200);
    expect(segments.headers.get('content-disposition')).toMatch(/attachment/);
    expect(segments.text.trim().split('\r\n').length).toBe(31);
    const dcs = await as.fleetManagerA.ok(
      `/api/v2/emission/vessels/${mmsi}/dcs`,
    );
    expect(dcs.co2Ton).toBeCloseTo(1.68 * 3.114, 6);
    expect(dcs.distanceNm).toBeCloseTo(12, 0);

    // Platform admins rebuild the segments of a range by replaying AIS_POSITION.
    expect(
      (
        await as.orgAdminA.post(
          `/api/v2/cii/vessels/${mmsi}/recompute?from=${from}&to=${new Date().toISOString()}`,
        )
      ).status,
    ).toBe(403);
    const job = expectStatus(
      await as.superAdmin.post(
        `/api/v2/cii/vessels/${mmsi}/recompute?from=${from}&to=${new Date().toISOString()}`,
      ),
      202,
    ).body;
    const done = await eventually(
      async () => {
        const current = await as.superAdmin.ok(
          `/api/v2/cii/recompute-jobs/${job.id}`,
        );
        return current.status === 'running' ? undefined : current;
      },
      { what: 'the recomputation job' },
    );
    expect(done, JSON.stringify(done)).toMatchObject({
      status: 'succeeded',
      segments: 30,
    });
    const after = await as.fleetManagerA.ok(
      `/api/v2/cii/vessels/${mmsi}/current`,
    );
    expect(after.co2Ton).toBeCloseTo(1.68 * 3.114, 6);
    expect(after.segments).toBe(30);
  });

  it('fleet fuel of the year and month includes the voyage', async () => {
    const fuel = await as.fleetManagerA.ok('/api/v2/cii/fleet/fuel');
    expect(fuel.year.totalFuelTon).toBeGreaterThanOrEqual(1.68 - 1e-6);
    expect(fuel.year.vesselsWithData).toBeGreaterThanOrEqual(1);
    expect(fuel.methodIds.length).toBeGreaterThan(0);
  });

  it('pushes cii:updated to the organization', async () => {
    const pushed = await socket.waitFor(
      'cii:updated',
      (p) => p.mmsi === mmsi,
      'cii:updated of the vessel',
    );
    expect(pushed.payload.grade).toMatch(/^[A-E]$/);
  });

  it('SEEMP: measures, recommendations, simulation and saved scenarios', async () => {
    const list = (await as.viewerA.ok('/api/v2/seemp/measures')).data;
    expect(list.length).toBe(12);
    for (const measure of list)
      expect(methodById.has(measure.methodId), measure.methodId).toBe(true);
    const recommendations = await eventually(
      async () => {
        const response = await as.viewerA.get(
          `/api/v2/seemp/vessels/${mmsi}/recommendations`,
          { includeAll: true },
        );
        return response.status === 200 ? response.body : undefined;
      },
      { what: 'SEEMP recommendations' },
    );
    expect(recommendations).toMatchObject({ mmsi, baselineSource: 'segments' });
    expect(recommendations.ciiAttained).toBeCloseTo(
      (await as.viewerA.ok(`/api/v2/cii/vessels/${mmsi}/current`)).attained,
      6,
    );
    expect(recommendations.recommendations.length).toBe(12);
    const operational = list.find(
      (m: { reduction: { type: string } }) =>
        m.reduction.type === 'operational',
    );
    const simulation = await as.fleetManagerA.post(
      `/api/v2/seemp/vessels/${mmsi}/simulate`,
      { measureCodes: [operational.code] },
    );
    expect(simulation.status, show(simulation)).toBe(200);
    // One operational measure: CII · (1 − p·v/10⁴), CO2 avoided = baseline × reduction.
    expect(simulation.body.co2AvoidedTon).toBeGreaterThan(0);
    expect(simulation.body.baselineCo2Ton).toBeCloseTo(
      recommendations.baselineCo2Ton,
      6,
    );
    expect(
      (
        await as.viewerA.post(`/api/v2/seemp/vessels/${mmsi}/simulate`, {
          measureCodes: [operational.code],
        })
      ).status,
    ).toBe(403);

    const scenario = expectStatus(
      await as.fleetManagerA.post('/api/v2/seemp/scenarios', {
        mmsi,
        name: kit.name('scenario'),
        measureCodes: [operational.code],
      }),
      201,
    ).body;
    const saved = await as.viewerA.ok('/api/v2/seemp/scenarios', { mmsi });
    expect(saved.data.map((s: { id: string }) => s.id)).toContain(scenario.id);
    expect(
      (await as.viewerB.get(`/api/v2/seemp/scenarios/${scenario.id}`)).status,
    ).toBe(404);
    expect(
      (await as.fleetManagerA.delete(`/api/v2/seemp/scenarios/${scenario.id}`))
        .status,
    ).toBe(204);
  });
});
