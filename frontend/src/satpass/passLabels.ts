import { haversineKm, minDistanceToGeometryKm, pointInPolygon } from './predict/geometry';
import type { PredictTarget } from './predict/types';
import type { TrackSample } from './predict/types';

export interface PassLabelPlan {
  enter: TrackSample;
  leave: TrackSample;
  /** A point on the track, outside the area, where the satellite name lies along the line. */
  nameAt: TrackSample;
  /** The AOI edge nearest that name, used to turn the letters along the flight. */
  nameNear: TrackSample;
}

function clearanceKm(lat: number, lon: number, area: PredictTarget): number {
  if (area.kind === 'point' || area.geometry.type === 'Point') {
    return haversineKm(lat, lon, area.lat, area.lon) - (area.bufferKm ?? 0);
  }
  if (pointInPolygon(lat, lon, area.geometry)) return 0;
  return minDistanceToGeometryKm(lat, lon, area.geometry);
}

function clearOf(lat: number, lon: number, areas: PredictTarget[]): boolean {
  return areas.every((area) => clearanceKm(lat, lon, area) > 20);
}

/** Enter time, leave time, and a name point on the track outside every area. */
export function planPassLabels(
  samples: TrackSample[],
  aoiSamples: TrackSample[] | undefined,
  areas: PredictTarget[],
): PassLabelPlan | null {
  const span = aoiSamples && aoiSamples.length >= 2 ? aoiSamples : samples;
  if (span.length < 2 || samples.length < 2) return null;
  const enter = span[0];
  const leave = span[span.length - 1];
  let enterAt = 0;
  for (let i = 0; i < samples.length; i += 1) {
    enterAt = i;
    if (samples[i].utcMs >= enter.utcMs) break;
  }
  let chosen = -1;
  for (let i = enterAt; i >= 0; i -= 1) {
    if (clearOf(samples[i].lat, samples[i].lon, areas)) {
      chosen = i;
      break;
    }
  }
  let near = enter;
  if (chosen < 0) {
    for (let i = enterAt; i < samples.length; i += 1) {
      if (clearOf(samples[i].lat, samples[i].lon, areas)) {
        chosen = i;
        near = leave;
        break;
      }
    }
  }
  if (chosen < 0) return { enter, leave, nameAt: samples[0], nameNear: enter };
  const same =
    samples[chosen].lat === near.lat && samples[chosen].lon === near.lon;
  if (same) {
    const step = near === leave ? 1 : -1;
    const neighbor = samples[chosen + step];
    if (neighbor) chosen += step;
  }
  return { enter, leave, nameAt: samples[chosen], nameNear: near };
}

/** Screen angle of the track, kept upright so the name can be read. */
export function trackHeadingDeg(from: { lat: number; lon: number }, to: { lat: number; lon: number }): number {
  const dx = to.lon - from.lon;
  const dy = -(to.lat - from.lat);
  let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (deg > 90) deg -= 180;
  if (deg < -90) deg += 180;
  return deg;
}

function lonNear(value: number, origin: number): number {
  let delta = value - origin;
  while (delta > 180) delta -= 360;
  while (delta < -180) delta += 360;
  return origin + delta;
}

function wrapLon(value: number): number {
  let lon = value;
  while (lon > 180) lon -= 360;
  while (lon < -180) lon += 360;
  return lon;
}

/** A point a fraction of the way along a pass, from the enter end toward the leave end. */
export function pointAlongTrack(
  samples: { lat: number; lon: number }[],
  fraction: number,
): { lat: number; lon: number; along: number } {
  if (!samples.length) return { lat: 0, lon: 0, along: 0 };
  if (samples.length === 1) return { lat: samples[0].lat, lon: samples[0].lon, along: 0 };
  const along = Math.min(samples.length - 1, Math.max(0, fraction * (samples.length - 1)));
  const index = Math.min(samples.length - 2, Math.floor(along));
  const t = along - index;
  const start = samples[index];
  const end = samples[index + 1];
  return {
    lat: start.lat + (end.lat - start.lat) * t,
    lon: wrapLon(start.lon + (lonNear(end.lon, start.lon) - start.lon) * t),
    along,
  };
}

/** Drop a point onto the nearest place on the pass. It cannot land off the line. */
export function projectOntoTrack(
  lat: number,
  lon: number,
  samples: { lat: number; lon: number }[],
): { lat: number; lon: number; along: number } {
  if (!samples.length) return { lat, lon, along: 0 };
  if (samples.length === 1) return { lat: samples[0].lat, lon: samples[0].lon, along: 0 };
  const cos = Math.cos((lat * Math.PI) / 180) || 0.2;
  let bestD = Infinity;
  let best = { lat: samples[0].lat, lon: samples[0].lon, along: 0 };
  for (let i = 0; i < samples.length - 1; i += 1) {
    const start = samples[i];
    const end = samples[i + 1];
    const ax = lonNear(start.lon, lon) * cos;
    const ay = start.lat;
    const bx = lonNear(end.lon, lon) * cos;
    const by = end.lat;
    const px = lon * cos;
    const py = lat;
    const abx = bx - ax;
    const aby = by - ay;
    const length2 = abx * abx + aby * aby;
    const t = length2 === 0 ? 0 : Math.min(1, Math.max(0, ((px - ax) * abx + (py - ay) * aby) / length2));
    const qx = ax + abx * t;
    const qy = ay + aby * t;
    const dist = (qx - px) ** 2 + (qy - py) ** 2;
    if (dist < bestD) {
      bestD = dist;
      best = { lat: qy, lon: wrapLon(qx / cos), along: i + t };
    }
  }
  return best;
}

/** Heading of the pass at a distance along it, in the same units projectOntoTrack returns. */
export function headingAlongTrack(samples: { lat: number; lon: number }[], along: number): number {
  if (samples.length < 2) return 0;
  const index = Math.min(samples.length - 2, Math.max(0, Math.floor(along)));
  return trackHeadingDeg(samples[index], samples[index + 1]);
}
