// The SPA through the gateway: sign in as the platform admin and open the live map.
import { expect, test } from '@playwright/test';

import { ADMIN } from './support.mjs';

test('platform admin signs in and opens the live map', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('/login');
  await expect(
    page.getByRole('heading', { name: 'Masuk ke konsol' }),
  ).toBeVisible();
  await page.getByLabel('Email').fill(ADMIN.email);
  await page.getByLabel('Kata sandi', { exact: true }).fill(ADMIN.password);
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Dashboard Armada' }),
  ).toBeVisible();

  await page.goto('/map');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await expect(page.getByTestId('vessel-count')).toBeVisible();
  await expect(page.getByTestId('map-status')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('map.png') });
  expect(errors).toEqual([]);
});
