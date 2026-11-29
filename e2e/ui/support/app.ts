/**
 * Helpers of the browser tests: sign-in through the login form, the sidebar,
 * problems a page must not have (console errors, uncaught exceptions, missing
 * translations, failed API calls) and the documentation screenshots
 * (ui/screenshots/<name>.png).
 */
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ROLE_PERMISSIONS,
  type Permission,
  type Role,
} from '@darmawanweb/ais-its-contracts';
import { expect, type Page } from '@playwright/test';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SCREENSHOT_DIR = join(HERE, '..', 'screenshots');

/** Whether `role` holds `permission` (spec §8.4; the platform admin holds every permission). */
export const can = (role: Role, permission?: Permission) =>
  !permission ||
  role === 'super_admin' ||
  ROLE_PERMISSIONS[role].includes(permission);

export interface Credentials {
  readonly email: string;
  readonly password: string;
}

/** Signs in through the login form and waits for the dashboard (Bahasa Indonesia, the default). */
export async function signIn(page: Page, user: Credentials): Promise<void> {
  await page.goto('/login');
  await expect(
    page.getByRole('heading', { name: 'Masuk ke konsol' }),
  ).toBeVisible();
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Kata sandi', { exact: true }).fill(user.password);
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Dashboard Armada' }),
  ).toBeVisible();
  // Let the dashboard (fleet map, charts) finish loading before the test navigates on.
  await page
    .waitForLoadState('networkidle', { timeout: 15_000 })
    .catch(() => undefined);
}

/** Signs out through the user menu. */
export async function signOut(page: Page): Promise<void> {
  await page.getByTestId('user-menu').click();
  await page.getByTestId('logout').click();
  await expect(page).toHaveURL(/\/login/);
}

export const sidebar = (page: Page) =>
  page.getByRole('navigation', { name: 'Navigasi utama' });

/** Paths of every sidebar entry the signed-in user can see. */
export async function navigationPaths(page: Page): Promise<string[]> {
  return sidebar(page)
    .getByRole('link')
    .evaluateAll((links) =>
      links.map((link) => new URL((link as HTMLAnchorElement).href).pathname),
    );
}

/** Resources of the app itself (the gateway origin). */
function isAppResource(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return true;
  }
}

/**
 * API answers ≥ 400 the app asks for on purpose: the fleet registry look-up of a vessel known
 * only from AIS (safety lists, map panel) is a 404 and the vessel keeps its MMSI as its name
 * (apps/web `useVesselNames`, fleet README `GET /vessels/by-mmsi/:mmsi`).
 */
const EXPECTED_RESPONSES: readonly RegExp[] = [
  /^404 GET \/api\/v2\/vessels\/by-mmsi\/\d+$/,
];

export interface ProblemOptions {
  /** API responses ≥ 400 that are expected on this page (`"<status> <METHOD> <path regex>"`). */
  readonly allow?: readonly RegExp[];
}

/**
 * Console errors, uncaught exceptions, missing translations and failed API
 * calls of a page. Third-party resources that cannot load from this sandbox
 * (basemap tiles, fonts) are not problems of the app; everything the gateway
 * serves is.
 */
export function watchProblems(
  page: Page,
  options: ProblemOptions = {},
): string[] {
  const problems: string[] = [];
  const origin = () => new URL(page.url()).origin;
  const allowed = (line: string) =>
    [...EXPECTED_RESPONSES, ...(options.allow ?? [])].some((pattern) =>
      pattern.test(line),
    );
  page.on('console', (message) => {
    const text = message.text();
    if (message.type() === 'error') {
      const source = message.location().url;
      if (text.startsWith('Failed to load resource')) {
        // reported once more as a response below (gateway) or not ours (third party)
        if (
          !source ||
          !isAppResource(source, origin()) ||
          source.includes('/api/')
        )
          return;
      }
      problems.push(`console.error: ${text} (${source})`);
    } else if (text.includes('[i18n] missing key')) problems.push(text);
  });
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (!url.pathname.startsWith('/api/') || response.status() < 400) return;
    const line = `${response.status()} ${response.request().method()} ${url.pathname}${url.search}`;
    if (!allowed(line)) problems.push(line);
  });
  return problems;
}

/** The page has its one h1 and no 403 state, and its queries have settled. */
export async function expectPageReady(page: Page, path: string): Promise<void> {
  await expect(page).toHaveURL(
    new RegExp(`${path.replace(/\//g, '\\/')}(\\?.*)?(#.*)?$`),
  );
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('h1')).toBeVisible();
  await expect(page.getByText('Akses ditolak', { exact: true })).toHaveCount(0);
  await page
    .waitForLoadState('networkidle', { timeout: 15_000 })
    .catch(() => undefined);
}

/**
 * A documentation screenshot `ui/screenshots/<name>.png` (E2E_UI_SCREENSHOTS=off skips it),
 * taken once animations and fonts have settled.
 */
export async function screenshot(
  page: Page,
  name: string,
  options: { fullPage?: boolean } = {},
) {
  if (process.env.E2E_UI_SCREENSHOTS === 'off') return;
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(400);
  await page.screenshot({
    path: join(SCREENSHOT_DIR, `${name}.png`),
    fullPage: options.fullPage ?? false,
    animations: 'disabled',
  });
}

/** Waits until the realtime socket of the shell reports "connected". */
export async function expectRealtimeConnected(page: Page): Promise<void> {
  await expect(page.getByTestId('realtime-status')).toHaveAttribute(
    'data-status',
    'connected',
    {
      timeout: 30_000,
    },
  );
}

/** Formats a number like the app in Bahasa Indonesia (decimal comma, dot grouping). */
export const idNumber = (value: number, digits: number) =>
  new Intl.NumberFormat('id-ID', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
