import type { SatRec } from 'satellite.js';
import { getState } from '../orbit';

/** One local day's ground track, split where it crosses the date line. */
export function dayTrack(satrec: SatRec, dayStart: Date, stepSec = 20): { lat: number; lon: number }[][] {
  return trackWindow(satrec, new Date(dayStart.getTime() + 12 * 60 * 60_000), 12 * 60, stepSec);
}

/** Ground track centered on `center`, split where it crosses the date line. */
export function trackWindow(
  satrec: SatRec,
  center: Date,
  halfMin = 30,
  stepSec = 30,
): { lat: number; lon: number }[][] {
  const start = center.getTime() - halfMin * 60_000;
  const end = center.getTime() + halfMin * 60_000;
  const segments: { lat: number; lon: number }[][] = [];
  let current: { lat: number; lon: number }[] = [];
  let prevLon: number | null = null;
  for (let time = start; time <= end; time += stepSec * 1000) {
    const state = getState(satrec, new Date(time));
    if (!state) continue;
    if (prevLon != null && Math.abs(state.lon - prevLon) > 180) {
      if (current.length) segments.push(current);
      current = [];
    }
    current.push({ lat: state.lat, lon: state.lon });
    prevLon = state.lon;
  }
  if (current.length) segments.push(current);
  return segments;
}
