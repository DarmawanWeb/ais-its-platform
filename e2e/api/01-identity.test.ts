/**
 * Scenario 1 — identity (spec §8, auth README): platform admin login, refresh
 * rotation with reuse detection, logout; organizations and users of every
 * role (global setup: invited and accepted by e-mail); each role's allowed and
 * forbidden calls on a representative endpoint per service; API keys for AIS
 * ingest; MFA (TOTP) sign-in.
 */
import {
  ROLE_PERMISSIONS,
  type Permission,
  type Role,
} from '@darmawanweb/ais-its-contracts/auth';
import { describe, expect, it } from 'vitest';

import { config } from './support/config.js';
import {
  Client,
  describe as show,
  expectStatus,
  login,
  logout,
  refresh,
  request,
} from './support/http.js';
import { linkToken, waitForMail } from './support/mailpit.js';
import { TotpGenerator } from './support/totp.js';
import { useWorld, type RoleKey } from './support/world.js';

const kit = useWorld(1);
const { world } = kit;

function jwtParts(token: string): { header: any; payload: any } {
  const [header, payload] = token.split('.');
  const decode = (part: string | undefined) =>
    JSON.parse(Buffer.from(part ?? '', 'base64url').toString('utf8'));
  return { header: decode(header), payload: decode(payload) };
}

/** The five roles of spec §8.4, each with the user that holds it in the test organizations. */
const ROLE_USERS: [RoleKey, Role[]][] = [
  ['superAdmin', ['super_admin', 'org_admin']],
  ['orgAdminA', ['org_admin']],
  ['fleetManagerA', ['fleet_manager']],
  ['authority', ['authority']],
  ['viewerA', ['viewer']],
];

const permissionsOf = (roles: readonly Role[]) =>
  new Set(roles.flatMap((role) => ROLE_PERMISSIONS[role]));

interface Probe {
  readonly service: string;
  readonly method: 'GET' | 'POST' | 'PATCH';
  readonly path: (user: RoleKey) => string;
  readonly body?: unknown;
  /** The permission (spec §8.4) or the platform-admin rule (spec §5). */
  readonly needs: Permission | 'platform_admin';
  /**
   * Status of an allowed call. Write probes send an invalid body or an
   * unknown id: the permission guard runs before validation and lookups, so
   * an allowed principal gets 400 / 404 and nothing is written.
   */
  readonly allowed: number;
  /** Problem code of a refusal (default FORBIDDEN, PLATFORM_ADMIN_REQUIRED for platform-admin routes). */
  readonly deniedCode?: string;
}

const orgOf = (user: RoleKey) => world.users[user].orgId;
const UNKNOWN = '01900000-0000-7000-8000-000000000000';

