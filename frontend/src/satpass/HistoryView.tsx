import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import HistoryMap from './HistoryMap';
import type { MapNote } from './mapNotes';
import {
  countryFeatures,
  dragBoundaryPayload,
  featureName,
  featuresFromJson,
  geometryForArea,
  readBoundaryPayload,
  uniqueName,
} from './history/areas';
import { findCrossings } from './history/crossings';
import { buildDayReport, downloadReport } from './history/report';
import { parseTleSets } from './history/tle';
import { dateAtSecond, enterLeaveLine, formatInstant, formatMinute, formatSecond, hourTick, nowSecond, parseDay, secondIndex, todayStamp } from './history/time';
import { trackWindow } from './history/tracks';
import type { AreaSource, Crossing, DrawTool, HistoryArea, HistoryMotion, HistoryPath, HistorySat } from './history/types';
import { getState, parseTle } from './orbit';
import { knownSensor } from './predict/catalog';
import { KML_PARSE_ERROR, kmlBytesToGeoJSON } from './predict/kml';
import { targetFromGeometry } from './predict/passes';
import { hydrateSavedAreas, layerSaveError, storeSavedAreas } from './predict/savedAreas';
import { uploadGeometryFiles } from './predict/export';
import { catalogSourceNote, loadActiveCatalog, subscribeCatalog, upgradeActiveCatalog, type ActiveSat } from './watch/catalog';
import { tleDateSummary } from './predict/tleAge';
import { COUNTRY_MARKER, countryMarkerColor, isNationalImaging } from './watch/details';
import type { TrackedSat } from './SatPassMap';

const EXTRA_COLORS = ['#22d3ee', '#c084fc', '#a3e635', '#fb7185', '#60a5fa', '#f472b6'];

function enlistedColor(name: string, index: number): string {
  if (isNationalImaging(name)) return countryMarkerColor(name);
  return EXTRA_COLORS[index % EXTRA_COLORS.length];
}

function noradKey(line1: string): string {
  return line1.slice(2, 7).trim();
}

function crossingText(crossing: Crossing): string {
  const start = formatInstant(crossing.startMs);
  const end = formatInstant(crossing.endMs);
  if (start === end) return `${crossing.satName} enters and leaves ${crossing.areaName} at ${start}`;
  return `${crossing.satName} enters ${crossing.areaName} at ${start} and leaves at ${end}`;
}

function BoundaryRow({
  name,
  geometry,
  onAdd,
}: {
  name: string;
  geometry: GeoJSON.Geometry;
  onAdd: () => void;
}) {
  return (
    <div
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData('text/plain', dragBoundaryPayload(name, geometry));
        event.dataTransfer.effectAllowed = 'copy';
      }}
      className="flex items-center gap-2 rounded px-1 py-0.5 text-[12px] hover:bg-white/5"
      title="Drag onto the globe, or click Watch"
    >
      <span className="min-w-0 flex-1 cursor-grab truncate">{name}</span>
      <button type="button" onClick={onAdd} className="shrink-0 text-cyan-300 hover:text-cyan-100">
        Watch
      </button>
    </div>
  );
}

