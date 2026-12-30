import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Trash2,
  Loader2,
  Upload,
  MapPin,
  Calculator,
  Circle,
  Pentagon,
  Square,
  ImageDown,
} from 'lucide-react';
import { aoiLayerApi, geoApi, satelliteApi, type AoiLayerDetail, type TleResult } from '@/services/api';
import type { TrackedSat } from './SatPassMap';
import PredictMap, { type AoiDrawMode } from './PredictMap';
import { NOTE_WEIGHTS, type MapNote } from './mapNotes';
import PredictLayerLibrary from './PredictLayerLibrary';
import PredictReport from './PredictReport';
import { colorForSatellite, describeSensor, inferSatelliteKind, noradFromLine1, knownSensor, passPaintColor } from './predict/catalog';
import { areasForRole, hydrateSavedAreas, layerSaveError, loadSavedAreas, storeSavedAreas, type SavedArea } from './predict/savedAreas';
import { accountSessionKey } from './sharedDrawings';
import { preferredSatName } from './predict/permanentSats';
import { replaceStaleTles, tleDateSummary } from './predict/tleAge';
import { KML_PARSE_ERROR, kmlBytesToGeoJSON } from './predict/kml';
import { uploadGeometryFiles } from './predict/export';
import { downloadAoiMapPng } from './predict/mapExport';
import { targetFromGeometry, trackAsDisplayed, validateTle } from './predict/passes';
import { createComputeRunner } from './predict/runCompute';
import {
  DEFAULT_TARGET_BUFFER_KM,
  lookupGazetteer,
  mergePlaceHits,
  normalizeGeoHits,
  isBufferedPointTarget,
  rebufferPointTarget,
  targetFromLayerFeatures,
  libraryFeatureId,
  layerFeatureName,
  targetFromLatLon,
  targetFromPlace,
  type PlaceHit,
} from './predict/places';
import {
  COMMON_TIMEZONES,
  calendarDayRange,
  clockInZone,
  dateFromLocalInput,
  durationLabel,
  formatUtc,
} from './predict/time';
import {
  AOI_COLORS,
  type PredictResult,
  type PredictSatellite,
  type PredictTarget,
  type SatelliteKind,
} from './predict/types';

function aoiSlug(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 18) || 'aoi';
}

function tagResult(out: PredictResult, name: string): PredictResult {
  const slug = aoiSlug(name);
  return {
    warnings: out.warnings.map((warning) => (warning.startsWith(`${name}:`) ? warning : `${name}: ${warning}`)),
    passes: out.passes.map((pass) => ({ ...pass, passId: `${slug}-${pass.passId}`, targetName: name })),
    tracks: out.tracks.map((track) => ({ ...track, passId: `${slug}-${track.passId}` })),
  };
}

function tagAreas(out: PredictResult, areas: { name: string }[]): PredictResult {
  const merged: PredictResult = { warnings: [], passes: [], tracks: [] };
  const used = new Set<string>();
  for (const area of areas) {
    const slice: PredictResult = {
      warnings: out.warnings.filter((warning) => warning.startsWith(`${area.name}:`)),
      passes: out.passes.filter((pass) => pass.targetName === area.name),
      tracks: out.tracks.filter((track) => track.targetName === area.name),
    };
    for (const warning of slice.warnings) used.add(warning);
    const tagged = tagResult(slice, area.name);
    merged.warnings.push(...tagged.warnings);
    merged.passes.push(...tagged.passes);
    merged.tracks.push(...tagged.tracks);
  }
  for (const warning of out.warnings) {
    if (!used.has(warning)) merged.warnings.push(warning);
  }
  return merged;
}

function parseTleBlock(text: string): { name: string | null; line1: string; line2: string } | null {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const l1 = lines.find((l) => l.startsWith('1 '));
  const l2 = lines.find((l) => l.startsWith('2 '));
  if (!l1 || !l2) return null;
  const nameLine = lines.find((l) => !l.startsWith('1 ') && !l.startsWith('2 '));
  return { name: nameLine || null, line1: l1, line2: l2 };
}

function newId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const DEFAULT_PREDICT_TZ = 'Asia/Karachi';

const PREDICT_WINDOW_KEY = 'satpass.predict.window';

function readPredictWindow(fallbackZone: string) {
  try {
    const raw = sessionStorage.getItem(accountSessionKey(PREDICT_WINDOW_KEY));
    if (!raw) return { start: '', end: '', zone: fallbackZone };
    const parsed = JSON.parse(raw) as { start?: unknown; end?: unknown; zone?: unknown };
    return {
      start: typeof parsed.start === 'string' ? parsed.start : '',
      end: typeof parsed.end === 'string' ? parsed.end : '',
      zone: typeof parsed.zone === 'string' && parsed.zone ? parsed.zone : fallbackZone,
    };
  } catch {
    return { start: '', end: '', zone: fallbackZone };
  }
}

const WINDOWS_KEY = 'satpass.predict.windows';

function readClosedWindows() {
  const open = { sidebar: false, layers: false, event: false };
  try {
    const raw = sessionStorage.getItem(accountSessionKey(WINDOWS_KEY));
    if (!raw) return open;
    const parsed = JSON.parse(raw) as { sidebar?: unknown; layers?: unknown; event?: unknown };
    return {
      sidebar: parsed.sidebar === true,
      layers: parsed.layers === true,
      event: parsed.event === true,
    };
  } catch {
    return open;
  }
}

function writeClosedWindows(value: { sidebar: boolean; layers: boolean; event: boolean }) {
  try {
    sessionStorage.setItem(accountSessionKey(WINDOWS_KEY), JSON.stringify(value));
  } catch {
    /* this browser session can still hide the windows */
  }
}

