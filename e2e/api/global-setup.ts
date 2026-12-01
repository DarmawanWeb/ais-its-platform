/**
 * Provisions one run of the backend e2e suite through public APIs only:
 * organizations A and B (shipping companies) and an authority organization,
 * one user per role of spec §8.4 (invited by the platform admin; the
 * invitation e-mail is read from Mailpit and accepted with
 * `POST /auth/password/reset`), an `ais:ingest` API key, reference data ids,
 * an unused MMSI block and the primary upstream simulator.
 */
import { randomBytes, randomInt } from 'node:crypto';

import type { TestProject } from 'vitest/node';

import { config } from './support/config.js';
import { expectStatus, login, request } from './support/http.js';
import { linkToken, waitForMail } from './support/mailpit.js';
import { startUpstream, type UpstreamServer } from './support/upstream.js';
import { eventually } from './support/wait.js';
import type { OrgInfo, RoleKey, UserInfo, World } from './support/world.js';

let upstream: UpstreamServer | undefined;

async function unusedMmsiBlock(token: string): Promise<number> {
  for (let attempt = 0; attempt < 20; attempt++) {
    // 9-digit MMSIs 52xxxxx00–52xxxxx99: a random block of 100.
    const block = 520_000_000 + randomInt(0, 100_000) * 100;
    const mmsis = Array.from({ length: 100 }, (_, i) => block + i);
    const vessels = expectStatus(
      await request('GET', '/api/v2/vessels', {
        token,
        query: { mmsi: mmsis, pageSize: 100 },
      }),
      200,
    ).body as { data: unknown[] };
    const latest = expectStatus(
      await request('GET', '/api/v2/ais/latest', {
        token,
        query: { mmsi: mmsis },
      }),
      200,
    ).body as unknown[];
    if (vessels.data.length === 0 && latest.length === 0) return block;
  }
  throw new Error('no unused MMSI block found');
}

async function createOrg(
  token: string,
  name: string,
  kind: OrgInfo['kind'],
): Promise<OrgInfo> {
  const response = expectStatus(
    await request('POST', '/api/v2/organizations', {
      token,
      body: { name, kind },
    }),
    201,
  );
  return { id: response.body.id, name, kind };
}

async function inviteAndAccept(
  adminToken: string,
  key: RoleKey,
  role: UserInfo['role'],
  org: OrgInfo,
  runId: string,
  password: string,
): Promise<UserInfo> {
  const email = `${runId}-${key}@e2e.example.com`.toLowerCase();
  expectStatus(
    await request('POST', `/api/v2/organizations/${org.id}/members`, {
      token: adminToken,
      body: { email, name: `E2E ${key} ${runId}`, role, locale: 'en' },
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
    userId: session.body.user.id,
    orgId: org.id,
    token: session.accessToken,
  };
}

export default async function setup(
  project: TestProject,
): Promise<() => Promise<void>> {
  const started = new Date();
  // Run id: time plus randomness (names, e-mails and codes unique per run).
  const runId = `e2e${started.toISOString().slice(2, 16).replace(/[-:T]/g, '')}${randomBytes(2).toString('hex')}`;

  expectStatus(await request('GET', '/.well-known/jwks.json'), 200);
  const admin = await login(config.admin.email, config.admin.password);
  const adminToken = admin.accessToken;
  const platformOrgId: string = admin.body.activeOrgId;

  upstream = await startUpstream(config.webhookBind);

  const mmsiBase = await unusedMmsiBlock(adminToken);
  const orgs = {
    a: await createOrg(adminToken, `${runId} Shipping A`, 'shipping_company'),
    b: await createOrg(adminToken, `${runId} Shipping B`, 'shipping_company'),
    authority: await createOrg(adminToken, `${runId} Authority`, 'authority'),
  };

  const password = `E2e-${randomBytes(6).toString('hex')}-9z`;
  const invitations: [RoleKey, UserInfo['role'], OrgInfo][] = [
    ['orgAdminA', 'org_admin', orgs.a],
    ['fleetManagerA', 'fleet_manager', orgs.a],
    ['viewerA', 'viewer', orgs.a],
    ['orgAdminB', 'org_admin', orgs.b],
    ['viewerB', 'viewer', orgs.b],
    ['authority', 'authority', orgs.authority],
  ];
  const invited = await Promise.all(
    invitations.map(([key, role, org]) =>
      inviteAndAccept(adminToken, key, role, org, runId, password),
    ),
  );
  const users = Object.fromEntries(
    invited.map((user) => [user.key, user]),
  ) as Record<RoleKey, UserInfo>;
  users.superAdmin = {
    key: 'superAdmin',
    role: 'super_admin',
    email: config.admin.email,
    password: config.admin.password,
    userId: admin.body.user.id,
    orgId: platformOrgId,
    token: adminToken,
  };

  const createdKey = expectStatus(
    await request('POST', '/api/v2/api-keys', {
      token: adminToken,
      body: {
        name: `${runId} AIS feed`,
        scopes: ['ais:ingest'],
        orgId: platformOrgId,
      },
    }),
    201,
  ).body.apiKey as { id: string; key: string };
  const key = createdKey.key;

  const pick = async (path: string, code: string) => {
    const page = expectStatus(
      await request('GET', path, {
        token: adminToken,
        query: { pageSize: 100 },
      }),
      200,
    ).body as { data: { id: string; code: string }[] };
    const row = page.data.find((r) => r.code === code);
    if (!row) throw new Error(`${path}: no ${code} (run pnpm stack:seed)`);
    return row.id;
  };
  const reference = {
    typeId: await pick('/api/v2/vessel-types', 'bulk_carrier'),
    typeCode: 'bulk_carrier',
    fuelId: await pick('/api/v2/fuels', 'heavy_fuel_oil'),
    mainEngineId: await pick('/api/v2/engines', 'niigata_6m28bet'),
    auxEngineId: await pick('/api/v2/engines', 'man_d2866le'),
  };

  // The ingestor (e2e overlay) connects to the simulated primary upstream.
  await eventually(() => upstream!.connected() > 0, {
    what: 'the ingestor to connect to the e2e primary upstream (stack started with --e2e?)',
    timeoutMs: 60_000,
  });

  const world: World = {
    runId,
    startedAt: started.toISOString(),
    mmsiBase,
    areaOrigin: {
      lat: -4.6 + randomInt(0, 1000) / 10_000,
      lon: 107.5 + randomInt(0, 1000) / 10_000,
    },
    platformOrgId,
    orgs,
    users,
    aisIngestKey: key,
    reference,
  };
  project.provide('world', world);
  console.log(
    `e2e run ${runId}: MMSIs ${mmsiBase}–${mmsiBase + 99}, organizations ${orgs.a.id} / ${orgs.b.id} / ${orgs.authority.id}`,
  );

  return async () => {
    await upstream?.close();
    // The run's ingest key must not outlive it (the platform admin's token may have expired).
    const session = await login(config.admin.email, config.admin.password);
    await request('DELETE', `/api/v2/api-keys/${createdKey.id}`, {
      token: session.accessToken,
    });
  };
}
