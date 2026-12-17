const R_KM = 6371;

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

function pointInRing(lat: number, lon: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function polygonsFromGeometry(geom: GeoJSON.Geometry): number[][][][] {
  if (geom.type === 'Polygon') return [geom.coordinates as number[][][]];
  if (geom.type === 'MultiPolygon') return geom.coordinates as number[][][][];
  if (geom.type === 'GeometryCollection') {
    return geom.geometries.flatMap((g) => polygonsFromGeometry(g));
  }
  return [];
}

export function pointInPolygon(lat: number, lon: number, geom: GeoJSON.Geometry): boolean {
  for (const poly of polygonsFromGeometry(geom)) {
    if (!poly.length) continue;
    if (!pointInRing(lat, lon, poly[0])) continue;
    let inHole = false;
    for (let h = 1; h < poly.length; h += 1) {
      if (pointInRing(lat, lon, poly[h])) inHole = true;
    }
    if (!inHole) return true;
  }
  return false;
}

/** Local flat distance from a point to a segment. Accurate to well under a kilometre at swath scale. */
function segmentKm(lat: number, lon: number, lat1: number, lon1: number, lat2: number, lon2: number): number {
  const kx = 111.32 * Math.cos((((lat1 + lat2) / 2) * Math.PI) / 180);
  const ky = 111.32;
  const x = lon * kx;
  const y = lat * ky;
  const x1 = lon1 * kx;
  const y1 = lat1 * ky;
  const x2 = lon2 * kx;
  const y2 = lat2 * ky;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / len2)) : 0;
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
}

function thinRing(ring: number[][], max: number): number[][] {
  if (ring.length <= max) return ring;
  const last = ring.length - 1;
  const step = Math.ceil(last / (max - 1));
  const out: number[][] = [];
  for (let i = 0; i < last; i += step) out.push(ring[i]);
  out.push(ring[last]);
  return out;
}

interface AreaBox {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  /** A ring that crosses the date line cannot be rejected by a simple box. */
  wide: boolean;
}

interface PreparedArea {
  polys: number[][][][];
  box: AreaBox;
}

const AREA_RING_MAX = 2000;
const FAR_KM = 2500;
const preparedAreas = new WeakMap<GeoJSON.Geometry, PreparedArea | null>();

function prepareArea(geom: GeoJSON.Geometry): PreparedArea | null {
  if (preparedAreas.has(geom)) return preparedAreas.get(geom) ?? null;
  const source = polygonsFromGeometry(geom);
  if (!source.length) {
    preparedAreas.set(geom, null);
    return null;
  }
  let minLat = 90;
  let maxLat = -90;
  let minLon = 180;
  let maxLon = -180;
  const polys = source.map((poly) =>
    poly.map((ring) => {
      for (const pair of ring) {
        const lon = pair[0];
        const lat = pair[1];
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
      }
      return thinRing(ring, AREA_RING_MAX);
    }),
  );
  const prepared: PreparedArea = {
    polys,
    box: {
      minLat,
      maxLat,
      minLon,
      maxLon,
      wide: maxLon - minLon > 180,
    },
  };
  preparedAreas.set(geom, prepared);
  return prepared;
}

function boxDistanceKm(lat: number, lon: number, box: AreaBox): number {
  if (box.wide) return 0;
  const clat = Math.max(box.minLat, Math.min(box.maxLat, lat));
  const clon = Math.max(box.minLon, Math.min(box.maxLon, lon));
  if (clat === lat && clon === lon) return 0;
  return haversineKm(lat, lon, clat, clon);
}

function pointInPrepared(lat: number, lon: number, area: PreparedArea): boolean {
  for (const poly of area.polys) {
    if (!poly.length || !pointInRing(lat, lon, poly[0])) continue;
    let inHole = false;
    for (let h = 1; h < poly.length; h += 1) {
      if (pointInRing(lat, lon, poly[h])) inHole = true;
    }
    if (!inHole) return true;
  }
  return false;
}

