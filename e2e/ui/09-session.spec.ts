/**
 * Profile and session on auth: the profile shows the account and its active
 * sessions and renames it; the access token is renewed from the refresh
 * cookie when it expires (browser clock moved past the 15-minute TTL), when
 * the server refuses it (401 → refresh → the request is repeated) and on a
 * page reload; signing out revokes the refresh cookie, so neither a reload nor
 * a deep link brings the session back.
 */
import { expect, test } from '@playwright/test';

import { refresh } from '../api/support/http.js';
import {
  screenshot,
  sidebar,
  signIn,
  signOut,
  watchProblems,
} from './support/app.js';
import { apiAs, loadWorld, nameOf } from './support/world.js';

test('profile: the account, its sessions and a new display name', async ({
  page,
}) => {
  const world = loadWorld();
  const user = world.users.viewer;
  const name = nameOf(world, 'Pengamat Utama');
  await signIn(page, user);
  const problems = watchProblems(page);
  await page.goto('/profile');
  await expect(page.getByText(user.email).first()).toBeVisible();
  const sessions = page.getByRole('list', { name: 'Daftar sesi aktif' });
  await expect(sessions.getByText('Sesi ini')).toBeVisible();
  await screenshot(page, 'profile');

  await page.getByRole('button', { name: 'Ubah nama' }).click();
  await page.getByRole('textbox', { name: 'Nama tampil' }).fill(name);
  await page.getByRole('button', { name: /Simpan/ }).click();
  await expect(page.getByText('Nama berhasil diperbarui')).toBeVisible();
  await expect(page.getByTestId('profile-name')).toHaveText(name);
  expect((await (await apiAs(user)).ok('/api/v2/me')).name).toBe(name);
  expect(problems).toEqual([]);
});

test('session: renewed when the access token expires or is refused, restored on reload', async ({
  page,
}) => {
  const world = loadWorld();
  await page.clock.install();
  await signIn(page, world.users.fleetManager);
  const problems = watchProblems(page);
  const refreshes: number[] = [];
  page.on('response', (response) => {
    if (response.url().endsWith('/api/v2/auth/refresh'))
      refreshes.push(response.status());
  });

  await test.step('the browser clock passes the 15-minute TTL: renewed by the timer', async () => {
    const renewed = page.waitForResponse((r) =>
      r.url().endsWith('/api/v2/auth/refresh'),
    );
    await page.clock.fastForward('16:00');
    expect((await renewed).status()).toBe(200);
    await sidebar(page).locator('a[href="/vessels"]').click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Kapal' }),
    ).toBeVisible();
    await expect(
      page.getByRole('table', { name: 'Daftar kapal' }),
    ).toContainText(world.voyager.name);
  });

  await test.step('the server refuses the token: refresh, then the request again', async () => {
    const before = refreshes.length;
    // The next vessel list goes out with a token the server does not accept (as an expired one).
    await page.route(
      '**/api/v2/vessels?**',
      (route) =>
        route.continue({
          headers: {
            ...route.request().headers(),
            authorization: 'Bearer expired.e2e.token',
          },
        }),
      { times: 1 },
    );
    const refused = page.waitForResponse(
      (r) => r.url().includes('/api/v2/vessels?') && r.status() === 401,
    );
    const repeated = page.waitForResponse(
      (r) => r.url().includes('/api/v2/vessels?') && r.status() === 200,
    );
    await sidebar(page).locator('a[href="/dashboard"]').click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await sidebar(page).locator('a[href="/vessels"]').click();
    await page
      .getByLabel('Cari kapal berdasarkan nama, MMSI atau IMO')
      .fill(world.runId);
    await refused;
    await repeated;
    expect(refreshes.slice(before)).toContain(200);
    await expect(
      page.getByRole('table', { name: 'Daftar kapal' }),
    ).toContainText(world.voyager.name);
  });

  await test.step('a reload restores the session from the refresh cookie', async () => {
    await page.reload();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Kapal' }),
    ).toBeVisible();
    await expect(page).not.toHaveURL(/\/login/);
  });

  // The refused request is the step's own doing.
  expect(
    problems.filter((line) => !line.startsWith('401 GET /api/v2/vessels?')),
  ).toEqual([]);
});

test('sign-out revokes the session: no reload or deep link brings it back', async ({
  page,
  context,
}) => {
  const world = loadWorld();
  await signIn(page, world.users.authority);
  const before = (await context.cookies()).find(
    (cookie) => cookie.name === 'aisits_rt',
  );
  expect(before?.httpOnly, 'the refresh token is an HttpOnly cookie').toBe(
    true,
  );
  // The app leaves for the login page at once and revokes the session in the background.
  const revoked = page.waitForResponse((response) =>
    response.url().endsWith('/api/v2/auth/logout'),
  );
  await signOut(page);
  expect((await revoked).status()).toBe(204);
  await expect(
    page.getByRole('heading', { name: 'Masuk ke konsol' }),
  ).toBeVisible();
  const cookies = await context.cookies();
  expect(cookies.find((cookie) => cookie.name === 'aisits_rt')).toBeUndefined();
  // Revoked on the server: the old cookie no longer refreshes anything.
  expect((await refresh(before!.value)).status).toBe(401);
  await page.reload();
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/alerts');
  await expect(page).toHaveURL(/\/login/);
  await expect(
    page.getByRole('heading', { name: 'Masuk ke konsol' }),
  ).toBeVisible();
  await screenshot(page, 'login');
});
