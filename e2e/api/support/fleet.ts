/** Vessels through the fleet API (the projections of the other services follow from FLEET). */
import type { Client } from './http.js';
import { expectStatus } from './http.js';
import type { World } from './world.js';

/** Hull data of the fleet README example (a small general cargo ship). */
export const DIMENSIONS = {
  capacity: 2877,
  gt: 2877,
  dwt: 3200,
  cb: 0.644818,
  lwl: 69.72,
  b: 16.3,
  t: 4.1,
  cwp: 0.753,
  loa: 73.3,
  lpp: 66.4,
  cp: 0.673,
  cm: 0.9806,
  cbnsp: 0.661,
  bulbousBow: false,
  cstern: 8,
  c1: 1,
  c2: 1,
  c3: 1,
  c5: 1.5,
  vs: 12,
} as const;

export interface Vessel {
  readonly id: string;
  readonly mmsi: number;
  readonly name: string;
  readonly orgId?: string;
  readonly view: 'detail' | 'summary';
  readonly [key: string]: unknown;
}

/** Creates a vessel in the client's active organization (engines: one main, two auxiliaries). */
export async function createVessel(
  client: Client,
  world: World,
  vessel: { mmsi: number; name: string; extra?: Record<string, unknown> },
): Promise<Vessel> {
  const response = await client.post<Vessel>('/api/v2/vessels', {
    mmsi: vessel.mmsi,
    name: vessel.name,
    flag: 'ID',
    builtYear: 2010,
    annualVoyagePercentage: 60,
    typeId: world.reference.typeId,
    fuelId: world.reference.fuelId,
    dimensions: DIMENSIONS,
    engines: [
      { engineId: world.reference.mainEngineId, role: 'main', quantity: 1 },
      { engineId: world.reference.auxEngineId, role: 'auxiliary', quantity: 2 },
    ],
    ...vessel.extra,
  });
  return expectStatus(response, 201).body;
}
