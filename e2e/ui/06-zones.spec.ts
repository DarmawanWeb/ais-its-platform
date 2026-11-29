/**
 * Zones editor on the geo service: the organization admin draws a point zone
 * on the map, saves it (the service stores it with a version), changes its
 * buffer (If-Match) and deletes it; the registry lists it as an organization
 * zone meanwhile, and a viewer of the organization sees zones read-only.
 */
import { expect, test } from '@playwright/test';

import { screenshot, signIn, watchProblems } from './support/app.js';
import { apiAs, loadWorld, nameOf } from './support/world.js';

test('zones: draw a point zone, change its buffer and delete it', async ({
  page,
}) => {
  const world = loadWorld();
  const admin = await apiAs(world.users.orgAdmin);
  const name = nameOf(world, 'Titik pantau');
  await signIn(page, world.users.orgAdmin);
  const problems = watchProblems(page);

  await page.goto('/zones');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Zona & Geofence' }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Zona baru' }).click();
  await expect(page).toHaveURL(/\/zones\/new$/);
  const canvas = page.getByTestId('map-canvas');
  await expect(canvas).toBeVisible();
  await page.getByLabel('Nama').fill(name);
  await expect(page.getByLabel('Kode')).not.toHaveValue('');
  await page.getByRole('button', { name: 'Titik', exact: true }).click();
  const box = (await canvas.boundingBox())!;
  await page.waitForTimeout(500);
  await page.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.5);
  await expect(page.getByText('Point', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Buffer')).toHaveValue('500');
  await screenshot(page, 'zones-editor-new-point');
  await page.getByRole('button', { name: 'Buat zona' }).click();
  await expect(page.getByText(`Zona ${name} dibuat`)).toBeVisible();
  await expect(page).toHaveURL(/\/zones\/[0-9a-f-]{36}$/);
  const id = new URL(page.url()).pathname.split('/').at(-1)!;
  const stored = await admin.ok(`/api/v2/zones/${id}`);
  expect(stored).toMatchObject({
    name,
    orgId: world.orgs.fleet.id,
    geometryType: 'Point',
    bufferM: 500,
  });

  // The editor of the saved zone replaces the one of the new zone (the code is fixed now).
  await expect(page.getByText('Kode zona tidak dapat diubah.')).toBeVisible();
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.getByLabel('Buffer').fill('750');
  const save = page.getByRole('button', { name: 'Simpan perubahan' });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText(`Perubahan zona ${name} disimpan`)).toBeVisible();
  expect((await admin.ok(`/api/v2/zones/${id}`)).bufferM).toBe(750);

  await page.goto('/zones?scope=organization');
  const table = page.getByRole('table', { name: 'Daftar zona' });
  await expect(table.getByText(name)).toBeVisible();
  await screenshot(page, 'zones-registry');
  await table.getByText(name).click();
  await expect(page).toHaveURL(new RegExp(`/zones/${id}$`));

  await page.getByRole('button', { name: 'Hapus', exact: true }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Hapus' })
    .click();
  await expect(page).toHaveURL(/\/zones$/);
  await expect(page.getByText(`Zona ${name} dihapus`)).toBeVisible();
  expect((await admin.get(`/api/v2/zones/${id}`)).status).toBe(404);

  expect(problems).toEqual([]);
});

test('zones: a viewer reads the organization zones without editing them', async ({
  page,
}) => {
  const world = loadWorld();
  await signIn(page, world.users.viewer);
  const problems = watchProblems(page);
  await page.goto('/zones');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Zona & Geofence' }),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'Zona baru' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Impor GeoJSON' })).toHaveCount(
    0,
  );
  await page.goto('/zones/new');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Akses ditolak' }),
  ).toBeVisible();
  expect(problems).toEqual([]);
});
