/** Spherical helpers to place synthetic vessels (metres, nautical miles, knots). */
export interface LatLon {
  readonly lat: number;
  readonly lon: number;
}

const EARTH_RADIUS_M = 6_371_008.8;
export const NM = 1852;
const rad = (deg: number) => (deg * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** The point `distanceM` metres from `from` on the initial bearing `bearingDeg`. */
export function destination(
  from: LatLon,
  bearingDeg: number,
  distanceM: number,
): LatLon {
  const delta = distanceM / EARTH_RADIUS_M;
  const theta = rad(bearingDeg);
  const phi1 = rad(from.lat);
  const lambda1 = rad(from.lon);
  const phi2 = Math.asin(
    Math.sin(phi1) * Math.cos(delta) +
      Math.cos(phi1) * Math.sin(delta) * Math.cos(theta),
  );
  const lambda2 =
    lambda1 +
    Math.atan2(
      Math.sin(theta) * Math.sin(delta) * Math.cos(phi1),
      Math.cos(delta) - Math.sin(phi1) * Math.sin(phi2),
    );
  return { lat: round(deg(phi2)), lon: round(deg(lambda2)) };
}

/** Moves `from` by `north` / `east` metres. */
export function offset(from: LatLon, northM: number, eastM: number): LatLon {
  const distance = Math.hypot(northM, eastM);
  if (distance === 0) return from;
  return destination(
    from,
    (deg(Math.atan2(eastM, northM)) + 360) % 360,
    distance,
  );
}

/** Distance travelled at `sogKn` during `seconds`, metres. */
export const travelled = (sogKn: number, seconds: number) =>
  (sogKn * NM * seconds) / 3600;

/** A square polygon (GeoJSON, closed ring) of `halfSideM` around `center`. */
export function squareAround(
  center: LatLon,
  halfSideM: number,
): { type: 'Polygon'; coordinates: number[][][] } {
  const sw = offset(center, -halfSideM, -halfSideM);
  const ne = offset(center, halfSideM, halfSideM);
  return {
    type: 'Polygon',
    coordinates: [
      [
        [sw.lon, sw.lat],
        [ne.lon, sw.lat],
        [ne.lon, ne.lat],
        [sw.lon, ne.lat],
        [sw.lon, sw.lat],
      ],
    ],
  };
}

/** `minLon,minLat,maxLon,maxLat` of a box of `halfSideM` around `center`. */
export function bboxAround(
  center: LatLon,
  halfSideM: number,
): [number, number, number, number] {
  const sw = offset(center, -halfSideM, -halfSideM);
  const ne = offset(center, halfSideM, halfSideM);
  return [sw.lon, sw.lat, ne.lon, ne.lat];
}

function round(value: number): number {
  return Math.round(value * 1e7) / 1e7;
}
