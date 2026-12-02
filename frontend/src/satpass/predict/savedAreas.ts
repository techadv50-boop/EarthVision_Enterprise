import type { PredictTarget } from './types';

const KEY = 'satpass.predict.permanent-areas';

export interface SavedArea {
  id: string;
  name: string;
  enabled: boolean;
  target: PredictTarget;
}

export function loadSavedAreas(): SavedArea[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SavedArea[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item && item.target && item.target.geometry && item.name);
  } catch {
    return [];
  }
}

export function storeSavedAreas(areas: SavedArea[]) {
  localStorage.setItem(KEY, JSON.stringify(areas));
}
