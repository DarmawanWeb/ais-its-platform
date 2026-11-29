#!/usr/bin/env node
/**
 * Stack mode (docs/PLATFORM_SPEC.md §16): every service and the web app in
 * containers, on top of the infrastructure stack. Compose project "aisits":
 * infra/compose/docker-compose.yml + infra/compose/docker-compose.stack.yml.
 *
 *   node scripts/stack.mjs up [--no-build] [--no-seed] [--e2e]   build, start, wait until healthy, seed
 *   node scripts/stack.mjs seed                          idempotent reference data (fleet, geo, surveillance)
 *   node scripts/stack.mjs build                         build the images only
 *   node scripts/stack.mjs down [--volumes]              remove the containers (and the data with --volumes)
 *   node scripts/stack.mjs ps | logs [service…]
 *
 * `--e2e` (or AISITS_STACK_E2E=1) adds infra/compose/docker-compose.e2e.yml:
 * the shorter detector windows and the webhook settings of the end-to-end
 * suite (`pnpm e2e`, infra/README.md "End-to-end tests").
 *
 * Environment: everything infra/compose/.env sets, plus for the image builds
 * AISITS_BUILD_NETWORK (e.g. host) and AISITS_BUILD_CA (CA bundle of a
 * TLS-intercepting proxy), see infra/README.md.
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const [command = 'help', ...rest] = process.argv.slice(2);
const flags = new Set(rest.filter((a) => a.startsWith('--')));
const names = rest.filter((a) => !a.startsWith('--'));

/** The e2e overlay: shorter detector windows for `pnpm e2e` (see the file). */
const E2E = flags.has('--e2e') || process.env.AISITS_STACK_E2E === '1';
const COMPOSE = [
  'compose',
  '-f', 'infra/compose/docker-compose.yml',
  '-f', 'infra/compose/docker-compose.stack.yml',
  ...(E2E ? ['-f', 'infra/compose/docker-compose.e2e.yml'] : []),
];
/** Down must name every profile, or their containers and the networks survive. */
const ALL_PROFILES = ['--profile', 'tiles', '--profile', 'legacy'];

/**
 * Idempotent seeds a first run needs, run inside the service containers
 * (their READMEs: `node dist/seed.js` from the image). The platform admin is
 * created by auth itself on an empty database (BOOTSTRAP_ADMIN_*).
 */
const SEEDS = [
  ['fleet', 'IMO ship types, fuels, case-study engines, formula and ports'],
  ['geo', 'MVP pipeline corridor and Batam transhipment area (global zones)'],
  ['surveillance', 'historical illegal-fishing apprehensions 2015-2017'],
];

function docker(args, { allowFailure = false } = {}) {
  const result = spawnSync('docker', [...COMPOSE, ...args], { cwd: ROOT, stdio: 'inherit' });
  if (result.error) {
    console.error(`docker: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0 && !allowFailure) process.exit(result.status ?? 1);
  return result.status;
}

function seed() {
  for (const [service, what] of SEEDS) {
    console.log(`\n▶ seed ${service}: ${what}`);
    docker(['exec', '-T', service, 'node', 'dist/seed.js']);
  }
}

function summary() {
  console.log(`
Stack is up (compose project "aisits"):
  Web app + API gateway   http://localhost:8000      sign in: ${process.env.BOOTSTRAP_ADMIN_EMAIL || 'admin@ais-its.local'} / (BOOTSTRAP_ADMIN_PASSWORD, dev default ChangeMe123!)
  Traefik dashboard       http://localhost:8090/dashboard/
  Grafana                 http://localhost:3000      Mailpit http://localhost:8025
  Services (direct)       http://localhost:3001 … 3011 (/docs, /health/ready)
  Smoke tests             pnpm e2e      ·   infra/scripts/smoke.sh${E2E ? '' : '   (pnpm e2e needs pnpm stack:up -- --e2e)'}
  Stop                    pnpm stack:down   (data kept; pnpm stack:down -- --volumes wipes it)`);
}

switch (command) {
  case 'up':
    docker(['up', '-d', ...(flags.has('--no-build') ? [] : ['--build']), '--wait', '--wait-timeout', '900']);
    if (!flags.has('--no-seed')) seed();
    summary();
    break;
  case 'build':
    docker(['build', ...names]);
    break;
  case 'seed':
    seed();
    break;
  case 'down':
    docker([...ALL_PROFILES, 'down', ...(flags.has('--volumes') ? ['--volumes'] : [])]);
    break;
  case 'ps':
    docker(['ps']);
    break;
  case 'logs':
    docker(['logs', '--tail', '200', ...(flags.has('--follow') ? ['--follow'] : []), ...names]);
    break;
  default:
    console.log('usage: node scripts/stack.mjs up [--no-build] [--no-seed] [--e2e] | seed | build [service…] | down [--volumes] | ps | logs [--follow] [service…]');
    process.exit(command === 'help' ? 0 : 2);
}
