/**
 * Provisions one run of the browser tests through public APIs only (like
 * api/global-setup.ts, without the primary upstream simulator): a shipping
 * company and an authority, one user per role (invited by the platform admin;
 * the invitation is read from Mailpit and accepted), an `ais:ingest` key, an
 * unused MMSI block, and the fleet vessel "Voyager" that sailed a 60-minute
 * voyage with six manual fuel readings, so telemetry and emission have
 * computed figures before the pages are opened.
 */
import { randomBytes, randomInt } from 'node:crypto';

import { expect, test as setup } from '@playwright/test';

import { ingestAll, track } from '../api/support/ais.js';
import { config } from '../api/support/config.js';
import { Client, expectStatus, login, request } from '../api/support/http.js';
import { linkToken, waitForMail } from '../api/support/mailpit.js';
import { eventually } from '../api/support/wait.js';
import { createFleetVessel } from './support/data.js';
import {
  saveWorld,
  type RoleKey,
  type UiOrg,
  type UiUser,
  type UiWorld,
} from './support/world.js';

const MINUTE = 60_000;

async function unusedMmsiBlock(admin: Client): Promise<number> {
  for (let attempt = 0; attempt < 20; attempt++) {
    // 9-digit MMSIs 53xxxxx00–53xxxxx99 (the API suite uses 52…): a random block of 100.
    const block = 530_000_000 + randomInt(0, 100_000) * 100;
    const mmsis = Array.from({ length: 100 }, (_, i) => block + i);
    const vessels = await admin.ok('/api/v2/vessels', {
      mmsi: mmsis,
      pageSize: 100,
    });
    const latest = await admin.ok('/api/v2/ais/latest', { mmsi: mmsis });
    if (vessels.data.length === 0 && latest.length === 0) return block;
  }
  throw new Error('no unused MMSI block found');
}

async function createOrg(
  admin: Client,
  name: string,
  kind: UiOrg['kind'],
): Promise<UiOrg> {
  const response = expectStatus(
    await admin.post('/api/v2/organizations', { name, kind }),
    201,
  );
  return { id: response.body.id, name, kind };
}

async function invite(
  admin: Client,
  key: RoleKey,
  role: UiUser['role'],
  org: UiOrg,
  runId: string,
  password: string,
): Promise<UiUser> {
  const email = `${runId}-${key}@e2e.example.com`.toLowerCase();
  const name = `UI ${key} ${runId}`;
  expectStatus(
    await admin.post(`/api/v2/organizations/${org.id}/members`, {
      email,
      name,
      role,
      locale: 'id',
    }),
    201,
  );
  const mail = await waitForMail(email, (m) =>
    /accept-invite/.test(`${m.Text}${m.HTML}`),
  );
  expectStatus(
    await request('POST', '/api/v2/auth/password/reset', {
      body: { token: linkToken(mail), password },
    }),
    204,
  );
  const session = await login(email, password);
  return {
    key,
    role,
    email,
    password,
    name,
    userId: session.body.user.id,
    orgId: org.id,
  };
}