export default function HistoryView({
  trackedSats = [],
  notes = [],
  onNotes,
  estimationEnabled = true,
}: {
  trackedSats?: TrackedSat[];
  notes?: MapNote[];
  onNotes?: (notes: MapNote[]) => void;
  estimationEnabled?: boolean;
}) {
  const [catalog, setCatalog] = useState<ActiveSat[] | null>(null);
  const [catalogNote, setCatalogNote] = useState('');
  const [catalogError, setCatalogError] = useState('');
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [countries, setCountries] = useState<GeoJSON.Feature[]>([]);
  const [countryQuery, setCountryQuery] = useState('');
  const [boundaryCountry, setBoundaryCountry] = useState('');
  const [provinces, setProvinces] = useState<GeoJSON.Feature[]>([]);
  const [provinceName, setProvinceName] = useState('');
  const [districts, setDistricts] = useState<GeoJSON.Feature[] | null>(null);
  const [placeQuery, setPlaceQuery] = useState('');
  const [areas, setAreas] = useState<HistoryArea[]>([]);
  const areasRef = useRef(areas);
  areasRef.current = areas;
  const [focusId, setFocusId] = useState<string | null>(null);
  const [drawTool, setDrawTool] = useState<DrawTool | null>(null);
  const [dayStamp, setDayStamp] = useState(todayStamp);
  const [second, setSecond] = useState(nowSecond);
  const secondRef = useRef(second);
  const scrubRef = useRef(0);
  const [crossings, setCrossings] = useState<Crossing[]>([]);
  const [customSats, setCustomSats] = useState<HistorySat[]>([]);
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  const [tleText, setTleText] = useState('');
  const [satQuery, setSatQuery] = useState('');
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [upgradeNote, setUpgradeNote] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => window.cancelAnimationFrame(scrubRef.current);
  }, []);

  useEffect(() => {
    let cancel = false;
    const pull = () => {
      void hydrateSavedAreas().then((saved) => {
        if (cancel) return;
        setAreas((prev) => {
          const known = new Set(prev.map((area) => area.id));
          const extra = saved
            .filter((area) => area.visible && area.target.geometry && !known.has(area.id))
            .map((area) => ({
              id: area.id,
              name: area.name,
              geometry: area.target.geometry,
              fixed: false,
              source: 'upload' as const,
            }));
          if (!extra.length) return prev;
          const next = [...prev, ...extra];
          areasRef.current = next;
          return next;
        });
      });
    };
    pull();
    window.addEventListener('focus', pull);
    return () => {
      cancel = true;
      window.removeEventListener('focus', pull);
    };
  }, []);

  const scrubTo = (value: number) => {
    secondRef.current = value;
    if (scrubRef.current) return;
    scrubRef.current = window.requestAnimationFrame(() => {
      scrubRef.current = 0;
      setSecond(secondRef.current);
    });
  };

  useEffect(() => {
    let cancelled = false;
    setCatalogLoading(true);
    const unsubscribe = subscribeCatalog((sats) => {
      if (cancelled) return;
      setCatalog(sats);
      setCatalogNote(catalogSourceNote());
      setCatalogError('');
      setCatalogLoading(false);
    });
    loadActiveCatalog()
      .then((sats) => {
        if (cancelled) return;
        setCatalog(sats);
        setCatalogNote(catalogSourceNote());
        setCatalogError('');
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setCatalogError(err instanceof Error ? err.message : 'Could not load the active catalog.');
        }
      })
      .finally(() => {
        if (!cancelled) setCatalogLoading(false);
      });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetch('/world-countries-110m.txt')
      .then((resp) => {
        if (!resp.ok) throw new Error('missing');
        return resp.json() as Promise<GeoJSON.FeatureCollection>;
      })
      .then((data) => {
        if (!cancelled) setCountries(countryFeatures(data));
      })
      .catch(() => {
        if (!cancelled) setError('Could not load country boundaries.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!boundaryCountry) {
      setProvinces([]);
      setDistricts(null);
      return;
    }
    let cancelled = false;
    setProvinceName('');
    setDistricts(null);
    void fetch(`/boundaries/provinces/${encodeURIComponent(boundaryCountry)}.txt`)
      .then(async (resp) => {
        if (!resp.ok) return [] as GeoJSON.Feature[];
        const data = (await resp.json()) as GeoJSON.Feature[];
        return Array.isArray(data) ? data : [];
      })
      .then((rows) => {
        if (!cancelled) setProvinces(rows);
      })
      .catch(() => {
        if (!cancelled) setProvinces([]);
      });
    return () => {
      cancelled = true;
    };
  }, [boundaryCountry]);

  useEffect(() => {
    if (!boundaryCountry || !provinceName) return;
    if (districts) return;
    let cancelled = false;
    void fetch(`/boundaries/districts/${encodeURIComponent(boundaryCountry)}.txt`)
      .then(async (resp) => {
        if (!resp.ok) return [] as GeoJSON.Feature[];
        const data = (await resp.json()) as GeoJSON.Feature[];
        return Array.isArray(data) ? data : [];
      })
      .then((rows) => {
        if (!cancelled) setDistricts(rows);
      })
      .catch(() => {
        if (!cancelled) setDistricts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [boundaryCountry, provinceName, districts]);

  const catalogFleet = useMemo((): HistorySat[] => {
    if (!catalog) return [];
    const rows: HistorySat[] = [];
    for (const sat of catalog) {
      if (!isNationalImaging(sat.name)) continue;
      try {
        rows.push({
          id: `cat:${sat.noradId ?? noradKey(sat.line1)}`,
          name: sat.name,
          color: countryMarkerColor(sat.name),
          swathKm: knownSensor(sat.name, sat.noradId)?.swathKm ?? 40,
          line1: sat.line1,
          line2: sat.line2,
          satrec: parseTle(sat.line1, sat.line2),
        });
      } catch {
        // A catalog row with a broken TLE is left off the globe.
      }
    }
    return rows;
  }, [catalog]);

  const fleet = useMemo(() => {
    const hidden = new Set(hiddenIds);
    return [...catalogFleet, ...customSats].filter((sat) => !hidden.has(sat.id));
  }, [catalogFleet, customSats, hiddenIds]);

  const day = useMemo(() => parseDay(dayStamp), [dayStamp]);
  const geometryKey = useMemo(
    () => areas.map((area) => `${area.id}|${area.name}|${JSON.stringify(area.geometry)}`).join('\n'),
    [areas],
  );

  useEffect(() => {
    if (!estimationEnabled) {
      setCrossings([]);
      setScanning(false);
      return;
    }
    const currentAreas = areasRef.current;
    const sats = fleet.filter((sat) => sat.line1 && sat.line2);
    if (!sats.length || !currentAreas.length) {
      setCrossings([]);
      setScanning(false);
      return;
    }
    let cancelled = false;
    setScanning(true);
    setProgress({ done: 0, total: sats.length });
    void findCrossings(
      sats,
      currentAreas,
      day,
      (done, total) => {
        if (!cancelled) setProgress({ done, total });
      },
      () => cancelled,
    ).then((rows) => {
      if (cancelled) return;
      setCrossings(rows);
      setScanning(false);
    });
    return () => {
      cancelled = true;
    };
  }, [fleet, geometryKey, day, estimationEnabled]);

  // One minute behind and ahead of the satellite, so the line stays with the dot instead of drawing the whole orbit.
  const paths = useMemo((): HistoryPath[] => {
    if (!estimationEnabled) return [];
    const center = dateAtSecond(day, second);
    return fleet.map((sat) => ({
      id: sat.id,
      name: sat.name,
      color: sat.color,
      segments: trackWindow(sat.satrec, center, 1, 5),
    }));
  }, [fleet, day, second, estimationEnabled]);

  const motions = useMemo((): HistoryMotion[] => {
    if (!estimationEnabled) return [];
    const when = dateAtSecond(day, second);
    const instant = when.getTime();
    const rows: HistoryMotion[] = [];
    for (const sat of fleet) {
      const state = getState(sat.satrec, when);
      if (!state) continue;
      rows.push({
        id: sat.id,
        name: sat.name,
        color: sat.color,
        lat: state.lat,
        lon: state.lon,
        active: crossings.some(
          (crossing) => crossing.kind === 'cross' && crossing.satId === sat.id && instant >= crossing.startMs && instant <= crossing.endMs,
        ),
      });
    }
    return rows;
  }, [fleet, day, second, crossings, estimationEnabled]);

  const pakistan = fleet.filter((sat) => sat.color === COUNTRY_MARKER.pakistan).length;
  const india = fleet.filter((sat) => sat.color === COUNTRY_MARKER.india).length;
  const addedCount = fleet.length - pakistan - india;
  const instant = dateAtSecond(day, second).getTime();
  const entries = useMemo(() => crossings.filter((crossing) => crossing.kind === 'cross'), [crossings]);
  const activeNow = entries.filter((crossing) => instant >= crossing.startMs && instant <= crossing.endMs);
  const upcoming = entries.find((crossing) => crossing.startMs > instant);
  const hotKey = activeNow
    .map((crossing) => crossing.areaId)
    .sort()
    .join('|');
  const hotIds = useMemo(() => (hotKey ? hotKey.split('|') : []), [hotKey]);

  const countryNames = countries.map((feature) => featureName(feature, ''));
  const shownCountries = useMemo(() => {
    const query = countryQuery.trim().toLowerCase();
    if (query) return countries.filter((feature) => featureName(feature, '').toLowerCase().includes(query)).slice(0, 12);
    return ['Pakistan', 'India']
      .map((name) => countries.find((feature) => featureName(feature, '') === name))
      .filter((feature): feature is GeoJSON.Feature => !!feature);
  }, [countries, countryQuery]);

  const shownProvinces = provinces
    .filter((feature) => featureName(feature, '').toLowerCase().includes(placeQuery.trim().toLowerCase()))
    .slice(0, 20);
  const shownDistricts = (districts || [])
    .filter((feature) => String((feature.properties as { province?: string } | null)?.province || '') === provinceName)
    .filter((feature) => featureName(feature, '').toLowerCase().includes(placeQuery.trim().toLowerCase()))
    .slice(0, 30);

  const addPieces = (pieces: { name: string; geometry: GeoJSON.Geometry; source: AreaSource }[]) => {
    const prev = areasRef.current;
    const names = prev.map((area) => area.name);
    const added: HistoryArea[] = [];
    for (const piece of pieces) {
      const geometry = geometryForArea(piece.geometry);
      if (!geometry) continue;
      const name = uniqueName(piece.name, names);
      names.push(name);
      added.push({
        id: `area-${Date.now().toString(36)}-${names.length}-${Math.floor(Math.random() * 1000)}`,
        name,
        geometry,
        fixed: false,
        source: piece.source,
      });
    }
    if (!added.length) {
      setError('That boundary has no polygon to place.');
      return;
    }
    const next = [...prev, ...added];
    areasRef.current = next;
    setAreas(next);
    const last = added[added.length - 1];
    if (last.source !== 'draw') setFocusId(last.id);
    setError('');
    const share = added.filter((area) => area.source === 'upload' || area.source === 'draw');
    const stored = share.flatMap((area) => {
      const target = targetFromGeometry(area.geometry, area.name);
      if (!target) return [];
      return [
        {
          id: area.id,
          name: area.name,
          visible: true,
          compute: true,
          target: {
            ...target,
            id: area.id,
            name: area.name,
            source: area.source === 'draw' ? ('map' as const) : ('upload' as const),
          },
        },
      ];
    });
    if (stored.length) {
      void storeSavedAreas(stored).catch((err) =>
        setError(layerSaveError('This browser kept the shape.', err)),
      );
    }
  };

  const addFromTle = () => {
    const sets = parseTleSets(tleText);
    if (!sets.length) {
      setError('Paste a satellite name and its two TLE lines.');
      return;
    }
    const existing = new Set(fleet.map((sat) => noradKey(sat.line1)));
    const next: HistorySat[] = [];
    const skipped: string[] = [];
    for (const set of sets) {
      const key = noradKey(set.line1);
      if (existing.has(key)) {
        skipped.push(set.name);
        continue;
      }
      try {
        const satrec = parseTle(set.line1, set.line2);
        existing.add(key);
        next.push({
          id: `custom:${key}:${Date.now().toString(36)}:${next.length}`,
          name: set.name,
          color: enlistedColor(set.name, customSats.length + next.length),
          swathKm: knownSensor(set.name, Number(key) || null)?.swathKm ?? 40,
          line1: set.line1,
          line2: set.line2,
          satrec,
        });
      } catch {
        skipped.push(set.name);
      }
    }
    if (!next.length) {
      setError(skipped.length ? `${skipped.join(', ')} could not be added.` : 'Those TLE lines could not be read.');
      return;
    }
    setCustomSats((prev) => [...prev, ...next]);
    setTleText('');
    setError(skipped.length ? `Skipped ${skipped.join(', ')}.` : '');
  };

  const removeSatellite = (id: string) => {
    setHiddenIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    setCustomSats((prev) => prev.filter((sat) => sat.id !== id));
  };

  const choices = useMemo(() => {
    const query = satQuery.trim().toLowerCase();
    if (query.length < 2 || !catalog) return [];
    const enlisted = new Set(fleet.map((sat) => noradKey(sat.line1)));
    return catalog.filter((sat) => sat.name.toLowerCase().includes(query) && !enlisted.has(noradKey(sat.line1))).slice(0, 8);
  }, [catalog, fleet, satQuery]);

  const addChosen = (sat: ActiveSat) => {
    const key = noradKey(sat.line1);
    const hidden = [...catalogFleet, ...customSats].find((item) => noradKey(item.line1) === key);
    if (hidden && fleet.every((item) => noradKey(item.line1) !== key)) {
      setHiddenIds((prev) => prev.filter((id) => id !== hidden.id));
      setSatQuery('');
      setError('');
      return;
    }
    try {
      const satrec = parseTle(sat.line1, sat.line2);
      setCustomSats((prev) => [
        ...prev,
        {
          id: `custom:${key}:${Date.now().toString(36)}:${prev.length}`,
          name: sat.name,
          color: enlistedColor(sat.name, prev.length),
          swathKm: knownSensor(sat.name, sat.noradId)?.swathKm ?? 40,
          line1: sat.line1,
          line2: sat.line2,
          satrec,
        },
      ]);
      setSatQuery('');
      setError('');
    } catch {
      setError(`${sat.name} could not be added.`);
    }
  };

  const addTracked = (sat: TrackedSat) => {
    const key = noradKey(sat.line1);
    if (fleet.some((item) => noradKey(item.line1) === key)) return;
    const hidden = [...catalogFleet, ...customSats].find((item) => noradKey(item.line1) === key);
    if (hidden) {
      setHiddenIds((prev) => prev.filter((id) => id !== hidden.id));
      setError('');
      return;
    }
    try {
      const satrec = parseTle(sat.line1, sat.line2);
      setCustomSats((prev) => [
        ...prev,
        {
          id: `track:${key}:${Date.now().toString(36)}:${prev.length}`,
          name: sat.name,
          color: isNationalImaging(sat.name) ? countryMarkerColor(sat.name) : sat.color || enlistedColor(sat.name, prev.length),
          swathKm: sat.swathKm || knownSensor(sat.name, sat.noradId ?? null)?.swathKm || 40,
          line1: sat.line1,
          line2: sat.line2,
          satrec,
        },
      ]);
      setError('');
    } catch {
      setError(`${sat.name} could not be added from Track.`);
    }
  };

  const addFeature = (feature: GeoJSON.Feature, source: AreaSource, fallback: string) => {
    if (!feature.geometry) {
      setError('That boundary has no polygon to place.');
      return;
    }
    addPieces([{ name: featureName(feature, fallback), geometry: feature.geometry, source }]);
  };

  const onFiles = async (list: FileList | File[]) => {
    const files = [...list];
    if (!files.length) return;
    setBusy(true);
    setError('');
    try {
      const pieces: { name: string; geometry: GeoJSON.Geometry; source: AreaSource }[] = [];
      const kml = files.filter((file) => /\.(kml|kmz)$/i.test(file.name));
      const json = files.filter((file) => /\.(geojson|json)$/i.test(file.name));
      const rest = files.filter((file) => !kml.includes(file) && !json.includes(file));
      for (const file of kml) {
        const collection = await kmlBytesToGeoJSON(new Uint8Array(await file.arrayBuffer()));
        if (!collection.features.length) throw new Error(KML_PARSE_ERROR);
        for (const feature of collection.features) {
          if (!feature.geometry) continue;
          pieces.push({
            name: featureName(feature, file.name.replace(/\.(kml|kmz)$/i, '')),
            geometry: feature.geometry,
            source: 'upload',
          });
        }
      }
      for (const file of json) {
        const parsed = featuresFromJson(JSON.parse(await file.text()));
        for (const feature of parsed) {
          if (!feature.geometry) continue;
          pieces.push({
            name: featureName(feature, file.name.replace(/\.(geo)?json$/i, '')),
            geometry: feature.geometry,
            source: 'upload',
          });
        }
      }
      if (rest.length) {
        const collection = await uploadGeometryFiles(rest);
        for (const feature of collection.features) {
          if (!feature.geometry) continue;
          pieces.push({
            name: featureName(feature, rest[0].name.replace(/\.[^.]+$/, '')),
            geometry: feature.geometry,
            source: 'upload',
          });
        }
      }
      addPieces(pieces);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read that file.');
    } finally {
      setBusy(false);
    }
  };

  const toggleFixed = (id: string) => {
    setAreas((prev) => prev.map((area) => (area.id === id ? { ...area, fixed: !area.fixed } : area)));
  };

  const removeArea = (id: string) => {
    setAreas((prev) => prev.filter((area) => area.id !== id));
    setFocusId((current) => (current === id ? null : current));
  };

  const clockNote = scanning
    ? `Checking the day… ${progress.done} of ${progress.total}`
    : activeNow.length
      ? activeNow.map(crossingText).join(' · ')
      : upcoming
        ? `Next: ${crossingText(upcoming)}`
          : areas.length
          ? crossings.length
            ? 'Nothing is crossing at this time.'
            : 'No enlisted satellite enters or leaves these areas on this day.'
          : 'Watch, draw, or upload an area to see when a satellite enters and leaves it.';

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside className="flex h-full w-[380px] max-w-[92vw] shrink-0 flex-col border-r border-white/10 bg-gray-950">
        <div className="space-y-3 overflow-y-auto px-4 py-4">
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wide text-cyan-400">History</h2>
            <p className="mt-1 text-[11px] leading-relaxed text-gray-400">
              Pakistani and Indian imaging satellites start on the globe. Move the day from 00:00 to 23:59 and each satellite follows the slider, with a short track only where it is moving now. Watch a country, province, district, or a shape you draw, and the day report lists when each satellite enters and leaves it.
            </p>
            <p className="mt-1 text-[11px] text-gray-500">
              {catalogLoading
                ? 'Loading the active catalog…'
                : `${fleet.length} enlisted. ${pakistan} Pakistani, ${india} Indian${addedCount ? `, ${addedCount} added` : ''}.`}
            </p>
            {catalogNote && <p className="mt-1 text-[11px] text-gray-500">{catalogNote}</p>}
            {catalogError && <p className="mt-1 text-[11px] text-red-400">{catalogError}</p>}
            <button
              type="button"
              disabled={upgrading || catalogLoading}
              onClick={() => {
                setUpgrading(true);
                setUpgradeNote('Downloading the active catalog…');
                setCatalogError('');
                void upgradeActiveCatalog()
                  .then((sats) => {
                    setCatalog(sats);
                    setCatalogNote(catalogSourceNote());
                    const date = tleDateSummary(
                      sats.map((sat) => sat.line1),
                      'Asia/Karachi',
                    );
                    setUpgradeNote(
                      `Updated TLEs on ${sats.length.toLocaleString()} satellites${date ? `. TLE date ${date}` : ''}.`,
                    );
                  })
                  .catch((err: unknown) => {
                    setUpgradeNote(err instanceof Error ? err.message : 'Could not upgrade TLEs.');
                  })
                  .finally(() => setUpgrading(false));
              }}
              className="mt-2 flex w-full items-center justify-center rounded bg-amber-500 py-2 text-[12px] font-semibold text-gray-950 hover:bg-amber-400 disabled:opacity-50"
            >
              {upgrading ? 'Upgrading…' : 'Upgrade TLEs'}
            </button>
            {upgradeNote && <p className="mt-1 text-[11px] text-cyan-200">{upgradeNote}</p>}
            {!estimationEnabled && (
              <p className="mt-2 text-[11px] text-amber-200">
                This function is restricted on your account. The dashboard stays open, but the estimation does not run.
              </p>
            )}
          </div>

          <label className="block text-[11px] text-gray-400">
            Day
            <input
              type="date"
              value={dayStamp}
              onChange={(event) => {
                const next = event.target.value || todayStamp();
                setDayStamp(next);
                const value = next === todayStamp() ? nowSecond() : 0;
                secondRef.current = value;
                setSecond(value);
              }}
              className="mt-1 w-full rounded bg-gray-900 px-2 py-1.5 text-sm text-gray-100 outline-none ring-1 ring-white/10"
            />
          </label>

          <section className="space-y-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Areas to watch</h3>
            <p className="text-[11px] text-gray-500">
              Borders on the map are only the background. Watch a country, province, or district to include it in the day report. Pakistan and India are listed here; search for any other country.
            </p>
            <input
              value={countryQuery}
              onChange={(event) => setCountryQuery(event.target.value)}
              placeholder="Search countries"
              className="w-full rounded bg-gray-900 px-2 py-1.5 text-[12px] outline-none ring-1 ring-white/10"
            />
            <div className="max-h-36 overflow-y-auto rounded bg-black/30 p-1">
              {shownCountries.map((feature) => {
                const name = featureName(feature, 'Area');
                return (
                  <BoundaryRow
                    key={name}
                    name={name}
                    geometry={feature.geometry as GeoJSON.Geometry}
                    onAdd={() => addFeature(feature, 'boundary', name)}
                  />
                );
              })}
              {!shownCountries.length && <p className="px-1 py-1 text-[11px] text-gray-500">No matching country.</p>}
            </div>
            <label className="block text-[11px] text-gray-400">
              Provinces
              <select
                value={boundaryCountry}
                onChange={(event) => setBoundaryCountry(event.target.value)}
                className="mt-1 w-full rounded bg-gray-900 px-2 py-1.5 text-[12px] outline-none ring-1 ring-white/10"
              >
                <option value="">Choose a country</option>
                {countryNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {boundaryCountry && (
              <label className="block text-[11px] text-gray-400">
                Districts in
                <select
                  value={provinceName}
                  onChange={(event) => setProvinceName(event.target.value)}
                  className="mt-1 w-full rounded bg-gray-900 px-2 py-1.5 text-[12px] outline-none ring-1 ring-white/10"
                >
                  <option value="">Choose a province</option>
                  {provinces.map((feature) => {
                    const name = featureName(feature, 'Province');
                    return (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    );
                  })}
                </select>
              </label>
            )}
            {boundaryCountry && (
              <input
                value={placeQuery}
                onChange={(event) => setPlaceQuery(event.target.value)}
                placeholder="Filter provinces or districts"
                className="w-full rounded bg-gray-900 px-2 py-1.5 text-[12px] outline-none ring-1 ring-white/10"
              />
            )}
            {boundaryCountry && !provinceName && (
              <div className="max-h-32 overflow-y-auto rounded bg-black/30 p-1">
                {shownProvinces.map((feature) => {
                  const name = featureName(feature, 'Province');
                  return (
                    <BoundaryRow
                      key={name}
                      name={name}
                      geometry={feature.geometry as GeoJSON.Geometry}
                      onAdd={() => addFeature(feature, 'boundary', name)}
                    />
                  );
                })}
                {!shownProvinces.length && (
                  <p className="px-1 py-1 text-[11px] text-gray-500">No province boundaries for that country.</p>
                )}
              </div>
            )}
            {provinceName && (
              <div className="max-h-32 overflow-y-auto rounded bg-black/30 p-1">
                {districts == null && <p className="px-1 py-1 text-[11px] text-gray-500">Loading districts…</p>}
                {shownDistricts.map((feature) => {
                  const name = featureName(feature, 'District');
                  return (
                    <BoundaryRow
                      key={name}
                      name={name}
                      geometry={feature.geometry as GeoJSON.Geometry}
                      onAdd={() => addFeature(feature, 'boundary', name)}
                    />
                  );
                })}
                {districts != null && !shownDistricts.length && (
                  <p className="px-1 py-1 text-[11px] text-gray-500">No districts match.</p>
                )}
              </div>
            )}
          </section>

          <section className="space-y-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Upload or draw</h3>
            <input
              ref={fileRef}
              type="file"
              multiple
              accept=".kml,.kmz,.zip,.shp,.shx,.dbf,.prj,.cpg,.geojson,.json"
              className="block w-full text-[11px] text-gray-400 file:mr-2 file:rounded file:border-0 file:bg-cyan-700 file:px-2 file:py-1 file:text-[11px] file:text-white"
              onChange={(event) => {
                const list = event.target.files;
                if (list) void onFiles(list);
                event.target.value = '';
              }}
            />
            <p className="text-[11px] text-gray-500">KML, GeoJSON, or a zipped shapefile. You can also drop a file on the globe.</p>
            <div className="grid grid-cols-3 gap-1">
              {([
                ['rectangle', 'Rectangle'],
                ['circle', 'Circle'],
                ['polygon', 'Polygon'],
              ] as [DrawTool, string][]).map(([tool, label]) => (
                <button
                  key={tool}
                  type="button"
                  onClick={() => setDrawTool((current) => (current === tool ? null : tool))}
                  className={`rounded px-2 py-1.5 text-[12px] font-medium ${drawTool === tool ? 'bg-cyan-400 text-gray-950' : 'bg-cyan-700 text-white'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            {busy && <p className="text-[11px] text-cyan-200">Reading the file…</p>}
            {error && <p className="text-[11px] text-red-400">{error}</p>}
          </section>

          <section className="space-y-1">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Areas on the globe</h3>
            <p className="text-[11px] text-gray-500">These are the areas in the day report. Drag one into place, then fix it. Delete removes it from the report.</p>
            {!areas.length && <p className="text-[11px] text-gray-500">None yet.</p>}
            {areas.map((area) => (
              <div key={area.id} className="flex items-center gap-1 rounded bg-black/30 px-2 py-1">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12px] text-gray-100">{area.name}</div>
                  <div className="text-[10px] text-gray-500">
                    {area.source === 'upload' ? 'Uploaded' : area.source === 'draw' ? 'Drawn' : 'Boundary'}
                    {area.fixed ? ' · fixed' : ' · drag to move'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => toggleFixed(area.id)}
                  className="rounded bg-amber-500/20 px-2 py-0.5 text-[11px] text-amber-100"
                >
                  {area.fixed ? 'Unfix' : 'Fix'}
                </button>
                <button
                  type="button"
                  onClick={() => removeArea(area.id)}
                  className="rounded bg-red-500/20 px-2 py-0.5 text-[11px] text-red-200"
                >
                  Delete
                </button>
              </div>
            ))}
          </section>

          <section className="space-y-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Satellites</h3>
            <p className="text-[11px] text-gray-500">
              Names sit on the globe next to each satellite. Remove any of them below, add one from the Track tab, search the catalog, or paste a TLE.
            </p>
            <div className="rounded bg-black/30 p-2">
              <p className="text-[11px] font-medium text-gray-300">On the Track tab</p>
              {!trackedSats.length && (
                <p className="mt-1 text-[11px] text-gray-500">Nothing is on the Track tab yet. Add satellites there, then they can be added here.</p>
              )}
              {trackedSats.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {trackedSats.map((sat) => {
                    const already = fleet.some((item) => noradKey(item.line1) === noradKey(sat.line1));
                    return (
                      <button
                        key={sat.id}
                        type="button"
                        disabled={already}
                        onClick={() => addTracked(sat)}
                        className="rounded-full bg-white/5 px-2 py-0.5 text-[11px] text-cyan-100 ring-1 ring-white/10 hover:bg-white/10 disabled:text-gray-500 disabled:hover:bg-white/5"
                      >
                        {already ? sat.name : `Add ${sat.name}`}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => trackedSats.forEach((sat) => addTracked(sat))}
                    className="rounded-full bg-cyan-700 px-2 py-0.5 text-[11px] text-white"
                  >
                    Add all
                  </button>
                </div>
              )}
            </div>
            <input
              value={satQuery}
              onChange={(event) => setSatQuery(event.target.value)}
              placeholder="Search by name, for example HST or Landsat"
              className="w-full rounded bg-gray-900 px-2 py-1.5 text-[12px] outline-none ring-1 ring-white/10"
            />
            {satQuery.trim().length >= 2 && (
              <div className="space-y-1 rounded bg-black/30 p-1">
                {choices.map((sat) => (
                  <div key={`${sat.noradId ?? sat.name}-${sat.line1.slice(2, 7)}`} className="flex items-center gap-2 px-1 py-0.5">
                    <span className="min-w-0 flex-1 truncate text-[12px] text-gray-100">{sat.name}</span>
                    <button
                      type="button"
                      onClick={() => addChosen(sat)}
                      className="shrink-0 rounded bg-cyan-700 px-2 py-0.5 text-[11px] text-white"
                    >
                      Add
                    </button>
                  </div>
                ))}
                {!choices.length && <p className="px-1 py-1 text-[11px] text-gray-500">No match in the catalog. Paste its TLE below.</p>}
              </div>
            )}
            <textarea
              value={tleText}
              onChange={(event) => setTleText(event.target.value)}
              rows={4}
              placeholder={'NAME\n1 25544U ...\n2 25544 ...'}
              className="w-full rounded bg-gray-900 px-2 py-1.5 font-mono text-[10px] text-gray-100 outline-none ring-1 ring-white/10"
            />
            <button type="button" onClick={addFromTle} className="w-full rounded bg-cyan-700 px-2 py-1.5 text-[12px] font-medium text-white">
              Add from TLE
            </button>
            <div className="max-h-36 space-y-1 overflow-y-auto">
              {fleet.map((sat) => (
                <div key={sat.id} className="flex items-center gap-2 rounded bg-black/30 px-2 py-1">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: sat.color }} />
                  <span className="min-w-0 flex-1 truncate text-[12px]">{sat.name}</span>
                  <button
                    type="button"
                    onClick={() => removeSatellite(sat.id)}
                    className="rounded bg-red-500/20 px-2 py-0.5 text-[11px] text-red-200"
                  >
                    Remove
                  </button>
                </div>
              ))}
              {!fleet.length && <p className="text-[11px] text-gray-500">No satellites enlisted.</p>}
            </div>
          </section>

          <section className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Day report</h3>
              <button
                type="button"
                disabled={!areas.length}
                onClick={() => downloadReport(buildDayReport(dayStamp, areas, crossings), dayStamp)}
                className="rounded bg-white/10 px-2 py-0.5 text-[11px] text-cyan-100 disabled:opacity-40"
              >
                Download
              </button>
            </div>
            <p className="text-[11px] text-gray-500">
              When each enlisted satellite enters and leaves a watched area on {dayStamp}. Remove drops that satellite from the globe and from this report.
            </p>
            {scanning && (
              <p className="inline-flex items-center gap-1 text-[11px] text-cyan-200">
                <Loader2 className="h-3 w-3 animate-spin" />
                Checking {progress.done} of {progress.total}
              </p>
            )}
            {!areas.length && <p className="text-[11px] text-gray-500">Draw or add areas and the report lists each one.</p>}
            {areas.map((area) => {
              const rows = entries.filter((crossing) => crossing.areaId === area.id);
              const groups: { satId: string; rows: Crossing[] }[] = [];
              for (const crossing of rows) {
                const group = groups.find((item) => item.satId === crossing.satId);
                if (group) group.rows.push(crossing);
                else groups.push({ satId: crossing.satId, rows: [crossing] });
              }
              return (
                <div key={area.id} className="rounded bg-black/30 px-2 py-1">
                  <div className="text-[12px] font-medium text-gray-100">{area.name}</div>
                  {!scanning && !rows.length && <p className="text-[11px] text-gray-500">No entry or exit on this day.</p>}
                  {groups.map((group) => (
                    <div key={group.satId} className="mt-1">
                      <div className="flex items-center gap-1">
                        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: group.rows[0].color }} />
                        <span className="min-w-0 flex-1 truncate text-[12px] text-gray-100">{group.rows[0].satName}</span>
                        <button
                          type="button"
                          onClick={() => removeSatellite(group.satId)}
                          className="shrink-0 rounded bg-red-500/20 px-2 py-0.5 text-[11px] text-red-200"
                        >
                          Remove
                        </button>
                      </div>
                      {group.rows.map((crossing) => {
                        const on = instant >= crossing.startMs && instant <= crossing.endMs;
                        return (
                          <button
                            key={crossing.id}
                            type="button"
                            onClick={() => scrubTo(secondIndex(day, crossing.startMs))}
                            className={`mt-0.5 block w-full rounded px-1 py-0.5 text-left text-[11px] leading-snug ${on ? 'bg-cyan-500/20 text-cyan-50' : 'text-gray-300 hover:bg-white/5'}`}
                          >
                            {enterLeaveLine(crossing.startMs, crossing.endMs)}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              );
            })}
          </section>
        </div>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="relative min-h-0 flex-1">
          <HistoryMap
            areas={areas}
            hotIds={hotIds}
            paths={paths}
            motions={motions}
            when={dateAtSecond(day, second)}
            drawTool={drawTool}
            focusId={focusId}
            pakistan={pakistan}
            india={india}
            added={addedCount}
            onDrawn={(geometry, label) => {
              addPieces([{ name: label, geometry, source: 'draw' }]);
              setDrawTool(null);
            }}
            onAreaMoved={(id, geometry) => {
              setAreas((prev) => prev.map((area) => (area.id === id && !area.fixed ? { ...area, geometry } : area)));
            }}
            onDropText={(text) => {
              const payload = readBoundaryPayload(text);
              if (payload) addPieces([{ name: payload.name, geometry: payload.geometry, source: 'boundary' }]);
            }}
            onDropFiles={(files) => void onFiles(files)}
            notes={notes}
            onNotes={onNotes}
          />
        </div>
        <div className="shrink-0 border-t border-white/10 bg-gray-950 px-4 py-3">
          <div className="mb-1 flex items-baseline justify-between gap-3">
            <div className="text-lg font-semibold tabular-nums text-cyan-100">{formatSecond(second)}</div>
            <div className="text-[11px] text-gray-500">00:00 to 23:59 · times follow this computer</div>
          </div>
          <input
            type="range"
            min={0}
            max={86399}
            step={1}
            value={second}
            onChange={(event) => scrubTo(Number(event.target.value))}
            aria-label="Time of day"
            className="w-full accent-cyan-400"
          />
          <div className="mt-1 grid" style={{ gridTemplateColumns: 'repeat(24, minmax(0, 1fr))' }}>
            {Array.from({ length: 24 }, (_, hour) => (
              <button
                key={hour}
                type="button"
                title={formatMinute(hour * 60)}
                onClick={() => scrubTo(hour * 3600)}
                className={`text-center text-[9px] leading-none ${Math.floor(second / 3600) === hour ? 'text-cyan-200' : 'text-gray-500'}`}
              >
                {hourTick(hour)}
              </button>
            ))}
          </div>
          <p className="mt-2 text-[12px] leading-snug text-gray-200">{clockNote}</p>
        </div>
      </div>
    </div>
  );
}
