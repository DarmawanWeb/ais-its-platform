/** Data the browser tests create through the APIs (vessels, AIS reports, zones). */
import { createVessel, type Vessel } from '../../api/support/fleet.js';
import type { Client } from '../../api/support/http.js';
import type { World } from '../../api/support/world.js';
import type { UiWorld } from './world.js';

/** A vessel in the client's active organization (fleet README example hull, HFO, three engines). */
export function createFleetVessel(
  client: Client,
  reference: UiWorld['reference'],
  vessel: { mmsi: number; name: string; extra?: Record<string, unknown> },
): Promise<Vessel> {
  return createVessel(client, { reference } as unknown as World, vessel);
}
