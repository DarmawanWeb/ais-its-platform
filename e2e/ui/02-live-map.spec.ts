/**
 * Live map on the real AIS pipeline: positions ingested through the gateway
 * (`POST /api/v2/ingest/ais`) reach the map through ais-processor, NATS and
 * the realtime socket — a new vessel in view raises the vessel count without a
 * reload, the selected vessel's panel follows its new position, and its track
 * (ais-processor's track API) plays in the panel.
 */
import { expect, test } from '@playwright/test';

import { anchored, ingestAll, track } from '../api/support/ais.js';
import { offset } from '../api/support/geo.js';
import {
  expectRealtimeConnected,
  screenshot,
  signIn,
  watchProblems,
} from './support/app.js';
import { createFleetVessel } from './support/data.js';
import { apiAs, loadWorld, mmsiOf, nameOf } from './support/world.js';

/** Latitude as the panel writes it (`CoordinateText`: 5 decimals and the hemisphere). */
const latText = (lat: number) =>
  `${Math.abs(lat).toFixed(5)}° ${lat < 0 ? 'S' : 'N'}`;

test('live map: ingested vessels appear and move in realtime; the panel plays the track', async ({
  page,
}) => {
  const world = loadWorld();
  const manager = await apiAs(world.users.fleetManager);
  const pelita = { mmsi: mmsiOf(world, 10), name: nameOf(world, 'Pelita') };
  const newcomer = mmsiOf(world, 11);
  const start = offset(world.area, 4000, 2000);
  await createFleetVessel(manager, world.reference, pelita);
  // Pelita steams north at 10 kn: ten fixes of the last ten minutes.
  const fixes = track({
    mmsi: pelita.mmsi,
    start,
    from: new Date(Date.now() - 10 * 60_000),
    count: 10,
    stepS: 60,
    sogKn: 10,
    cogDeg: 0,
  });
  await ingestAll(world.aisIngestKey.key, fixes);

  await signIn(page, world.users.fleetManager);
  const problems = watchProblems(page);
  await page.goto(
    `/map?lat=${world.area.lat + 0.03}&lon=${world.area.lon + 0.1}&z=11`,
  );
  await expect(page.getByTestId('map-canvas').first()).toBeVisible();
  await expectRealtimeConnected(page);
  const count = page.getByTestId('vessel-count');
  // Voyager (setup) and Pelita are in view.
  await expect
    .poll(async () => Number(await count.textContent()))
    .toBeGreaterThanOrEqual(2);

  await test.step('search selects a vessel; its panel shows the latest position', async () => {
    await page.getByTestId('map-search').fill(pelita.name);
    await page
      .getByRole('option', { name: new RegExp(pelita.name) })
      .first()
      .click();
    await expect(page).toHaveURL(new RegExp(`vessel=${pelita.mmsi}`));
    const panel = page.getByTestId('vessel-panel');
    await expect(panel.getByTestId('vessel-panel-name')).toHaveText(
      pelita.name,
    );
    await expect(panel.getByText('Armada Anda')).toBeVisible();
    const last = fixes.at(-1)!;
    await expect(panel).toContainText(latText(last.lat));
  });

  await test.step('a new vessel in view raises the count without a reload', async () => {
    // Let the panel's fly-to settle so the viewport (tile rooms) is stable.
    await page.waitForTimeout(1500);
    const before = Number(await count.textContent());
    const at = offset(start, -1500, 1500);
    await ingestAll(world.aisIngestKey.key, [
      anchored(newcomer, at, new Date()),
    ]);
    await expect
      .poll(async () => Number(await count.textContent()), { timeout: 30_000 })
      // (other test files may add vessels near the area meanwhile)
      .toBeGreaterThan(before);
  });

  await test.step('the selected vessel moves: the panel follows the realtime position', async () => {
    const panel = page.getByTestId('vessel-panel');
    const next = offset(fixes.at(-1)!, 1852, 0);
    await ingestAll(world.aisIngestKey.key, [
      { ...fixes.at(-1)!, time: new Date(), lat: next.lat, lon: next.lon },
    ]);
    await expect(panel).toContainText(latText(next.lat), { timeout: 30_000 });
    await screenshot(page, 'map-live-vessel-panel');
  });

  await test.step('the track of the last hours plays in the panel', async () => {
    const panel = page.getByTestId('vessel-panel');
    await panel.getByTestId('track-toggle').click();
    const time = panel.getByTestId('track-time');
    await expect(time).toBeVisible();
    const end = await time.textContent();
    await panel.getByTestId('track-slider').focus();
    await page.keyboard.press('Home');
    await expect(time).not.toHaveText(end ?? '');
    await screenshot(page, 'map-track');
  });

  expect(problems).toEqual([]);
});
