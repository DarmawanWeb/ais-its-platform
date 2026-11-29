/**
 * Scenario 9 — notification (notification README): an alert rule with an
 * e-mail channel (delivered to Mailpit) and a webhook channel (a receiver on
 * the host; signature checked with the channel's secret); the delivery log;
 * read marks; acknowledgement and manual resolution through the API, each
 * pushed to the socket as alert:updated; a signed test notification.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { waitForAlert, type InboxAlert } from './support/alerts.js';
import { ingestAll, track } from './support/ais.js';
import { createVessel } from './support/fleet.js';
import { describe as show, expectStatus } from './support/http.js';
import { waitForMail } from './support/mailpit.js';
import { RealtimeClient } from './support/realtime.js';
import { eventually } from './support/wait.js';
import { signatureValid, WebhookReceiver } from './support/webhook.js';
import { useWorld } from './support/world.js';

const kit = useWorld(9);
const { world, as } = kit;

describe('scenario 9: notification rules, channels and the alert lifecycle', () => {
  const mmsi = kit.mmsi(0);
  const email = `${world.runId}-alerts@e2e.example.com`;
  let receiver: WebhookReceiver;
  let socket: RealtimeClient;
  let rule: {
    id: string;
    channels: {
      type: string;
      target: string;
      keyId: string | null;
      signingSecret: string | null;
    }[];
  };
  let alert: InboxAlert;

  beforeAll(async () => {
    receiver = await WebhookReceiver.start();
    await createVessel(as.fleetManagerA, world, {
      mmsi,
      name: kit.name('Notified'),
    });
    socket = await RealtimeClient.connect(as.fleetManagerA.token!);
  });

  afterAll(async () => {
    socket?.close();
    await receiver?.close();
  });

  it('creates a rule with an e-mail and a webhook channel (secret shown once)', async () => {
    const response = expectStatus(
      await as.fleetManagerA.post('/api/v2/alert-rules', {
        name: kit.name('Anomaly watch'),
        types: ['anomaly'],
        mmsi: [mmsi],
        minSeverity: 'info',
        locale: 'en',
        channels: [
          { type: 'email', target: email },
          { type: 'webhook', target: receiver.url('/hooks/anomaly') },
        ],
      }),
      201,
    );
    rule = response.body;
    expect(rule).toMatchObject({
      orgId: world.orgs.a.id,
      scope: 'org',
      enabled: true,
    });
    const webhook = rule.channels.find((c) => c.type === 'webhook')!;
    expect(webhook.signingSecret).toMatch(/^whsec_/);
    expect(webhook.keyId).toBeTruthy();
    const again = await as.fleetManagerA.ok(`/api/v2/alert-rules/${rule.id}`);
    expect(JSON.stringify(again)).not.toContain(webhook.signingSecret!);
    expect((await as.viewerA.get('/api/v2/alert-rules')).status).toBe(403);
  });

  it('an alert of the vessel is delivered by e-mail and by a signed webhook', async () => {
    await eventually(
      async () =>
        (
          await as.fleetManagerA.ok('/api/v2/telemetry/vessels', {
            pageSize: 100,
          })
        ).data.some((v: { mmsi: number }) => v.mmsi === mmsi),
      { what: 'the FLEET projection' },
    );
    // Under way at 10 kn while reporting "at anchor": a navigational-status anomaly.
    await ingestAll(
      world.aisIngestKey,
      track({
        mmsi,
        start: kit.area,
        from: new Date(Date.now() - 5 * 60_000),
        count: 4,
        stepS: 60,
        sogKn: 10,
        cogDeg: 0,
        navstatus: 1,
      }),
    );
    alert = await waitForAlert(as.fleetManagerA, {
      mmsi,
      type: 'anomaly',
      status: 'open',
    });
    await socket.waitFor(
      'alert:raised',
      (p) => p.id === alert.id,
      'alert:raised of the anomaly',
    );

    const delivery = await eventually(
      () =>
        receiver.deliveries.find(
          (d) =>
            d.body?.alert?.id === alert.id && d.body.event === 'alert.raised',
        ),
      { what: 'the webhook delivery', intervalMs: 500 },
    );
    const webhook = rule.channels.find((c) => c.type === 'webhook')!;
    expect(delivery.path).toBe('/hooks/anomaly');
    expect(delivery.headers['x-ais-its-key-id']).toBe(webhook.keyId);
    expect(delivery.headers['x-ais-its-delivery']).toBe(
      delivery.body.deliveryId,
    );
    expect(signatureValid(delivery, webhook.signingSecret!)).toBe(true);
    expect(signatureValid(delivery, 'whsec_wrong')).toBe(false);
    expect(delivery.body).toMatchObject({
      rule: { id: rule.id },
      vessel: { mmsi },
      alert: { id: alert.id, type: 'anomaly' },
    });

    const mail = await waitForMail(email, (m) =>
      `${m.Subject} ${m.Text}`.includes(String(mmsi)),
    );
    expect(mail.Text).toContain(alert.title as string);

    const log = await eventually(
      async () => {
        const page = await as.fleetManagerA.ok(
          '/api/v2/notifications/deliveries',
          { ruleId: rule.id },
        );
        const sent = page.data.filter(
          (d: { alertId: string; status: string }) =>
            d.alertId === alert.id && d.status === 'sent',
        );
        return sent.length === 2 ? page.data : undefined;
      },
      { what: 'two sent deliveries in the log' },
    );
    expect(log.map((d: { channel: string }) => d.channel).sort()).toEqual([
      'email',
      'webhook',
    ]);
    const summary = await as.fleetManagerA.ok(
      '/api/v2/notifications/deliveries/summary',
      { ruleId: rule.id },
    );
    expect(summary.sent).toBeGreaterThanOrEqual(2);
    // Another tenant sees neither the rule's deliveries nor the alert.
    expect(
      (
        await as.orgAdminB.ok('/api/v2/notifications/deliveries', {
          ruleId: rule.id,
        })
      ).data,
    ).toEqual([]);
  });

  it('exports the inbox as CSV in the requested language', async () => {
    const csv = await as.fleetManagerA.request(
      'GET',
      '/api/v2/alerts/export.csv',
      {
        query: { mmsi },
        headers: { accept: 'text/csv', 'accept-language': 'en' },
      },
    );
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-language')).toBe('en');
    expect(csv.text).toContain(alert.id);
  });

  it('inbox summary and series count the alert', async () => {
    const summary = await as.fleetManagerA.ok('/api/v2/alerts/summary');
    expect(
      summary.byType.anomaly ??
        summary.byType?.find?.((t: { type: string }) => t.type === 'anomaly'),
    ).toBeTruthy();
    const series = await as.fleetManagerA.ok('/api/v2/alerts/stats/series', {
      bucket: '1h',
      groupBy: 'type',
      mmsi,
    });
    const total = series.buckets.reduce(
      (sum: number, b: { counts: Record<string, number> }) =>
        sum + (b.counts?.anomaly ?? 0),
      0,
    );
    expect(total).toBe(1);
  });

  it('read marks: the alert counts as unread until marked read', async () => {
    // Read marks are per user: fleetManagerA's are moved by this scenario only.
    const before = await as.fleetManagerA.ok('/api/v2/alerts/unread-count');
    expect(before.unread).toBeGreaterThanOrEqual(1);
    const after = expectStatus(
      await as.fleetManagerA.post('/api/v2/alerts/read'),
      200,
      201,
    ).body;
    expect(after.unread).toBe(0);
  });

  it('acknowledgement through the API is pushed as alert:updated', async () => {
    expect(
      (await as.viewerA.post(`/api/v2/alerts/${alert.id}/ack`)).status,
    ).toBe(403);
    const acked = expectStatus(
      await as.fleetManagerA.post(`/api/v2/alerts/${alert.id}/ack`),
      200,
      201,
    ).body;
    expect(acked).toMatchObject({
      status: 'acknowledged',
      acknowledgedBy: world.users.fleetManagerA.userId,
    });
    expect(
      expectStatus(
        await as.fleetManagerA.post(`/api/v2/alerts/${alert.id}/ack`),
        200,
        201,
      ).body.status,
    ).toBe('acknowledged');
    await socket.waitFor(
      'alert:updated',
      (p) => p.id === alert.id && p.status === 'acknowledged',
      'alert:updated (acknowledged)',
    );
  });

  it('manual resolution through the API is pushed as alert:updated', async () => {
    const resolved = expectStatus(
      await as.orgAdminA.post(`/api/v2/alerts/${alert.id}/resolve`),
      200,
      201,
    ).body;
    expect(resolved).toMatchObject({
      status: 'resolved',
      resolvedBy: world.users.orgAdminA.userId,
      resolutionEventId: null,
    });
    await socket.waitFor(
      'alert:updated',
      (p) => p.id === alert.id && p.status === 'resolved',
      'alert:updated (resolved)',
    );
    const ackAfter = await as.fleetManagerA.post(
      `/api/v2/alerts/${alert.id}/ack`,
    );
    expect(ackAfter.status, show(ackAfter)).toBe(409);
    expect(ackAfter.body.code).toBe('ALERT_ALREADY_RESOLVED');
    const history = await as.fleetManagerA.ok(
      `/api/v2/alerts/${alert.id}/occurrences`,
    );
    expect(history.data.length).toBeGreaterThanOrEqual(1);
    const audit = await as.orgAdminA.ok('/api/v2/audit-logs', {
      targetId: alert.id,
      from: world.startedAt,
    });
    expect(audit.data.map((r: { action: string }) => r.action).sort()).toEqual(
      expect.arrayContaining(['alert.acknowledge', 'alert.resolve']),
    );
  });

  it("a test notification to the rule's webhook is signed with the channel key", async () => {
    const webhook = rule.channels.find((c) => c.type === 'webhook')!;
    const result = expectStatus(
      await as.fleetManagerA.post('/api/v2/notifications/test', {
        channel: 'webhook',
        target: webhook.target,
      }),
      200,
      201,
    ).body;
    expect(result).toMatchObject({ status: 'sent', keyId: webhook.keyId });
    const delivery = await eventually(
      () => receiver.deliveries.find((d) => d.body?.event === 'test'),
      { what: 'the test delivery' },
    );
    expect(signatureValid(delivery, webhook.signingSecret!)).toBe(true);
    expect(
      (await as.fleetManagerA.delete(`/api/v2/alert-rules/${rule.id}`)).status,
    ).toBe(204);
  });
});
