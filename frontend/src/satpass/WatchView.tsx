import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import WatchMap, { type WatchLayer, type WatchTrackLine, type WatchTrackMotion } from './WatchMap';
import type { MapNote } from './mapNotes';
import { getState, groundTrack, parseTle } from './orbit';
import { knownSensor } from './predict/catalog';
import { bearingDeg, corridorPolygon } from './predict/footprint';
import { catalogSourceNote, constellationOf, loadActiveCatalog, satelliteType, subscribeCatalog, upgradeActiveCatalog, type ActiveSat } from './watch/catalog';
import { tleDateSummary } from './predict/tleAge';
import { COUNTRY_MARKER, countryMarkerColor, formatPeriod, isNationalImaging, markerGroup, orbitFacts, originOf, yearsInOrbit, type MarkerGroup } from './watch/details';
import { exportOverheadCsv } from './watch/export';
import { compareHits, scanActive, type WatchHit, type WatchRelation } from './watch/scan';

type BoundaryLevel = 1 | 2 | 3;

interface CountryPack {
  provinces?: GeoJSON.Feature[];
  districts?: GeoJSON.Feature[];
}

async function loadFeatures(url: string): Promise<GeoJSON.Feature[]> {
  const resp = await fetch(url);
  if (!resp.ok) return [];
  const data = (await resp.json()) as GeoJSON.Feature[];
  return Array.isArray(data) ? data : [];
}

interface WorldProps {
  NAME?: string;
}

interface AreaProps {
  name?: string;
  country?: string;
  level?: number;
  province?: string;
}

function areaProps(feature: GeoJSON.Feature): { name: string; country: string; level: number; province: string } {
  const props = (feature.properties || {}) as AreaProps;
  return {
    name: String(props.name || ''),
    country: String(props.country || ''),
    level: Number(props.level || 0),
    province: String(props.province || ''),
  };
}

function collection(features: GeoJSON.Feature[]): GeoJSON.FeatureCollection {
  return { type: 'FeatureCollection', features };
}

function worldBoundaries(data: GeoJSON.FeatureCollection): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: data.features
      .filter((feature) => feature.geometry)
      .map((feature) => {
        const name = String((feature.properties as WorldProps | null)?.NAME || 'Area');
        return {
          type: 'Feature' as const,
          properties: { name, country: name, level: 0 },
          geometry: feature.geometry,
        };
      })
      .sort((a, b) => String(a.properties.name).localeCompare(String(b.properties.name))),
  };
}

const TRACK_COLORS = ['#fbbf24', '#fb7185', '#a3e635', '#c084fc', '#22d3ee', '#f472b6'];

interface TrackPick {
  key: string;
  name: string;
  line1: string;
  line2: string;
  showPath: boolean;
  swathKm: number | null;
}

interface PickedSat {
  name: string;
  noradId: number | null;
  line1: string;
  line2: string;
  swathKm: number | null;
  relation: WatchRelation | null;
  elevationDeg: number | null;
  distanceKm: number | null;
}

function satKey(hit: { noradId: number | null; line1: string }): string {
  return hit.noradId != null ? `n${hit.noradId}` : hit.line1;
}

const RELATION_LABEL: Record<WatchRelation, string> = {
  overhead: 'Over the area',
  watching: 'Swath covers the area',
  'in-view': 'Above the horizon',
};