/** Minimum distance from a lat/lon to a polygon (0 if inside). */
export function minDistanceToGeometryKm(lat: number, lon: number, geom: GeoJSON.Geometry): number {
  if (geom.type === 'Point') {
    const [plo, pla] = geom.coordinates;
    return haversineKm(lat, lon, pla, plo);
  }
  if (geom.type === 'MultiPoint') {
    let best = Infinity;
    for (const [plo, pla] of geom.coordinates) best = Math.min(best, haversineKm(lat, lon, pla, plo));
    return best;
  }
  const area = prepareArea(geom);
  if (!area) return Infinity;
  const rough = boxDistanceKm(lat, lon, area.box);
  if (rough > FAR_KM) return rough;
  if (pointInPrepared(lat, lon, area)) return 0;
  let best = Infinity;
  for (const poly of area.polys) {
    const ring = poly[0] || [];
    for (let i = 0; i < ring.length - 1; i += 1) {
      const dist = segmentKm(lat, lon, ring[i][1], ring[i][0], ring[i + 1][1], ring[i + 1][0]);
      if (dist < best) best = dist;
    }
  }
  return best;
}

export function centroidOfGeometry(geom: GeoJSON.Geometry): { lon: number; lat: number } | null {
  if (geom.type === 'Point') {
    return { lon: geom.coordinates[0], lat: geom.coordinates[1] };
  }
  const pts: number[][] = [];
  const walk = (g: GeoJSON.Geometry) => {
    if (g.type === 'Point') pts.push(g.coordinates);
    else if (g.type === 'MultiPoint' || g.type === 'LineString') pts.push(...g.coordinates);
    else if (g.type === 'MultiLineString' || g.type === 'Polygon') g.coordinates.forEach((r) => pts.push(...r));
    else if (g.type === 'MultiPolygon') g.coordinates.forEach((p) => p.forEach((r) => pts.push(...r)));
    else if (g.type === 'GeometryCollection') g.geometries.forEach(walk);
  };
  walk(geom);
  if (!pts.length) return null;
  const lon = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const lat = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  return { lon, lat };
}

export function geometryKind(geom: GeoJSON.Geometry): 'point' | 'area' {
  if (geom.type === 'Point' || geom.type === 'MultiPoint') return 'point';
  return 'area';
}

/** Default geodesic buffer around a named place / lat-lng point (km). */
export const DEFAULT_TARGET_BUFFER_KM = 20;

/** Regular geodesic circle as a GeoJSON polygon (lon, lat rings). */
export function geodesicCirclePolygon(
  lat: number,
  lon: number,
  radiusKm: number,
  steps = 64,
): GeoJSON.Polygon {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const toDeg = (r: number) => (r * 180) / Math.PI;
  const ring: [number, number][] = [];
  const δ = radiusKm / R_KM;
  const φ1 = toRad(lat);
  const λ1 = toRad(lon);
  for (let i = 0; i <= steps; i += 1) {
    const θ = toRad((i / steps) * 360);
    const sinφ2 = Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ);
    const φ2 = Math.asin(Math.min(1, Math.max(-1, sinφ2)));
    const λ2 =
      λ1 +
      Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
    let lon2 = toDeg(λ2);
    lon2 = ((((lon2 + 180) % 360) + 360) % 360) - 180;
    ring.push([lon2, toDeg(φ2)]);
  }
  return { type: 'Polygon', coordinates: [ring] };
}

/** Radial expansion of a polygon away from its centroid (approximate outward buffer). */
export function expandPolygonKm(geom: GeoJSON.Geometry, km: number): GeoJSON.Geometry {
  if (km <= 0) return geom;
  if (geom.type === 'Point') {
    return geodesicCirclePolygon(geom.coordinates[1], geom.coordinates[0], km);
  }
  const c = centroidOfGeometry(geom);
  if (!c || geom.type !== 'Polygon') return geom;
  const ring = geom.coordinates[0].map(([lon, lat]) => {
    const d = haversineKm(c.lat, c.lon, lat, lon);
    const scale = d > 0.05 ? (d + km) / d : 1;
    const nlat = c.lat + (lat - c.lat) * scale;
    const nlon = c.lon + (lon - c.lon) * scale;
    return [nlon, nlat] as [number, number];
  });
  return { type: 'Polygon', coordinates: [ring] };
}
