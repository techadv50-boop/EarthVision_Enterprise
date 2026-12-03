import { haversineKm, minDistanceToGeometryKm, pointInPolygon } from './predict/geometry';
import type { PredictTarget } from './predict/types';
import type { TrackSample } from './predict/types';

export interface PassLabelPlan {
  enter: TrackSample;
  leave: TrackSample;
  /** A point on the track outside the area. The name is shifted further along `away` so the letters miss the area. */
  nameAt: TrackSample;
  /** The AOI edge this name sits beside, used to push the letters away from the area. */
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

/** Move the name far enough outside that its letters do not reach the area edge. */
export function nameClearOfArea(
  nameAt: { lat: number; lon: number },
  near: { lat: number; lon: number },
  textPx: number,
  pxPerDeg: number,
): { lat: number; lon: number } {
  const dx = nameAt.lon - near.lon;
  const dy = nameAt.lat - near.lat;
  const len = Math.hypot(dx, dy) || 1;
  const extra = textPx / 2 / Math.max(pxPerDeg, 1);
  return { lat: nameAt.lat + (dy / len) * extra, lon: nameAt.lon + (dx / len) * extra };
}
