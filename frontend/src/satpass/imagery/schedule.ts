import { getState, parseTle } from '../orbit';
import { haversineKm } from '../predict/geometry';
import type { Footprint } from './footprints';

export interface PassHit {
  id: string;
  ms: number;
}

function descending(satrec: ReturnType<typeof parseTle>, ms: number): boolean {
  const here = getState(satrec, new Date(ms));
  const later = getState(satrec, new Date(ms + 20_000));
  if (!here || !later) return false;
  return later.lat < here.lat;
}

/**
 * Closest daytime approach of the satellite to a footprint centre inside a window.
 * Landsat and Sentinel-2 image on the descending, sunlit pass.
 */
export function closestPassMs(
  line1: string,
  line2: string,
  lon: number,
  lat: number,
  startMs: number,
  endMs: number,
  withinKm: number,
): number | null {
  const satrec = parseTle(line1, line2);
  let bestMs: number | null = null;
  let bestKm = withinKm;
  for (let t = startMs; t <= endMs; t += 15_000) {
    const state = getState(satrec, new Date(t));
    if (!state) continue;
    const dist = haversineKm(lat, lon, state.lat, state.lon);
    if (dist >= bestKm) continue;
    if (!descending(satrec, t)) continue;
    bestKm = dist;
    bestMs = t;
  }
  if (bestMs == null) return null;
  // Tighten the 15-second sample to the nearest second.
  let refined = bestMs;
  let refinedKm = bestKm;
  for (let t = bestMs - 15_000; t <= bestMs + 15_000; t += 1000) {
    const state = getState(satrec, new Date(t));
    if (!state) continue;
    const dist = haversineKm(lat, lon, state.lat, state.lon);
    if (dist < refinedKm) {
      refinedKm = dist;
      refined = t;
    }
  }
  return refined;
}

function bucketKey(lon: number, lat: number): string {
  return `${Math.floor(lon)}:${Math.floor(lat)}`;
}

export function indexFootprints(items: Footprint[]): Map<string, Footprint[]> {
  const index = new Map<string, Footprint[]>();
  for (const item of items) {
    const key = bucketKey(item.lon, item.lat);
    const list = index.get(key);
    if (list) list.push(item);
    else index.set(key, [item]);
  }
  return index;
}

function nearby(index: Map<string, Footprint[]>, lon: number, lat: number, reachDeg: number): Footprint[] {
  const out: Footprint[] = [];
  const lat0 = Math.floor(lat - reachDeg);
  const lat1 = Math.floor(lat + reachDeg);
  const lonSpan = Math.ceil(reachDeg / Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  for (let la = lat0; la <= lat1; la += 1) {
    for (let d = -lonSpan; d <= lonSpan; d += 1) {
      let lo = Math.floor(lon) + d;
      if (lo < -180) lo += 360;
      if (lo >= 180) lo -= 360;
      const list = index.get(`${lo}:${la}`);
      if (list) out.push(...list);
    }
  }
  return out;
}

/**
 * Footprints whose centre the satellite covers on a descending pass in the window.
 * Tiles where the sensor stays off are left unmarked.
 */
export async function footprintsImagedBetween(
  line1: string,
  line2: string,
  items: Footprint[],
  startMs: number,
  endMs: number,
  swathKm: number,
  onProgress?: (done: number) => void,
): Promise<Set<string>> {
  const satrec = parseTle(line1, line2);
  const index = indexFootprints(items.filter((item) => item.imaged));
  const hit = new Set<string>();
  const reach = swathKm / 2;
  const reachDeg = reach / 80;
  let paced = performance.now();
  const span = Math.max(1, endMs - startMs);
  for (let t = startMs; t <= endMs; t += 12_000) {
    const state = getState(satrec, new Date(t));
    if (state && descending(satrec, t)) {
      for (const item of nearby(index, state.lon, state.lat, reachDeg)) {
        if (hit.has(item.id)) continue;
        if (haversineKm(item.lat, item.lon, state.lat, state.lon) <= reach) hit.add(item.id);
      }
    }
    if (performance.now() - paced > 30) {
      onProgress?.((t - startMs) / span);
      await new Promise((resolve) => window.setTimeout(resolve, 0));
      paced = performance.now();
    }
  }
  onProgress?.(1);
  return hit;
}

/** Next descending pass over this footprint, searching forward from `fromMs`. */
export function nextPassOver(
  line1: string,
  line2: string,
  item: Footprint,
  fromMs: number,
  swathKm: number,
  horizonDays: number,
): number | null {
  const end = fromMs + horizonDays * 86_400_000;
  return closestPassMs(line1, line2, item.lon, item.lat, fromMs, end, swathKm / 2 + 15);
}

/** Descending imaging times over this footprint, one closest pass per UTC day. */
export function passesOverDays(
  line1: string,
  line2: string,
  item: Footprint,
  startMs: number,
  endMs: number,
  swathKm: number,
): number[] {
  const out: number[] = [];
  const day = 86_400_000;
  let cursor = Math.floor(startMs / day) * day;
  while (cursor <= endMs) {
    const from = Math.max(cursor, startMs);
    const to = Math.min(cursor + day - 1000, endMs);
    if (to >= from) {
      const ms = closestPassMs(line1, line2, item.lon, item.lat, from, to, swathKm / 2 + 15);
      if (ms != null) out.push(ms);
    }
    cursor += day;
  }
  return out;
}
