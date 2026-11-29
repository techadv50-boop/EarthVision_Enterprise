import { getState, parseTle } from '../orbit';
import { minDistanceToGeometryKm, pointInPolygon } from '../predict/geometry';
import type { Crossing, HistoryArea, HistorySat } from './types';

const COARSE_MS = 30_000;
const GROUP_GAP_MS = 90_000;
const GROUND_KM_S = 7.8;

interface BBox {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  verts: number;
  spanKm: number;
  wraps: boolean;
}

interface Prepared {
  area: HistoryArea;
  box: BBox;
}

interface Hit {
  areaId: string;
  t: number;
  inside: boolean;
}

function walkCoords(geom: GeoJSON.Geometry, visit: (lon: number, lat: number) => void): void {
  const point = (coord: number[]) => visit(coord[0], coord[1]);
  const ring = (coords: number[][]) => coords.forEach(point);
  switch (geom.type) {
    case 'Point':
      point(geom.coordinates);
      break;
    case 'MultiPoint':
    case 'LineString':
      geom.coordinates.forEach(point);
      break;
    case 'MultiLineString':
    case 'Polygon':
      geom.coordinates.forEach(ring);
      break;
    case 'MultiPolygon':
      geom.coordinates.forEach((poly) => poly.forEach(ring));
      break;
    case 'GeometryCollection':
      geom.geometries.forEach((item) => walkCoords(item, visit));
      break;
    default:
      break;
  }
}

function bboxOf(geom: GeoJSON.Geometry): BBox | null {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let verts = 0;
  walkCoords(geom, (lon, lat) => {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
    verts += 1;
    minLat = Math.min(minLat, lat);
    maxLat = Math.max(maxLat, lat);
    minLon = Math.min(minLon, lon);
    maxLon = Math.max(maxLon, lon);
  });
  if (!verts) return null;
  const mid = ((minLat + maxLat) / 2) * (Math.PI / 180);
  const spanKm = Math.max((maxLat - minLat) * 111, (maxLon - minLon) * 111 * Math.max(0.2, Math.cos(mid)));
  return { minLat, maxLat, minLon, maxLon, verts, spanKm, wraps: maxLon - minLon > 180 };
}

function inPad(lat: number, lon: number, box: BBox, padKm: number): boolean {
  const latPad = padKm / 111;
  const lonPad = padKm / (111 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  if (lat < box.minLat - latPad || lat > box.maxLat + latPad) return false;
  if (box.wraps) return true;
  return lon >= box.minLon - lonPad && lon <= box.maxLon + lonPad;
}

function covers(lat: number, lon: number, prepared: Prepared, swathKm: number): { hit: boolean; inside: boolean } {
  if (!inPad(lat, lon, prepared.box, swathKm / 2 + 20)) return { hit: false, inside: false };
  const inside = pointInPolygon(lat, lon, prepared.area.geometry);
  if (inside) return { hit: true, inside: true };
  if (prepared.box.verts > 500) return { hit: false, inside: false };
  return { hit: minDistanceToGeometryKm(lat, lon, prepared.area.geometry) <= swathKm / 2, inside: false };
}

function fineStep(spanKm: number): number {
  if (spanKm > 200) return 5_000;
  if (spanKm > 80) return 2_000;
  return 1_000;
}

function groupHits(hits: Hit[], areas: Map<string, HistoryArea>, sat: HistorySat): Crossing[] {
  const byArea = new Map<string, Hit[]>();
  for (const hit of hits) {
    const list = byArea.get(hit.areaId) || [];
    list.push(hit);
    byArea.set(hit.areaId, list);
  }
  const rows: Crossing[] = [];
  for (const [areaId, list] of byArea) {
    const area = areas.get(areaId);
    if (!area) continue;
    list.sort((a, b) => a.t - b.t);
    let start = list[0];
    let end = list[0];
    let inside = list[0].inside;
    const flush = () => {
      rows.push({
        id: `${sat.id}-${areaId}-${start.t}`,
        satId: sat.id,
        satName: sat.name,
        color: sat.color,
        areaId,
        areaName: area.name,
        startMs: start.t,
        endMs: end.t,
        kind: inside ? 'cross' : 'swath',
      });
    };
    for (let i = 1; i < list.length; i += 1) {
      if (list[i].t - end.t > GROUP_GAP_MS) {
        flush();
        start = list[i];
        inside = false;
      }
      end = list[i];
      inside = inside || list[i].inside;
    }
    flush();
  }
  return rows;
}

function windowsFrom(times: number[]): { start: number; end: number }[] {
  if (!times.length) return [];
  const sorted = [...times].sort((a, b) => a - b);
  const windows: { start: number; end: number }[] = [];
  let start = sorted[0];
  let end = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i] - end > COARSE_MS) {
      windows.push({ start: start - COARSE_MS, end: end + COARSE_MS });
      start = sorted[i];
    }
    end = sorted[i];
  }
  windows.push({ start: start - COARSE_MS, end: end + COARSE_MS });
  return windows;
}

function pause(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/**
 * Find when each satellite's ground track enters an area, or its swath reaches a smaller area.
 * A coarse pass finds the minutes to inspect. A finer pass times the crossing.
 */
export async function findCrossings(
  sats: HistorySat[],
  areas: HistoryArea[],
  dayStart: Date,
  report: (done: number, total: number) => void,
  stopped: () => boolean,
): Promise<Crossing[]> {
  const prepared: Prepared[] = [];
  for (const area of areas) {
    const box = bboxOf(area.geometry);
    if (box) prepared.push({ area, box });
  }
  if (!prepared.length || !sats.length) return [];
  const areaById = new Map(areas.map((area) => [area.id, area]));
  const dayMs = dayStart.getTime();
  const dayEnd = dayMs + 24 * 60 * 60_000;
  const tightStep = Math.min(...prepared.map((item) => fineStep(item.box.spanKm)));
  const rows: Crossing[] = [];

  for (let index = 0; index < sats.length; index += 1) {
    if (stopped()) return [];
    report(index, sats.length);
    const sat = sats[index];
    let satrec = sat.satrec;
    if (!satrec) {
      try {
        satrec = parseTle(sat.line1, sat.line2);
      } catch {
        continue;
      }
    }
    const coarse: number[] = [];
    const approachKm = sat.swathKm / 2 + GROUND_KM_S * (COARSE_MS / 1000) + 80;
    for (let time = dayMs; time < dayEnd; time += COARSE_MS) {
      const state = getState(satrec, new Date(time));
      if (!state) continue;
      if (prepared.some((item) => inPad(state.lat, state.lon, item.box, approachKm))) coarse.push(time);
    }
    const hits: Hit[] = [];
    for (const window of windowsFrom(coarse)) {
      const from = Math.max(dayMs, window.start);
      const to = Math.min(dayEnd - 1, window.end);
      let samples = 0;
      for (let time = from; time <= to; time += tightStep) {
        samples += 1;
        if (samples > 12000) break;
        if (samples % 500 === 0 && stopped()) return [];
        const state = getState(satrec, new Date(time));
        if (!state) continue;
        for (const item of prepared) {
          const result = covers(state.lat, state.lon, item, sat.swathKm);
          if (!result.hit) continue;
          hits.push({ areaId: item.area.id, t: time, inside: result.inside });
        }
      }
    }
    rows.push(...groupHits(hits, areaById, sat));
    await pause();
  }
  if (stopped()) return [];
  report(sats.length, sats.length);
  return rows.sort((a, b) => a.startMs - b.startMs || a.satName.localeCompare(b.satName));
}
