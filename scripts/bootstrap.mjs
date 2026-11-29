#!/usr/bin/env node
/**
 * `pnpm bootstrap` — prepares a checkout of the central repository for local
 * development (docs/PLATFORM_SPEC.md §16). Idempotent: every step checks first
 * and only does what is missing.
 *
 *   1. submodules: initialises the ones that are not checked out yet (never
 *      touches a submodule that already has a checkout, so local branches and
 *      work in progress stay as they are)
 *   2. `pnpm install` at the root (the @darmawanweb packages are linked from
 *      packages/ais-its-contracts: no registry token needed)
 *   3. builds the shared packages (@darmawanweb/ais-its-contracts, -nest)
 *   4. copies .env.example to .env where .env is missing (services, web,
 *      infra/compose)
 *   5. prints the next steps
 *
 * Options: --skip-install, --skip-build (steps 2 and 3).
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, text) => (color ? `\u001b[${code}m${text}\u001b[0m` : text);
const step = (n, text) => console.log(`\n${paint('1;36', `[${n}/5]`)} ${paint('1', text)}`);
const ok = (text) => console.log(`  ${paint('32', '✓')} ${text}`);
const info = (text) => console.log(`  ${paint('2', '·')} ${text}`);

/** Workspace members whose node_modules comes from a standalone install. */
function standaloneInstalls() {
  const roots = [
    join(ROOT, 'packages/ais-its-contracts'),
    join(ROOT, 'apps/web'),
    join(ROOT, 'e2e'),
    ...['services', 'tools'].flatMap((parent) => {
      const dir = join(ROOT, parent);
      return existsSync(dir) ? readdirSync(dir).map((name) => join(dir, name)) : [];
    }),
  ];
  return roots
    .filter((root) => existsSync(join(root, 'node_modules/.modules.yaml')))
    .map((root) => {
      const nested = join(root, 'packages');
      const dirs = [join(root, 'node_modules')];
      if (existsSync(nested)) {
        for (const name of readdirSync(nested)) dirs.push(join(nested, name, 'node_modules'));
      }
      return { root, dirs };
    });
}

function run(command, commandArgs, { capture = false } = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd: ROOT,
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error(paint('31', `\n✗ ${command} ${commandArgs.join(' ')} exited with ${result.status}`));
    process.exit(result.status ?? 1);
  }
  return result.stdout ?? '';
}

// --- 0. toolchain -------------------------------------------------------------
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  console.error(`Node.js >= 22.12 is required (spec §2 targets 24 LTS); found ${process.versions.node}.`);
  process.exit(1);
}
console.log(paint('1', 'AIS Maritime Intelligence — bootstrap'));
info(`Node.js ${process.versions.node}, root ${ROOT}`);

// --- 1. submodules ------------------------------------------------------------
step(1, 'Submodules');
if (!existsSync(join(ROOT, '.git'))) {
  info('not a git checkout (e.g. an archive): skipping submodules');
} else {
  const status = run('git', ['submodule', 'status'], { capture: true })
    .split('\n')
    .filter(Boolean)
    .map((line) => ({ state: line[0], path: line.slice(1).trim().split(/\s+/)[1] }));
  const missing = status.filter((s) => s.state === '-').map((s) => s.path);
  if (missing.length > 0) {
    info(`initialising ${missing.join(', ')}`);
    run('git', ['submodule', 'update', '--init', '--', ...missing]);
  }
  for (const s of status) {
    const note = s.state === '+' ? ' (checked out at another commit than recorded — left as is)' : '';
    ok(`${s.path}${note}`);
  }
}

// --- 2. install -------------------------------------------------------------------
step(2, 'Dependencies (pnpm install at the root)');
if (args.has('--skip-install')) info('skipped (--skip-install)');
else {
  // A member installed on its own (`pnpm install` inside the submodule) has its
  // own virtual store (node_modules/.modules.yaml). pnpm does not relink every
  // package of such a member, so e.g. the kit would keep resolving its peers
  // from the member's store: a second copy of class-transformer or @nestjs/*
  // breaks DTO decorators at runtime. node_modules is git-ignored and recreated.
  for (const member of standaloneInstalls()) {
    for (const dir of member.dirs) rmSync(dir, { recursive: true, force: true });
    info(`${relative(ROOT, member.root)}: own install replaced by the workspace install`);
  }
  run('pnpm', ['install']);
  ok('workspace installed; @darmawanweb/* linked from packages/ais-its-contracts');
}

// --- 3. shared packages -----------------------------------------------------------
step(3, 'Shared packages');
if (args.has('--skip-build')) info('skipped (--skip-build)');
else {
  run('pnpm', [
    'exec', 'turbo', 'run', 'build',
    '--filter=@darmawanweb/ais-its-contracts', '--filter=@darmawanweb/ais-its-nest',
    '--output-logs=errors-only',
  ]);
  ok('@darmawanweb/ais-its-contracts and @darmawanweb/ais-its-nest built (dist/)');
}

// --- 4. .env files ----------------------------------------------------------------
step(4, 'Environment files');
const servicesDir = join(ROOT, 'services');
const envDirs = [
  ...(existsSync(servicesDir)
    ? readdirSync(servicesDir).map((name) => join(servicesDir, name)).filter((p) => statSync(p).isDirectory())
    : []),
  join(ROOT, 'apps/web'),
  join(ROOT, 'infra/compose'),
];
for (const dir of envDirs) {
  const example = join(dir, '.env.example');
  const target = join(dir, '.env');
  if (!existsSync(example)) continue;
  if (existsSync(target)) info(`${relative(ROOT, target)} exists (kept)`);
  else {
    copyFileSync(example, target);
    ok(`${relative(ROOT, target)} created from .env.example`);
  }
}

// --- 5. next steps ----------------------------------------------------------------
step(5, 'Next steps');
console.log(`
  Dev mode (services and web on this machine, watch mode):
    pnpm infra:up          postgres, nats, valkey, s3, mailpit, gateway, observability
    pnpm dev               every service + the web app (turbo)
    open http://localhost:8000   sign in as admin@ais-its.local / ChangeMe123! (dev only)

  Stack mode (everything in containers):
    pnpm stack:up          build the images, start, seed reference data
    pnpm e2e               smoke tests through the gateway
    pnpm stack:down

  Checks: pnpm build | typecheck | lint | test      Docs: infra/README.md
`);
