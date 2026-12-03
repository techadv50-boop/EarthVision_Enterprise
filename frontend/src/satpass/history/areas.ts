import { geodesicCirclePolygon } from '../predict/geometry';

export const BOUNDARY_DRAG = 'satpass-boundary';

export function dragBoundaryPayload(name: string, geometry: GeoJSON.Geometry): string {
  return JSON.stringify({ kind: BOUNDARY_DRAG, name, geometry });
}

export function readBoundaryPayload(text: string): { name: string; geometry: GeoJSON.Geometry } | null {
  try {
    const data = JSON.parse(text) as { kind?: string; name?: string; geometry?: GeoJSON.Geometry };
    if (data.kind !== BOUNDARY_DRAG || !data.name || !data.geometry || typeof data.geometry !== 'object') return null;
    return { name: data.name, geometry: data.geometry };
  } catch {
    return null;
  }
}

export function featureName(feature: GeoJSON.Feature, fallback: string): string {
  const props = (feature.properties || {}) as Record<string, unknown>;
  const name = String(props.name ?? props.NAME ?? props.Name ?? '').trim();
  return name || fallback;
}

export function uniqueName(name: string, taken: string[]): string {
  if (!taken.includes(name)) return name;
  let n = 2;
  while (taken.includes(`${name} ${n}`)) n += 1;
  return `${name} ${n}`;
}

/** A point becomes a small circle. Lines are skipped. Polygons are copied so a later drag cannot move the source boundary. */
export function geometryForArea(geom: GeoJSON.Geometry): GeoJSON.Geometry | null {
  if (geom.type === 'Point') {
    const [lon, lat] = geom.coordinates;
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    return geodesicCirclePolygon(lat, lon, 25);
  }
  if (geom.type === 'Polygon' || geom.type === 'MultiPolygon' || geom.type === 'GeometryCollection') {
    return JSON.parse(JSON.stringify(geom)) as GeoJSON.Geometry;
  }
  return null;
}

export function featuresFromJson(data: unknown): GeoJSON.Feature[] {
  if (!data || typeof data !== 'object') return [];
  const value = data as { type?: string; features?: GeoJSON.Feature[]; geometry?: GeoJSON.Geometry };
  if (value.type === 'FeatureCollection' && Array.isArray(value.features)) return value.features;
  if (value.type === 'Feature' && value.geometry) return [value as GeoJSON.Feature];
  if (value.type && value.type !== 'FeatureCollection') {
    return [{ type: 'Feature', properties: {}, geometry: value as unknown as GeoJSON.Geometry }];
  }
  return [];
}

export function countryFeatures(data: GeoJSON.FeatureCollection): GeoJSON.Feature[] {
  return data.features
    .filter((feature) => feature.geometry)
    .map((feature) => {
      const name = String((feature.properties as { NAME?: string } | null)?.NAME || 'Area');
      return {
        type: 'Feature' as const,
        properties: { name },
        geometry: feature.geometry,
      };
    })
    .sort((a, b) => featureName(a, '').localeCompare(featureName(b, '')));
}

function shiftPosition(coord: number[], dLat: number, dLon: number): number[] {
  let lon = coord[0] + dLon;
  while (lon > 180) lon -= 360;
  while (lon < -180) lon += 360;
  const lat = Math.max(-85, Math.min(85, coord[1] + dLat));
  return [lon, lat, ...coord.slice(2)];
}

function shiftRing(ring: number[][], dLat: number, dLon: number): number[][] {
  return ring.map((coord) => shiftPosition(coord, dLat, dLon));
}

export function shiftGeometry(geom: GeoJSON.Geometry, dLat: number, dLon: number): GeoJSON.Geometry {
  switch (geom.type) {
    case 'Point':
      return { type: 'Point', coordinates: shiftPosition(geom.coordinates, dLat, dLon) };
    case 'MultiPoint':
      return { type: 'MultiPoint', coordinates: geom.coordinates.map((coord) => shiftPosition(coord, dLat, dLon)) };
    case 'LineString':
      return { type: 'LineString', coordinates: shiftRing(geom.coordinates, dLat, dLon) };
    case 'MultiLineString':
      return { type: 'MultiLineString', coordinates: geom.coordinates.map((ring) => shiftRing(ring, dLat, dLon)) };
    case 'Polygon':
      return { type: 'Polygon', coordinates: geom.coordinates.map((ring) => shiftRing(ring, dLat, dLon)) };
    case 'MultiPolygon':
      return {
        type: 'MultiPolygon',
        coordinates: geom.coordinates.map((poly) => poly.map((ring) => shiftRing(ring, dLat, dLon))),
      };
    case 'GeometryCollection':
      return { type: 'GeometryCollection', geometries: geom.geometries.map((item) => shiftGeometry(item, dLat, dLon)) };
    default:
      return geom;
  }
}