export default function PredictView({
  trackedSats,
  onSaveTles,
  layersEpoch = 0,
  notes = [],
  onNotes,
  active = true,
}: {
  trackedSats: TrackedSat[];
  /** Save upgraded lines onto a tracked satellite that uses the same NORAD id. */
  onSaveTles?: (rows: { noradId: number; line1: string; line2: string }[]) => Promise<void>;
  layersEpoch?: number;
  notes?: MapNote[];
  onNotes?: (notes: MapNote[]) => void;
  /** False while another SatPass tab is showing. The predict page stays mounted. */
  active?: boolean;
}) {
  const tzDefault = DEFAULT_PREDICT_TZ;

  const [lat, setLat] = useState('');
  const [lon, setLon] = useState('');
  const [place, setPlace] = useState('');
  const [placeQuery, setPlaceQuery] = useState('');
  const [placeHits, setPlaceHits] = useState<PlaceHit[]>([]);
  const [bufferKm, setBufferKm] = useState(DEFAULT_TARGET_BUFFER_KM);
  const [targets, setTargets] = useState<PredictTarget[]>([]);
  const [fileNote, setFileNote] = useState('');
  const [layerId, setLayerId] = useState<number | null>(null);
  const [layerDetail, setLayerDetail] = useState<AoiLayerDetail | null>(null);
  const [selectedFeatureIds, setSelectedFeatureIds] = useState<Set<string>>(new Set());
  const [libraryGeojson, setLibraryGeojson] = useState<GeoJSON.FeatureCollection | null>(null);
  const [showLibrary, setShowLibrary] = useState(true);
  const [exportingAoi, setExportingAoi] = useState(false);

  const [sats, setSats] = useState<PredictSatellite[]>([]);
  const [satName, setSatName] = useState('');
  const [line1, setLine1] = useState('');
  const [line2, setLine2] = useState('');
  const [tlePaste, setTlePaste] = useState('');
  const [searchQ, setSearchQ] = useState('');
  const [searchHits, setSearchHits] = useState<TleResult[]>([]);
  const [pendingKind, setPendingKind] = useState<'auto' | SatelliteKind>('auto');

  const [startLocal, setStartLocal] = useState(() => readPredictWindow(tzDefault).start);
  const [endLocal, setEndLocal] = useState(() => readPredictWindow(tzDefault).end);
  const [timeZone, setTimeZone] = useState(() => readPredictWindow(tzDefault).zone);
  const [labelMin, setLabelMin] = useState<1 | 2 | 5 | 10>(5);
  const [minEl, setMinEl] = useState(10);
  const [swathKm, setSwathKm] = useState(60);
  const [allowFallback, setAllowFallback] = useState(false);
  const [agile, setAgile] = useState(false);

  const [computing, setComputing] = useState(false);
  const [computeLabel, setComputeLabel] = useState('');
  const computeToken = useRef(0);
  const computeRunner = useRef<ReturnType<typeof createComputeRunner> | null>(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState<PredictResult | null>(null);
  const [view, setView] = useState<'map' | 'report'>('map');
  const [hiddenSats, setHiddenSats] = useState<Set<string>>(new Set());
  const [hiddenPasses, setHiddenPasses] = useState<Set<string>>(new Set());
  const [showLabels, setShowLabels] = useState(true);
  const [wordOutline, setWordOutline] = useState(true);
  const [outlineColor, setOutlineColor] = useState('#041018');
  const [showLandmarks, setShowLandmarks] = useState(true);
  const [showCountryNames, setShowCountryNames] = useState(true);
  const [showTarget, setShowTarget] = useState(true);
  const [swathOn, setSwathOn] = useState<Set<string>>(new Set());
  const [timeHidden, setTimeHidden] = useState<Set<string>>(new Set());
  const [savedAreas, setSavedAreas] = useState<SavedArea[]>(() => loadSavedAreas());
  const savedAreasRef = useRef(savedAreas);
  savedAreasRef.current = savedAreas;
  const [layerDrafts, setLayerDrafts] = useState<Record<string, string>>({});
  const layerDraftsRef = useRef(layerDrafts);
  layerDraftsRef.current = layerDrafts;
  const [cursor, setCursor] = useState('');
  const [busy, setBusy] = useState('');
  const [tleNote, setTleNote] = useState('');
  const [catalogDate, setCatalogDate] = useState<string | null>(null);
  const [aoiDraw, setAoiDraw] = useState<AoiDrawMode>('off');
  const [mapExporting, setMapExporting] = useState(false);
  const [adminCountry, setAdminCountry] = useState<'pak' | 'ind' | null>(null);
  const [adminLevel, setAdminLevel] = useState<0 | 1 | 2 | null>(null);
  const [adminGeojson, setAdminGeojson] = useState<GeoJSON.FeatureCollection | null>(null);
  const [aoiPassesOnly, setAoiPassesOnly] = useState(false);
  const [closed, setClosed] = useState(() => readClosedWindows());
  const allClosed = closed.sidebar && closed.layers && closed.event;
  const setWindow = (key: 'sidebar' | 'layers' | 'event', hidden: boolean) => {
    setClosed((current) => {
      const next = { ...current, [key]: hidden };
      writeClosedWindows(next);
      return next;
    });
  };
  const toggleAllWindows = () => {
    const next = allClosed
      ? { sidebar: false, layers: false, event: false }
      : { sidebar: true, layers: true, event: true };
    writeClosedWindows(next);
    setClosed(next);
  };
  const [passColors, setPassColors] = useState<Record<string, string>>(() => {
    try {
      const raw = sessionStorage.getItem(accountSessionKey('satpass.predict.pass-colors'));
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const colors: Record<string, string> = {};
      for (const [id, color] of Object.entries(parsed)) {
        if (typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color)) colors[id] = color.toLowerCase();
      }
      return colors;
    } catch {
      return {};
    }
  });
  const setPassColor = (passId: string, color: string) => {
    setPassColors((prev) => {
      const next = { ...prev, [passId]: color };
      try {
        sessionStorage.setItem(accountSessionKey('satpass.predict.pass-colors'), JSON.stringify(next));
      } catch {
        /* The color still applies until this page is closed. */
      }
      return next;
    });
  };

  useEffect(() => {
    try {
      sessionStorage.setItem(
        accountSessionKey(PREDICT_WINDOW_KEY),
        JSON.stringify({ start: startLocal, end: endLocal, zone: timeZone }),
      );
    } catch {
      /* The browser refused the write. The window still stays while this page is open. */
    }
  }, [startLocal, endLocal, timeZone]);

  useEffect(() => {
    setSats((prev) => {
      let changed = false;
      const next = prev.map((sat) => {
        const norad = sat.noradId ?? noradFromLine1(sat.line1);
        if (norad == null) return sat;
        const match = trackedSats.find((row) => (row.noradId ?? noradFromLine1(row.line1)) === norad);
        if (!match || (match.line1 === sat.line1 && match.line2 === sat.line2)) return sat;
        changed = true;
        return { ...sat, line1: match.line1, line2: match.line2 };
      });
      return changed ? next : prev;
    });
  }, [trackedSats]);

  const startDate = startLocal.slice(0, 10);
  const endDate = endLocal.slice(0, 10);
  const startClock = startLocal.slice(11, 16) || '00:00';
  const endClock = endLocal.slice(11, 16) || '23:59';
  const setStartDate = (d: string) => {
    if (!d) {
      setStartLocal('');
      return;
    }
    setStartLocal(`${d}T${startClock}`);
    if (!endLocal) setEndLocal(`${d}T23:59`);
  };

  const setEndDate = (d: string) => {
    if (!d) {
      setEndLocal('');
      return;
    }
    setEndLocal(`${d}T${endLocal ? endClock : '23:59'}`);
  };

  const setStartClock = (clock: string) => {
    if (!startDate || !clock) return;
    setStartLocal(`${startDate}T${clock}`);
  };

  const setEndClock = (clock: string) => {
    if (!endDate || !clock) return;
    setEndLocal(`${endDate}T${clock}`);
  };

  const exportMap = async () => {
    if (!targets.length) {
      setError('Set a target AOI before exporting the map.');
      return;
    }
    const exportTarget: PredictTarget =
      targets.length === 1
        ? targets[0]
        : {
            ...targets[0],
            name: targets.map((item) => item.name).join(' · '),
            kind: 'area',
            geometry: { type: 'GeometryCollection', geometries: targets.map((item) => item.geometry) },
          };
    setError('');
    setMapExporting(true);
    try {
      await downloadAoiMapPng({
        target: exportTarget,
        result: result
          ? { ...result, tracks: result.tracks.map((track) => trackAsDisplayed(track, aoiPassesOnly)) }
          : result,
        hiddenSats,
        hiddenPasses,
        timeZone,
      });
    } catch {
      setError('Could not export the map.');
    } finally {
      setMapExporting(false);
    }
  };

  useEffect(() => {
    if (layerId == null) {
      setLibraryGeojson(null);
      return;
    }
    let cancelled = false;
    aoiLayerApi
      .geojson(layerId)
      .then(({ data }) => {
        const features = (data.features || []).map((f, i) => {
          const props = { ...(f.properties || {}) } as GeoJSON.GeoJsonProperties;
          const bag = props || {};
          return {
            ...f,
            properties: {
              ...bag,
              satpass_id: libraryFeatureId(f, i),
              satpass_name: layerFeatureName(f, `Feature ${i + 1}`),
            },
          };
        });
        if (!cancelled) setLibraryGeojson({ type: 'FeatureCollection', features });
      })
      .catch(() => {
        if (!cancelled) setLibraryGeojson(null);
      });
    return () => {
      cancelled = true;
    };
  }, [layerId]);

  const usedColors = useMemo(() => new Set(sats.map((s) => s.color)), [sats]);
  const mapTargets = useMemo(() => areasForRole(targets, savedAreas, 'map'), [targets, savedAreas]);

  useEffect(() => {
    if (!adminCountry || adminLevel == null) {
      setAdminGeojson(null);
      return;
    }
    let cancelled = false;
    setAdminGeojson(null);
    void fetch(`/aoi/${adminCountry}-${adminLevel}.txt`)
      .then((resp) => {
        if (!resp.ok) throw new Error('missing');
        return resp.json();
      })
      .then((data: GeoJSON.FeatureCollection) => {
        if (!cancelled) setAdminGeojson(data);
      })
      .catch(() => {
        if (!cancelled) setError('Could not load that area level.');
      });
    return () => {
      cancelled = true;
    };
  }, [adminCountry, adminLevel]);

  const chooseAdmin = (country: 'pak' | 'ind', level: 0 | 1 | 2) => {
    setAdminCountry(country);
    setAdminLevel(level);
    setAoiDraw('off');
    setView('map');
    setError('');
  };

  const applyAdminFeature = (feature: GeoJSON.Feature) => {
    if (!feature.geometry) return;
    const name = String((feature.properties as { name?: string } | null)?.name || 'AOI');
    const next = targetFromGeometry(feature.geometry, name);
    if (!next) {
      setError('Could not use that area.');
      return;
    }
    applyTarget({ ...next, source: 'layer' });
    setPlaceQuery('');
    setFileNote(`${name} · clicked area`);
    setResult(null);
  };

  const applyTarget = (t: PredictTarget, how: 'upsert' | 'add' = 'upsert') => {
    setError('');
    setLat(t.lat.toFixed(5));
    setLon(t.lon.toFixed(5));
    if (!/^(Map point|Drawn AOI|Rectangle|Circle)( \d+)?$/.test(t.name)) setPlace(t.name);
    const id = t.id || `area-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    setTargets((prev) => {
      if (how === 'add') {
        const base = t.name || 'Drawn AOI';
        let name = base;
        if (prev.some((item) => item.name === name)) {
          let n = 2;
          while (prev.some((item) => item.name === `${base} ${n}`)) n += 1;
          name = `${base} ${n}`;
        }
        return [...prev, { ...t, id, name }];
      }
      const idx = prev.findIndex((item) => (t.id && item.id === t.id) || item.name === t.name);
      if (idx === -1) return [...prev, { ...t, id }];
      const next = prev.slice();
      next[idx] = { ...t, id: prev[idx].id || id };
      return next;
    });
  };

  const patchTarget = (index: number, patch: Partial<Pick<PredictTarget, 'name' | 'color' | 'weight' | 'hollow' | 'label'>>) => {
    const current = targets[index];
    if (!current) return;
    const updated = { ...current, ...patch };
    setTargets((prev) => prev.map((item, i) => (i === index ? updated : item)));
    if (patch.name != null && patch.name !== current.name) {
      setResult((prev) =>
        prev
          ? {
              ...prev,
              passes: prev.passes.map((pass) =>
                pass.targetName === current.name ? { ...pass, targetName: patch.name || pass.targetName } : pass,
              ),
            }
          : prev,
      );
    }
    if (patch.name != null) return;
    const saved = savedAreas.find((area) => area.id === current.id || area.name === current.name);
    if (!saved) return;
    setSavedAreas((prev) => {
      const next = prev.map((area) =>
        area.id === saved.id ? { ...area, target: { ...area.target, ...patch } } : area,
      );
      void storeSavedAreas(next).catch((err) =>
        setError(layerSaveError('The layer change stayed on this browser.', err)),
      );
      return next;
    });
  };

  const removeTarget = (name: string) => {
    setTargets((prev) => prev.filter((item) => item.name !== name));
    setSavedAreas((prev) => {
      const next = prev.map((area) => (area.name === name ? { ...area, visible: false } : area));
      storeSavedAreas(next);
      return next;
    });
    setResult(null);
  };

  const keepArea = (item: PredictTarget) => {
    const name = item.name.trim();
    if (!name) {
      setError('Enter a layer name, then save it.');
      return;
    }
    const id = item.id || `area-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const named = { ...item, id, name };
    const previous = savedAreas.find((area) => area.id === id);
    const next = [
      ...savedAreas.filter((area) => area.id !== id),
      {
        id,
        name,
        visible: previous?.visible ?? true,
        compute: previous?.compute ?? true,
        target: named,
      },
    ];
    setTargets((prev) => prev.map((target) => (target.id === item.id || target === item ? named : target)));
    setSavedAreas(next);
    setLayerDrafts((prev) => {
      const copy = { ...prev };
      delete copy[id];
      return copy;
    });
    setError('');
    void storeSavedAreas(next).catch((err) =>
      setError(layerSaveError('This browser kept the layer.', err)),
    );
  };

  const saveLayerName = (id: string) => {
    const area = savedAreas.find((item) => item.id === id);
    if (!area) return;
    const name = (layerDrafts[id] ?? area.name).trim();
    if (!name) {
      setError('Enter a layer name, then save it.');
      return;
    }
    const previous = area.name;
    const next = savedAreas.map((item) =>
      item.id === id ? { ...item, name, target: { ...item.target, id, name } } : item,
    );
    setSavedAreas(next);
    setTargets((prev) => prev.map((target) => (target.id === id || target.name === previous ? { ...target, id, name } : target)));
    setResult((prev) =>
      prev
        ? {
            ...prev,
            passes: prev.passes.map((pass) => (pass.targetName === previous ? { ...pass, targetName: name } : pass)),
          }
        : prev,
    );
    setLayerDrafts((prev) => {
      const copy = { ...prev };
      delete copy[id];
      return copy;
    });
    setError('');
    void storeSavedAreas(next).catch((err) =>
      setError(layerSaveError('The new name stayed on this browser.', err)),
    );
  };

  const setSavedLabel = (id: string, label: boolean) => {
    setSavedAreas((prev) => {
      const next = prev.map((area) => (area.id === id ? { ...area, target: { ...area.target, label } } : area));
      storeSavedAreas(next);
      return next;
    });
    setTargets((prev) => prev.map((item) => (item.id === id ? { ...item, label } : item)));
  };

  const setSavedFlag = (id: string, flag: 'visible' | 'compute', value: boolean) => {
    setSavedAreas((prev) => {
      const next = prev.map((area) => (area.id === id ? { ...area, [flag]: value } : area));
      storeSavedAreas(next);
      if (flag === 'visible' && value) {
        const area = next.find((item) => item.id === id);
        if (area) {
          setTargets((cur) => (cur.some((item) => item.name === area.name) ? cur : [...cur, area.target]));
        }
      }
      return next;
    });
    if (flag === 'compute') setResult(null);
  };

  const deleteSaved = (id: string) => {
    const area = savedAreas.find((item) => item.id === id);
    setSavedAreas((prev) => {
      const next = prev.filter((item) => item.id !== id);
      void storeSavedAreas(next, [id]).catch((err) =>
        setError(layerSaveError('The delete stayed on this browser.', err)),
      );
      return next;
    });
    if (area) setTargets((prev) => prev.filter((item) => item.name !== area.name));
    setResult(null);
  };

  const applyPoint = (la: number, lo: number, name: string) => {
    if (!Number.isFinite(la) || !Number.isFinite(lo) || la < -90 || la > 90 || lo < -180 || lo > 180) {
      setError('Enter a valid latitude and longitude.');
      return;
    }
    applyTarget(targetFromLatLon(la, lo, name || 'Point', bufferKm));
  };

  const applyPlaceHit = (hit: PlaceHit) => {
    applyTarget(targetFromPlace(hit, bufferKm));
    setPlaceQuery(hit.name);
  };

  const applyPointBufferKm = (raw: number) => {
    const next = Math.max(1, Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TARGET_BUFFER_KM);
    setBufferKm(next);
    setTargets((prev) => prev.map((item) => (isBufferedPointTarget(item) ? rebufferPointTarget(item, next) : item)));
    setResult(null);
  };

  const featuresForIds = (ids: Set<string>, fc: GeoJSON.FeatureCollection | null = libraryGeojson) => {
    if (!fc) return [];
    return fc.features.filter((f, i) => ids.has(libraryFeatureId(f, i)));
  };

  const applyLayerAoiFromIds = (
    ids: Set<string>,
    fc: GeoJSON.FeatureCollection | null = libraryGeojson,
  ) => {
    if (!fc) return;
    const feats = featuresForIds(ids, fc);
    if (!feats.length) {
      const layerName = layerDetail?.name || 'Layer AOI';
      setTargets((prev) => prev.filter((item) => item.name !== layerName));
      setFileNote('');
      setResult(null);
      if (ids.size) setError('Select one or more districts or cities from the library layer.');
      return;
    }
    const t = targetFromLayerFeatures(feats, layerDetail?.name || 'Layer AOI');
    if (!t) {
      setError('Select one or more districts or cities from the library layer.');
      return;
    }
    applyTarget(t);
    setPlaceQuery('');
    setFileNote(
      `${feats.length} library feature(s) · ${layerDetail?.name || 'layer'} · polygon AOI (no point buffer)`,
    );
    setResult(null);
    setView('map');
    setError('');
  };

  const toggleLayerFeature = (id: string, apply = true) => {
    setSelectedFeatureIds((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      if (apply) queueMicrotask(() => applyLayerAoiFromIds(next));
      return next;
    });
  };

  const applySelectedLayerAoi = () => applyLayerAoiFromIds(selectedFeatureIds);

  useEffect(() => {
    if (!libraryGeojson || !selectedFeatureIds.size) return;
    applyLayerAoiFromIds(selectedFeatureIds, libraryGeojson);
    // Apply once geometry arrives; selection changes also re-run this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [libraryGeojson, selectedFeatureIds]);

  const clearLayerSelection = () => {
    setSelectedFeatureIds(new Set());
    const layerName = layerDetail?.name || 'Layer AOI';
    setTargets((prev) => prev.filter((item) => item.name !== layerName));
    setFileNote('');
    setResult(null);
  };

  const exportSelectedAoiZip = async () => {
    if (layerId == null || !selectedFeatureIds.size) return;
    setExportingAoi(true);
    setError('');
    try {
      const { data } = await aoiLayerApi.exportAoi(layerId, [...selectedFeatureIds]);
      const url = URL.createObjectURL(data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(layerDetail?.name || 'aoi').replace(/\s+/g, '_')}-aoi.zip`;
      document.body.appendChild(a);
      a.click();
      window.setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, 1500);
    } catch {
      setError('Could not export the selected districts as a shapefile zip.');
    } finally {
      setExportingAoi(false);
    }
  };

  const publishShapes = (items: PredictTarget[]) => {
    const stamped: PredictTarget[] = [];
    for (const item of items) {
      const name = item.name.trim();
      if (!name || !item.geometry) continue;
      const id = item.id || `area-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      stamped.push({ ...item, id, name });
    }
    if (!stamped.length) return;
    setSavedAreas((prev) => {
      let next = prev;
      for (const named of stamped) {
        const id = named.id || named.name;
        const previous = next.find((area) => area.id === id);
        next = [
          ...next.filter((area) => area.id !== id),
          {
            id,
            name: named.name,
            visible: previous?.visible ?? true,
            compute: previous?.compute ?? true,
            target: { ...named, id },
          },
        ];
      }
      void storeSavedAreas(next)
        .then((merged) => setSavedAreas(merged))
        .catch((err) => setError(layerSaveError('This browser kept the shape.', err)));
      return next;
    });
  };

  const applyDrawnAoi = (t: PredictTarget) => {
    const drawn = {
      ...t,
      source: 'map' as const,
      id: t.id || `area-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    };
    applyTarget(drawn, 'add');
    publishShapes([drawn]);
    setPlaceQuery('');
    setFileNote(
      t.kind === 'area' && t.bufferKm == null
        ? 'Polygon drawn on the map and saved for this account'
        : `Point drawn on the map · ${bufferKm} km AOI, saved for this account`,
    );
    setAoiDraw('off');
    setResult(null);
    setView('map');
  };

  useEffect(() => {
    let cancel = false;
    const snapshot = savedAreasRef.current.map((area) => `${area.id}:${area.visible}:${area.compute}`).join('|');
    hydrateSavedAreas().then((saved) => {
      if (cancel) return;
      const current = savedAreasRef.current;
      const untouched = current.map((area) => `${area.id}:${area.visible}:${area.compute}`).join('|') === snapshot;
      const next = untouched ? saved : current;
      if (untouched) setSavedAreas(saved);
      else storeSavedAreas(current);
      const initial = next
        .filter((area) => area.visible || area.compute)
        .map((area) => ({ ...area.target, id: area.target.id || area.id, name: area.name }));
      if (initial.length) {
        setTargets((prev) => (prev.length ? prev : initial));
      }
    });
    return () => {
      cancel = true;
    };
  }, []);

  useEffect(() => {
    const pull = () => {
      if (Object.keys(layerDraftsRef.current).length) return;
      void hydrateSavedAreas().then((saved) => {
        if (Object.keys(layerDraftsRef.current).length) return;
        setSavedAreas(saved);
        const extras = saved
          .filter((area) => area.visible || area.compute)
          .map((area) => ({ ...area.target, id: area.target.id || area.id, name: area.name }));
        setTargets((prev) => {
          const added = extras.filter((area) => !prev.some((item) => item.id === area.id || item.name === area.name));
          return added.length ? [...prev, ...added] : prev;
        });
      });
    };
    window.addEventListener('focus', pull);
    return () => window.removeEventListener('focus', pull);
  }, []);

  const clearTarget = () => {
    setTargets([]);
    setSavedAreas((prev) => {
      const next = prev.map((area) => ({ ...area, visible: false }));
      storeSavedAreas(next);
      return next;
    });
    setLat('');
    setLon('');
    setPlace('');
    setPlaceQuery('');
    setPlaceHits([]);
    setFileNote('');
    setResult(null);
    setAoiDraw('off');
  };

  const startAoiDraw = (mode: AoiDrawMode) => {
    setView('map');
    setAoiDraw((cur) => (cur === mode ? 'off' : mode));
    setError('');
  };

  const applyGeoJSON = (fc: GeoJSON.FeatureCollection, fallbackName: string) => {
    const feats = fc.features.filter((f) => f.geometry);
    if (!feats.length) throw new Error('No geometry in the file.');
    const pieces: { name: string; geometry: GeoJSON.Geometry }[] = [];
    for (const feature of feats) {
      const geometry = feature.geometry!;
      const props = (feature.properties || {}) as Record<string, unknown>;
      const named = String(props.name || props.NAME || props.Name || '').trim();
      const parts = geometry.type === 'GeometryCollection' ? geometry.geometries : [geometry];
      for (const part of parts) {
        const alone = feats.length === 1 && parts.length === 1;
        pieces.push({ name: named || (alone ? fallbackName : `${fallbackName} ${pieces.length + 1}`), geometry: part });
      }
    }
    const stored: PredictTarget[] = [];
    for (const piece of pieces) {
      const target = targetFromGeometry(piece.geometry, piece.name);
      if (!target) continue;
      const stamped = {
        ...target,
        source: 'upload' as const,
        id: `area-${Date.now().toString(36)}-${stored.length}-${Math.random().toString(36).slice(2, 6)}`,
      };
      applyTarget(stamped, 'add');
      stored.push(stamped);
    }
    if (!stored.length) throw new Error('Could not read coordinates from the file.');
    publishShapes(stored);
    setPlaceQuery('');
    setFileNote(
      `${stored.length} area${stored.length === 1 ? '' : 's'} saved for this account`,
    );
  };

  const resolvePlaces = async (query: string): Promise<PlaceHit[]> => {
    const q = query.trim();
    if (!q) return [];
    const local = lookupGazetteer(q);
    try {
      const { data } = await geoApi.search(q);
      const remote = normalizeGeoHits(
        data as {
          name?: string;
          display_name?: string;
          latitude: number;
          longitude: number;
          bounding_box?: number[] | null;
        }[],
        q,
      );
      return mergePlaceHits(local, remote);
    } catch {
      return local;
    }
  };

  const searchPlace = async (query = placeQuery): Promise<PlaceHit[] | null> => {
    const q = query.trim();
    if (!q) return [];
    setBusy('place');
    try {
      const hits = await resolvePlaces(q);
      setPlaceHits(hits);
      if (hits[0]) applyPlaceHit(hits[0]);
      else setError(`No location found for "${q}". Try another spelling or lat/lng.`);
      return hits;
    } catch {
      setError('Location search failed.');
      return null;
    } finally {
      setBusy('');
    }
  };

  const onKml = async (file: File) => {
    setError('');
    setBusy('kml');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const fc = await kmlBytesToGeoJSON(bytes);
      if (!fc.features.length) throw new Error(KML_PARSE_ERROR);
      applyGeoJSON(fc, file.name);
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      const failed =
        !message ||
        /could not parse kml|no geometry in the file|could not read coordinates/i.test(message);
      setError(failed ? KML_PARSE_ERROR : message);
    } finally {
      setBusy('');
    }
  };

  const onShapefile = async (list: FileList) => {
    setError('');
    setBusy('shp');
    try {
      const fc = await uploadGeometryFiles([...list]);
      applyGeoJSON(fc, list[0]?.name || 'Shapefile');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Shapefile import failed.');
    } finally {
      setBusy('');
    }
  };

  const addSat = (name: string, l1: string, l2: string, kindOverride?: SatelliteKind) => {
    const n = name.trim() || 'Satellite';
    const invalid = validateTle(n, l1, l2);
    if (invalid) {
      setError(invalid);
      return;
    }
    const norad = noradFromLine1(l1);
    const inferred = inferSatelliteKind(n, norad);
    const kind = kindOverride ?? (pendingKind === 'auto' ? inferred : pendingKind);
    const known = knownSensor(n, norad);
    const sensor = known
      ? known
      : allowFallback
        ? { swathKm, minElevationDeg: minEl }
        : undefined;
    const row = {
      name: preferredSatName(norad, n),
      line1: l1.trim(),
      line2: l2.trim(),
      kind,
      noradId: norad,
      sensor,
      paramsKnown: Boolean(known),
      sensorSource: known ? ('catalog' as const) : allowFallback ? ('fallback' as const) : ('none' as const),
    };
    setSats((prev) => {
      const idx =
        norad == null
          ? -1
          : prev.findIndex((sat) => (sat.noradId ?? noradFromLine1(sat.line1)) === norad);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx], ...row, color: copy[idx].color };
        return copy;
      }
      return [
        ...prev,
        {
          id: newId(),
          color: colorForSatellite(n, usedColors),
          ...row,
        },
      ];
    });
    setSatName('');
    setLine1('');
    setLine2('');
    setTlePaste('');
    if (!known && !allowFallback) {
      setError(
        `${n}: Satellite imaging parameters unavailable. Enable emergency fallback to predict with generic values.`,
      );
    } else {
      setError('');
    }
  };

  const fetchOrbit = async (norad: number) => {
    const { data } = await satelliteApi.fetch(String(norad));
    const hit = data.find((row) => row.norad_id === norad) ?? data[0];
    return hit?.line1 && hit.line2 ? { line1: hit.line1, line2: hit.line2 } : null;
  };

  const upgradeSelected = async () => {
    const usingPage = sats.length > 0;
    const onPage = usingPage ? sats : trackedSats;
    if (!onPage.length) {
      setTleNote('Add a satellite on this page before upgrading TLEs.');
      return;
    }
    setBusy('tle');
    setError('');
    setTleNote('');
    const fresh: { noradId: number; line1: string; line2: string }[] = [];
    try {
      const selected = usingPage
        ? await replaceStaleTles(sats, fetchOrbit, true)
        : await replaceStaleTles(trackedSats, fetchOrbit, true);
      if (usingPage) {
        setSats(sats.map((sat, i) => ({ ...sat, line1: selected[i].line1, line2: selected[i].line2 })));
      }
      for (let i = 0; i < selected.length; i += 1) {
        const sat = selected[i];
        const norad = sat.noradId ?? noradFromLine1(sat.line1);
        if (norad == null) continue;
        if (sat.line1 === onPage[i].line1 && sat.line2 === onPage[i].line2) continue;
        fresh.push({ noradId: norad, line1: sat.line1, line2: sat.line2 });
      }
      if (fresh.length) await onSaveTles?.(fresh);
      const date = tleDateSummary(
        selected.map((sat) => sat.line1),
        timeZone,
      );
      if (date) setCatalogDate(date);
      const missed = onPage.length - fresh.length;
      setTleNote(
        fresh.length
          ? `Updated TLEs on ${fresh.length} satellite${fresh.length === 1 ? '' : 's'} on the Predict page${date ? `. TLE date ${date}` : ''}${missed ? `. ${missed} kept the previous orbit.` : '.'}`
          : `TLEs on this page are already current${date ? `. TLE date ${date}` : ''}.`,
      );
    } catch {
      setError('Could not upgrade TLEs.');
    } finally {
      setBusy('');
    }
  };

  const freshLines = <T extends { line1: string; line2: string; noradId?: number | null }>(rows: T[]) =>
    replaceStaleTles(rows, fetchOrbit, false, 3500);

  const addAllTracked = async () => {
    setBusy('sat');
    setError('');
    let source = trackedSats;
    try {
      source = await freshLines(trackedSats);
    } catch {
      source = trackedSats;
    } finally {
      setBusy('');
    }
    const used = new Set(sats.map((sat) => sat.color));
    const next = [...sats];
    let added = 0;
    for (const sat of source) {
      if (validateTle(sat.name, sat.line1, sat.line2)) continue;
      const norad = sat.noradId ?? noradFromLine1(sat.line1);
      const exists =
        norad != null && next.some((row) => (row.noradId ?? noradFromLine1(row.line1)) === norad);
      if (exists) continue;
      const known = knownSensor(sat.name, norad ?? null);
      const color = colorForSatellite(sat.name, used);
      used.add(color);
      const kind = inferSatelliteKind(sat.name, norad ?? null);
      next.push({
        id: newId(),
        name: preferredSatName(norad, sat.name),
        line1: sat.line1.trim(),
        line2: sat.line2.trim(),
        color,
        kind,
        noradId: norad,
        sensor: known || undefined,
        paramsKnown: Boolean(known),
        sensorSource: known ? 'catalog' : 'none',
      });
      added += 1;
    }
    setSats(next);
    if (!added) setError('Every listed satellite is already in the prediction, or its TLE could not be read.');
    else setError('');
  };

  const addTrackedFresh = async (sat: { name: string; line1: string; line2: string; noradId?: number | null }) => {
    const norad = sat.noradId ?? noradFromLine1(sat.line1);
    if (!norad) {
      addSat(sat.name, sat.line1, sat.line2);
      return;
    }
    setBusy('sat');
    setError('');
    try {
      const { data } = await satelliteApi.fetch(String(norad));
      const hit = data.find((row) => row.norad_id === norad) ?? data[0];
      if (!hit?.line1 || !hit.line2) {
        setError(`No current orbit for ${sat.name}.`);
        return;
      }
      addSat(preferredSatName(norad, sat.name), hit.line1, hit.line2);
    } catch {
      setError(`No current orbit for ${sat.name}.`);
    } finally {
      setBusy('');
    }
  };

  const addFromSearch = async (q: string) => {
    if (!q.trim()) return;
    setBusy('sat');
    setError('');
    try {
      const { data } = await satelliteApi.fetch(q.trim());
      setSearchHits(data.slice(0, 10));
      if (!data.length) setError(`No satellite found for "${q}".`);
    } catch {
      setError(`No satellite found for "${q}".`);
    } finally {
      setBusy('');
    }
  };

  const compute = async () => {
    setError('');
    let list = targets.map((item) => (isBufferedPointTarget(item) ? rebufferPointTarget(item, bufferKm) : item));
    if (!list.length) {
      const q = placeQuery.trim();
      let created: PredictTarget | null = null;
      if (q) {
        const hits = await searchPlace(q);
        if (!hits || !hits.length) return;
        created = targetFromPlace(hits[0], bufferKm);
      } else {
        const la = Number(lat);
        const lo = Number(lon);
        if (!Number.isFinite(la) || !Number.isFinite(lo) || la < -90 || la > 90 || lo < -180 || lo > 180) {
          setError('Add an area, or enter a valid latitude and longitude.');
          return;
        }
        created = targetFromLatLon(la, lo, place || 'Point', bufferKm);
      }
      if (!created) {
        setError('Set a target location or upload a polygon.');
        return;
      }
      list = [created];
      applyTarget(created);
    } else {
      setTargets(list);
    }
    if (!sats.length) {
      setError('Add at least one satellite TLE.');
      return;
    }
    if (!startLocal || !endLocal) {
      setError('Select a start date, an end date, and the times.');
      return;
    }
    const startUtc = dateFromLocalInput(startLocal, timeZone);
    const endUtc = dateFromLocalInput(endLocal, timeZone);
    if (endUtc.getTime() <= startUtc.getTime()) {
      setError('The end time must be after the start time.');
      return;
    }
    const options = {
      startUtc,
      endUtc,
      timeZone,
      labelIntervalMin: labelMin,
      allowFallback,
      fallbackSensor: allowFallback ? { swathKm, minElevationDeg: minEl } : undefined,
      agility: { enabled: agile, leftDeg: 0, rightDeg: 0 },
    };
    // Event sketches, including ones saved as fixed, are drawn only. They are not areas.
    const areas = areasForRole(list, savedAreas, 'compute');
    if (!areas.length) {
      setError('Add an area, or turn on Passes for a permanent layer.');
      return;
    }
    const token = computeToken.current + 1;
    computeToken.current = token;
    computeRunner.current?.stop();
    const runner = createComputeRunner();
    computeRunner.current = runner;
    setComputing(true);
    setComputeLabel('Preparing orbits');
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    if (computeToken.current !== token) return;
    let working = sats;
    try {
      working = await freshLines(sats);
      setSats(working);
    } catch {
      working = sats;
    }
    if (computeToken.current !== token) return;
    const warnings: string[] = [];
    const passes: PredictResult['passes'] = [];
    const tracks: PredictResult['tracks'] = [];
    let finished = 0;
    try {
      const parts = await Promise.all(
        working.map(async (sat) => {
          try {
            const raw = await runner.run({ satellites: [sat], targets: areas, options });
            return tagAreas(raw, areas);
          } catch (err) {
            if (computeToken.current !== token || (err instanceof Error && err.message === 'cancelled')) {
              throw err instanceof Error ? err : new Error('cancelled');
            }
            return {
              warnings: [`${sat.name}: ${err instanceof Error ? err.message : 'Compute failed.'}`],
              passes: [],
              tracks: [],
            };
          } finally {
            finished += 1;
            if (computeToken.current === token) {
              setComputeLabel(`Computing ${sat.name} (${finished} of ${working.length})`);
            }
          }
        }),
      );
      if (computeToken.current !== token) return;
      for (const part of parts) {
        warnings.push(...part.warnings);
        passes.push(...part.passes);
        tracks.push(...part.tracks);
      }
      setResult({ warnings: [...warnings], passes: [...passes], tracks: [...tracks] });
      if (computeToken.current !== token) return;
      if (!passes.length) {
        warnings.push(
          agile
            ? 'No imaging-eligible passes intersect the target in this window. With agility on, a pass still needs the area inside the left or right roll plus the swath, above the minimum elevation (optical: daylight only).'
            : 'No imaging-eligible passes intersect the target AOI in this window. The sensor is assumed fixed at nadir, so only the catalog swath around the ground track counts (optical: daylight only).',
        );
        setResult({ warnings: [...warnings], passes, tracks });
      }
      setHiddenSats(new Set());
      setHiddenPasses(new Set());
      setView('map');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Compute failed.');
    } finally {
      if (computeRunner.current === runner) {
        runner.stop();
        computeRunner.current = null;
        setComputing(false);
        setComputeLabel('');
      }
    }
  };

  const tleDate =
    catalogDate ||
    tleDateSummary((sats.length ? sats : trackedSats).map((sat) => sat.line1), timeZone);

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside className={`${closed.sidebar ? 'hidden' : 'flex'} h-full w-[380px] max-w-[92vw] shrink-0 flex-col border-r border-white/10 bg-gray-950`}>
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Sidebar</span>
          <button
            type="button"
            onClick={() => setWindow('sidebar', true)}
            className="rounded bg-white/10 px-2 py-0.5 text-[11px] text-gray-100 hover:bg-white/20"
          >
            Hide
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
          <section>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-cyan-400">
              A. Target location / area
            </h2>
            <label className="mb-1 block text-[11px] text-gray-400">Search place</label>
            <div className="flex gap-2">
              <input
                value={placeQuery}
                onChange={(e) => setPlaceQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void searchPlace()}
                placeholder="City or address"
                className="w-full rounded bg-gray-900 px-2 py-1.5 text-sm outline-none ring-1 ring-white/10 focus:ring-cyan-500"
              />
              <button
                onClick={() => void searchPlace()}
                className="rounded bg-white/10 px-2 text-sm hover:bg-white/20"
              >
                {busy === 'place' ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Go'}
              </button>
            </div>
            {placeHits.length > 0 && (
              <div className="mt-1 max-h-28 overflow-auto rounded bg-gray-900 text-[11px] ring-1 ring-white/10">
                {placeHits.map((h) => (
                  <button
                    key={`${h.latitude}-${h.longitude}-${h.name}`}
                    className="block w-full truncate px-2 py-1 text-left hover:bg-white/10"
                    onClick={() => applyPlaceHit(h)}
                  >
                    {h.name}
                    {h.displayName && h.displayName !== h.name ? (
                      <span className="text-gray-500"> — {h.displayName}</span>
                    ) : null}
                  </button>
                ))}
              </div>
            )}
            <div className="mt-2 grid grid-cols-2 gap-2">
              <label className="text-[11px] text-gray-400">
                Latitude
                <input
                  value={lat}
                  onChange={(e) => setLat(e.target.value)}
                  placeholder="—"
                  className="mt-0.5 w-full rounded bg-gray-900 px-2 py-1.5 text-sm outline-none ring-1 ring-white/10 focus:ring-cyan-500"
                />
              </label>
              <label className="text-[11px] text-gray-400">
                Longitude
                <input
                  value={lon}
                  onChange={(e) => setLon(e.target.value)}
                  placeholder="—"
                  className="mt-0.5 w-full rounded bg-gray-900 px-2 py-1.5 text-sm outline-none ring-1 ring-white/10 focus:ring-cyan-500"
                />
              </label>
            </div>
            <label className="mt-2 block text-[11px] text-gray-400">
              Location name (optional)
              <input
                value={place}
                onChange={(e) => setPlace(e.target.value)}
                className="mt-0.5 w-full rounded bg-gray-900 px-2 py-1.5 text-sm outline-none ring-1 ring-white/10 focus:ring-cyan-500"
              />
            </label>
            <label className="mt-2 block text-[11px] text-gray-400">
              Point buffer (km)
              <input
                type="number"
                min={1}
                value={bufferKm}
                onChange={(e) => applyPointBufferKm(Number(e.target.value))}
                className="mt-0.5 w-full rounded bg-gray-900 px-2 py-1.5 text-sm outline-none ring-1 ring-white/10"
              />
            </label>
            <p className="mt-1 text-[10px] text-gray-500">
              Buffer applies to the selected point immediately (search, lat/lng, or a map click).
              Rectangles, circles, and polygons keep their drawn shape.
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button
                onClick={() => {
                  setPlaceQuery('');
                  applyPoint(Number(lat), Number(lon), place || 'Point');
                }}
                className="inline-flex items-center gap-1 rounded bg-white/5 px-2 py-1 text-[11px] text-cyan-300 ring-1 ring-cyan-500/40 hover:bg-white/10"
              >
                <MapPin className="h-3.5 w-3.5" /> Use lat/lng
              </button>
              <button
                onClick={() => startAoiDraw('point')}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] ring-1 ${
                  aoiDraw === 'point'
                    ? 'bg-amber-500 text-black ring-amber-400'
                    : 'bg-white/5 text-amber-200 ring-amber-500/40 hover:bg-white/10'
                }`}
              >
                <MapPin className="h-3.5 w-3.5" /> Point on map
              </button>
              <button
                onClick={() => startAoiDraw('polygon')}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] ring-1 ${
                  aoiDraw === 'polygon'
                    ? 'bg-amber-500 text-black ring-amber-400'
                    : 'bg-white/5 text-amber-200 ring-amber-500/40 hover:bg-white/10'
                }`}
              >
                <Pentagon className="h-3.5 w-3.5" /> Draw polygon
              </button>
              <button
                onClick={() => startAoiDraw('rectangle')}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] ring-1 ${
                  aoiDraw === 'rectangle'
                    ? 'bg-amber-500 text-black ring-amber-400'
                    : 'bg-white/5 text-amber-200 ring-amber-500/40 hover:bg-white/10'
                }`}
              >
                <Square className="h-3.5 w-3.5" /> Rectangle
              </button>
              <button
                onClick={() => startAoiDraw('circle')}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] ring-1 ${
                  aoiDraw === 'circle'
                    ? 'bg-amber-500 text-black ring-amber-400'
                    : 'bg-white/5 text-amber-200 ring-amber-500/40 hover:bg-white/10'
                }`}
              >
                <Circle className="h-3.5 w-3.5" /> Circle
              </button>
              {targets.length ? (
                <button
                  onClick={clearTarget}
                  className="inline-flex items-center gap-1 rounded bg-white/5 px-2 py-1 text-[11px] text-gray-400 ring-1 ring-white/10 hover:bg-white/10 hover:text-red-300"
                >
                  Clear AOIs
                </button>
              ) : null}
            </div>
            <p className="mt-1 text-[10px] text-gray-500">
              Each point, rectangle, circle, or polygon is added as its own area. Compute runs them separately. The text, color, and thickness on each area change that shape after it is drawn. Event sketches are not areas.
            </p>
            <div className="mt-3">
              <p className="text-[11px] font-medium text-gray-300">Area levels</p>
              <p className="mt-0.5 text-[10px] text-gray-500">
                Level 0 is the whole country, level 1 provinces, level 2 districts. Click a shape to add it as another AOI.
                Pakistan includes Kashmir.
              </p>
              <div className="mt-1 flex flex-wrap gap-1">
                {([
                  ['pak', 'Pakistan'],
                  ['ind', 'India'],
                ] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => chooseAdmin(id, adminLevel ?? 0)}
                    className={`rounded px-2 py-0.5 text-[11px] ring-1 ${
                      adminCountry === id
                        ? 'bg-cyan-600 text-white ring-cyan-500'
                        : 'bg-white/5 text-gray-300 ring-white/10 hover:bg-white/10'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="mt-1 flex flex-wrap gap-1">
                {([
                  [0, 'Level 0'],
                  [1, 'Level 1'],
                  [2, 'Level 2'],
                ] as const).map(([level, label]) => (
                  <button
                    key={level}
                    type="button"
                    onClick={() => chooseAdmin(adminCountry ?? 'pak', level)}
                    className={`rounded px-2 py-0.5 text-[11px] ring-1 ${
                      adminLevel === level
                        ? 'bg-cyan-600 text-white ring-cyan-500'
                        : 'bg-white/5 text-gray-300 ring-white/10 hover:bg-white/10'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2 text-[11px]">
              <label className="inline-flex cursor-pointer items-center gap-1 rounded bg-white/5 px-2 py-1 ring-1 ring-white/10 hover:bg-white/10">
                <Upload className="h-3.5 w-3.5" /> KML
                <input
                  type="file"
                  accept=".kml,.kmz,application/vnd.google-earth.kml+xml"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void onKml(f);
                    e.target.value = '';
                  }}
                />
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1 rounded bg-white/5 px-2 py-1 ring-1 ring-white/10 hover:bg-white/10">
                <Upload className="h-3.5 w-3.5" /> Shapefile
                <input
                  type="file"
                  multiple
                  accept=".shp,.shx,.dbf,.prj,.zip,.cpg,.qpj"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) void onShapefile(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
            {fileNote && <p className="mt-1 text-[11px] text-emerald-400">{fileNote}</p>}
            {targets.length > 0 && (
              <ul className="mt-2 space-y-1">
                {targets.map((item, index) => {
                  const rows = result?.passes.filter((pass) => pass.targetName === item.name) ?? [];
                  const satellites = new Set(rows.map((pass) => pass.satelliteName)).size;
                  return (
                    <li key={item.id || `area-${index}`} className="rounded bg-white/5 p-1.5 text-[11px]">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={item.label !== false}
                          aria-label={`Annotation on ${item.name || 'area'}`}
                          title="Show the name on the map"
                          onChange={(e) => patchTarget(index, { label: e.target.checked })}
                          className="accent-amber-400"
                        />
                        <input
                          value={item.name}
                          aria-label={`Text on ${item.name || 'area'}`}
                          placeholder="Layer name"
                          onChange={(e) => patchTarget(index, { name: e.target.value })}
                          className="min-w-0 flex-1 rounded bg-gray-900 px-1.5 py-0.5 text-[11px] text-gray-100 outline-none ring-1 ring-white/10 focus:ring-cyan-400"
                        />
                        {result ? (
                          <span className="shrink-0 text-gray-500">
                            {rows.length} passes · {satellites} sat
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        {AOI_COLORS.map((swatch) => {
                          const active = (item.color || AOI_COLORS[index % AOI_COLORS.length]) === swatch;
                          return (
                            <button
                              key={swatch}
                              type="button"
                              aria-label={`${item.name} ${swatch}`}
                              onClick={() => patchTarget(index, { color: swatch })}
                              className="h-3.5 w-3.5 rounded-full"
                              style={{ background: swatch, boxShadow: active ? '0 0 0 2px #fff' : undefined }}
                            />
                          );
                        })}
                        {NOTE_WEIGHTS.map((value) => (
                          <button
                            key={value}
                            type="button"
                            onClick={() => patchTarget(index, { weight: value })}
                            className={`rounded px-1 py-0.5 ${
                              (item.weight ?? 3) === value ? 'bg-white text-black' : 'bg-black/30 text-gray-300'
                            }`}
                          >
                            {value}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => patchTarget(index, { hollow: !item.hollow })}
                          className={item.hollow ? 'text-amber-200' : 'text-gray-300 hover:text-white'}
                        >
                          {item.hollow ? 'Hollow' : 'Filled'}
                        </button>
                        <button type="button" onClick={() => keepArea(item)} className="text-cyan-300 hover:text-cyan-200">
                          {(() => {
                            const saved = savedAreas.find((area) => area.id === item.id);
                            if (!saved) return 'Save layer';
                            const sameName = saved.name === item.name.trim();
                            const sameHollow = !!saved.target.hollow === !!item.hollow;
                            const sameLabel = (saved.target.label === false) === (item.label === false);
                            return sameName && sameHollow && sameLabel ? 'Saved' : 'Save again';
                          })()}
                        </button>
                        <button type="button" onClick={() => removeTarget(item.name)} className="text-gray-400 hover:text-red-300">
                          Remove
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="mt-3">
              <p className="text-[11px] font-medium text-gray-300">Permanent layers</p>
              <p className="mt-0.5 text-[10px] text-gray-500">
                An uploaded KML or a shape drawn on the map is stored for this account. Show draws the area. Passes includes it in the satellite calculation. Annotation shows or hides the name on the area. Hollow draws the outline only. Delete removes the layer from this account.
              </p>
              {savedAreas.length === 0 ? (
                <p className="mt-1 text-[10px] text-gray-500">None saved yet. Upload a KML or draw a shape and it is kept here for this account.</p>
              ) : (
                <ul className="mt-1 space-y-1">
                  {savedAreas.map((area) => (
                    <li key={area.id} className="rounded bg-white/5 px-1.5 py-1 text-[11px]">
                      <div className="flex items-center gap-1">
                        <input
                          value={layerDrafts[area.id] ?? area.name}
                          aria-label={`Layer name ${area.name}`}
                          onChange={(e) => setLayerDrafts((prev) => ({ ...prev, [area.id]: e.target.value }))}
                          className="min-w-0 flex-1 rounded bg-gray-900 px-1.5 py-0.5 text-[11px] text-gray-100 outline-none ring-1 ring-white/10 focus:ring-cyan-400"
                        />
                        <button type="button" onClick={() => saveLayerName(area.id)} className="text-cyan-300 hover:text-cyan-200">
                          Save
                        </button>
                        <button type="button" onClick={() => deleteSaved(area.id)} className="text-gray-400 hover:text-red-300">
                          Delete
                        </button>
                      </div>
                      <div className="mt-1 flex items-center gap-3 text-[10px] text-gray-300">
                        <label className="inline-flex items-center gap-1">
                          <input
                            type="checkbox"
                            checked={area.visible}
                            onChange={() => setSavedFlag(area.id, 'visible', !area.visible)}
                            className="accent-cyan-500"
                          />
                          Show
                        </label>
                        <label className="inline-flex items-center gap-1">
                          <input
                            type="checkbox"
                            checked={area.compute}
                            onChange={() => setSavedFlag(area.id, 'compute', !area.compute)}
                            className="accent-amber-500"
                          />
                          Passes
                        </label>
                        <label className="inline-flex items-center gap-1">
                          <input
                            type="checkbox"
                            checked={area.target.label !== false}
                            aria-label={`Annotation on saved ${area.name}`}
                            onChange={(e) => setSavedLabel(area.id, e.target.checked)}
                            className="accent-amber-400"
                          />
                          Annotation
                        </label>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          <PredictLayerLibrary
            layersEpoch={layersEpoch}
            selectedIds={selectedFeatureIds}
            onToggle={toggleLayerFeature}
            onUseSelected={applySelectedLayerAoi}
            onClear={clearLayerSelection}
            onExportAoi={() => void exportSelectedAoiZip()}
            exporting={exportingAoi}
            layerId={layerId}
            onLayerId={(id) => {
              setLayerId(id);
              setSelectedFeatureIds(new Set());
            }}
            layerDetail={layerDetail}
            onLayerDetail={setLayerDetail}
          />

          <section>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-cyan-400">
              B. Satellite selection (TLE)
            </h2>
            {trackedSats.length > 0 ? (
              <div className="mb-2">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <p className="text-[11px] text-gray-500">From live tracker</p>
                  <button
                    type="button"
                    disabled={busy === 'sat'}
                    onClick={() => void addAllTracked()}
                    className="rounded bg-cyan-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-cyan-500 disabled:opacity-50"
                  >
                    Add all satellites
                  </button>
                </div>
                <div className="flex flex-wrap gap-1">
                  {trackedSats.map((s) => (
                    <button
                      key={s.id}
                      disabled={busy === 'sat'}
                      onClick={() => void addTrackedFresh(s)}
                      className="rounded-full bg-white/5 px-2 py-0.5 text-[11px] ring-1 ring-white/10 hover:bg-white/10 disabled:opacity-50"
                    >
                      + {s.name}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <p className="mb-2 text-[11px] text-gray-500">
                Nothing is in the tracking window yet. Add satellites on the Track tab first.
              </p>
            )}
            <div className="flex gap-2">
              <input
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void addFromSearch(searchQ)}
                placeholder="Celestrak name or NORAD"
                className="w-full rounded bg-gray-900 px-2 py-1.5 text-sm outline-none ring-1 ring-white/10 focus:ring-cyan-500"
              />
              <button
                onClick={() => void addFromSearch(searchQ)}
                className="rounded bg-cyan-600 px-2 text-sm hover:bg-cyan-500"
              >
                {busy === 'sat' ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Find'}
              </button>
            </div>
            {searchHits.length > 0 && (
              <div className="mt-1 max-h-28 overflow-auto rounded bg-gray-900 text-[11px] ring-1 ring-white/10">
                {searchHits.map((h) => (
                  <button
                    key={`${h.norad_id}-${h.name}`}
                    className="flex w-full justify-between px-2 py-1 text-left hover:bg-white/10"
                    onClick={() => {
                      addSat(h.name, h.line1, h.line2);
                      setSearchHits([]);
                      setSearchQ('');
                    }}
                  >
                    <span>{h.name}</span>
                    <span className="text-gray-500">{h.norad_id ?? ''}</span>
                  </button>
                ))}
              </div>
            )}
            <input
              value={satName}
              onChange={(e) => setSatName(e.target.value)}
              placeholder="Satellite name"
              className="mt-2 w-full rounded bg-gray-900 px-2 py-1.5 text-sm outline-none ring-1 ring-white/10 focus:ring-cyan-500"
            />
            <textarea
              value={line1}
              onChange={(e) => setLine1(e.target.value)}
              placeholder="TLE line 1"
              rows={1}
              className="mt-1 w-full rounded bg-gray-900 px-2 py-1 font-mono text-[11px] outline-none ring-1 ring-white/10 focus:ring-cyan-500"
            />
            <textarea
              value={line2}
              onChange={(e) => setLine2(e.target.value)}
              placeholder="TLE line 2"
              rows={1}
              className="mt-1 w-full rounded bg-gray-900 px-2 py-1 font-mono text-[11px] outline-none ring-1 ring-white/10 focus:ring-cyan-500"
            />
            <textarea
              value={tlePaste}
              onChange={(e) => setTlePaste(e.target.value)}
              placeholder={'Or paste a full TLE block\nNAME\n1 ...\n2 ...'}
              rows={3}
              className="mt-1 w-full rounded bg-gray-900 px-2 py-1 font-mono text-[11px] outline-none ring-1 ring-white/10 focus:ring-cyan-500"
            />
            <div className="mt-2 flex gap-2">
              <select
                value={pendingKind}
                onChange={(e) => setPendingKind(e.target.value as 'auto' | SatelliteKind)}
                className="rounded bg-gray-900 px-2 py-1.5 text-[11px] outline-none ring-1 ring-white/10"
                title="Satellite type used for imaging rules"
              >
                <option value="auto">Type: Auto</option>
                <option value="optical">Type: Optical</option>
                <option value="sar">Type: SAR</option>
              </select>
            </div>
            <button
              onClick={() => {
                if (tlePaste.trim()) {
                  const p = parseTleBlock(tlePaste);
                  if (!p) {
                    setError('Paste a valid TLE block.');
                    return;
                  }
                  addSat(satName || p.name || 'Satellite', p.line1, p.line2);
                } else {
                  addSat(satName, line1, line2);
                }
              }}
              className="mt-2 inline-flex items-center gap-1 rounded bg-cyan-600 px-3 py-1.5 text-sm font-medium hover:bg-cyan-500"
            >
              <Plus className="h-4 w-4" /> Add satellite
            </button>
            <div className="mt-2 space-y-1">
              {sats.length === 0 && (
                <p className="text-[11px] text-gray-500">
                  No satellites selected. Click one from the tracking window above.
                </p>
              )}
              {sats.map((s) => {
                const known = knownSensor(s.name, s.noradId ?? null);
                const catalogNote = describeSensor(s.sensor || known || undefined);
                return (
                <div
                  key={s.id}
                  className="flex items-center gap-2 rounded bg-gray-900/70 px-2 py-1.5 text-sm ring-1 ring-white/10"
                >
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: s.color }} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{s.name}</div>
                    {s.sensorSource === 'catalog' || known ? (
                      <div className="truncate text-[10px] text-cyan-400/90" title="Satellite-specific catalog parameters">
                        Catalog · {catalogNote}
                      </div>
                    ) : s.sensorSource === 'fallback' ? (
                      <div className="truncate text-[10px] text-amber-400">
                        Emergency fallback · {describeSensor(s.sensor)}
                      </div>
                    ) : (
                      <div className="truncate text-[10px] text-red-400">
                        Satellite imaging parameters unavailable
                      </div>
                    )}
                  </div>
                  <select
                    value={s.kind}
                    onChange={(e) =>
                      setSats((prev) =>
                        prev.map((x) =>
                          x.id === s.id ? { ...x, kind: e.target.value as SatelliteKind } : x,
                        ),
                      )
                    }
                    className="rounded bg-gray-950 px-1 py-0.5 text-[10px] text-gray-300 ring-1 ring-white/10"
                  >
                    <option value="optical">Optical</option>
                    <option value="sar">SAR</option>
                  </select>
                  <button onClick={() => setSats((p) => p.filter((x) => x.id !== s.id))}>
                    <Trash2 className="h-3.5 w-3.5 text-gray-400 hover:text-red-400" />
                  </button>
                </div>
                );
              })}
            </div>
          </section>

          <section>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-cyan-400">
              Time window
            </h2>
            <label className="block text-[11px] text-gray-400">
              Start date
              <div className="mt-0.5 flex items-center gap-2">
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="satpass-date w-full rounded bg-gray-900 px-2 py-1.5 text-sm outline-none ring-1 ring-white/10"
                />
                <input
                  type="time"
                  aria-label="Start time"
                  value={startClock}
                  disabled={!startDate}
                  onChange={(e) => setStartClock(e.target.value)}
                  className="shrink-0 rounded bg-gray-900 px-2 py-1.5 text-sm text-gray-100 outline-none ring-1 ring-white/10 disabled:opacity-40"
                />
              </div>
            </label>
            <label className="mt-2 block text-[11px] text-gray-400">
              End date
              <div className="mt-0.5 flex items-center gap-2">
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="satpass-date w-full rounded bg-gray-900 px-2 py-1.5 text-sm outline-none ring-1 ring-white/10"
                />
                <input
                  type="time"
                  aria-label="End time"
                  value={endClock}
                  disabled={!endDate}
                  onChange={(e) => setEndClock(e.target.value)}
                  className="shrink-0 rounded bg-gray-900 px-2 py-1.5 text-sm text-gray-100 outline-none ring-1 ring-white/10 disabled:opacity-40"
                />
              </div>
            </label>
            <p className="mt-1 text-[10px] text-gray-500">
              Set the clock as well as the date. Times use the selected time zone, in 24-hour form. Today fills 00:00 through 23:59.
            </p>
            <div className="mt-2 flex flex-wrap gap-1">
              <button
                onClick={() => {
                  const day = calendarDayRange(timeZone);
                  setStartLocal(day.start);
                  setEndLocal(day.end);
                }}
                className="rounded bg-white/5 px-2 py-0.5 text-[11px] ring-1 ring-white/10 hover:bg-white/10"
              >
                Today
              </button>
              {[1, 3, 7, 14].map((d) => (
                <button
                  key={d}
                  onClick={() => {
                    if (!startDate) {
                      setError('Select a start date first, or click Today.');
                      return;
                    }
                    const s = dateFromLocalInput(`${startDate}T${startClock}`, timeZone);
                    const endAt = new Date(s.getTime() + d * 86400000);
                    const endDay = calendarDayRange(timeZone, endAt);
                    setStartLocal(`${startDate}T${startClock}`);
                    setEndLocal(`${endDay.end.slice(0, 10)}T${endClock}`);
                    setError('');
                  }}
                  className="rounded bg-white/5 px-2 py-0.5 text-[11px] ring-1 ring-white/10 hover:bg-white/10"
                >
                  +{d}d
                </button>
              ))}
            </div>
            <label className="mt-2 block text-[11px] text-gray-400">
              Time zone
              <select
                value={timeZone}
                onChange={(e) => setTimeZone(e.target.value)}
                className="mt-0.5 w-full rounded bg-gray-900 px-2 py-1.5 text-sm outline-none ring-1 ring-white/10"
              >
                {[timeZone, ...COMMON_TIMEZONES.filter((z) => z !== timeZone)].map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </select>
            </label>
            <p className="mt-1 text-[11px] text-gray-500">
              {startLocal && endLocal ? (
                <>
                  UTC: {formatUtc(dateFromLocalInput(startLocal, timeZone).toISOString(), false)} →{' '}
                  {formatUtc(dateFromLocalInput(endLocal, timeZone).toISOString(), false)}
                </>
              ) : (
                'No dates selected yet.'
              )}
            </p>
            <div className="mt-3 rounded bg-black/30 p-2 ring-1 ring-white/10">
              <label className="flex items-start gap-2 text-[11px] text-gray-200">
                <input
                  type="checkbox"
                  checked={agile}
                  onChange={() => setAgile((v) => !v)}
                  className="mt-0.5 accent-cyan-500"
                />
                <span>Sensor can look left or right of nadir</span>
              </label>
              <p className="mt-1 text-[10px] leading-relaxed text-gray-500">
                {agile
                  ? 'Checked: the look angle is taken from the published sensor data for each satellite. There is no degree box. The area must sit on that side of the track, inside that published roll plus the swath, and above the minimum elevation. A satellite with no published angle stays looking straight down.'
                  : 'Off: every sensor is fixed looking straight down. A pass counts only when the nadir swath covers the area.'}
              </p>
              {agile ? (
                <ul className="mt-2 space-y-0.5 text-[10px] text-cyan-100">
                  {sats.length === 0 ? (
                    <li className="text-gray-500">Add a satellite. Its published roll is applied automatically.</li>
                  ) : (
                    sats.map((sat) => {
                      const deg = knownSensor(sat.name, sat.noradId ?? noradFromLine1(sat.line1))?.maxOffNadirDeg;
                      return (
                        <li key={sat.id}>
                          {sat.name}
                          {deg != null ? ` · ±${deg}° published` : ' · no published roll, stays straight down'}
                        </li>
                      );
                    })
                  )}
                </ul>
              ) : null}
            </div>
            <label className="mt-2 block text-[11px] text-gray-400">
              Track time-label interval
              <select
                value={labelMin}
                onChange={(e) => setLabelMin(Number(e.target.value) as 1 | 2 | 5 | 10)}
                className="mt-0.5 w-full rounded bg-gray-900 px-2 py-1.5 text-sm outline-none ring-1 ring-white/10"
              >
                <option value={1}>1 minute</option>
                <option value={2}>2 minutes</option>
                <option value={5}>5 minutes</option>
                <option value={10}>10 minutes</option>
              </select>
            </label>
            <label className="mt-2 flex items-start gap-2 text-[11px] text-gray-400">
              <input
                type="checkbox"
                checked={allowFallback}
                onChange={() => setAllowFallback((v) => !v)}
                className="mt-0.5 accent-amber-500"
              />
              <span>
                Emergency fallback for unknown satellites only. Known satellites always use catalog
                min elevation and swath. Do not use generic 15° / 17 km values for catalogued sensors.
              </span>
            </label>
            {allowFallback && (
              <>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <label className="text-[11px] text-amber-300/90">
                    Emergency min elevation °
                    <input
                      type="number"
                      value={minEl}
                      onChange={(e) => setMinEl(Number(e.target.value))}
                      className="mt-0.5 w-full rounded bg-gray-900 px-2 py-1.5 text-sm outline-none ring-1 ring-amber-500/40"
                    />
                  </label>
                  <label className="text-[11px] text-amber-300/90">
                    Emergency swath km
                    <input
                      type="number"
                      value={swathKm}
                      onChange={(e) => setSwathKm(Number(e.target.value))}
                      className="mt-0.5 w-full rounded bg-gray-900 px-2 py-1.5 text-sm outline-none ring-1 ring-amber-500/40"
                    />
                  </label>
                </div>
                <p className="mt-1 text-[10px] text-amber-400">
                  Fallback is an emergency mechanism. Predictions for unknown satellites will be
                  labelled as fallback, not satellite-specific.
                </p>
              </>
            )}
          </section>
        </div>
        <div className="space-y-2 border-t border-white/10 px-4 py-3">
          {error && <p className="text-xs text-red-400">{error}</p>}
          {result?.warnings.slice(0, 3).map((w) => (
            <p key={w} className="text-[11px] text-amber-400">
              {w}
            </p>
          ))}
          {tleNote && <p className="text-[11px] text-cyan-200">{tleNote}</p>}
          <button
            onClick={compute}
            disabled={computing}
            className="flex w-full items-center justify-center gap-2 rounded bg-cyan-600 py-2.5 text-sm font-semibold shadow-lg shadow-cyan-900/40 hover:bg-cyan-500 disabled:opacity-50"
          >
            {computing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Calculator className="h-4 w-4" />}
            {computing ? computeLabel || 'Computing' : 'Compute'}
          </button>
        </div>
      </aside>

      <div className="relative flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-white/10 bg-gray-950 px-3 py-1.5 text-[11px]">
          {view === 'report' ? (
            <button
              onClick={() => setView('map')}
              className="rounded px-2 py-1 text-gray-300 hover:bg-white/10"
            >
              Map
            </button>
          ) : null}
          <button
            onClick={() => setView('report')}
            className={`rounded px-2 py-1 ${view === 'report' ? 'bg-cyan-600 text-white' : 'text-gray-400 hover:bg-white/10'}`}
          >
            Pass report ({result?.passes.length ?? 0})
          </button>
          <button
            onClick={() => void exportMap()}
            disabled={mapExporting || !targets.length}
            className="inline-flex items-center gap-1 rounded bg-white/5 px-2 py-1 text-gray-200 ring-1 ring-white/10 hover:bg-white/10 disabled:opacity-40"
          >
            <ImageDown className="h-3.5 w-3.5" />
            {mapExporting ? 'Exporting…' : 'Export map'}
          </button>
          <button
            type="button"
            disabled={busy === 'tle'}
            onClick={() => void upgradeSelected()}
            title="Download the current orbit for every satellite on this Predict page"
            className="rounded bg-amber-500 px-2 py-1 font-semibold text-gray-950 hover:bg-amber-400 disabled:opacity-50"
          >
            {busy === 'tle' ? 'Upgrading…' : tleDate ? `Upgrade TLEs · ${tleDate}` : 'Upgrade TLEs'}
          </button>
          <button
            type="button"
            onClick={toggleAllWindows}
            title="Hide the sidebar, the Layers list, and the Event window so the map fills the screen"
            className="rounded bg-cyan-700 px-2 py-1 font-semibold text-white hover:bg-cyan-600"
          >
            {allClosed ? 'Show windows' : 'Hide windows'}
          </button>
          {closed.sidebar ? (
            <button type="button" onClick={() => setWindow('sidebar', false)} className="rounded bg-white/5 px-2 py-1 text-gray-200 ring-1 ring-white/10 hover:bg-white/10">
              Sidebar
            </button>
          ) : null}
          {closed.layers ? (
            <button type="button" onClick={() => setWindow('layers', false)} className="rounded bg-white/5 px-2 py-1 text-gray-200 ring-1 ring-white/10 hover:bg-white/10">
              Layers
            </button>
          ) : null}
          {closed.event ? (
            <button type="button" onClick={() => setWindow('event', false)} className="rounded bg-white/5 px-2 py-1 text-gray-200 ring-1 ring-white/10 hover:bg-white/10">
              Event
            </button>
          ) : null}
          <span className="ml-auto font-mono text-gray-500">{cursor}</span>
        </div>
        <div className="relative z-0 min-h-0 flex-1">
          {view === 'report' ? (
            <div className="absolute inset-0 z-10">
              <PredictReport
                passes={result?.passes || []}
                timeZone={timeZone}
                areas={areasForRole(targets, savedAreas, 'compute').map((item) => item.name)}
              />
            </div>
          ) : null}
          <div className={view === 'report' ? 'hidden' : 'h-full'}>
              <PredictMap
                targets={mapTargets}
                notes={notes}
                onNotes={onNotes}
                result={result}
                hiddenSats={hiddenSats}
                hiddenPasses={hiddenPasses}
                showLabels={showLabels}
                wordOutline={wordOutline}
                outlineColor={outlineColor}
                showLandmarks={showLandmarks}
                showCountryNames={showCountryNames}
                aoiDraw={aoiDraw}
                bufferKm={bufferKm}
                aoiName={place}
                onAoiDrawn={applyDrawnAoi}
                onAoiCancel={() => setAoiDraw('off')}
                showTarget={showTarget}
                swathOn={swathOn}
                timeHidden={timeHidden}
                timeZone={timeZone}
                active={active}
                shown={view !== 'report'}
                chromeHidden={closed.event}
                sidebarHidden={closed.sidebar}
                onHideEvent={() => setWindow('event', true)}
                passColors={passColors}
                onPassColor={setPassColor}
                aoiPassesOnly={aoiPassesOnly}
                onCursor={setCursor}
                libraryGeojson={libraryGeojson}
                selectedFeatureIds={selectedFeatureIds}
                showLibrary={showLibrary}
                onLibraryFeatureClick={toggleLayerFeature}
                adminGeojson={adminGeojson}
                onAdminAoi={applyAdminFeature}
              />
              {closed.layers ? null : (
              <div className="pointer-events-auto absolute right-3 top-3 z-[1000] max-h-[calc(100%-1.5rem)] w-64 overflow-y-auto space-y-2 rounded bg-gray-950/90 p-2 text-[11px] ring-1 ring-white/10">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold uppercase tracking-wide text-gray-300">Layers</p>
                  <button
                    type="button"
                    onClick={() => setWindow('layers', true)}
                    className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-gray-100 hover:bg-white/20"
                  >
                    Hide
                  </button>
                </div>
                <label className="flex items-center gap-1.5 text-gray-300">
                  <input
                    type="checkbox"
                    checked={showLandmarks}
                    onChange={() => setShowLandmarks((v) => !v)}
                    className="accent-cyan-500"
                  />
                  Landmarks
                </label>
                <p className="text-[10px] leading-snug text-gray-500">
                  City names. Turn off to clear them, and on again when you want them back.
                </p>
                <label className="flex items-center gap-1.5 text-gray-300">
                  <input
                    type="checkbox"
                    checked={showCountryNames}
                    onChange={() => setShowCountryNames((v) => !v)}
                    className="accent-cyan-500"
                  />
                  Country names
                </label>
                <p className="text-[10px] leading-snug text-gray-500">
                  Names such as Pakistan and India. Borders stay on the map.
                </p>
                <label className="flex items-start gap-1.5 text-gray-300">
                  <input
                    type="checkbox"
                    checked={aoiPassesOnly}
                    onChange={() => setAoiPassesOnly((v) => !v)}
                    className="mt-0.5 accent-cyan-500"
                  />
                  <span>Passes over the AOI only</span>
                </label>
                <p className="text-[10px] leading-snug text-gray-500">
                  Off keeps the full pole-to-pole track. On draws only the pass across the selected area.
                </p>
                <label className="flex items-center gap-1.5 text-gray-300">
                  <input
                    type="checkbox"
                    checked={showTarget}
                    onChange={() => setShowTarget((v) => !v)}
                    className="accent-cyan-500"
                  />
                  Target area
                </label>
                <label className="flex items-center gap-1.5 text-gray-300">
                  <input
                    type="checkbox"
                    checked={showLibrary}
                    onChange={() => setShowLibrary((v) => !v)}
                    className="accent-cyan-500"
                  />
                  Library layer
                </label>
                <label className="flex items-center gap-1.5 text-gray-300">
                  <input
                    type="checkbox"
                    checked={sats.length > 0 && sats.every((sat) => swathOn.has(sat.id))}
                    onChange={() => {
                      const allOn = sats.length > 0 && sats.every((sat) => swathOn.has(sat.id));
                      setSwathOn(allOn ? new Set() : new Set(sats.map((sat) => sat.id)));
                    }}
                    className="accent-cyan-500"
                  />
                  Swaths
                </label>
                <p className="text-[10px] leading-snug text-gray-500">
                  Off shows each pass as one line. On draws that satellite’s swath corridor.
                </p>
                <label className="flex items-center gap-1.5 text-gray-300">
                  <input
                    type="checkbox"
                    checked={showLabels}
                    onChange={() => setShowLabels((v) => !v)}
                    className="accent-cyan-500"
                  />
                  Time labels
                </label>
                <label className="flex items-center gap-1.5 text-gray-300">
                  <input
                    type="checkbox"
                    checked={wordOutline}
                    onChange={() => setWordOutline((value) => !value)}
                    className="accent-cyan-500"
                  />
                  <span className="min-w-0 flex-1">Word outline</span>
                  <input
                    type="color"
                    aria-label="Outline color"
                    value={outlineColor}
                    disabled={!wordOutline}
                    onChange={(event) => setOutlineColor(event.target.value)}
                    className="h-4 w-5 cursor-pointer bg-transparent disabled:opacity-40"
                  />
                </label>
                <p className="text-[10px] leading-snug text-gray-500">
                  A solid edge around every satellite name and pass time. Click a word to change that word’s own outline.
                </p>
                <p className="pt-1 font-semibold uppercase tracking-wide text-gray-300">Satellites</p>
                {[...sats]
                  .map((sat, index) => ({
                    sat,
                    index,
                    duration: (result?.passes || [])
                      .filter((pass) => pass.satelliteId === sat.id)
                      .reduce((sum, pass) => sum + pass.durationSec, 0),
                  }))
                  .sort((a, b) => b.duration - a.duration || a.index - b.index)
                  .map(({ sat: s }) => {
                  const satPasses = (result?.passes || [])
                    .filter((p) => p.satelliteId === s.id)
                    .sort((a, b) => b.durationSec - a.durationSec || a.startUtc.localeCompare(b.startUtc));
                  const totalSec = satPasses.reduce((sum, pass) => sum + pass.durationSec, 0);
                  return (
                    <div key={s.id} className="space-y-0.5">
                      <label className="flex items-center gap-1.5 text-gray-200">
                        <input
                          type="checkbox"
                          checked={!hiddenSats.has(s.id)}
                          onChange={() => {
                            setHiddenSats((prev) => {
                              const next = new Set(prev);
                              if (next.has(s.id)) next.delete(s.id);
                              else next.add(s.id);
                              return next;
                            });
                          }}
                          className="accent-cyan-500"
                        />
                        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: s.color }} />
                        <span className="min-w-0 flex-1 truncate">
                          {s.name} — {s.kind === 'sar' ? 'SAR' : 'Optical'}
                        </span>
                        {satPasses.length > 0 ? (
                          <span className="shrink-0 font-medium text-cyan-200">{durationLabel(totalSec)}</span>
                        ) : null}
                      </label>
                      <div className="ml-5 flex gap-3 text-[10px] text-gray-400">
                        <label className="inline-flex items-center gap-1">
                          <input
                            type="checkbox"
                            checked={showLabels && !timeHidden.has(s.id)}
                            onChange={() => {
                              setShowLabels(true);
                              setTimeHidden((prev) => {
                                const next = new Set(prev);
                                if (next.has(s.id)) next.delete(s.id);
                                else next.add(s.id);
                                return next;
                              });
                            }}
                            className="accent-cyan-500"
                          />
                          Time
                        </label>
                        <label className="inline-flex items-center gap-1">
                          <input
                            type="checkbox"
                            checked={swathOn.has(s.id)}
                            onChange={() => {
                              setSwathOn((prev) => {
                                const next = new Set(prev);
                                if (next.has(s.id)) next.delete(s.id);
                                else next.add(s.id);
                                return next;
                              });
                            }}
                            className="accent-cyan-500"
                          />
                          Swath
                        </label>
                      </div>
                      {satPasses.map((p) => (
                        <label key={p.passId} className="ml-5 flex items-start gap-1.5 text-[10px] text-gray-400">
                          <input
                            type="checkbox"
                            checked={!hiddenPasses.has(p.passId)}
                            onChange={() => {
                              setHiddenPasses((prev) => {
                                const next = new Set(prev);
                                if (next.has(p.passId)) next.delete(p.passId);
                                else next.add(p.passId);
                                return next;
                              });
                            }}
                            className="mt-0.5 accent-cyan-500"
                          />
                          <span className="min-w-0 flex-1 leading-tight">
                            <span className="flex items-baseline justify-between gap-2">
                              <span>
                                <input
                                  type="color"
                                  aria-label={`Swath color for ${p.satelliteName} pass ${p.passNumber}`}
                                  value={passColors[p.passId] ?? passPaintColor(p.passId, p.satelliteId)}
                                  onClick={(event) => event.preventDefault()}
                                  onChange={(event) => setPassColor(p.passId, event.target.value)}
                                  className="mr-1 inline-block h-3.5 w-4 cursor-pointer bg-transparent align-middle"
                                />
                                <span
                                  className="font-mono"
                                  style={{ color: passColors[p.passId] ?? passPaintColor(p.passId, p.satelliteId) }}
                                >
                                  {p.satelliteName.replace(/ P\d+$/, '')}
                                </span>
                              </span>
                              <span className="shrink-0 font-medium text-cyan-200">{durationLabel(p.durationSec)}</span>
                            </span>
                            <span className="block pl-2.5 text-gray-500">
                              {p.passDateUtc} {clockInZone(Date.parse(p.startUtc), timeZone, false, true)}–{clockInZone(Date.parse(p.endUtc), timeZone, false, true)}
                            </span>
                          </span>
                        </label>
                      ))}
                    </div>
                  );
                })}
                {sats.length === 0 && <p className="text-gray-500">Add satellites to see tracks.</p>}
              </div>
              )}
          </div>
        </div>
      </div>
    </div>
  );
}
