/**
 * Role walkthrough against the real stack (spec §8.4): every role signs in
 * through the login form, sees exactly the sidebar entries its permissions
 * allow, opens each of them (one h1, never a 403 state, no console error, no
 * missing translation, no failed API call), sees the actions of a page only
 * when it holds their permission, and gets the shell's 403 page for a page
 * outside its permissions opened by URL.
 */
import type { Permission, Role } from '@darmawanweb/ais-its-contracts';
import { expect, test, type Page } from '@playwright/test';

import {
  can,
  expectPageReady,
  navigationPaths,
  screenshot,
  sidebar,
  signIn,
  watchProblems,
} from './support/app.js';
import { loadWorld, type RoleKey } from './support/world.js';

/** Sidebar entries and the permission of each (`nav` of the features' routes.tsx). */
const NAV: readonly { path: string; permission?: Permission }[] = [
  { path: '/map', permission: 'ais:read' },
  { path: '/alerts', permission: 'alert:read' },
  { path: '/safety/ews', permission: 'safety:read' },
  { path: '/safety/collision', permission: 'safety:read' },
  { path: '/surveillance', permission: 'surveillance:read' },
  { path: '/surveillance/transhipment', permission: 'surveillance:read' },
  { path: '/surveillance/fishing', permission: 'surveillance:read' },
  { path: '/surveillance/dark', permission: 'surveillance:read' },
  { path: '/surveillance/anomaly', permission: 'surveillance:read' },
  { path: '/dashboard', permission: 'vessel:read' },
  { path: '/vessels', permission: 'vessel:read' },
  { path: '/cii', permission: 'cii:read' },
  { path: '/seemp', permission: 'seemp:read' },
  { path: '/telemetry', permission: 'telemetry:read' },
  { path: '/zones', permission: 'zone:read' },
  { path: '/alert-rules', permission: 'alert_rule:write' },
  { path: '/admin/organizations', permission: 'org:manage' },
  { path: '/admin/members', permission: 'user:manage' },
  { path: '/admin/api-keys', permission: 'api_key:manage' },
  { path: '/admin/reference-data', permission: 'vessel:read' },
  { path: '/admin/devices', permission: 'device:manage' },
  { path: '/admin/audit-log', permission: 'audit:read' },
  { path: '/methodology' },
];

/** Controls a page shows only with a permission the page itself does not require. */
const GATED_ACTIONS: readonly {
  path: string;
  name: RegExp;
  permission: Permission;
}[] = [
  { path: '/vessels', name: /^Tambah kapal$/, permission: 'vessel:write' },
  { path: '/zones', name: /^Zona baru$/, permission: 'zone:write' },
  { path: '/zones', name: /^Impor GeoJSON$/, permission: 'zone:write' },
  { path: '/telemetry', name: /^Input manual$/, permission: 'telemetry:write' },
  {
    path: '/admin/reference-data',
    name: /^Tipe kapal baru$/,
    permission: 'reference:write',
  },
  {
    path: '/admin/members',
    name: /^Undang anggota$/,
    permission: 'user:manage',
  },
];

