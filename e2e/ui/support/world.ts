/**
 * What `ui/setup.ts` provisions once per run through the public APIs and hands
 * to the browser tests (a JSON file, since Playwright runs the setup project in
 * its own worker): an organization of each kind, one user per role of spec
 * §8.4, the platform's `ais:ingest` key, reference data ids, a block of unused
 * MMSIs, a sea area, and a fleet vessel that sailed a voyage with fuel
 * readings (so the telemetry and CII pages have computed values).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Role } from '@darmawanweb/ais-its-contracts';

import { Client, login } from '../../api/support/http.js';
import type { LatLon } from '../../api/support/geo.js';

export type RoleKey =
  'superAdmin' | 'orgAdmin' | 'fleetManager' | 'authority' | 'viewer';

export interface UiUser {
  readonly key: RoleKey;
  readonly role: Role;
  readonly email: string;
  readonly password: string;
  readonly name: string;
  readonly userId: string;
  readonly orgId: string;
}

export interface UiOrg {
  readonly id: string;
  readonly name: string;
  readonly kind: 'shipping_company' | 'authority';
}

export interface UiWorld {
  readonly runId: string;
  readonly startedAt: string;
  /** First MMSI of the run's block of 100 unused MMSIs. */
  readonly mmsiBase: number;
  /** Centre of the run's sea area (open Java Sea, shifted per run). */
  readonly area: LatLon;
  readonly platformOrgId: string;
  readonly orgs: { readonly fleet: UiOrg; readonly authority: UiOrg };
  readonly users: Readonly<Record<RoleKey, UiUser>>;
  /** `ais:ingest` key of the platform organization (revoked by the teardown). */
  readonly aisIngestKey: { readonly id: string; readonly key: string };
  readonly reference: {
    readonly typeId: string;
    readonly fuelId: string;
    readonly mainEngineId: string;
    readonly auxEngineId: string;
  };
  /** The fleet's vessel with a 60-minute voyage and six fuel readings. */
  readonly voyager: {
    readonly mmsi: number;
    readonly name: string;
    readonly voyageStart: string;
    readonly voyageEnd: string;
    readonly totalFuelTon: number;
  };
}

const HERE = dirname(fileURLToPath(import.meta.url));
/** Where the setup leaves the world for the tests (git-ignored test output). */
export const WORLD_FILE =
  process.env.E2E_UI_WORLD_FILE ||
  join(HERE, '..', '..', 'test-results', 'ui-world.json');

export function saveWorld(world: UiWorld): void {
  mkdirSync(dirname(WORLD_FILE), { recursive: true });
  writeFileSync(WORLD_FILE, `${JSON.stringify(world, null, 2)}\n`);
}

let cached: UiWorld | undefined;

export function loadWorld(): UiWorld {
  cached ??= JSON.parse(readFileSync(WORLD_FILE, 'utf8')) as UiWorld;
  return cached;
}

/** MMSI `index` (0–99) of the run's block. */
export function mmsiOf(world: UiWorld, index: number): number {
  if (index < 0 || index > 99) throw new RangeError('MMSI index 0–99');
  return world.mmsiBase + index;
}

/** A name unique to this run. */
export const nameOf = (world: UiWorld, label: string) =>
  `${world.runId} ${label}`;

/** An API client signed in as `user` (fresh token: the tests outlive the setup's tokens). */
export async function apiAs(user: UiUser): Promise<Client> {
  const session = await login(user.email, user.password);
  return new Client(user.key, { token: session.accessToken });
}