setup(
  'provision organizations, users per role, vessels, voyage and readings',
  async () => {
    const started = new Date();
    const runId = `ui${started.toISOString().slice(2, 16).replace(/[-:T]/g, '')}${randomBytes(2).toString('hex')}`;

    expectStatus(await request('GET', '/.well-known/jwks.json'), 200);
    const adminSession = await login(config.admin.email, config.admin.password);
    const admin = new Client('superAdmin', { token: adminSession.accessToken });
    const platformOrgId: string = adminSession.body.activeOrgId;

    const mmsiBase = await unusedMmsiBlock(admin);
    const orgs = {
      fleet: await createOrg(
        admin,
        `${runId} Pelayaran Nusantara`,
        'shipping_company',
      ),
      authority: await createOrg(admin, `${runId} KSOP`, 'authority'),
    };
    const password = `Ui-${randomBytes(6).toString('hex')}-9z`;
    const invitations: [RoleKey, UiUser['role'], UiOrg][] = [
      ['orgAdmin', 'org_admin', orgs.fleet],
      ['fleetManager', 'fleet_manager', orgs.fleet],
      ['viewer', 'viewer', orgs.fleet],
      ['authority', 'authority', orgs.authority],
    ];
    const invited = await Promise.all(
      invitations.map(([key, role, org]) =>
        invite(admin, key, role, org, runId, password),
      ),
    );
    const users = Object.fromEntries(
      invited.map((user) => [user.key, user]),
    ) as Record<RoleKey, UiUser>;
    users.superAdmin = {
      key: 'superAdmin',
      role: 'super_admin',
      email: config.admin.email,
      password: config.admin.password,
      name: adminSession.body.user.name ?? 'Platform admin',
      userId: adminSession.body.user.id,
      orgId: platformOrgId,
    };

    const aisKey = expectStatus(
      await admin.post('/api/v2/api-keys', {
        name: `${runId} AIS feed`,
        scopes: ['ais:ingest'],
        orgId: platformOrgId,
      }),
      201,
    ).body.apiKey as { id: string; key: string };

    const pick = async (path: string, code: string) => {
      const page = await admin.ok(path, { pageSize: 100 });
      const row = (page.data as { id: string; code: string }[]).find(
        (r) => r.code === code,
      );
      if (!row) throw new Error(`${path}: no ${code} (run pnpm stack:seed)`);
      return row.id;
    };
    const reference = {
      typeId: await pick('/api/v2/vessel-types', 'bulk_carrier'),
      fuelId: await pick('/api/v2/fuels', 'heavy_fuel_oil'),
      mainEngineId: await pick('/api/v2/engines', 'niigata_6m28bet'),
      auxEngineId: await pick('/api/v2/engines', 'man_d2866le'),
    };

    // Open Java Sea between Java and Borneo, away from the API suite's areas and the seeded zones.
    const area = {
      lat: -4.9 + randomInt(0, 1000) / 10_000,
      lon: 111.0 + randomInt(0, 2000) / 10_000,
    };

    // Voyager: 60 minutes at 12 kn east ending two minutes ago, a fix every 2 min,
    // and six manual fuel readings of 10 minutes (0.25 t ME + 0.03 t AE each).
    const manager = new Client('fleetManager', {
      token: (
        await login(users.fleetManager.email, users.fleetManager.password)
      ).accessToken,
    });
    const voyager = { mmsi: mmsiBase, name: `${runId} Voyager` };
    await createFleetVessel(manager, reference, voyager);
    await eventually(
      async () =>
        (
          await manager.ok('/api/v2/telemetry/vessels', { pageSize: 100 })
        ).data.some((v: { mmsi: number }) => v.mmsi === voyager.mmsi),
      { what: 'telemetry to know Voyager (FLEET projection)' },
    );
    const voyageStart = new Date(
      Math.floor((Date.now() - 62 * MINUTE) / MINUTE) * MINUTE,
    );
    const fixes = track({
      mmsi: voyager.mmsi,
      start: area,
      from: voyageStart,
      count: 31,
      stepS: 120,
      sogKn: 12,
      cogDeg: 90,
    });
    await ingestAll(aisKey.key, fixes);
    const readings = Array.from({ length: 6 }, (_, i) => ({
      mmsi: voyager.mmsi,
      periodStart: new Date(
        voyageStart.getTime() + i * 10 * MINUTE,
      ).toISOString(),
      time: new Date(
        voyageStart.getTime() + (i + 1) * 10 * MINUTE,
      ).toISOString(),
      fuelMeTon: 0.25,
      fuelAeTon: 0.03,
    }));
    await eventually(
      async () =>
        (await manager.get(`/api/v2/ais/vessels/${voyager.mmsi}/latest`)).body
          ?.time === fixes.at(-1)!.time.toISOString(),
      { what: 'the voyage in ais-processor' },
    );
    expectStatus(
      await manager.post('/api/v2/telemetry/readings', readings),
      202,
    );
    const current = await eventually(
      async () => {
        const response = await manager.get(
          `/api/v2/cii/vessels/${voyager.mmsi}/current`,
        );
        return response.status === 200 && response.body.segments >= 30
          ? response.body
          : undefined;
      },
      {
        what: 'the CII of Voyager (30 telemetry segments)',
        timeoutMs: 180_000,
      },
    );
    expect(current.grade).toMatch(/^[A-E]$/);

    const world: UiWorld = {
      runId,
      startedAt: started.toISOString(),
      mmsiBase,
      area,
      platformOrgId,
      orgs,
      users,
      aisIngestKey: aisKey,
      reference,
      voyager: {
        ...voyager,
        voyageStart: voyageStart.toISOString(),
        voyageEnd: fixes.at(-1)!.time.toISOString(),
        totalFuelTon: 6 * 0.28,
      },
    };
    saveWorld(world);
    console.log(
      `ui run ${runId}: MMSIs ${mmsiBase}–${mmsiBase + 99}, area ${area.lat.toFixed(4)},${area.lon.toFixed(4)}, organizations ${orgs.fleet.id} / ${orgs.authority.id}`,
    );
  },
);
