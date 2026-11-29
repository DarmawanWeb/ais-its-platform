// Backend end-to-end scenarios against a RUNNING stack (`pnpm stack:up -- --e2e`):
// every call goes through the gateway and the realtime socket, like the web app
// (docs/PLATFORM_SPEC.md §12, §16). Configuration: e2e/api/support/config.ts.
import { defineConfig } from 'vitest/config';

const workers = Number(process.env.E2E_WORKERS ?? 4);

export default defineConfig({
  test: {
    include: ['api/**/*.test.ts'],
    globalSetup: ['api/global-setup.ts'],
    // Scenario files run in parallel (each uses its own vessels, MMSIs and
    // area); the steps of one scenario run in order.
    pool: 'forks',
    maxWorkers: Number.isFinite(workers) && workers > 0 ? workers : 4,
    fileParallelism: true,
    sequence: { concurrent: false },
    testTimeout: 180_000,
    hookTimeout: 180_000,
    retry: 0,
    reporters: process.env.CI ? ['default', 'junit'] : ['default'],
    outputFile: { junit: 'test-results/e2e-api.junit.xml' },
  },
});
