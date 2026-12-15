import api from '../../services/api';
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

const savedLayers = sharedList<SavedArea>('/satpass/shared/saved-layers', KEY, parseSaved);

/** Shapes saved before the store was global live in per-account browser keys. */
function claimAccountCopies() {
  try {
    const bags: SavedArea[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const storageKey = localStorage.key(i);
      if (!storageKey || !storageKey.startsWith(`${KEY}.u`) || storageKey.endsWith('.dirty')) continue;
      bags.push(...parseSaved(JSON.parse(localStorage.getItem(storageKey) || '[]')));
    }
    if (!bags.length) return;
    const current = parseSaved(JSON.parse(localStorage.getItem(KEY) || '[]'));
    const byId = new Map(current.map((area) => [area.id, area]));
    for (const area of bags) byId.set(area.id, area);
    localStorage.setItem(KEY, JSON.stringify([...byId.values()]));
    localStorage.setItem(`${KEY}.dirty`, '1');
  } catch {
    /* The server copy is loaded on the next visit. */
  }
}

export function layerSaveError(kept: string, err: unknown): string {
  const response = (err as { response?: { status?: number; data?: { detail?: unknown } } })?.response;
  const status = response?.status;
  const detail = response?.data?.detail;
  const text = typeof detail === 'string' ? detail : '';
  if (status === 404 || text === 'Not Found') {
    return `${kept} The server does not have the layer store yet.`;
  }
  if (status === 401) {
    return `${kept} This save was not accepted. Sign in again, then click Save.`;
  }
  if (text) return `${kept} ${text}`;
  return `${kept} The server did not store it.`;
}

export function loadSavedAreas(): SavedArea[] {
  return savedLayers.readLocal();
}

/** Load the shapes stored for every system. */
export function hydrateSavedAreas(): Promise<SavedArea[]> {
  claimAccountCopies();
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

/**
 * Write shapes into the shared store.
 * A shape already stored on another system stays, unless its id is in `removedIds`.
 */
export async function storeSavedAreas(areas: SavedArea[], removedIds: string[] = []): Promise<SavedArea[]> {
  const removed = new Set(removedIds);
  let remote: SavedArea[] = [];
  try {
    const { data } = await api.get('/satpass/shared/saved-layers', { skipAuthRedirect: true });
    remote = parseSaved(data);
  } catch {
    remote = [];
  }
  const byId = new Map<string, SavedArea>();
  for (const area of remote) {
    if (!removed.has(area.id)) byId.set(area.id, area);
  }
  for (const area of areas) {
    if (!removed.has(area.id)) byId.set(area.id, area);
  }
  const merged = [...byId.values()];
  await savedLayers.persist(merged);
  return merged;
}
