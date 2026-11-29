import type { SatRec } from 'satellite.js';

export type AreaSource = 'boundary' | 'upload' | 'draw';

export interface HistoryArea {
  id: string;
  name: string;
  geometry: GeoJSON.Geometry;
  fixed: boolean;
  source: AreaSource;
}

export interface HistorySat {
  name: string;
  color: string;
  swathKm: number;
  line1: string;
  line2: string;
  satrec: SatRec;
}

export interface Crossing {
  id: string;
  satName: string;
  color: string;
  areaId: string;
  areaName: string;
  startMs: number;
  endMs: number;
  /** The ground track enters the area, or only the swath reaches it. */
  kind: 'cross' | 'swath';
}

export interface HistoryTrack {
  name: string;
  color: string;
  lat: number;
  lon: number;
  segments: { lat: number; lon: number }[][];
  active: boolean;
}
