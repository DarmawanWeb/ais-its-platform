/**
 * Vessel detail of the fleet (fleet, ais-processor, emission, telemetry and
 * notification behind one page): Voyager of the setup is found in the
 * registry, its tabs show the hull and engines, the last AIS position, the CII
 * grade emission computed and the latest fuel readings, and its 60-minute
 * voyage plays on the live map.
 */
import { expect, test } from '@playwright/test';

import { screenshot, signIn, watchProblems } from './support/app.js';
import { apiAs, loadWorld } from './support/world.js';

test('vessel detail: registry search, tabs with live data, and the track on the map', async ({
  page,
}) => {
  const world = loadWorld();
  const { voyager } = world;
  const manager = await apiAs(world.users.fleetManager);
  const cii = await manager.ok(`/api/v2/cii/vessels/${voyager.mmsi}/current`);

  await signIn(page, world.users.fleetManager);
  const problems = watchProblems(page);
  await page.goto('/vessels');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Kapal' }),
  ).toBeVisible();
  const table = page.getByRole('table', { name: 'Daftar kapal' });
  await expect(table.getByText(voyager.name)).toBeVisible();
  await page
    .getByLabel('Cari kapal berdasarkan nama, MMSI atau IMO')
    .fill(String(voyager.mmsi));
  await expect(page).toHaveURL(new RegExp(`q=${voyager.mmsi}`));
  await expect(table.getByRole('row')).toHaveCount(2);
  await table.getByText(voyager.name).click();

  await expect(page).toHaveURL(new RegExp(`/vessels/${voyager.mmsi}$`));
  await expect(
    page.getByRole('heading', { level: 1, name: voyager.name }),
  ).toBeVisible();
  await expect(page.getByText('Armada Anda').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Mesin' })).toBeVisible();
  await screenshot(page, 'vessel-detail-overview');

  await page.getByRole('tab', { name: 'CII' }).click();
  const ciiPanel = page.getByRole('tabpanel');
  await expect(
    ciiPanel.getByText(cii.grade, { exact: true }).first(),
  ).toBeVisible();

  await page.getByRole('tab', { name: 'Telemetri' }).click();
  await expect(page.getByRole('tabpanel')).toContainText('0,28');

  await page.getByRole('tab', { name: 'Alert' }).click();
  await expect(
    page.getByRole('heading', { name: 'Alert kapal' }),
  ).toBeVisible();

  await page.getByRole('tab', { name: 'Live' }).click();
  await expect(
    page.getByRole('heading', { name: 'Posisi terakhir' }),
  ).toBeVisible();
  await screenshot(page, 'vessel-detail-live');
  const toMap = page.getByRole('link', { name: /Lintasan di peta/ });
  await expect(toMap).toHaveAttribute(
    'href',
    new RegExp(`/map\\?vessel=${voyager.mmsi}.*&track=1`),
  );
  await toMap.click();

  const panel = page.getByTestId('vessel-panel');
  await expect(panel.getByTestId('vessel-panel-name')).toHaveText(voyager.name);
  // The link (track=1) opens the panel with the track shown and framed in the free part of the map.
  await expect(panel.getByTestId('track-toggle')).toBeChecked();
  const time = panel.getByTestId('track-time');
  await expect(time).toBeVisible();
  // The track is framed once it is loaded (TrackFit, about 0.8 s of camera animation).
  await page.waitForTimeout(1500);
  const end = await time.textContent();
  await panel.getByTestId('track-slider').focus();
  await page.keyboard.press('Home');
  await expect(time).not.toHaveText(end ?? '');
  await screenshot(page, 'vessel-track-on-map');

  expect(problems).toEqual([]);
});
