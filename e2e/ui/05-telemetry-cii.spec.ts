/**
 * Computed figures on the real services: telemetry sums Voyager's six fuel
 * readings (1.68 t), emission attributes them to the voyage and computes the
 * CII (attained, required, rating, grade) — the pages show the same values
 * as the APIs, each with its method source (MethodInfo) that opens the
 * methodology catalogue at the method.
 */
import { expect, test } from '@playwright/test';

import { idNumber, screenshot, signIn, watchProblems } from './support/app.js';
import { apiAs, loadWorld } from './support/world.js';

test('telemetry: the voyage readings and their total with the method source', async ({
  page,
}) => {
  const world = loadWorld();
  const { voyager } = world;
  await signIn(page, world.users.fleetManager);
  const problems = watchProblems(page);
  await page.goto('/telemetry');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Telemetri' }),
  ).toBeVisible();
  const picker = page.getByRole('list', { name: 'Kapal armada' });
  await picker.getByRole('button', { name: new RegExp(voyager.name) }).click();
  await expect(page).toHaveURL(new RegExp(`mmsi=${voyager.mmsi}`));
  await expect(
    page.getByRole('heading', { level: 2, name: voyager.name }),
  ).toBeVisible();

  const total = page
    .getByText('Total BBM', { exact: true })
    .locator('xpath=ancestor::*[3]');
  await expect(total).toContainText(idNumber(voyager.totalFuelTon, 2));
  await expect(page.getByText('6 pembacaan').first()).toBeVisible();
  await expect(
    page.getByRole('figure', { name: /Grafik konsumsi bahan bakar/ }),
  ).toBeVisible();
  await screenshot(page, 'telemetry-voyager');

  await page
    .getByRole('button', { name: /^Sumber metode: / })
    .first()
    .click();
  const open = page.getByRole('link', {
    name: 'Buka di Metodologi & Referensi',
  });
  await expect(open).toBeVisible();
  await screenshot(page, 'telemetry-method-source');
  await open.click();
  await expect(page).toHaveURL(/\/methodology#[a-z_]+\.[a-z_.]+$/);
  const id = decodeURIComponent(new URL(page.url()).hash.slice(1));
  await expect(page.locator(`[id="${id}"]`)).toBeInViewport();

  expect(problems).toEqual([]);
});

test('CII: the vessel figures match emission, with method sources and the methodology link', async ({
  page,
}) => {
  const world = loadWorld();
  const { voyager } = world;
  const manager = await apiAs(world.users.fleetManager);
  const current = await manager.ok(
    `/api/v2/cii/vessels/${voyager.mmsi}/current`,
  );

  await signIn(page, world.users.fleetManager);
  const problems = watchProblems(page);
  await page.goto('/cii');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const row = page.getByRole('row', { name: new RegExp(voyager.name) });
  await expect(
    row
      .locator(
        `[aria-label^="Peringkat CII ${current.grade} "], [title^="Peringkat CII ${current.grade} "]`,
      )
      .first(),
  ).toBeVisible();
  await row.click();
  await expect(page).toHaveURL(
    new RegExp(`/cii/vessels/${voyager.mmsi}(\\?year=\\d+)?$`),
  );
  await expect(
    page.getByRole('heading', { level: 1, name: voyager.name }),
  ).toBeVisible();

  const main = page.getByRole('main');
  await expect(main.getByText('CII tercapai').first()).toBeVisible();
  await expect(main).toContainText(idNumber(current.attained, 2));
  await expect(main).toContainText(idNumber(current.required, 2));
  await expect(main).toContainText(idNumber(current.rating, 3));
  await expect(
    page.getByRole('img', {
      name: new RegExp(`Skala peringkat CII: tercapai`),
    }),
  ).toBeVisible();
  await screenshot(page, 'cii-vessel-voyager', { fullPage: true });

  // ⓘ source of the attained CII → methodology deep link.
  await page
    .getByRole('button', {
      name: /^Sumber metode: (cii\.attained_accumulation|CII attained|CII tercapai)/,
    })
    .first()
    .click();
  await page
    .getByRole('link', { name: 'Buka di Metodologi & Referensi' })
    .click();
  await expect(page).toHaveURL(/\/methodology#cii\.attained_accumulation$/);
  await expect(
    page.locator('[id="cii.attained_accumulation"]'),
  ).toBeInViewport();
  await screenshot(page, 'methodology-cii-attained');

  expect(problems).toEqual([]);
});
