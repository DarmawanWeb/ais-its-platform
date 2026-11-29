/**
 * Alerts on the real detectors (safety README, notification README): a fleet
 * vessel predicted at anchor 300 m from the organization's own pipeline makes
 * the EWS detector raise a critical alert. The inbox, opened before, shows it
 * live (alert:raised); the fleet manager acknowledges it; a viewer of the same
 * organization reads it without the acknowledge action; once the vessel gets
 * under way the detector's resolution (alert.resolved.v1 → alert:updated)
 * shows live as resolved by the detector.
 */
import { expect, test } from '@playwright/test';

import { anchored, FixClock, ingestAll, track } from '../api/support/ais.js';
import { offset } from '../api/support/geo.js';
import { expectStatus } from '../api/support/http.js';
import { eventually } from '../api/support/wait.js';
import {
  expectRealtimeConnected,
  screenshot,
  signIn,
  watchProblems,
} from './support/app.js';
import { createFleetVessel } from './support/data.js';
import { apiAs, loadWorld, mmsiOf, nameOf } from './support/world.js';

test('an EWS alert appears live, is acknowledged and shows resolved by the detector', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const world = loadWorld();
  const manager = await apiAs(world.users.fleetManager);
  const orgAdmin = await apiAs(world.users.orgAdmin);
  const vessel = { mmsi: mmsiOf(world, 20), name: nameOf(world, 'Jangkar') };
  const spot = offset(world.area, 20_000, 0);
  await createFleetVessel(manager, world.reference, vessel);
  const zoneId: string = expectStatus(
    await orgAdmin.post('/api/v2/zones', {
      code: `pl-${world.runId}`,
      name: nameOf(world, 'Pipa'),
      kind: 'pipeline',
      geometry: {
        type: 'LineString',
        coordinates: [offset(spot, -300, -2000), offset(spot, -300, 2000)].map(
          (p) => [p.lon, p.lat],
        ),
      },
    }),
    201,
  ).body.id;
  // Safety knows the owner before the first position (FLEET projection).
  await eventually(
    async () =>
      (
        await manager.ok('/api/v2/telemetry/vessels', { pageSize: 100 })
      ).data.some((v: { mmsi: number }) => v.mmsi === vessel.mmsi),
    { what: 'the vessel in the FLEET projections' },
  );

  try {
    await signIn(page, world.users.fleetManager);
    const problems = watchProblems(page);
    await page.goto(`/alerts?mmsi=${vessel.mmsi}&status=all`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Alert' }),
    ).toBeVisible();
    await expectRealtimeConnected(page);
    const table = page.getByRole('table', { name: 'Kotak masuk alert' });
    const row = table.getByRole('row', { name: new RegExp(vessel.name) });
    await expect(row).toHaveCount(0);
    const loads: string[] = [];
    page.on('request', (request) => {
      if (/\/api\/v2\/alerts\?/.test(request.url())) loads.push(request.url());
    });

    // At anchor until the detector (zone projection) answers; the page is not reloaded.
    const clock = new FixClock();
    let n = 0;
    const alert = await eventually(
      async () => {
        await ingestAll(world.aisIngestKey.key, [
          anchored(vessel.mmsi, spot, clock.next(), n++),
        ]);
        return (
          await manager.ok('/api/v2/alerts', { mmsi: vessel.mmsi, type: 'ews' })
        ).data[0];
      },
      { what: 'the EWS alert of the anchored vessel', intervalMs: 2000 },
    );
    expect(alert).toMatchObject({
      severity: 'critical',
      status: 'open',
      zoneId,
    });
    await expect(row).toBeVisible();
    await expect(row.getByTestId('alert-fresh')).toBeVisible();
    await expect(
      page
        .getByRole('region', { name: /Notifications/i })
        .getByText(new RegExp(vessel.name))
        .first(),
    ).toBeVisible();
    await screenshot(page, 'alerts-live-raised');

    await row.click();
    await expect(page).toHaveURL(new RegExp(`alert=${alert.id}`));
    const detail = page.getByTestId('alert-detail');
    await expect(
      detail.getByRole('heading', { name: new RegExp(vessel.name) }),
    ).toBeVisible();
    await expect(detail.getByText('Jarak ke pipa')).toBeVisible();
    await expect(
      detail.getByRole('button', { name: /Sumber metode/ }).first(),
    ).toBeVisible();
    await detail.getByRole('button', { name: 'Terima', exact: true }).click();
    await expect(page.getByText('Alert diterima')).toBeVisible();
    await expect(detail.getByText('Diterima').first()).toBeVisible();
    expect(
      (await manager.ok(`/api/v2/alerts/${alert.id}`)).status,
      'acknowledged on the server',
    ).toBe('acknowledged');
    await screenshot(page, 'alerts-detail-acknowledged');

    await test.step('a viewer reads the alert without the actions', async () => {
      const context = await browser.newContext();
      const viewerPage = await context.newPage();
      try {
        await signIn(viewerPage, world.users.viewer);
        await viewerPage.goto(
          `/alerts?mmsi=${vessel.mmsi}&status=all&alert=${alert.id}`,
        );
        const viewerDetail = viewerPage.getByTestId('alert-detail');
        await expect(
          viewerDetail.getByRole('heading', { name: new RegExp(vessel.name) }),
        ).toBeVisible();
        await expect(viewerDetail.getByText('Diterima').first()).toBeVisible();
        await expect(
          viewerDetail.getByRole('button', { name: 'Terima', exact: true }),
        ).toHaveCount(0);
        await expect(
          viewerDetail.getByRole('button', { name: 'Selesaikan', exact: true }),
        ).toHaveCount(0);
      } finally {
        await context.close();
      }
    });

    await test.step('the vessel gets under way: resolved by the detector, live', async () => {
      const before = loads.length;
      await ingestAll(
        world.aisIngestKey.key,
        track({
          mmsi: vessel.mmsi,
          start: spot,
          from: clock.next(),
          count: 3,
          stepS: 1,
          sogKn: 8,
          cogDeg: 0,
        }),
      );
      await expect(
        detail
          .getByTestId('alert-resolution')
          .getByText('Selesai otomatis oleh detektor'),
      ).toBeVisible({ timeout: 60_000 });
      await expect(
        detail.getByText('Selesai', { exact: true }).first(),
      ).toBeVisible();
      const resolved = await manager.ok(`/api/v2/alerts/${alert.id}`);
      expect(resolved).toMatchObject({
        status: 'resolved',
        resolutionMessageKey: 'safety.ews.resolved_safe',
      });
      // Pushed, not polled: the inbox list was not fetched again for the change.
      expect(loads.length - before).toBe(0);
      await screenshot(page, 'alerts-detail-resolved');
      await page.keyboard.press('Escape');
      await expect(row.getByTestId('alert-resolved-by-detector')).toBeVisible();
    });

    expect(problems).toEqual([]);
  } finally {
    await orgAdmin.delete(`/api/v2/zones/${zoneId}`);
  }
});