const PROBES: Probe[] = [
  {
    service: 'auth',
    method: 'GET',
    path: () => '/api/v2/organizations',
    needs: 'org:manage',
    allowed: 200,
  },
  {
    service: 'auth',
    method: 'GET',
    path: (u) => `/api/v2/organizations/${orgOf(u)}/members`,
    needs: 'user:manage',
    allowed: 200,
  },
  {
    service: 'auth',
    method: 'GET',
    path: () => '/api/v2/api-keys',
    needs: 'api_key:manage',
    allowed: 200,
  },
  {
    service: 'auth',
    method: 'GET',
    path: () => '/api/v2/audit-logs',
    needs: 'audit:read',
    allowed: 200,
  },
  {
    service: 'fleet',
    method: 'GET',
    path: () => '/api/v2/vessels',
    needs: 'vessel:read',
    allowed: 200,
  },
  {
    service: 'fleet',
    method: 'POST',
    path: () => '/api/v2/vessels',
    body: {},
    needs: 'vessel:write',
    allowed: 400,
  },
  {
    service: 'fleet',
    method: 'POST',
    path: () => '/api/v2/fuels',
    body: {},
    needs: 'reference:write',
    allowed: 400,
  },
  {
    service: 'fleet',
    method: 'POST',
    path: () => `/api/v2/vessels/${UNKNOWN}/republish`,
    needs: 'platform_admin',
    allowed: 404,
  },
  {
    service: 'ais-ingestor',
    method: 'GET',
    path: () => '/api/v2/ingest/status',
    needs: 'platform_admin',
    allowed: 200,
  },
  {
    service: 'ais-processor',
    method: 'GET',
    path: () => '/api/v2/ais/stats',
    needs: 'ais:read',
    allowed: 200,
  },
  {
    service: 'telemetry',
    method: 'GET',
    path: () => '/api/v2/telemetry/vessels',
    needs: 'telemetry:read',
    allowed: 200,
  },
  {
    service: 'telemetry',
    method: 'POST',
    path: () => '/api/v2/telemetry/readings',
    body: {},
    needs: 'telemetry:write',
    allowed: 400,
  },
  {
    service: 'telemetry',
    method: 'GET',
    path: () => '/api/v2/telemetry/devices',
    needs: 'device:manage',
    allowed: 200,
  },
  {
    service: 'emission',
    method: 'GET',
    path: () => '/api/v2/cii/fleet/summary',
    needs: 'cii:read',
    allowed: 200,
  },
  {
    service: 'emission',
    method: 'GET',
    path: () => '/api/v2/seemp/measures',
    needs: 'seemp:read',
    allowed: 200,
  },
  {
    service: 'emission',
    method: 'POST',
    path: () => '/api/v2/seemp/vessels/525000000/simulate',
    body: {},
    needs: 'seemp:simulate',
    allowed: 400,
  },
  {
    service: 'emission',
    method: 'GET',
    path: () => '/api/v2/cii/recompute-jobs',
    needs: 'platform_admin',
    allowed: 200,
  },
  {
    service: 'geo',
    method: 'GET',
    path: () => '/api/v2/zones',
    needs: 'zone:read',
    allowed: 200,
  },
  {
    service: 'geo',
    method: 'POST',
    path: () => '/api/v2/zones',
    body: {},
    needs: 'zone:write',
    allowed: 400,
  },
  {
    service: 'safety',
    method: 'GET',
    path: () => '/api/v2/safety/vessels',
    needs: 'safety:read',
    allowed: 200,
  },
  {
    service: 'surveillance',
    method: 'GET',
    path: () => '/api/v2/surveillance/events',
    needs: 'surveillance:read',
    allowed: 200,
  },
  {
    service: 'surveillance',
    method: 'PATCH',
    path: () => `/api/v2/surveillance/events/${UNKNOWN}`,
    body: { status: 'confirmed' },
    needs: 'surveillance:review',
    allowed: 404,
  },
  {
    service: 'notification',
    method: 'GET',
    path: () => '/api/v2/alerts',
    needs: 'alert:read',
    allowed: 200,
  },
  {
    service: 'notification',
    method: 'POST',
    path: () => `/api/v2/alerts/${UNKNOWN}/ack`,
    needs: 'alert:ack',
    allowed: 404,
  },
  {
    service: 'notification',
    method: 'GET',
    path: () => '/api/v2/alert-rules',
    needs: 'alert_rule:write',
    allowed: 200,
  },
];

