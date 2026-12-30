export type SatelliteKind = 'optical' | 'sar';
export type PassDash = 'solid' | 'dashed' | 'dotted';
export type DayNightStatus = 'daylight' | 'night' | 'dawn' | 'dusk' | 'mixed';

export interface ImagingRules {
  /** Optical imaging requires solar illumination of the target. SAR does not. */
  requiresDaylight: boolean;
  /** Minimum solar elevation (deg) at the target for optical imaging. Default 0 (sun above horizon). */
  minSolarElevationDeg: number;
}

export interface SensorParams {
  /** Ground swath width in km. Used for area coverage and pass footprints. */
  swathKm: number;
  /** Minimum elevation (deg) at the target for a usable imaging pass. */
  minElevationDeg: number;
  /** Published max off-nadir / body-pointing angle (deg), when known. */
  maxOffNadirDeg?: number;
  // Reserved for later imaging modes without changing the Predict API:
  fovDeg?: number;
  offNadirDeg?: number;
  imagingMode?: string;
  spatialResolutionM?: number;
  incidenceMinDeg?: number;
  incidenceMaxDeg?: number;
  lookDirection?: 'left' | 'right' | 'both';
}

export const DEFAULT_SENSOR: SensorParams = {
  swathKm: 60,
  minElevationDeg: 10,
};

export const AOI_COLORS = ['#fbbf24', '#38bdf8', '#f472b6', '#a3e635', '#c084fc', '#fb7185'];

export interface PredictTarget {
  /** Stable id so renaming the layer does not recreate the row. */
  id?: string;
  kind: 'point' | 'area';
  name: string;
  /** WGS84 GeoJSON geometry (Point, Polygon, MultiPolygon, or GeometryCollection). */
  geometry: GeoJSON.Geometry;
  /** Representative point used for elevation / AOS (centroid for areas). */
  lon: number;
  lat: number;
  /** Geodesic buffer applied around a place/point, if any. */
  bufferKm?: number;
  source?: 'place' | 'coordinates' | 'upload' | 'map' | 'layer';
  /** Outline color chosen after the area was drawn. */
  color?: string;
  /** Outline thickness in pixels, chosen after the area was drawn. */
  weight?: number;
  /** Outline only. The interior of the area is not filled. */
  hollow?: boolean;
  /** Name and centre dot drawn on the area. Omitted means shown. */
  label?: boolean;
}

export type SensorSource = 'catalog' | 'fallback' | 'none';

export interface PredictSatellite {
  id: string;
  name: string;
  line1: string;
  line2: string;
  color: string;
  kind: SatelliteKind;
  noradId?: number | null;
  sensor?: Partial<SensorParams>;
  imaging?: Partial<ImagingRules>;
  paramsKnown?: boolean;
  sensorSource?: SensorSource;
}

export interface PassRow {
  passId: string;
  passNumber: number;
  satelliteId: string;
  satelliteName: string;
  satelliteKind: SatelliteKind;
  noradId: number | null;
  color: string;
  dash: PassDash;
  passDateUtc: string;
  startUtc: string;
  endUtc: string;
  durationSec: number;
  maxElevationDeg: number | null;
  maxElevationUtc: string | null;
  aosUtc: string;
  losUtc: string;
  visibility: DayNightStatus;
  imagingEligible: boolean;
  imagingStatus: string;
  targetName: string;
  minElevationDeg: number | null;
  swathKm: number | null;
  sensorSource?: SensorSource;
}

export interface TrackLabel {
  utcMs: number;
  lat: number;
  lon: number;
  text: string;
}

export interface TrackSample {
  utcMs: number;
  lat: number;
  lon: number;
}

/** One independent imaging pass: track, labels, and footprint corridor. */
export interface SatelliteTrack {
  passId: string;
  satelliteId: string;
  satelliteName: string;
  satelliteKind: SatelliteKind;
  color: string;
  dash: PassDash;
  /** Area this track was computed for, when more than the pass id is needed. */
  targetName?: string;
  samples: TrackSample[];
  labels: TrackLabel[];
  footprint: GeoJSON.Polygon | GeoJSON.MultiPolygon | null;
  /** Ground track limited to the time the swath covers the AOI. */
  aoiSamples?: TrackSample[];
  aoiLabels?: TrackLabel[];
  aoiFootprint?: GeoJSON.Polygon | GeoJSON.MultiPolygon | null;
}

export interface PredictResult {
  warnings: string[];
  passes: PassRow[];
  tracks: SatelliteTrack[];
}

/** How far the sensor may roll off straight-down, in degrees. */
export interface SensorAgility {
  enabled: boolean;
  /** Degrees the sensor can look to the left of the ground track. */
  leftDeg: number;
  /** Degrees the sensor can look to the right of the ground track. */
  rightDeg: number;
}

export interface ComputeOptions {
  startUtc: Date;
  endUtc: Date;
  timeZone: string;
  labelIntervalMin: 1 | 2 | 5 | 10;
  /** Emergency fallback for satellites with no catalog parameters. */
  fallbackSensor?: SensorParams;
  allowFallback?: boolean;
  /** Off when the sensor is fixed at nadir. On, a pass may use the left or right roll. */
  agility?: SensorAgility;
}
