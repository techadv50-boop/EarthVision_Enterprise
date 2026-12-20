/** Fixed imaging grids for Landsat WRS-2 and Sentinel-2, plus Sentinel-1 planned acquisitions. */

export interface Footprint {
  id: string;
  label: string;
  lon: number;
  lat: number;
  /** One or more rings. Each ring is flat lon, lat pairs. A dateline scene has two rings. */
  rings: number[][];
  west: number;
  east: number;
  south: number;
  north: number;
  /** True when the sensor stays on for this box, including ocean tiles it images. */
  imaged: boolean;
  /** Landsat WRS-2 path. */
  path?: number;
  /** Landsat WRS-2 row. */
  row?: number;
  /** Landsat 8 cycle day, 1–16. Landsat 9 is eight days later. */
  day8?: number;
  /** Sentinel-1 satellite id, such as S1C. */
  sat?: string;
  /** Sentinel-1 acquisition mode: IW, EW, or SM. */
  mode?: string;
  /** Sentinel-1 acquisition start, UTC milliseconds. */
  startMs?: number;
  /** Sentinel-1 acquisition stop, UTC milliseconds. */
  stopMs?: number;
}

export interface ImagerySat {
  id: string;
  name: string;
  norad: number;
  family: 'landsat' | 'sentinel1' | 'sentinel2';
  /** Landsat 9 flies the same path eight days after Landsat 8. */
  landsat9?: boolean;
  /** False when the satellite no longer acquires images. */
  imaging?: boolean;
}

export const IMAGERY_SATS: ImagerySat[] = [
  { id: 'L7', name: 'Landsat 7', norad: 25682, family: 'landsat', imaging: false },
  { id: 'L8', name: 'Landsat 8', norad: 39084, family: 'landsat' },
  { id: 'L9', name: 'Landsat 9', norad: 49260, family: 'landsat', landsat9: true },
  { id: 'S2A', name: 'Sentinel-2A', norad: 40697, family: 'sentinel2' },
  { id: 'S2B', name: 'Sentinel-2B', norad: 42063, family: 'sentinel2' },
  { id: 'S2C', name: 'Sentinel-2C', norad: 60989, family: 'sentinel2' },
  { id: 'S1C', name: 'Sentinel-1C', norad: 62261, family: 'sentinel1' },
  { id: 'S1D', name: 'Sentinel-1D', norad: 66315, family: 'sentinel1' },
];

export interface ImageryGroup {
  id: string;
  name: string;
  family: 'landsat' | 'sentinel1' | 'sentinel2';
  sats: ImagerySat[];
}

/** Dropdown choices: each series is shown together. */
export const IMAGERY_GROUPS: ImageryGroup[] = [
  { id: 'landsat', name: 'Landsat 7, 8, 9', family: 'landsat', sats: IMAGERY_SATS.filter((sat) => sat.family === 'landsat') },
  {
    id: 'sentinel2',
    name: 'Sentinel-2A, 2B, 2C',
    family: 'sentinel2',
    sats: IMAGERY_SATS.filter((sat) => sat.family === 'sentinel2'),
  },
  {
    id: 'sentinel1',
    name: 'Sentinel-1C, 1D',
    family: 'sentinel1',
    sats: IMAGERY_SATS.filter((sat) => sat.family === 'sentinel1'),
  },
];

/** 28 Oct 2026 is cycle day 1 for both Landsat 8 and Landsat 9. */
const LANDSAT_ANCHOR_MS = Date.UTC(2026, 9, 28);

export function landsatCycleDay(utcMs: number): number {
  const day = Math.floor(utcMs / 86_400_000);
  const anchor = Math.floor(LANDSAT_ANCHOR_MS / 86_400_000);
  return ((((day - anchor) % 16) + 16) % 16) + 1;
}

export function landsatPathDay(day8: number, landsat9: boolean): number {
  if (!landsat9) return day8;
  return ((day8 + 7) % 16) + 1;
}

/** UTC midnight of a YYYY-MM-DD date. */
export function utcDayMs(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, (m || 1) - 1, d || 1);
}

export function utcDayStamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function eachUtcDay(start: string, end: string): string[] {
  const out: string[] = [];
  let t = utcDayMs(start);
  const last = utcDayMs(end);
  if (!(last >= t)) return out;
  for (let i = 0; i < 62 && t <= last; i += 1) {
    out.push(utcDayStamp(t));
    t += 86_400_000;
  }
  return out;
}

function boundsOf(rings: number[][]): Pick<Footprint, 'west' | 'east' | 'south' | 'north'> {
  let west = 180;
  let east = -180;
  let south = 90;
  let north = -90;
  let crosses = false;
  for (const ring of rings) {
    for (let i = 0; i + 1 < ring.length; i += 2) {
      const lon = ring[i];
      const lat = ring[i + 1];
      if (i >= 2 && Math.abs(lon - ring[i - 2]) > 180) crosses = true;
      if (lon < west) west = lon;
      if (lon > east) east = lon;
      if (lat < south) south = lat;
      if (lat > north) north = lat;
    }
  }
  if (crosses || east - west > 180) return { west: -180, east: 180, south, north };
  return { west, east, south, north };
}