describe('scenario 1: identity', () => {
  it('the platform admin signs in: EdDSA access token with the §8.2 claims, kid in the JWKS, refresh cookie', async () => {
    const response = expectStatus(
      await request('POST', '/api/v2/auth/login', { body: config.admin }),
      200,
    );
    const { header, payload } = jwtParts(response.body.accessToken);
    expect(header.alg).toBe('EdDSA');
    expect(payload).toMatchObject({
      iss: 'ais-its-auth',
      aud: 'ais-its-api',
      typ: 'access',
      sub: world.users.superAdmin.userId,
    });
    expect(payload.roles).toEqual(expect.arrayContaining(['super_admin']));
    expect(payload.exp - payload.iat).toBe(900);
    const jwks = expectStatus(
      await request('GET', '/.well-known/jwks.json'),
      200,
    ).body;
    expect(jwks.keys.map((k: { kid: string }) => k.kid)).toContain(header.kid);
    const cookie = response.headers
      .getSetCookie()
      .find((c) => c.startsWith('aisits_rt='));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\/api\/v2\/auth/);
    expect(response.body.user.isPlatformAdmin).toBe(true);
  });

  it('refuses a wrong password with the same answer as an unknown account', async () => {
    const wrong = await request('POST', '/api/v2/auth/login', {
      body: { email: world.users.viewerB.email, password: 'Wrong-password-1' },
    });
    expect(wrong.status).toBe(401);
    expect(wrong.body.code).toBe('INVALID_CREDENTIALS');
    expect(wrong.headers.get('content-type')).toMatch(
      /application\/problem\+json/,
    );
    const unknown = await request('POST', '/api/v2/auth/login', {
      body: {
        email: `nobody-${world.runId}@e2e.example.com`,
        password: 'Wrong-password-1',
      },
    });
    expect(unknown.status).toBe(401);
    expect(unknown.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('rotates the refresh token, checks the Origin and revokes the family on reuse', async () => {
    const session = await login(
      world.users.viewerB.email,
      world.users.viewerB.password,
    );
    const foreign = await refresh(
      session.refreshCookie,
      'https://evil.example.org',
    );
    expect(foreign.status, show(foreign)).toBe(403);
    expect(foreign.body.code).toBe('ORIGIN_NOT_ALLOWED');

    const rotated = expectStatus(await refresh(session.refreshCookie), 200);
    expect(rotated.body.accessToken).toBeTruthy();
    expect(rotated.refreshCookie).toBeTruthy();
    expect(rotated.refreshCookie).not.toBe(session.refreshCookie);
    const me = expectStatus(
      await request('GET', '/api/v2/me', { token: rotated.body.accessToken }),
      200,
    ).body;
    expect(me.email).toBe(world.users.viewerB.email);

    const reused = await refresh(session.refreshCookie);
    expect(reused.status).toBe(401);
    expect(reused.body.code).toBe('REFRESH_TOKEN_REUSED');
    // The whole family is revoked: the successor no longer works either.
    const successor = await refresh(rotated.refreshCookie!);
    expect(successor.status).toBe(401);
  });

  it('logout revokes the session', async () => {
    const session = await login(
      world.users.viewerB.email,
      world.users.viewerB.password,
    );
    const sessions = expectStatus(
      await request('GET', '/api/v2/auth/sessions', {
        token: session.accessToken,
      }),
      200,
    ).body;
    expect(JSON.stringify(sessions)).toContain('"current":true');
    expect((await logout(session.refreshCookie)).status).toBe(204);
    const after = await refresh(session.refreshCookie);
    expect(after.status).toBe(401);
    expect(after.body.code).toBe('INVALID_REFRESH_TOKEN');
  });

  it('every invited user holds exactly its role and the permissions of spec §8.4 in its organization', async () => {
    for (const [key, roles] of [
      ...ROLE_USERS,
      ['orgAdminB', ['org_admin']],
      ['viewerB', ['viewer']],
    ] as [RoleKey, Role[]][]) {
      const me = await kit.as[key].ok('/api/v2/me');
      expect([...me.roles].sort(), key).toEqual([...roles].sort());
      expect(me.activeOrgId, key).toBe(world.users[key].orgId);
      expect([...me.permissions].sort(), key).toEqual(
        [...permissionsOf(roles)].sort(),
      );
    }
    const orgs = await kit.as.superAdmin.ok('/api/v2/organizations', {
      search: world.runId,
      pageSize: 100,
    });
    expect(orgs.data.map((o: { id: string }) => o.id).sort()).toEqual(
      [world.orgs.a.id, world.orgs.b.id, world.orgs.authority.id].sort(),
    );
    const members = await kit.as.orgAdminA.ok(
      `/api/v2/organizations/${world.orgs.a.id}/members`,
    );
    expect(members.data.map((m: { role: string }) => m.role).sort()).toEqual([
      'fleet_manager',
      'org_admin',
      'viewer',
    ]);
  });

  describe('role matrix: one representative endpoint per service', () => {
    for (const probe of PROBES) {
      it(`${probe.service} ${probe.method} ${probe.path('viewerA').replace(/[0-9a-f-]{36}/, ':id')} (${probe.needs})`, async () => {
        for (const [key, roles] of ROLE_USERS) {
          const allowed =
            probe.needs === 'platform_admin'
              ? key === 'superAdmin'
              : permissionsOf(roles).has(probe.needs);
          const response = await kit.as[key].request(
            probe.method,
            probe.path(key),
            probe.body === undefined ? {} : { body: probe.body },
          );
          if (allowed) {
            expect(
              response.status,
              `${key} should pass: ${show(response)}`,
            ).toBe(probe.allowed);
          } else {
            expect(
              response.status,
              `${key} should be refused: ${show(response)}`,
            ).toBe(403);
            expect(response.body.code, key).toBe(
              probe.deniedCode ??
                (probe.needs === 'platform_admin'
                  ? 'PLATFORM_ADMIN_REQUIRED'
                  : 'FORBIDDEN'),
            );
          }
        }
      });
    }
  });

  it('HTTP conventions of spec §5 hold on every service', async () => {
    // Malformed path parameters are 400 VALIDATION_FAILED with the parameter as field.
    for (const [path, field] of [
      ['/api/v2/organizations/not-a-uuid', 'id'],
      ['/api/v2/vessels/not-a-uuid', 'id'],
      ['/api/v2/vessels/by-mmsi/0525005223', 'mmsi'],
      ['/api/v2/ais/vessels/12345/latest', 'mmsi'],
      ['/api/v2/telemetry/devices/not-a-uuid', 'id'],
      ['/api/v2/telemetry/vessels/1e5/status', 'mmsi'],
      ['/api/v2/cii/vessels/12/current', 'mmsi'],
      ['/api/v2/seemp/scenarios/not-a-uuid', 'id'],
      ['/api/v2/zones/not-a-uuid', 'id'],
      ['/api/v2/safety/events/not-a-uuid', 'id'],
      ['/api/v2/safety/vessels/12', 'mmsi'],
      ['/api/v2/surveillance/events/not-a-uuid', 'id'],
      ['/api/v2/alerts/not-a-uuid', 'id'],
    ] as const) {
      const response = await kit.as.superAdmin.get(path);
      expect(response.status, show(response)).toBe(400);
      expect(response.body.code, path).toBe('VALIDATION_FAILED');
      expect(
        response.body.errors?.map((e: { field: string }) => e.field),
        path,
      ).toContain(field);
      expect(response.headers.get('content-type'), path).toMatch(
        /application\/problem\+json/,
      );
    }
    // Page sizes above 100 are refused; the request id is echoed.
    for (const path of [
      '/api/v2/vessels',
      '/api/v2/zones',
      '/api/v2/alert-rules',
      '/api/v2/organizations',
    ]) {
      const response = await kit.as.superAdmin.get(path, { pageSize: 101 });
      expect(response.status, path).toBe(400);
    }
    for (const path of [
      '/api/v2/me',
      '/api/v2/vessels',
      '/api/v2/ais/stats',
      '/api/v2/telemetry/vessels',
      '/api/v2/cii/fleet/summary',
      '/api/v2/zones',
      '/api/v2/safety/vessels',
      '/api/v2/surveillance/events',
      '/api/v2/alerts',
      '/api/v2/ingest/status',
    ]) {
      const id = `e2e-${world.runId}-${path.length}`;
      const response = await kit.as.superAdmin.request('GET', path, {
        headers: { 'x-request-id': id },
      });
      expect(response.headers.get('x-request-id'), path).toBe(id);
    }
    // A bodiless JSON POST is accepted where the body is optional.
    const bodiless = await kit.as.viewerB.request(
      'POST',
      '/api/v2/alerts/read',
      { headers: { 'content-type': 'application/json' } },
    );
    expect([200, 201], show(bodiless)).toContain(bodiless.status);
  });

  it('membership rules: authority only in authority organizations, user:manage only for org admins', async () => {
    const notGrantable = await kit.as.orgAdminB.post(
      `/api/v2/organizations/${world.orgs.b.id}/members`,
      {
        email: `${world.runId}-x@e2e.example.com`,
        name: 'Not grantable',
        role: 'authority',
      },
    );
    expect(notGrantable.status, show(notGrantable)).toBe(422);
    expect(notGrantable.body.code).toBe('ROLE_NOT_GRANTABLE');
    const fleetManager = await kit.as.fleetManagerA.post(
      `/api/v2/organizations/${world.orgs.a.id}/members`,
      {
        email: `${world.runId}-y@e2e.example.com`,
        name: 'Forbidden',
        role: 'viewer',
      },
    );
    expect(fleetManager.status).toBe(403);
    const otherOrg = await kit.as.orgAdminA.get(
      `/api/v2/organizations/${world.orgs.b.id}/members`,
    );
    expect([403, 404]).toContain(otherOrg.status);
  });

  it('API keys: ais:ingest only from the platform admin, keys work on their scope only', async () => {
    const tenantIngest = await kit.as.orgAdminA.post('/api/v2/api-keys', {
      name: kit.name('tenant ingest'),
      scopes: ['ais:ingest'],
    });
    expect(tenantIngest.status, show(tenantIngest)).toBe(403);
    expect(tenantIngest.body.code).toBe('SCOPE_NOT_GRANTABLE');

    const created = expectStatus(
      await kit.as.orgAdminA.post('/api/v2/api-keys', {
        name: kit.name('telemetry key'),
        scopes: ['telemetry:ingest'],
      }),
      201,
    ).body.apiKey;
    expect(created.key).toMatch(/^sk_[0-9A-Za-z]{10}_[0-9A-Za-z]{32}$/);
    const listed = await kit.as.orgAdminA.ok('/api/v2/api-keys');
    const row = listed.data.find((k: { id: string }) => k.id === created.id);
    expect(row).toMatchObject({
      orgId: world.orgs.a.id,
      scopes: ['telemetry:ingest'],
      status: 'active',
    });
    expect(JSON.stringify(listed)).not.toContain(created.key);
    // B's admin does not see A's keys.
    const other = await kit.as.orgAdminB.ok('/api/v2/api-keys');
    expect(other.data.some((k: { id: string }) => k.id === created.id)).toBe(
      false,
    );

    const message = {
      message: {
        data: {
          valid: true,
          aistype: 1,
          mmsi: String(kit.mmsi(0)),
          navstatus: 0,
          lat: kit.area.lat,
          lon: kit.area.lon,
          sog: 0,
          cog: 0,
          hdg: 511,
          utc: 0,
        },
        port: 'E2E',
      },
      timestamp: new Date().toISOString(),
    };
    const ingest = (apiKey: string) =>
      request('POST', '/api/v2/ingest/ais', { apiKey, body: message });
    const accepted = expectStatus(await ingest(world.aisIngestKey), 202).body;
    expect(accepted).toMatchObject({ accepted: 1, rejected: 0 });
    const wrongScope = await ingest(created.key);
    expect(wrongScope.status).toBe(403);
    expect(wrongScope.body.code).toBe('INSUFFICIENT_SCOPE');
    const garbage = await ingest(
      'sk_AAAAAAAAAA_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
    );
    expect(garbage.status).toBe(401);
    expect(garbage.body.code).toBe('INVALID_API_KEY');
    // A user token of a tenant may not ingest (manual tests are for platform admins).
    const tenant = await kit.as.orgAdminA.post('/api/v2/ingest/ais', message);
    expect(tenant.status).toBe(403);
    expect(tenant.body.code).toBe('PLATFORM_ADMIN_REQUIRED');
    // Keys never authenticate routes without @AllowApiKey.
    expect(
      (await request('GET', '/api/v2/vessels', { apiKey: world.aisIngestKey }))
        .status,
    ).toBe(401);

    expect(
      (await kit.as.orgAdminA.delete(`/api/v2/api-keys/${created.id}`)).status,
    ).toBe(204);
    const revoked = await kit.as.orgAdminA.ok('/api/v2/api-keys', {
      includeRevoked: true,
    });
    expect(
      revoked.data.find((k: { id: string }) => k.id === created.id).status,
    ).toBe('revoked');
  });

  it('MFA: an invited user enables TOTP and then signs in with a second factor', async () => {
    const email = `${world.runId}-mfa@e2e.example.com`;
    const password = `Mfa-${world.runId}-7q`;
    expectStatus(
      await kit.as.orgAdminB.post(
        `/api/v2/organizations/${world.orgs.b.id}/members`,
        { email, name: 'E2E MFA', role: 'viewer', locale: 'en' },
      ),
      201,
    );
    const mail = await waitForMail(email, (m) =>
      /accept-invite/.test(m.Text + m.HTML),
    );
    expectStatus(
      await request('POST', '/api/v2/auth/password/reset', {
        body: { token: linkToken(mail), password },
      }),
      204,
    );
    const first = await login(email, password);
    const user = new Client('mfa', { token: first.accessToken });

    const setup = expectStatus(
      await user.post('/api/v2/auth/mfa/setup'),
      200,
      201,
    ).body;
    expect(setup.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    const totp = new TotpGenerator(setup.secret);
    expect(
      (await user.post('/api/v2/auth/mfa/enable', { code: totp.next() }))
        .status,
    ).toBe(204);
    expect((await user.ok('/api/v2/me')).mfaEnabled).toBe(true);

    const challenged = expectStatus(
      await request('POST', '/api/v2/auth/login', {
        body: { email, password },
      }),
      200,
    ).body;
    expect(challenged).toMatchObject({ mfaRequired: true });
    expect(challenged.accessToken).toBeUndefined();
    // The MFA token is no access token.
    expect(
      (await request('GET', '/api/v2/me', { token: challenged.mfaToken }))
        .status,
    ).toBe(401);
    const wrongCode = await request('POST', '/api/v2/auth/mfa/verify', {
      body: { mfaToken: challenged.mfaToken, code: '000000' },
    });
    expect(wrongCode.status).toBe(401);
    expect(wrongCode.body.code).toBe('INVALID_MFA_CODE');
    const verified = expectStatus(
      await request('POST', '/api/v2/auth/mfa/verify', {
        body: { mfaToken: challenged.mfaToken, code: totp.next() },
      }),
      200,
    );
    expect(verified.body.accessToken).toBeTruthy();
    expect(verified.refreshCookie).toBeTruthy();
    const second = new Client('mfa2', { token: verified.body.accessToken });
    expect(
      (await second.post('/api/v2/auth/mfa/disable', { code: totp.next() }))
        .status,
    ).toBe(204);
  });

  it('password reset by e-mail, and the platform admin switching organizations', async () => {
    const email = `${world.runId}-mfa@e2e.example.com`;
    expect(
      (
        await request('POST', '/api/v2/auth/password/forgot', {
          body: { email, locale: 'en' },
        })
      ).status,
    ).toBe(202);
    const mail = await waitForMail(email, (m) =>
      /reset-password/.test(m.Text + m.HTML),
    );
    const password = `Reset-${world.runId}-4k`;
    expectStatus(
      await request('POST', '/api/v2/auth/password/reset', {
        body: { token: linkToken(mail), password },
      }),
      204,
    );
    expect((await login(email, password)).accessToken).toBeTruthy();
    // Unknown addresses get the same answer (no account enumeration).
    expect(
      (
        await request('POST', '/api/v2/auth/password/forgot', {
          body: { email: `nobody-${world.runId}@e2e.example.com` },
        })
      ).status,
    ).toBe(202);

    const session = await login(config.admin.email, config.admin.password);
    const switched = expectStatus(
      await request('POST', '/api/v2/auth/switch-org', {
        token: session.accessToken,
        body: { orgId: world.orgs.b.id },
      }),
      200,
      201,
    ).body;
    expect(switched.activeOrgId).toBe(world.orgs.b.id);
    expect(jwtParts(switched.accessToken).payload.org).toBe(world.orgs.b.id);
    const me = expectStatus(
      await request('GET', '/api/v2/me', { token: switched.accessToken }),
      200,
    ).body;
    expect(me.roles).toContain('super_admin');
    // A tenant cannot switch into an organization it is no member of.
    const foreign = await kit.as.viewerA.post('/api/v2/auth/switch-org', {
      orgId: world.orgs.b.id,
    });
    expect([403, 404]).toContain(foreign.status);
    await logout(session.refreshCookie);
  });

  it('audit log records the identity actions of the run', async () => {
    const actions = await kit.as.orgAdminA.ok('/api/v2/audit-logs/actions', {
      from: world.startedAt,
    });
    const names = actions.data.map((a: { action: string }) => a.action);
    expect(names).toEqual(
      expect.arrayContaining(['api_key.create', 'api_key.revoke']),
    );
    // The platform admin sees the invitations of every organization.
    const invites = await kit.as.superAdmin.ok('/api/v2/audit-logs', {
      action: 'membership.invite',
      orgId: world.orgs.a.id,
      from: world.startedAt,
    });
    expect(invites.data.length).toBeGreaterThanOrEqual(3);
    const csv = await kit.as.orgAdminA.request(
      'GET',
      '/api/v2/audit-logs.csv',
      { query: { from: world.startedAt }, headers: { accept: 'text/csv' } },
    );
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-disposition')).toMatch(
      /attachment; filename="audit-logs-/,
    );
    expect(csv.text).toContain('api_key.create');
  });
});
