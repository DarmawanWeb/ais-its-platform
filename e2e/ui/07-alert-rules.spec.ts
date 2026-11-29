/**
 * Alert rules on the notification service, end to end: the organization admin
 * creates a rule for critical navigation-safety alerts with an e-mail channel
 * through the editor; a real EWS alert of the organization (a vessel at anchor
 * near its pipeline) is delivered to that address (read from Mailpit) and the
 * rule's delivery history shows it; the rule is disabled and deleted again.
 */
import { expect, test } from '@playwright/test';

import { anchored, FixClock, ingestAll } from '../api/support/ais.js';
import { offset } from '../api/support/geo.js';
import { expectStatus } from '../api/support/http.js';
import { waitForMail } from '../api/support/mailpit.js';
import { eventually } from '../api/support/wait.js';
import { screenshot, signIn, watchProblems } from './support/app.js';
import { createFleetVessel } from './support/data.js';
import { apiAs, loadWorld, mmsiOf, nameOf } from './support/world.js';

test('alert rules: create an e-mail rule, receive a real alert, see the delivery, delete it', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const world = loadWorld();
  const admin = await apiAs(world.users.orgAdmin);
  const manager = await apiAs(world.users.fleetManager);
  const ruleName = nameOf(world, 'EWS kritis');
  const address = `${world.runId}-ops@e2e.example.com`;
  await signIn(page, world.users.orgAdmin);
  const problems = watchProblems(page);

  await page.goto('/alert-rules');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Aturan Alert' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Buat aturan' }).first().click();
  const editor = page.getByRole('dialog', { name: 'Aturan alert baru' });
  await editor.getByRole('textbox', { name: 'Nama aturan' }).fill(ruleName);
  await editor
    .getByRole('checkbox', { name: /Keselamatan navigasi/ })
    .first()
    .check();
  await editor.getByRole('radio', { name: /Hanya alert kritis/ }).click();
  await editor.getByRole('textbox', { name: 'Tujuan kanal 1' }).fill(address);
  await screenshot(page, 'alert-rules-editor');
  await editor.getByRole('button', { name: 'Buat aturan' }).click();
  await expect(page.getByText(`Aturan "${ruleName}" dibuat`)).toBeVisible();
  const card = page.getByRole('article', { name: ruleName });
  await expect(card).toContainText(address);

  // A real critical EWS alert of the organization.
  const vessel = { mmsi: mmsiOf(world, 30), name: nameOf(world, 'Labuh') };
  const spot = offset(world.area, 20_000, 12_000);
  await createFleetVessel(manager, world.reference, vessel);
  const zoneId: string = expectStatus(
    await admin.post('/api/v2/zones', {
      code: `pl2-${world.runId}`,
      name: nameOf(world, 'Pipa aturan'),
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
  try {
    await eventually(
      async () =>
        (
          await manager.ok('/api/v2/telemetry/vessels', { pageSize: 100 })
        ).data.some((v: { mmsi: number }) => v.mmsi === vessel.mmsi),
      { what: 'the vessel in the FLEET projections' },
    );
    const clock = new FixClock();
    let n = 0;
    await eventually(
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
    const mail = await waitForMail(address, (m) =>
      m.Text.includes(String(vessel.mmsi)),
    );
    expect(mail.Subject).toMatch(/\S/);

    await test.step('the delivery history of the rule shows the e-mail', async () => {
      await page.reload();
      await card
        .getByRole('button', { name: `Aksi aturan ${ruleName}` })
        .click();
      await page.getByRole('menuitem', { name: /Riwayat pengiriman/ }).click();
      const history = page.getByRole('dialog');
      await expect(history.getByText(address).first()).toBeVisible();
      await expect(history.getByText(/Terkirim/).first()).toBeVisible();
      await screenshot(page, 'alert-rules-deliveries');
      await page.keyboard.press('Escape');
    });
  } finally {
    await admin.delete(`/api/v2/zones/${zoneId}`);
  }

  const toggle = card.getByRole('switch', {
    name: `Aktifkan aturan ${ruleName}`,
  });
  await toggle.click();
  await expect(
    page.getByText(`Aturan "${ruleName}" dinonaktifkan`),
  ).toBeVisible();
  await expect(toggle).not.toBeChecked();

  await card.getByRole('button', { name: `Aksi aturan ${ruleName}` }).click();
  await page.getByRole('menuitem', { name: /Hapus/ }).click();
  await page
    .getByRole('alertdialog', { name: `Hapus aturan "${ruleName}"?` })
    .getByRole('button', { name: 'Hapus aturan' })
    .click();
  await expect(page.getByText(`Aturan "${ruleName}" dihapus`)).toBeVisible();
  await expect(page.getByRole('article', { name: ruleName })).toHaveCount(0);

  expect(problems).toEqual([]);
});
