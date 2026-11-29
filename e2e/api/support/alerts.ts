/** The notification inbox (GET /api/v2/alerts) as the detectors' scenarios observe it. */
import type { Client } from './http.js';
import { eventually } from './wait.js';

export interface InboxAlert {
  readonly id: string;
  readonly type: string;
  readonly domain: string;
  readonly severity: string;
  readonly status: 'open' | 'acknowledged' | 'resolved';
  readonly mmsi: number;
  readonly relatedMmsi: number | null;
  readonly dedupKey: string;
  readonly zoneId: string | null;
  readonly methodId: string | null;
  readonly resolvedBy: string | null;
  readonly resolvedAt: string | null;
  readonly resolutionEventId: string | null;
  readonly resolutionReason: string | null;
  readonly resolutionMessageKey: string | null;
  readonly messageKey: string | null;
  readonly orgId: string | null;
  readonly [key: string]: unknown;
}

/** Alerts of a vessel (also as related vessel) visible to `client`, newest first. */
export async function alertsOf(
  client: Client,
  mmsi: number,
  type?: string,
): Promise<InboxAlert[]> {
  const page = await client.ok<{ data: InboxAlert[] }>('/api/v2/alerts', {
    mmsi,
    ...(type === undefined ? {} : { type }),
    limit: 100,
  });
  return page.data;
}

/** Waits for the inbox alert of `dedupKey` (optionally in `status`). */
export function waitForAlert(
  client: Client,
  query: {
    mmsi: number;
    type: string;
    dedupKey?: string;
    status?: InboxAlert['status'];
  },
  timeoutMs?: number,
): Promise<InboxAlert> {
  return eventually(
    async () =>
      (await alertsOf(client, query.mmsi, query.type)).find(
        (alert) =>
          (query.dedupKey === undefined || alert.dedupKey === query.dedupKey) &&
          (query.status === undefined || alert.status === query.status),
      ),
    {
      what: `a ${query.type} alert of ${query.mmsi}${query.status ? ` (${query.status})` : ''} in the inbox`,
      intervalMs: 1000,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    },
  );
}

/** Waits until the alert reaches `status` and returns it. */
export function waitForStatus(
  client: Client,
  id: string,
  status: InboxAlert['status'],
): Promise<InboxAlert> {
  return eventually(
    async () => {
      const alert = await client.ok<InboxAlert>(`/api/v2/alerts/${id}`);
      return alert.status === status ? alert : undefined;
    },
    { what: `alert ${id} to become ${status}`, intervalMs: 1000 },
  );
}
