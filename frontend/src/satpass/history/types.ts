import type { SatRec } from 'satellite.js';

export type AreaSource = 'boundary' | 'upload' | 'draw';

export interface HistoryArea {
  id: string;
  name: string;
  geometry: GeoJSON.Geometry;
  fixed: boolean;
  source: AreaSource;
}

export type DrawTool = 'rectangle' | 'circle' | 'polygon';

export interface HistorySat {
  id: string;
  name: string;
  color: string;
  swathKm: number;
  line1: string;
  line2: string;
  satrec: SatRec;
}

export interface Crossing {
  id: string;
  satId: string;
  satName: string;
  color: string;
  areaId: string;
  areaName: string;
  startMs: number;
  endMs: number;
  /** The ground track enters the area, or only the swath reaches it. */
  kind: 'cross' | 'swath';
}

/** The short stretch of ground track the satellite is on at the slider time. */
export interface HistoryPath {
  id: string;
  name: string;
  color: string;
  segments: { lat: number; lon: number }[][];
}

/** Where that satellite is at the slider time. */
export interface HistoryMotion {
  id: string;
  name: string;
  color: string;
  lat: number;
  lon: number;
  active: boolean;
}
