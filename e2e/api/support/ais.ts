/**
 * Synthetic AIS reports in the legacy upstream format (ais-pipeline README,
 * "Local development"): position time = `timestamp − utc` s, here `utc` = 0.
 * Times must lie within the ingestor's plausibility window (≤ 5 min ahead,
 * ≤ INGEST_MAX_POSITION_AGE_S = 24 h old).
 */
import { destination, travelled, type LatLon } from './geo.js';
import { expectStatus, request } from './http.js';

export interface Fix {
  readonly mmsi: number;
  readonly time: Date;
  readonly lat: number;
  readonly lon: number;
  /** Speed over ground, knots. */
  readonly sog: number;
  /** Course over ground, degrees. */
  readonly cog: number;
  /** True heading, degrees (511 = not available). */
  readonly hdg: number;
  /** AIS navigational status (0 under way using engine, 1 at anchor, …). */
  readonly navstatus: number;
}

/** The legacy upstream message of one fix (`messageFromServer`, `ais:data`, REST). */
export function legacyMessage(fix: Fix): Record<string, unknown> {
  return {
    message: {
      data: {
        valid: true,
        aistype: 1,
        mmsi: String(fix.mmsi),
        navstatus: fix.navstatus,
        lat: fix.lat,
        lon: fix.lon,
        sog: fix.sog,
        cog: fix.cog,
        hdg: fix.hdg,
        utc: 0,
      },
      port: 'E2E',
    },
    timestamp: fix.time.toISOString(),
  };
}

export interface TrackOptions {
  readonly mmsi: number;
  readonly start: LatLon;
  readonly from: Date;
  readonly count: number;
  readonly stepS: number;
  readonly sogKn: number;
  readonly cogDeg: number;
  readonly hdg?: number;
  readonly navstatus?: number;
}

/** A straight track at constant speed and course: `count` fixes every `stepS` seconds. */
export function track(options: TrackOptions): Fix[] {
  const fixes: Fix[] = [];
  for (let i = 0; i < options.count; i++) {
    const position = destination(
      options.start,
      options.cogDeg,
      travelled(options.sogKn, i * options.stepS),
    );
    fixes.push({
      mmsi: options.mmsi,
      time: new Date(options.from.getTime() + i * options.stepS * 1000),
      lat: position.lat,
      lon: position.lon,
      sog: options.sogKn,
      cog: options.cogDeg,
      hdg: options.hdg ?? Math.round(options.cogDeg) % 360,
      navstatus: options.navstatus ?? 0,
    });
  }
  return fixes;
}

/** Merges tracks in time order (then MMSI), as a feed would deliver them. */
export function interleave(...tracks: readonly Fix[][]): Fix[] {
  return tracks
    .flat()
    .sort((a, b) => a.time.getTime() - b.time.getTime() || a.mmsi - b.mmsi);
}

export interface IngestResult {
  readonly accepted: number;
  readonly rejected: number;
  readonly errors: readonly {
    index?: number;
    code: string;
    message?: string;
  }[];
}

/** `POST /api/v2/ingest/ais` with an `ais:ingest` API key (batches of ≤ 1000). */
export async function ingest(
  apiKey: string,
  fixes: readonly Fix[],
): Promise<IngestResult> {
  let accepted = 0;
  let rejected = 0;
  const errors: IngestResult['errors'][number][] = [];
  for (let i = 0; i < fixes.length; i += 1000) {
    const batch = fixes.slice(i, i + 1000).map(legacyMessage);
    const response = expectStatus(
      await request<IngestResult>('POST', '/api/v2/ingest/ais', {
        apiKey,
        body: batch,
      }),
      202,
    );
    accepted += response.body.accepted;
    rejected += response.body.rejected;
    errors.push(...response.body.errors);
  }
  return { accepted, rejected, errors };
}

/** Ingests and requires every report to be accepted. */
export async function ingestAll(
  apiKey: string,
  fixes: readonly Fix[],
): Promise<void> {
  const result = await ingest(apiKey, fixes);
  if (result.rejected > 0 || result.accepted !== fixes.length) {
    throw new Error(
      `ingest: ${result.accepted}/${fixes.length} accepted: ${JSON.stringify(result.errors).slice(0, 600)}`,
    );
  }
}

/** A fix of a vessel at anchor (SOG 0.1 kn, heading unavailable): predicted at anchor by ais-pipeline. */
export function anchored(
  mmsi: number,
  at: LatLon,
  time: Date,
  jitter = 0,
): Fix {
  // Each report moves a few centimetres so the processor's 0.1 m duplicate
  // filter records it.
  const position = destination(
    at,
    (jitter * 37) % 360,
    0.5 + (jitter % 5) * 0.3,
  );
  return {
    mmsi,
    time,
    lat: position.lat,
    lon: position.lon,
    sog: 0.1,
    cog: 0,
    hdg: 511,
    navstatus: 1,
  };
}

/** A strictly increasing wall-clock timestamp per vessel (for reports sent as the test runs). */
export class FixClock {
  private last = 0;

  next(): Date {
    const now = Date.now();
    this.last = Math.max(now, this.last + 1000);
    return new Date(this.last);
  }
}
