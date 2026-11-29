// Smoke tests against a RUNNING stack (`pnpm stack:up`, or `pnpm infra:up` + `pnpm dev`):
// everything goes through the gateway, like a browser does (docs/PLATFORM_SPEC.md §12, §16).
//
//   E2E_BASE_URL          gateway origin               (default http://localhost:8000)
//   E2E_ADMIN_EMAIL       platform admin of the stack  (default: auth's BOOTSTRAP_ADMIN_EMAIL dev default)
//   E2E_ADMIN_PASSWORD    its password                 (default: auth's BOOTSTRAP_ADMIN_PASSWORD dev default)
//   E2E_CHROMIUM_PATH     optional Chromium executable (otherwise Playwright's own browser)
import { defineConfig, devices } from '@playwright/test';

const executablePath = process.env.E2E_CHROMIUM_PATH || undefined;

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL || 'http://localhost:8000',
    trace: 'off',
    screenshot: 'only-on-failure',
    ...devices['Desktop Chrome'],
    launchOptions: executablePath ? { executablePath } : {},
  },
});
