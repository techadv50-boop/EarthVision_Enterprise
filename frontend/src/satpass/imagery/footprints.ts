/** Fixed imaging grids for Landsat WRS-2 and the Sentinel-2 tile system. */

export interface Footprint {
  id: string;
  label: string;
  lon: number;
  lat: number;
  /** Flat lon, lat pairs. */
  ring: number[];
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
}

export interface ImagerySat {
  id: string;
  name: string;
  norad: number;
  family: 'landsat' | 'sentinel2';
  /** Landsat 9 flies the same path eight days after Landsat 8. */
  landsat9?: boolean;
}

export const IMAGERY_SATS: ImagerySat[] = [
  { id: 'L8', name: 'Landsat 8', norad: 39084, family: 'landsat' },
  { id: 'L9', name: 'Landsat 9', norad: 49260, family: 'landsat', landsat9: true },
  { id: 'S2A', name: 'Sentinel-2A', norad: 40697, family: 'sentinel2' },
  { id: 'S2B', name: 'Sentinel-2B', norad: 42063, family: 'sentinel2' },
  { id: 'S2C', name: 'Sentinel-2C', norad: 60989, family: 'sentinel2' },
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

function boundsOf(ring: number[]): Pick<Footprint, 'west' | 'east' | 'south' | 'north'> {
  let west = 180;
  let east = -180;
  let south = 90;
  let north = -90;
  let crosses = false;
  for (let i = 0; i + 1 < ring.length; i += 2) {
    const lon = ring[i];
    const lat = ring[i + 1];
    if (i >= 2 && Math.abs(lon - ring[i - 2]) > 180) crosses = true;
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  if (crosses) return { west: -180, east: 180, south, north };
  return { west, east, south, north };
}

function landsatFromRow(row: [number, number, number, number, number, number, number[]]): Footprint {
  const [path, wrsRow, day8, land, lon, lat, ring] = row;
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
    ring,
    ...boundsOf(ring),
  };
}

function sentinelFromRow(row: [string, number, number, number, number[]]): Footprint {
  const [tile, cover, lon, lat, ring] = row;
  return { id: `S-${tile}`, label: tile, imaged: cover === 1, lon, lat, ring, ...boundsOf(ring) };
}

let landsatCache: Promise<Footprint[]> | null = null;
let sentinelCache: Promise<Footprint[]> | null = null;

export function loadLandsatFootprints(): Promise<Footprint[]> {
  if (!landsatCache) {
    landsatCache = fetch('/imagery/landsat-wrs2.json?v=ocean-20261219', { cache: 'no-cache' })
      .then((resp) => {
        if (!resp.ok) throw new Error('Could not load the Landsat footprint grid.');
        return resp.json() as Promise<{ scenes: [number, number, number, number, number, number, number[]][] }>;
      })
      .then((data) => data.scenes.map(landsatFromRow));
  }
  return landsatCache;
}

export function loadSentinelFootprints(): Promise<Footprint[]> {
  if (!sentinelCache) {
    sentinelCache = fetch('/imagery/sentinel2-tiles.json?v=ocean-20261219', { cache: 'no-cache' })
      .then((resp) => {
        if (!resp.ok) throw new Error('Could not load the Sentinel-2 tile grid.');
        return resp.json() as Promise<{ tiles: [string, number, number, number, number[]][] }>;
      })
      .then((data) => data.tiles.map(sentinelFromRow));
  }
  return sentinelCache;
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
