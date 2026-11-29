/**
 * What the global setup provisions once per run (unique names, so the suite
 * repeats on a stack that already holds data) and hands to every scenario:
 * organizations, one user per role of spec §8.4, an `ais:ingest` API key,
 * reference data ids, a block of unused MMSIs and a sea area per scenario.
 */
import { inject } from 'vitest';

import { Client } from './http.js';
import type { LatLon } from './geo.js';

export type RoleKey =
  | 'superAdmin'
  | 'orgAdminA'
  | 'fleetManagerA'
  | 'viewerA'
  | 'authority'
  | 'orgAdminB'
  | 'viewerB';

export interface UserInfo {
  readonly key: RoleKey;
  readonly role:
    'super_admin' | 'org_admin' | 'fleet_manager' | 'authority' | 'viewer';
  readonly email: string;
  readonly password: string;
  readonly userId: string;
  readonly orgId: string;
  readonly token: string;
}

export interface OrgInfo {
  readonly id: string;
  readonly name: string;
  readonly kind: 'shipping_company' | 'authority';
}

export interface World {
  readonly runId: string;
  readonly startedAt: string;
  /** First MMSI of this run's block of 100 unused MMSIs. */
  readonly mmsiBase: number;
  /** Origin of this run's sea areas (randomly shifted per run). */
  readonly areaOrigin: LatLon;
  readonly platformOrgId: string;
  readonly orgs: {
    readonly a: OrgInfo;
    readonly b: OrgInfo;
    readonly authority: OrgInfo;
  };
  readonly users: Readonly<Record<RoleKey, UserInfo>>;
  /** `ais:ingest` key (granted by the platform admin), used by every scenario that feeds AIS. */
  readonly aisIngestKey: string;
  readonly reference: {
    readonly typeId: string;
    readonly typeCode: string;
    readonly fuelId: string;
    readonly mainEngineId: string;
    readonly auxEngineId: string;
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    world: World;
  }
}

/** Scenario numbers own disjoint MMSIs and areas. */
export type Scenario = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

export interface Kit {
  readonly world: World;
  readonly as: Readonly<Record<RoleKey, Client>>;
  /** MMSI `index` (0–9) of the scenario. */
  mmsi(index: number): number;
  /** Centre of the scenario's sea area (≥ 30 km from every other scenario's). */
  readonly area: LatLon;
  /** A name unique to this run. */
  name(label: string): string;
}

export function useWorld(scenario: Scenario): Kit {
  const world = inject('world');
  const as = Object.fromEntries(
    Object.values(world.users).map((user) => [
      user.key,
      new Client(user.key, { token: user.token }),
    ]),
  ) as Record<RoleKey, Client>;
  return {
    world,
    as,
    mmsi: (index: number) => {
      if (index < 0 || index > 9) throw new RangeError('MMSI index 0–9');
      return world.mmsiBase + scenario * 10 + index - 10;
    },
    // Open sea of the Java Sea / Karimata Strait, far from the coast, the
    // seeded zones (Batam, MVP pipeline) and each other.
    area: {
      lat: world.areaOrigin.lat + (scenario % 2 === 0 ? 0.35 : 0),
      lon: world.areaOrigin.lon + Math.floor((scenario - 1) / 2) * 0.35,
    },
    name: (label: string) => `${world.runId} ${label}`,
  };
}