function landsatFromRow(row: [number, number, number, number, number, number, number[][]]): Footprint {
  const [path, wrsRow, day8, land, lon, lat, rings] = row;
  const pp = String(path).padStart(3, '0');
  const rr = String(wrsRow).padStart(3, '0');
  return {
    id: `L-${pp}-${rr}`,
    label: `${path}/${wrsRow}`,
    path,
    row: wrsRow,
    day8,
    imaged: land === 1,
    lon,
    lat,
    rings,
    ...boundsOf(rings),
  };
}

function sentinel1FromRow(
  row: [string, string, string, string, number, number, number, number, number, number[]],
): Footprint {
  const [sat, datatake, mode, , startMs, stopMs, lon, lat, , ring] = row;
  const rings = [ring];
  return {
    id: `S1-${sat}-${datatake}-${startMs}`,
    label: `${sat} ${mode} ${datatake}`,
    imaged: true,
    lon,
    lat,
    rings,
    sat,
    mode,
    startMs,
    stopMs,
    ...boundsOf(rings),
  };
}

function ringContains(ring: number[], lon: number, lat: number): boolean {
  let inside = false;
  const count = Math.floor(ring.length / 2);
  for (let i = 0, j = count - 1; i < count; j = i, i += 1) {
    const xi = ring[i * 2];
    const yi = ring[i * 2 + 1];
    const xj = ring[j * 2];
    const yj = ring[j * 2 + 1];
    const crosses = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-12) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

/** True when the point falls inside one of the footprint rings. */
export function footprintContains(item: Footprint, lon: number, lat: number): boolean {
  if (lat < item.south || lat > item.north) return false;
  const crossesDate = item.east - item.west > 180;
  if (!crossesDate && (lon < item.west || lon > item.east)) return false;
  return item.rings.some((ring) => ringContains(ring, lon, lat));
}

function sentinelFromRow(row: [string, number, number, number, number[]]): Footprint {
  const [tile, cover, lon, lat, ring] = row;
  const rings = [ring];
  return { id: `S-${tile}`, label: tile, imaged: cover === 1, lon, lat, rings, ...boundsOf(rings) };
}

/** Planned Sentinel-2 camera-on swath, from the Copernicus nominal datatake polygons. */
export interface CoveragePoly {
  west: number;
  south: number;
  east: number;
  north: number;
  ring: number[];
  holes: number[][];
}

let landsatCache: Promise<Footprint[]> | null = null;
let sentinelCache: Promise<Footprint[]> | null = null;
let sentinel1Cache: Promise<Footprint[]> | null = null;
let coverageCache: Promise<CoveragePoly[]> | null = null;

export function loadLandsatFootprints(): Promise<Footprint[]> {
  if (!landsatCache) {
    landsatCache = fetch('/imagery/landsat-wrs2.json?v=exact-20261220', { cache: 'no-cache' })
      .then((resp) => {
        if (!resp.ok) throw new Error('Could not load the Landsat footprint grid.');
        return resp.json() as Promise<{ scenes: [number, number, number, number, number, number, number[][]][] }>;
      })
      .then((data) => data.scenes.map(landsatFromRow));
  }
  return landsatCache;
}

export function loadSentinelFootprints(): Promise<Footprint[]> {
  if (!sentinelCache) {
    sentinelCache = fetch('/imagery/sentinel2-tiles.json?v=exact-20261220', { cache: 'no-cache' })
      .then((resp) => {
        if (!resp.ok) throw new Error('Could not load the Sentinel-2 tile grid.');
        return resp.json() as Promise<{ tiles: [string, number, number, number, number[]][] }>;
      })
      .then((data) => data.tiles.map(sentinelFromRow));
  }
  return sentinelCache;
}

export function loadSentinel1Footprints(): Promise<Footprint[]> {
  if (!sentinel1Cache) {
    sentinel1Cache = fetch('/imagery/sentinel1-plans.json?v=s1-20261220', { cache: 'no-cache' })
      .then((resp) => {
        if (!resp.ok) throw new Error('Could not load the Sentinel-1 acquisition plan.');
        return resp.json() as Promise<{
          segments: [string, string, string, string, number, number, number, number, number, number[]][];
        }>;
      })
      .then((data) => data.segments.map(sentinel1FromRow));
  }
  return sentinel1Cache;
}

export function loadSentinelCoverage(): Promise<CoveragePoly[]> {
  if (!coverageCache) {
    coverageCache = fetch('/imagery/sentinel2-coverage.json?v=exact-20261220', { cache: 'no-cache' })
      .then((resp) => {
        if (!resp.ok) throw new Error('Could not load the Sentinel-2 camera coverage.');
        return resp.json() as Promise<{ polygons: { b: number[]; r: number[]; h: number[][] }[] }>;
      })
      .then((data) =>
        data.polygons.map((poly) => ({
          west: poly.b[0],
          south: poly.b[1],
          east: poly.b[2],
          north: poly.b[3],
          ring: poly.r,
          holes: poly.h ?? [],
        })),
      );
  }
  return coverageCache;
}

/** Next UTC dates, from `fromMs`, on which this Landsat path is flown. */
export function nextLandsatDays(day8: number, landsat9: boolean, fromMs: number, count: number): string[] {
  const want = landsatPathDay(day8, landsat9);
  const out: string[] = [];
  let day = Math.floor(fromMs / 86_400_000) * 86_400_000;
  for (let i = 0; i < 48 && out.length < count; i += 1) {
    if (landsatCycleDay(day) === want) out.push(utcDayStamp(day));
    day += 86_400_000;
  }
  return out;
}