export default function WatchView({
  notes = [],
  onNotes,
  onCatalogUpgraded,
  estimationEnabled = true,
}: {
  notes?: MapNote[];
  onNotes?: (notes: MapNote[]) => void;
  /** Copy the new catalog orbits onto tracked satellites that share a NORAD id. */
  onCatalogUpgraded?: (catalog: ActiveSat[]) => Promise<void> | void;
  estimationEnabled?: boolean;
}) {
  const [level, setLevel] = useState<BoundaryLevel>(1);
  const [countries, setCountries] = useState<GeoJSON.FeatureCollection | null>(null);
  const [packs, setPacks] = useState<Record<string, CountryPack>>({});
  const packsRef = useRef(packs);
  packsRef.current = packs;
  const [countryName, setCountryName] = useState('');
  const [provinceName, setProvinceName] = useState('');
  const [areaName, setAreaName] = useState('');
  const [catalog, setCatalog] = useState<ActiveSat[] | null>(null);
  const [catalogNote, setCatalogNote] = useState('');
  const [catalogError, setCatalogError] = useState('');
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [upgrading, setUpgrading] = useState(false);
  const [upgradeNote, setUpgradeNote] = useState('');
  const [upgradeDate, setUpgradeDate] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [hits, setHits] = useState<WatchHit[]>([]);
  const [highlight, setHighlight] = useState<MarkerGroup | null>(null);
  const [showNational, setShowNational] = useState(false);
  useEffect(() => {
    setHighlight(null);
  }, [areaName]);
  const [areaError, setAreaError] = useState('');
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [scanFeature, setScanFeature] = useState<GeoJSON.Feature | null>(null);
  const [selected, setSelected] = useState<PickedSat | null>(null);
  const [tracks, setTracks] = useState<TrackPick[]>([]);
  const [trackMotion, setTrackMotion] = useState<Record<string, WatchTrackMotion>>({});
  const scanId = useRef(0);

  useEffect(() => {
    let cancelled = false;
    setCatalogLoading(true);
    setCatalogError('');
    const unsubscribe = subscribeCatalog((sats) => {
      if (cancelled) return;
      setCatalog(sats);
      setCatalogNote(catalogSourceNote());
      setCatalogError('');
      setCatalogLoading(false);
    });
    loadActiveCatalog()
      .then((sats) => {
        if (!cancelled) {
          setCatalog(sats);
          setCatalogNote(catalogSourceNote());
          setCatalogError('');
        }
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
    setAreaError('');
    void fetch('/world-countries-110m.txt')
      .then((resp) => {
        if (!resp.ok) throw new Error('missing');
        return resp.json() as Promise<GeoJSON.FeatureCollection>;
      })
      .then((data) => {
        if (cancelled) return;
        setCountries(worldBoundaries(data));
      })
      .catch(() => {
        if (!cancelled) setAreaError('Could not load country boundaries.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (level < 2 || !countryName) return;
    const current = packsRef.current[countryName];
    const needProvinces = !current?.provinces;
    const needDistricts = level === 3 && !current?.districts;
    if (!needProvinces && !needDistricts) return;
    let cancelled = false;
    const file = encodeURIComponent(countryName);
    void (async () => {
      try {
        const [provinces, districts] = await Promise.all([
          needProvinces ? loadFeatures(`/boundaries/provinces/${file}.txt`) : Promise.resolve(current?.provinces || []),
          needDistricts ? loadFeatures(`/boundaries/districts/${file}.txt`) : Promise.resolve(current?.districts),
        ]);
        if (cancelled) return;
        setPacks((prev) => ({
          ...prev,
          [countryName]: {
            provinces,
            districts: needDistricts ? districts : prev[countryName]?.districts,
          },
        }));
        setAreaError('');
      } catch {
        if (!cancelled) setAreaError('Could not load those boundaries.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [level, countryName]);

  const countryProvinces = useMemo(() => packs[countryName]?.provinces || [], [packs, countryName]);

  const provinceDistricts = useMemo(() => {
    const list = packs[countryName]?.districts;
    if (level !== 3 || !provinceName || !list) return [];
    return list.filter((feature) => areaProps(feature).province === provinceName);
  }, [level, countryName, provinceName, packs]);

  const showingWorld = level === 1 || !countryName;
  const pack = countryName ? packs[countryName] : undefined;
  const boundariesLoading =
    !countries ||
    (level >= 2 && !!countryName && !pack?.provinces) ||
    (level === 3 && !!provinceName && !pack?.districts);

  const layers = useMemo((): WatchLayer[] => {
    if (!countries) return [];
    if (level === 1) return [{ role: 'select', data: countries }];
    if (level === 2) {
      if (!countryName) return [{ role: 'select', data: countries }];
      if (!pack?.provinces) return [];
      if (countryProvinces.length) return [{ role: 'select', data: collection(countryProvinces) }];
      const country = countries.features.find((feature) => areaProps(feature).name === countryName);
      return country ? [{ role: 'select', data: collection([country]) }] : [];
    }
    const guides: WatchLayer[] = [];
    if (!countryName) return [{ role: 'guide-country', data: countries }];
    const country = countries.features.find((feature) => areaProps(feature).name === countryName);
    if (country) guides.push({ role: 'guide-country', data: collection([country]) });
    if (countryProvinces.length) guides.push({ role: 'guide-province', data: collection(countryProvinces) });
    if (provinceName && pack?.districts && provinceDistricts.length) {
      guides.push({ role: 'select', data: collection(provinceDistricts) });
    }
    return guides;
  }, [countries, level, countryName, pack, countryProvinces, provinceName, provinceDistricts]);

  const choose = (nextLevel: BoundaryLevel) => {
    setHits([]);
    setCheckedAt(null);
    setAreaName('');
    setProvinceName('');
    if (level === 1 && areaName) setCountryName(areaName);
    setLevel(nextLevel);
  };

  const clearSelection = () => {
    scanId.current += 1;
    setScanning(false);
    setHits([]);
    setCheckedAt(null);
    setAreaName('');
    setScanFeature(null);
    setProvinceName('');
    setCountryName('');
    setTracks([]);
    setTrackMotion({});
    setSelected(null);
  };

  const pickSat = (hit: WatchHit): PickedSat => ({
    name: hit.name,
    noradId: hit.noradId,
    line1: hit.line1,
    line2: hit.line2,
    swathKm: hit.swathKm,
    relation: hit.relation,
    elevationDeg: hit.elevationDeg,
    distanceKm: hit.distanceKm,
  });

  const toggleTrack = (hit: { name: string; noradId: number | null; line1: string; line2: string }) => {
    const key = satKey(hit);
    setTracks((prev) => {
      const existing = prev.find((item) => item.key === key);
      if (!existing) {
        return [...prev, { key, name: hit.name, line1: hit.line1, line2: hit.line2, showPath: true, swathKm: null }];
      }
      if (!existing.showPath) return prev.map((item) => (item.key === key ? { ...item, showPath: true } : item));
      if (existing.swathKm != null) return prev.map((item) => (item.key === key ? { ...item, showPath: false } : item));
      return prev.filter((item) => item.key !== key);
    });
  };

  const toggleSwath = (hit: { name: string; noradId: number | null; line1: string; line2: string; swathKm?: number | null }) => {
    const key = satKey(hit);
    const published = knownSensor(hit.name, hit.noradId)?.swathKm ?? hit.swathKm ?? 50;
    setTracks((prev) => {
      const existing = prev.find((item) => item.key === key);
      if (existing?.swathKm != null) {
        if (!existing.showPath) return prev.filter((item) => item.key !== key);
        return prev.map((item) => (item.key === key ? { ...item, swathKm: null } : item));
      }
      if (!existing) {
        return [...prev, { key, name: hit.name, line1: hit.line1, line2: hit.line2, showPath: false, swathKm: published }];
      }
      return prev.map((item) => (item.key === key ? { ...item, swathKm: published } : item));
    });
  };

  const setTrackSwath = (key: string, swathKm: number | null) => {
    setTracks((prev) => prev.map((item) => (item.key === key ? { ...item, swathKm } : item)));
  };

  const showTrackKey = (key: string) => {
    const hit = hits.find((item) => satKey(item) === key);
    if (hit) {
      setSelected(pickSat(hit));
      return;
    }
    const track = tracks.find((item) => item.key === key);
    if (!track) return;
    const norad = key.startsWith('n') ? Number(key.slice(1)) : null;
    setSelected({
      name: track.name,
      noradId: Number.isFinite(norad) ? norad : null,
      line1: track.line1,
      line2: track.line2,
      swathKm: null,
      relation: null,
      elevationDeg: null,
      distanceKm: null,
    });
  };

  const trackLines = useMemo((): WatchTrackLine[] => {
    if (!estimationEnabled) return [];
    return tracks.flatMap((track, index) => {
      try {
        const satrec = parseTle(track.line1, track.line2);
        const segments = groundTrack(satrec, new Date());
        const swath =
          track.swathKm != null && track.swathKm > 0
            ? segments
                .map((segment) => corridorPolygon(segment, track.swathKm as number))
                .filter((poly): poly is GeoJSON.Polygon => poly != null)
            : [];
        return [
          {
            key: track.key,
            name: track.name,
            color: TRACK_COLORS[index % TRACK_COLORS.length],
            showPath: track.showPath,
            swathKm: track.swathKm,
            segments,
            swath,
          },
        ];
      } catch {
        return [];
      }
    });
  }, [tracks, estimationEnabled]);

  useEffect(() => {
    if (!estimationEnabled || !tracks.length) {
      setTrackMotion({});
      return;
    }
    const tick = () => {
      const now = new Date();
      const next: Record<string, WatchTrackMotion> = {};
      tracks.forEach((track, index) => {
        try {
          const satrec = parseTle(track.line1, track.line2);
          const state = getState(satrec, now);
          if (!state) return;
          const ahead = getState(satrec, new Date(now.getTime() + 20_000));
          next[track.key] = {
            key: track.key,
            name: track.name,
            color: TRACK_COLORS[index % TRACK_COLORS.length],
            lat: state.lat,
            lon: state.lon,
            altKm: state.altKm,
            speedKmS: state.speedKmS,
            headingDeg: ahead ? bearingDeg(state.lat, state.lon, ahead.lat, ahead.lon) : null,
          };
        } catch {
          /* a bad TLE stays off the map */
        }
      });
      setTrackMotion(next);
    };
    tick();
    const timer = window.setInterval(tick, 2000);
    return () => window.clearInterval(timer);
  }, [tracks, estimationEnabled]);

  const pickCountry = (name: string) => {
    if (!name) {
      clearSelection();
      return;
    }
    setHits([]);
    setCheckedAt(null);
    setAreaName('');
    setProvinceName('');
    setCountryName(name);
    if (level === 1 && countries) {
      const feature = countries.features.find((item) => areaProps(item).name === name);
      if (feature) inspect(feature);
    }
  };

  const pickProvince = (name: string) => {
    setHits([]);
    setCheckedAt(null);
    setAreaName('');
    setProvinceName(name);
    if (level === 2 && name) {
      const feature = countryProvinces.find((item) => areaProps(item).name === name);
      if (feature) inspect(feature);
    }
  };

  const pickDistrict = (name: string) => {
    const feature = provinceDistricts.find((item) => areaProps(item).name === name);
    if (feature) inspect(feature);
  };

  const onMapArea = (feature: GeoJSON.Feature) => {
    const props = areaProps(feature);
    if (level === 3) {
      if (props.level === 3) inspect(feature);
      else if (props.level === 2) pickProvince(props.name);
      else if (!provinceName) pickCountry(props.name);
      return;
    }
    if (!countryName && level !== 1) {
      pickCountry(props.name);
      return;
    }
    inspect(feature);
  };

  const inspect = (feature: GeoJSON.Feature) => {
    if (!feature.geometry) return;
    const name = String((feature.properties as { name?: string } | null)?.name || 'Area');
    setAreaName(name);
    setHits([]);
    setCheckedAt(null);
    setCatalogError('');
    if (!estimationEnabled) {
      setScanning(false);
      setScanFeature(null);
      return;
    }
    setScanning(true);
    setProgress({ done: 0, total: catalog?.length ?? 0 });
    setScanFeature(feature);
  };

  useEffect(() => {
    if (!estimationEnabled) {
      setScanning(false);
      setHits([]);
      setCheckedAt(null);
      return;
    }
    if (!scanFeature?.geometry || !catalog) return;
    const feature = scanFeature;
    const sats = catalog;
    const id = ++scanId.current;
    setScanning(true);
    setHits([]);
    setCheckedAt(null);
    setProgress({ done: 0, total: sats.length });
    void (async () => {
      try {
        const found = await scanActive(
          sats,
          feature.geometry as GeoJSON.Geometry,
          new Date(),
          (done, total, partial) => {
            if (id !== scanId.current) return;
            setProgress({ done, total });
            setHits(partial.slice());
          },
          () => id !== scanId.current,
        );
        if (id !== scanId.current) return;
        setHits(found);
        setCheckedAt(new Date());
        setCatalogError('');
      } catch (err) {
        if (id === scanId.current) {
          const detail = err instanceof Error && err.message ? ` ${err.message}` : '';
          setCatalogError(`Could not check satellites over that area.${detail}`);
        }
      } finally {
        if (id === scanId.current) setScanning(false);
      }
    })();
    return () => {
      scanId.current += 1;
    };
  }, [scanFeature, catalog, estimationEnabled]);

  const matched = hits.filter((hit) => hit.relation === 'overhead');
  const countryRank = (hit: WatchHit) => {
    const color = countryMarkerColor(hit.name);
    if (color === COUNTRY_MARKER.pakistan) return 0;
    if (color === COUNTRY_MARKER.india) return 1;
    return 2;
  };
  const ordered = [...matched].sort((a, b) => countryRank(a) - countryRank(b) || compareHits(a, b));
  const nationalCount = ordered.filter((hit) => countryRank(hit) < 2).length;
  const inside = ordered.slice(0, Math.max(250, nationalCount));
  const globe = hits.filter((hit) => isNationalImaging(hit.name));
  const visible = showNational ? globe : inside;
  const overhead = matched.length;
  const counts = {
    pakistan: matched.filter((hit) => markerGroup(hit.name) === 'pakistan').length,
    india: matched.filter((hit) => markerGroup(hit.name) === 'india').length,
    other: matched.filter((hit) => markerGroup(hit.name) === 'other').length,
  };
  const chooseHighlight = (group: MarkerGroup) => setHighlight((current) => (current === group ? null : group));
  const catalogDate = useMemo(
    () =>
      catalog?.length
        ? tleDateSummary(
            catalog.map((sat) => sat.line1),
            'Asia/Karachi',
          )
        : null,
    [catalog],
  );

  const upgradeCatalog = async () => {
    setUpgrading(true);
    setUpgradeNote('Downloading the active catalog…');
    setCatalogError('');
    try {
      const sats = await upgradeActiveCatalog();
      const date = tleDateSummary(
        sats.map((sat) => sat.line1),
        'Asia/Karachi',
      );
      setUpgradeDate(date);
      setUpgradeNote(
        `Updated TLEs on ${sats.length.toLocaleString()} satellites in the catalog${date ? `. TLE date ${date}` : ''}.`,
      );
      await onCatalogUpgraded?.(sats);
    } catch (err) {
      if (catalogDate) setUpgradeDate(catalogDate);
      const count = catalog?.length ?? 0;
      const reason = err instanceof Error ? err.message : 'Could not download the catalog';
      setUpgradeNote(
        `${reason}. The previous catalog${count ? ` of ${count.toLocaleString()} satellites` : ''} is unchanged${catalogDate ? `. TLE date ${catalogDate}` : ''}.`,
      );
    } finally {
      setUpgrading(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside className="flex h-full w-[380px] max-w-[92vw] shrink-0 flex-col border-r border-white/10 bg-gray-950">
        <div className="space-y-3 overflow-y-auto px-4 py-4">
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wide text-cyan-400">Who is overhead</h2>
            <p className="mt-1 text-[11px] leading-relaxed text-gray-400">
              The catalog is every satellite Celestrak lists as active. Click a country, province, or district.
              The list below is only the satellites over that shape, not the whole catalog.
            </p>
            <p className="mt-1 text-[11px] text-gray-500">
              {catalogLoading
                ? 'Loading the active catalog…'
                : catalog
                  ? `Catalog: ${catalog.length.toLocaleString()} active satellites.`
                  : 'Active catalog not loaded.'}
            </p>
            {catalogNote && <p className="mt-1 text-[11px] text-gray-500">{catalogNote}</p>}
            {catalogError && <p className="mt-1 text-[11px] text-red-400">{catalogError}</p>}
            <button
              type="button"
              disabled={upgrading || catalogLoading}
              onClick={() => void upgradeCatalog()}
              title="Download current orbits for every satellite in the active catalog"
              className="mt-2 flex w-full items-center justify-center rounded bg-amber-500 py-2 text-[12px] font-semibold text-gray-950 hover:bg-amber-400 disabled:opacity-50"
            >
              {upgrading ? 'Upgrading…' : (upgradeDate || catalogDate) ? `Upgrade TLEs · ${upgradeDate || catalogDate}` : 'Upgrade TLEs'}
            </button>
            {upgradeNote && <p className="mt-1 text-[11px] text-cyan-200">{upgradeNote}</p>}
            {!estimationEnabled && (
              <p className="mt-2 text-[11px] text-amber-200">
                This function is restricted on your account. The dashboard stays open, but the estimation does not run.
              </p>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-medium text-gray-300">Boundaries</p>
              {(areaName || countryName || provinceName) && (
                <button
                  type="button"
                  onClick={clearSelection}
                  className="rounded bg-white/5 px-2 py-0.5 text-[11px] text-gray-200 ring-1 ring-white/15 hover:bg-white/10"
                >
                  Clear selection
                </button>
              )}
            </div>
            <p className="mt-0.5 text-[10px] text-gray-500">
              Level 1 lists countries. Level 2 lists the provinces of the country you pick. Level 3 draws that country
              and its provinces so you can see them, then lists the districts of the province you pick. Pakistan
              includes Kashmir.
            </p>
            <div className="mt-1 flex flex-wrap gap-1">
              {([
                [1, 'Level 1'],
                [2, 'Level 2'],
                [3, 'Level 3'],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => choose(id)}
                  className={`rounded px-2 py-0.5 text-[11px] ring-1 ${
                    level === id
                      ? 'bg-cyan-600 text-white ring-cyan-500'
                      : 'bg-white/5 text-gray-300 ring-white/10 hover:bg-white/10'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {countries && countries.features.length > 0 && (
              <label className="mt-2 block text-[11px] text-gray-400">
                Country
                <select
                  value={level === 1 ? areaName : countryName}
                  onChange={(event) => pickCountry(event.target.value)}
                  className="mt-0.5 w-full rounded bg-gray-900 px-2 py-1.5 text-sm text-gray-100 outline-none ring-1 ring-white/10"
                >
                  <option value="">Choose a country</option>
                  {countries.features.map((feature) => {
                    const name = areaProps(feature).name;
                    return (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    );
                  })}
                </select>
              </label>
            )}
            {level !== 1 && countryName && countryProvinces.length > 0 && (
              <label className="mt-2 block text-[11px] text-gray-400">
                Province
                <select
                  value={level === 2 ? areaName : provinceName}
                  onChange={(event) => pickProvince(event.target.value)}
                  className="mt-0.5 w-full rounded bg-gray-900 px-2 py-1.5 text-sm text-gray-100 outline-none ring-1 ring-white/10"
                >
                  <option value="">Choose a province</option>
                  {countryProvinces.map((feature, index) => {
                    const name = areaProps(feature).name;
                    return (
                      <option key={`${name}-${index}`} value={name}>
                        {name}
                      </option>
                    );
                  })}
                </select>
              </label>
            )}
            {level === 3 && provinceName && provinceDistricts.length > 0 && (
              <label className="mt-2 block text-[11px] text-gray-400">
                District or division
                <select
                  value={areaName}
                  onChange={(event) => pickDistrict(event.target.value)}
                  className="mt-0.5 w-full rounded bg-gray-900 px-2 py-1.5 text-sm text-gray-100 outline-none ring-1 ring-white/10"
                >
                  <option value="">Choose a district</option>
                  {provinceDistricts.map((feature, index) => {
                    const name = areaProps(feature).name;
                    return (
                      <option key={`${name}-${index}`} value={name}>
                        {name}
                      </option>
                    );
                  })}
                </select>
              </label>
            )}
            {level === 3 && countryName && !boundariesLoading && countryProvinces.length === 0 && (
              <p className="mt-1 text-[11px] text-gray-500">{countryName} is shown with its country outline.</p>
            )}
            {areaError && <p className="mt-1 text-[11px] text-red-400">{areaError}</p>}
          </div>

          {areaName && (
            <div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] text-gray-300">
                  <span className="text-gray-500">Selected:</span> {areaName}
                </p>
                <button
                  type="button"
                  onClick={clearSelection}
                  className="shrink-0 rounded bg-white/5 px-2 py-0.5 text-[11px] text-gray-200 ring-1 ring-white/15 hover:bg-white/10"
                >
                  Clear selection
                </button>
              </div>
              <p className="mt-0.5 text-[11px] text-gray-400">
                {scanning
                  ? `Checking the catalog… ${progress.done.toLocaleString()} / ${progress.total.toLocaleString()}`
                  : catalog
                    ? `${overhead.toLocaleString()} of ${catalog.length.toLocaleString()} are inside this shape`
                    : `${overhead.toLocaleString()} inside this shape`}
              </p>
              <button
                type="button"
                disabled={scanning || matched.length === 0}
                onClick={() => exportOverheadCsv(areaName, matched, checkedAt ?? new Date())}
                className="mt-2 rounded bg-cyan-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-cyan-500 disabled:opacity-40"
              >
                Export list{matched.length > 0 ? ` (${matched.length.toLocaleString()})` : ''}
              </button>
              <p className="mt-1 text-[10px] text-gray-500">
                The numbers are how many of each group are inside the boundary right now. Choose Pakistan or India to highlight that group. Track and Swath sit together on each satellite. Pakistani and Indian only shows those imaging satellites over the globe.
              </p>
              <p className="mt-1 text-[10px] text-gray-500">
                CSV with name, location, swath, and type (optical, SAR, communication, and others).
                {matched.length > visible.length ? ' The file includes every match, not only the rows on screen.' : ''}
              </p>
            </div>
          )}

          <div className="grid grid-cols-3 gap-1 text-[10px] text-gray-300">
            {(
              [
                ['pakistan', 'Pakistan'],
                ['india', 'India'],
                ['other', 'Other'],
              ] as const
            ).map(([group, label]) => (
              <button
                key={group}
                type="button"
                onClick={() => chooseHighlight(group)}
                className={`flex items-center justify-between gap-1 rounded px-1.5 py-1 ring-1 ${
                  highlight === group ? 'bg-white/15 ring-white/40' : 'bg-white/5 ring-white/10 hover:bg-white/10'
                }`}
              >
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full" style={{ background: COUNTRY_MARKER[group] }} />
                  {label}
                </span>
                <span className="font-semibold tabular-nums">{counts[group]}</span>
              </button>
            ))}
          </div>
          <label className="flex items-start gap-2 text-[11px] text-gray-300">
            <input
              type="checkbox"
              checked={showNational}
              onChange={() => setShowNational((value) => !value)}
              className="mt-0.5 accent-cyan-500"
            />
            <span>Pakistani and Indian only, over the globe</span>
          </label>

          <div className="space-y-1.5">
            {visible.map((hit) => {
              const motion = trackMotion[satKey(hit)];
              const track = tracks.find((item) => item.key === satKey(hit));
              return (
              <div
                key={`${hit.noradId ?? hit.name}-${hit.line1.slice(2, 7)}`}
                className={`rounded bg-gray-900/70 p-2 ring-1 ${
                  highlight != null && markerGroup(hit.name) !== highlight ? 'opacity-40' : ''
                } ${
                  selected && satKey(selected) === satKey(hit)
                    ? 'ring-cyan-400'
                    : highlight === markerGroup(hit.name)
                      ? 'ring-white/50'
                      : 'ring-white/10'
                }`}
              >
                <div className="flex items-start gap-2">
                  <span
                    className="mt-1 h-2 w-2 shrink-0 rounded-full"
                    style={{ background: countryMarkerColor(hit.name) }}
                  />
                  <button
                    type="button"
                    onClick={() => setSelected(pickSat(hit))}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="truncate text-sm font-medium">{hit.name}</div>
                    <div className="text-[10px] text-gray-500">
                      {hit.constellation}
                      {` · ${satelliteType(hit.name)}`}
                      {hit.noradId != null ? ` · ${hit.noradId}` : ''}
                      {hit.swathKm != null ? ` · ${hit.swathKm} km swath` : ''}
                    </div>
                    <div className="mt-0.5 text-[10px] text-gray-400">
                      {hit.relation === 'overhead'
                        ? RELATION_LABEL[hit.relation]
                        : isNationalImaging(hit.name)
                          ? 'Outside the area'
                          : RELATION_LABEL[hit.relation]}{' '}
                      · {hit.altKm.toFixed(0)} km · el {hit.elevationDeg.toFixed(0)}° ·{' '}
                      {hit.distanceKm < 1 ? 'over the shape' : `${hit.distanceKm.toFixed(0)} km from the area`}
                    </div>
                    {motion && (
                      <div className="mt-0.5 text-[10px] text-cyan-200">{motion.speedKmS.toFixed(2)} km/s</div>
                    )}
                  </button>
                  <div className="flex shrink-0 flex-col gap-1">
                    <button
                      type="button"
                      onClick={() => toggleTrack(hit)}
                      className={`rounded px-1.5 py-0.5 text-[10px] ring-1 ${
                        track?.showPath
                          ? 'bg-cyan-600 text-white ring-cyan-500'
                          : 'bg-white/5 text-cyan-300 ring-cyan-500/40 hover:bg-white/10'
                      }`}
                    >
                      {track?.showPath ? 'Track off' : 'Track'}
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleSwath(hit)}
                      className={`rounded px-1.5 py-0.5 text-[10px] ring-1 ${
                        track?.swathKm != null
                          ? 'bg-red-600 text-white ring-red-500'
                          : 'bg-white/5 text-red-300 ring-red-500/40 hover:bg-white/10'
                      }`}
                    >
                      {track?.swathKm != null ? 'Swath off' : 'Swath'}
                    </button>
                  </div>
                </div>
                {track?.swathKm != null && <SwathField km={track.swathKm} onChange={(km) => setTrackSwath(track.key, km)} />}
              </div>
              );
            })}
            {matched.length > visible.length && (
              <p className="text-[11px] text-gray-500">
                Showing the closest {visible.length.toLocaleString()} of {matched.length.toLocaleString()} satellites over this shape.
              </p>
            )}
            {!scanning && areaName && matched.length > 0 && matched.length <= visible.length && (
              <p className="text-[11px] text-gray-500">
                This list is {matched.length.toLocaleString()} satellite{matched.length === 1 ? '' : 's'} over {areaName}.
              </p>
            )}
            {!scanning && showNational && visible.length === 0 && (
              <p className="text-[11px] text-gray-500">No Pakistani or Indian imaging satellites are in the catalog right now.</p>
            )}
            {!scanning && !showNational && areaName && visible.length === 0 && (
              <p className="text-[11px] text-gray-500">
                None of the {catalog ? catalog.length.toLocaleString() : 'active'} satellites are over {areaName} right now.
              </p>
            )}
            {!areaName && (
              <p className="text-[11px] text-gray-500">
                {level === 3 && !countryName
                  ? 'Choose a country. Its provinces are drawn so you can see them. Satellites are listed after you choose a district.'
                  : level === 3 && !provinceName
                    ? countryProvinces.length > 0
                      ? `${countryProvinces.length.toLocaleString()} provinces of ${countryName} are drawn. Choose a province, then a district.`
                      : boundariesLoading
                        ? 'Loading boundaries…'
                        : `The outline of ${countryName} is on the map.`
                    : level === 3
                      ? provinceDistricts.length > 0
                        ? `${provinceDistricts.length.toLocaleString()} districts of ${provinceName} are drawn. Choose one from the list.`
                        : boundariesLoading
                          ? 'Loading boundaries…'
                          : `No districts are drawn for ${provinceName}.`
                      : showingWorld
                        ? 'Choose a country from the list, or click one on the map.'
                        : countryProvinces.length > 0
                          ? `${countryProvinces.length.toLocaleString()} provinces of ${countryName} are on the map. Choose one from the list, or click it.`
                          : boundariesLoading
                            ? 'Loading boundaries…'
                            : `The outline of ${countryName} is on the map.`}
              </p>
            )}
          </div>
        </div>
      </aside>
      <div className="relative z-0 min-h-0 flex-1">
        {(catalogLoading || scanning || boundariesLoading) && (
          <div className="pointer-events-none absolute left-3 top-3 z-[1000] inline-flex items-center gap-2 rounded bg-gray-950/90 px-2 py-1 text-[11px] text-cyan-200 ring-1 ring-white/10">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {catalogLoading ? 'Loading active satellites' : boundariesLoading ? 'Loading boundaries' : 'Checking who is overhead'}
          </div>
        )}
        {selected && (
          <SatDetail
            sat={selected}
            tracked={tracks.some((item) => item.key === satKey(selected) && item.showPath)}
            swathOn={tracks.some((item) => item.key === satKey(selected) && item.swathKm != null)}
            swathKm={tracks.find((item) => item.key === satKey(selected))?.swathKm ?? null}
            onSwath={(km) => setTrackSwath(satKey(selected), km)}
            onClose={() => setSelected(null)}
            onTrack={() => toggleTrack(selected)}
            onSwathToggle={() => toggleSwath(selected)}
          />
        )}
        <WatchMap
          layers={layers}
          selectedName={areaName || null}
          guideName={level === 3 ? provinceName || null : null}
          hits={visible}
          onArea={onMapArea}
          onSat={(hit) => setSelected(pickSat(hit))}
          onTrackKey={showTrackKey}
          trackedKeys={tracks.map((item) => item.key)}
          trackLines={trackLines}
          trackMotion={Object.values(trackMotion)}
          counts={counts}
          highlight={highlight}
          onHighlight={chooseHighlight}
          showNational={showNational}
          scanning={scanning}
          notes={notes}
          onNotes={onNotes}
        />
      </div>
    </div>
  );
}

function SwathField({ km, onChange }: { km: number | null; onChange: (km: number | null) => void }) {
  return (
    <label className="mt-2 flex items-center justify-between gap-2 text-[10px] text-gray-400">
      Swath width (km)
      <input
        type="number"
        min={1}
        step={1}
        value={km ?? ''}
        placeholder="km"
        onChange={(event) => {
          const raw = event.target.value.trim();
          if (!raw) {
            onChange(null);
            return;
          }
          const next = Number(raw);
          if (Number.isFinite(next) && next > 0) onChange(next);
        }}
        className="w-20 rounded bg-gray-950 px-2 py-1 text-right text-[11px] text-gray-100 outline-none ring-1 ring-white/15"
      />
    </label>
  );
}

function SatDetail({
  sat,
  tracked,
  swathOn,
  swathKm,
  onSwath,
  onClose,
  onTrack,
  onSwathToggle,
}: {
  sat: PickedSat;
  tracked: boolean;
  swathOn: boolean;
  swathKm: number | null;
  onSwath: (km: number | null) => void;
  onClose: () => void;
  onTrack: () => void;
  onSwathToggle: () => void;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const facts = orbitFacts(sat.line1, sat.line2);
  const origin = originOf(sat.name);
  let live: { lat: number; lon: number; altKm: number; speedKmS: number } | null = null;
  try {
    live = getState(parseTle(sat.line1, sat.line2), now);
  } catch {
    live = null;
  }
  const rows: [string, string][] = [
    ['Type', satelliteType(sat.name)],
    ['Country', origin?.country ?? 'Not published'],
    ['Operator', origin?.operator ?? 'Not published'],
    ['Launched', facts.launchYear == null ? '—' : String(facts.launchYear)],
    ['Life', yearsInOrbit(facts.launchYear)],
    ['Orbit', facts.regime],
    ['Altitude', live ? `${live.altKm.toFixed(0)} km` : '—'],
    ['Speed', live ? `${live.speedKmS.toFixed(2)} km/s` : '—'],
    ['Position', live ? `${live.lat.toFixed(2)}°, ${live.lon.toFixed(2)}°` : '—'],
    ['Perigee', facts.perigeeKm == null ? '—' : `${facts.perigeeKm.toFixed(0)} km`],
    ['Apogee', facts.apogeeKm == null ? '—' : `${facts.apogeeKm.toFixed(0)} km`],
    ['Period', facts.periodMin == null ? '—' : formatPeriod(facts.periodMin)],
    ['Inclination', facts.inclinationDeg == null ? '—' : `${facts.inclinationDeg.toFixed(2)}°`],
  ];

  return (
    <aside className="absolute right-3 top-14 z-[1000] flex max-h-[calc(100%-4.5rem)] w-[300px] flex-col overflow-hidden rounded-md bg-gray-950/95 text-gray-100 shadow-lg ring-1 ring-white/15">
      <div className="flex items-start gap-2 border-b border-white/10 px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{sat.name}</p>
          <p className="text-[10px] text-gray-400">{constellationOf(sat.name)}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded px-1.5 py-0.5 text-[11px] text-gray-300 ring-1 ring-white/15 hover:bg-white/10"
        >
          Close
        </button>
      </div>
      <div className="space-y-1.5 overflow-y-auto px-3 py-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-start justify-between gap-3 text-[11px] leading-snug">
            <span className="shrink-0 text-gray-500">{label}</span>
            <span className="text-right text-gray-100">{value}</span>
          </div>
        ))}
      </div>
      <div className="border-t border-white/10 px-3 py-2">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onTrack}
            className="flex-1 rounded bg-cyan-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-cyan-500"
          >
            {tracked ? 'Track off' : 'Track on'}
          </button>
          <button
            type="button"
            onClick={onSwathToggle}
            className="flex-1 rounded bg-red-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-red-500"
          >
            {swathOn ? 'Swath off' : 'Swath on'}
          </button>
        </div>
        {swathOn && <SwathField km={swathKm} onChange={onSwath} />}
      </div>
    </aside>
  );
}
