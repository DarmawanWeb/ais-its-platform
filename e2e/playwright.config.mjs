// Browser tests against a RUNNING stack (`pnpm stack:up -- --e2e`, or `pnpm infra:up` + `pnpm dev`):
// everything goes through the gateway, like a browser does (docs/PLATFORM_SPEC.md §12, §16).
//
//   smoke        tests/*.spec.mjs   gateway routes and a first sign-in (no data needed)
//   ui-setup     ui/setup.ts        provisions the run's organizations, users (one per role),
//                                   vessels, AIS voyage and fuel readings through the APIs
//   ui           ui/*.spec.ts       the web app per role and feature on that data
//   ui-teardown  ui/teardown.ts     revokes the run's API key and deletes its zones and rules
//
//   E2E_BASE_URL          gateway origin               (default http://localhost:8000)
//   E2E_ADMIN_EMAIL       platform admin of the stack  (default: auth's BOOTSTRAP_ADMIN_EMAIL dev default)
//   E2E_ADMIN_PASSWORD    its password                 (default: auth's BOOTSTRAP_ADMIN_PASSWORD dev default)
//   E2E_MAILPIT_URL       Mailpit web/API              (default http://localhost:8025)
//   E2E_CHROMIUM_PATH     optional Chromium executable (otherwise Playwright's own browser)
//   E2E_UI_WORKERS        browser test files in parallel (default 1: software WebGL is CPU-bound)
//   E2E_UI_SCREENSHOTS    "off" skips writing ui/screenshots/*.png (documentation screenshots)
import { defineConfig, devices } from '@playwright/test';

const executablePath = process.env.E2E_CHROMIUM_PATH || undefined;
const uiWorkers = Number(process.env.E2E_UI_WORKERS ?? 1);

const browser = {
  ...devices['Desktop Chrome'],
  viewport: { width: 1440, height: 900 },
  launchOptions: {
    ...(executablePath ? { executablePath } : {}),
    // Software WebGL for MapLibre/deck.gl in headless Chromium.
    args: [
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
    ],
  },
};

export default defineConfig({
  testDir: '.',
  outputDir: './test-results/playwright',
  fullyParallel: false,
  workers: Number.isFinite(uiWorkers) && uiWorkers > 0 ? uiWorkers : 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL || 'http://localhost:8000',
    trace: 'off',
    screenshot: 'only-on-failure',
    locale: 'id-ID',
    timezoneId: 'Asia/Jakarta',
    colorScheme: 'dark',
    ...browser,
  },
  projects: [
    { name: 'smoke', testMatch: /tests\/.*\.spec\.mjs$/ },
    {
      name: 'ui-setup',
      testMatch: /ui\/setup\.ts$/,
      teardown: 'ui-teardown',
      timeout: 300_000,
    },
    { name: 'ui-teardown', testMatch: /ui\/teardown\.ts$/ },
    { name: 'ui', testMatch: /ui\/.*\.spec\.ts$/, dependencies: ['ui-setup'] },
  ],
});
