/**
 * Administration on auth: the platform admin creates and deletes an
 * organization, invites a member whose invitation e-mail (Mailpit) is accepted
 * in the browser before the new user signs in, and issues an `ais:ingest` API
 * key that is shown once, works against the ingest API and stops working once
 * revoked.
 */
import { expect, test } from '@playwright/test';

import { legacyMessage } from '../api/support/ais.js';
import { request } from '../api/support/http.js';
import { linkToken, waitForMail } from '../api/support/mailpit.js';
import { screenshot, signIn, watchProblems } from './support/app.js';
import { loadWorld, mmsiOf, nameOf } from './support/world.js';

/** URL slug of an organization name, as auth derives it. */
const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

test('organizations: create an authority and delete it with its slug', async ({
  page,
}) => {
  const world = loadWorld();
  const name = nameOf(world, 'Otoritas Pelabuhan');
  const slug = slugOf(name);
  await signIn(page, world.users.superAdmin);
  const problems = watchProblems(page);
  await page.goto('/admin/organizations');
  const table = page.getByRole('table', { name: 'Organisasi' });
  // Search by the run id: earlier runs left their organizations (several pages).
  await expect(table.getByRole('row').nth(1)).toBeVisible();
  await page
    .getByRole('searchbox', { name: 'Cari organisasi' })
    .fill(world.runId);
  await expect(table.getByText(world.orgs.fleet.name)).toBeVisible();
  await expect(table.getByText(world.orgs.authority.name)).toBeVisible();

  await page.getByRole('button', { name: 'Organisasi baru' }).click();
  const create = page.getByRole('dialog', { name: 'Organisasi baru' });
  await create.getByRole('textbox', { name: 'Nama' }).fill(name);
  await expect(create.getByText(new RegExp(slug))).toBeVisible();
  await create.getByRole('radio', { name: /^Otoritas/ }).click();
  await create.getByRole('button', { name: 'Buat organisasi' }).click();
  await expect(page.getByText(`Organisasi ${name} dibuat`)).toBeVisible();
  await expect(table.getByText(slug)).toBeVisible();
  await screenshot(page, 'admin-organizations');

  await page.getByRole('button', { name: `Aksi untuk ${name}` }).click();
  await page.getByRole('menuitem', { name: /Hapus/ }).click();
  const remove = page.getByRole('dialog', { name: `Hapus ${name}?` });
  const confirm = remove.getByRole('button', { name: 'Hapus organisasi' });
  await expect(confirm).toBeDisabled();
  await remove.getByRole('textbox').fill(slug);
  await confirm.click();
  await expect(page.getByText(`Organisasi ${name} dihapus`)).toBeVisible();
  await expect(table.getByText(slug)).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('members: an invitation is accepted in the browser and the new member signs in', async ({
  page,
  browser,
}) => {
  const world = loadWorld();
  const email = `${world.runId}-invited@e2e.example.com`;
  const memberName = nameOf(world, 'Anggota baru');
  const password = `Kapal-${world.runId}-2026`;
  await signIn(page, world.users.orgAdmin);
  const problems = watchProblems(page);
  await page.goto('/admin/members');
  await expect(page.getByText(world.users.viewer.email)).toBeVisible();

  await page.getByRole('button', { name: 'Undang anggota' }).click();
  const invite = page.getByRole('dialog', { name: 'Undang anggota' });
  await invite.getByRole('textbox', { name: 'E-mail' }).fill(email);
  await invite.getByRole('textbox', { name: 'Nama' }).fill(memberName);
  await invite.getByRole('radio', { name: /^Pengamat/ }).click();
  await invite.getByRole('button', { name: 'Kirim undangan' }).click();
  await expect(page.getByText(`Undangan dikirim ke ${email}`)).toBeVisible();
  await page.getByRole('tab', { name: /Undangan/ }).click();
  await expect(
    page
      .getByRole('table', { name: 'Undangan' })
      .getByText(email, { exact: true }),
  ).toBeVisible();
  await screenshot(page, 'admin-members-invitations');

  const mail = await waitForMail(email, (m) =>
    /accept-invite/.test(`${m.Text}${m.HTML}`),
  );
  const context = await browser.newContext();
  const invited = await context.newPage();
  try {
    await invited.goto(
      `/accept-invite#token=${encodeURIComponent(linkToken(mail))}`,
    );
    await expect(
      invited.getByRole('heading', { name: 'Aktifkan akun Anda' }),
    ).toBeVisible();
    await invited.getByLabel('Kata sandi baru').fill(password);
    await invited.getByLabel('Ulangi kata sandi').fill(password);
    await invited.getByRole('button', { name: 'Aktifkan akun' }).click();
    await expect(invited.getByText('Akun aktif').first()).toBeVisible();
    await signIn(invited, { email, password });
    await expect(invited.getByTestId('user-menu')).toBeVisible();
  } finally {
    await context.close();
  }

  await page
    .getByRole('tab', { name: /Anggota/ })
    .first()
    .click();
  await expect(page.getByText(email)).toBeVisible();
  expect(problems).toEqual([]);
});

test('API keys: shown once, accepted by the ingest API, refused once revoked', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const world = loadWorld();
  const name = nameOf(world, 'Pusher mitra');
  await signIn(page, world.users.superAdmin);
  const problems = watchProblems(page);
  await page.goto(`/admin/api-keys?org=${world.platformOrgId}`);
  await page.getByRole('button', { name: 'Kunci API baru' }).click();
  const create = page.getByRole('dialog', { name: 'Kunci API baru' });
  await create.getByRole('textbox', { name: 'Nama' }).fill(name);
  for (const box of await create
    .getByRole('checkbox', { checked: true })
    .all()) {
    await box.uncheck();
  }
  await create.getByRole('checkbox', { name: /ais:ingest/ }).check();
  await create.getByRole('button', { name: 'Buat kunci' }).click();

  const secret = page.getByRole('dialog', { name: 'Salin kunci sekarang' });
  const key = await secret
    .getByRole('textbox', { name: 'Kunci API' })
    .inputValue();
  expect(key).toMatch(/^sk_[\w-]+_[\w-]+$/);
  await screenshot(page, 'admin-api-key-secret');
  await secret
    .getByRole('checkbox', { name: /Saya sudah menyimpan kunci/ })
    .check();
  await secret.getByRole('button', { name: 'Selesai' }).click();
  await expect(page.getByText(key)).toHaveCount(0);
  const table = page.getByRole('table', { name: 'Kunci API' });
  await expect(table.getByText(name, { exact: true })).toBeVisible();

  const report = () =>
    request('POST', '/api/v2/ingest/ais', {
      apiKey: key,
      body: [
        legacyMessage({
          mmsi: mmsiOf(world, 40),
          time: new Date(),
          lat: world.area.lat - 0.2,
          lon: world.area.lon,
          sog: 5,
          cog: 90,
          hdg: 90,
          navstatus: 0,
        }),
      ],
    });
  const accepted = await report();
  expect(accepted.status, accepted.text).toBe(202);
  expect(accepted.body).toMatchObject({ accepted: 1 });

  await table
    .getByRole('button', { name: new RegExp(`Cabut\\s*: ${name}`) })
    .click();
  await page
    .getByRole('alertdialog', { name: `Cabut ${name}?` })
    .getByRole('button', { name: 'Cabut' })
    .click();
  await expect(page.getByText(`Kunci ${name} dicabut`)).toBeVisible();
  await expect(table.getByText(name, { exact: true })).toHaveCount(0);
  // The ingestor caches a key's introspection for up to 60 s (kit, spec §8.6; ais-pipeline README).
  await expect
    .poll(async () => (await report()).status, {
      timeout: 90_000,
      intervals: [5_000],
    })
    .toBe(401);
  expect(problems).toEqual([]);
});