/** Route permissions (`handle.permission`), most specific first: every in-app link must lead to one the role may open. */
const ROUTES: readonly { pattern: RegExp; permission?: Permission }[] = [
  { pattern: /^\/vessels\/new$/, permission: 'vessel:write' },
  { pattern: /^\/vessels\/[^/]+\/edit$/, permission: 'vessel:write' },
  { pattern: /^\/zones\/new$/, permission: 'zone:write' },
  { pattern: /^\/admin\/organizations$/, permission: 'org:manage' },
  { pattern: /^\/admin\/members$/, permission: 'user:manage' },
  { pattern: /^\/admin\/api-keys$/, permission: 'api_key:manage' },
  { pattern: /^\/admin\/reference-data$/, permission: 'vessel:read' },
  { pattern: /^\/admin\/devices$/, permission: 'device:manage' },
  { pattern: /^\/admin\/audit-log$/, permission: 'audit:read' },
  { pattern: /^\/map$/, permission: 'ais:read' },
  { pattern: /^\/alerts$/, permission: 'alert:read' },
  { pattern: /^\/safety\/(ews|collision)$/, permission: 'safety:read' },
  { pattern: /^\/surveillance(\/[^/]+)*$/, permission: 'surveillance:read' },
  { pattern: /^\/(dashboard|vessels(\/[^/]+)?)$/, permission: 'vessel:read' },
  {
    pattern: /^\/cii(\/reduction-factors|\/vessels\/[^/]+)?$/,
    permission: 'cii:read',
  },
  { pattern: /^\/seemp(\/vessels\/[^/]+)?$/, permission: 'seemp:read' },
  { pattern: /^\/telemetry$/, permission: 'telemetry:read' },
  { pattern: /^\/zones(\/[^/]+)?$/, permission: 'zone:read' },
  { pattern: /^\/alert-rules$/, permission: 'alert_rule:write' },
  { pattern: /^\/(methodology|profile)?$/ },
];

const ROLES: readonly { key: RoleKey; role: Role }[] = [
  { key: 'superAdmin', role: 'super_admin' },
  { key: 'orgAdmin', role: 'org_admin' },
  { key: 'fleetManager', role: 'fleet_manager' },
  { key: 'authority', role: 'authority' },
  { key: 'viewer', role: 'viewer' },
];

/** In-app links of the content and top bar that lead to a route the role cannot open. */
async function forbiddenLinks(page: Page, role: Role): Promise<string[]> {
  const hrefs = await page
    .locator('main a[href^="/"], header a[href^="/"]')
    .evaluateAll((links) =>
      links.map((link) => link.getAttribute('href') ?? ''),
    );
  return [...new Set(hrefs)].filter((href) => {
    const { pathname } = new URL(href, 'http://localhost');
    const route = ROUTES.find((entry) => entry.pattern.test(pathname));
    return !route || !can(role, route.permission);
  });
}

test.describe('role walkthrough', () => {
  for (const { key, role } of ROLES) {
    test(`${role}: sidebar, pages, gated actions and forbidden pages`, async ({
      page,
    }) => {
      test.setTimeout(300_000);
      const user = loadWorld().users[key];
      await signIn(page, user);
      const problems = watchProblems(page);
      await screenshot(page, `role-${role}-dashboard`);

      const expected = NAV.filter((entry) => can(role, entry.permission)).map(
        (e) => e.path,
      );
      expect((await navigationPaths(page)).toSorted()).toEqual(
        expected.toSorted(),
      );

      for (const path of expected) {
        await test.step(path, async () => {
          await sidebar(page).locator(`a[href="${path}"]`).click();
          await expectPageReady(page, path);
          expect(await forbiddenLinks(page, role), `links on ${path}`).toEqual(
            [],
          );
          for (const action of GATED_ACTIONS.filter(
            (item) => item.path === path,
          )) {
            const main = page.getByRole('main');
            const control = main
              .getByRole('button', { name: action.name })
              .or(main.getByRole('link', { name: action.name }));
            if (can(role, action.permission))
              await expect(control.first()).toBeVisible();
            else await expect(control).toHaveCount(0);
          }
        });
      }

      const forbidden = NAV.filter((entry) => !can(role, entry.permission));
      for (const { path } of forbidden) {
        await test.step(`forbidden ${path}`, async () => {
          await page.goto(path);
          await expect(
            page.getByRole('heading', { level: 1, name: 'Akses ditolak' }),
          ).toBeVisible();
          await expect(page.locator('h1')).toHaveCount(1);
        });
      }
      if (forbidden.length > 0)
        await screenshot(page, `role-${role}-forbidden`);

      expect(problems, `problems of ${role}`).toEqual([]);
    });
  }
});
