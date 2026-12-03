import { sharedList } from '../sharedDrawings';
import type { PredictTarget } from './types';

const KEY = 'satpass.predict.permanent-areas';

export interface SavedArea {
  id: string;
  name: string;
  /** Drawn on the Predict map. */
  visible: boolean;
  /** Included when Compute runs. Independent of whether the layer is drawn. */
  compute: boolean;
  target: PredictTarget;
}

interface StoredArea extends Partial<SavedArea> {
  name?: string;
  target?: PredictTarget;
  /** Older saves used one switch for both the map and the calculation. */
  enabled?: boolean;
}

function normalize(item: StoredArea): SavedArea | null {
  if (!item?.target?.geometry || !item.name) return null;
  const legacy = item.enabled !== false;
  return {
    id: item.id || `saved-${item.name}`,
    name: item.name,
    visible: item.visible ?? legacy,
    compute: item.compute ?? legacy,
    target: item.target,
  };
}

function parseSaved(value: unknown): SavedArea[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => normalize(item as StoredArea)).filter((item): item is SavedArea => item != null);
}

const savedLayers = sharedList<SavedArea>('/satpass/shared/saved-layers', KEY, parseSaved, true);

export function loadSavedAreas(): SavedArea[] {
  return savedLayers.readLocal();
}

/** Load this account's permanent layers. The same sign-in sees them on every computer. */
export function hydrateSavedAreas(): Promise<SavedArea[]> {
  return savedLayers.hydrate();
}

/** Session areas always count. A saved layer counts only when its own switch is on. */
export function areasForRole(session: PredictTarget[], saved: SavedArea[], role: 'map' | 'compute'): PredictTarget[] {
  const byName = new Map(saved.map((item) => [item.name, item]));
  const kept = session.filter((target) => {
    const row = byName.get(target.name);
    if (!row) return true;
    return role === 'map' ? row.visible : row.compute;
  });
  const extra = saved
    .filter((item) => (role === 'map' ? item.visible : item.compute) && !session.some((target) => target.name === item.name))
    .map((item) => item.target);
  return [...kept, ...extra];
}

export function storeSavedAreas(areas: SavedArea[]) {
  return savedLayers.persist(areas);
}
