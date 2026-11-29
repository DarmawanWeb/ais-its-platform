/** Ends a run of the browser tests: the run's `ais:ingest` key must not outlive it. */
import { existsSync } from 'node:fs';

import { test as teardown } from '@playwright/test';

import { config } from '../api/support/config.js';
import { login, request } from '../api/support/http.js';
import { loadWorld, WORLD_FILE } from './support/world.js';

teardown('revoke the run API key', async () => {
  if (!existsSync(WORLD_FILE)) return;
  const world = loadWorld();
  const session = await login(config.admin.email, config.admin.password);
  await request('DELETE', `/api/v2/api-keys/${world.aisIngestKey.id}`, {
    token: session.accessToken,
  });
});
