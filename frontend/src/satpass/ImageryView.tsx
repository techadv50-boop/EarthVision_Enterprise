import { useEffect, useMemo, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { satelliteApi } from '@/services/api';
import ImageryMap from './ImageryMap';
import {
  IMAGERY_GROUPS,
  eachUtcDay,
  landsatCycleDay,
  landsatPathDay,
  footprintContains,
  loadLandsatFootprints,
  loadSentinel1Footprints,
  loadSentinelCoverage,
  loadSentinelFootprints,
  utcDayMs,
  utcDayStamp,
  type CoveragePoly,
  type Footprint,
  type ImagerySat,
} from './imagery/footprints';
import { closestPassMs, footprintsImagedBetween, passesOverDays } from './imagery/schedule';
import { clockInZone } from './predict/time';

const ZONE = 'Asia/Karachi';

const DATE_SCHEME_COLORS = [
  '#fb923c',
  '#a3e635',
  '#e879f9',
  '#facc15',
  '#fb7185',
  '#34d399',
  '#c084fc',
  '#2dd4bf',
  '#f472b6',
  '#fde047',
  '#4ade80',
  '#f43f5e',
  '#818cf8',
  '#fdba74',
];

function dayLabel(day: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(utcDayMs(day)));
}

function addDate(map: Map<string, string[]>, id: string, day: string) {
  const list = map.get(id);
  if (!list) map.set(id, [day]);
  else if (!list.includes(day)) list.push(day);
}

interface TlePair {
  line1: string;
  line2: string;
}

interface ImagingEvent {
  sat: string;
  ms: number;
  past: boolean;
}

function todayUtc(): string {
  return utcDayStamp(Date.now());
}

function plusDays(day: string, days: number): string {
  return utcDayStamp(utcDayMs(day) + days * 86_400_000);
}

/** Older server copies of the imagery list may not declare this field yet. */
function stillImaging(sat: ImagerySat): boolean {
  return (sat as ImagerySat & { imaging?: boolean }).imaging !== false;
}

function whenLabel(ms: number): string {
  const day = new Intl.DateTimeFormat('en-GB', {
    timeZone: ZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(ms));
  return `${day} ${clockInZone(ms, ZONE, false, true)} PKT`;
}

const IMAGERY_TLE_KEY = 'satpass-imagery-tles';

function readStoredImageryTles(): Record<string, TlePair> {
  try {
    const raw = localStorage.getItem(IMAGERY_TLE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, TlePair>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function storeImageryTles(rows: Record<string, TlePair>) {
  try {
    localStorage.setItem(IMAGERY_TLE_KEY, JSON.stringify({ ...readStoredImageryTles(), ...rows }));
  } catch {
    /* the page can still use the orbits it just downloaded */
  }
}

export default function ImageryView({ estimationEnabled = true }: { estimationEnabled?: boolean }) {
  const [groupId, setGroupId] = useState(IMAGERY_GROUPS[0].id);
  const group = IMAGERY_GROUPS.find((item) => item.id === groupId) ?? IMAGERY_GROUPS[0];
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [footprints, setFootprints] = useState<Footprint[]>([]);
  const [coverage, setCoverage] = useState<CoveragePoly[]>([]);
  const [highlighted, setHighlighted] = useState<Set<string>>(new Set());
  const [imagedDates, setImagedDates] = useState<Map<string, string[]>>(new Map());
  const [dateScheme, setDateScheme] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tles, setTles] = useState<Record<string, TlePair>>({});
  const [status, setStatus] = useState('Loading footprints');
  const [orbitNote, setOrbitNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [events, setEvents] = useState<ImagingEvent[]>([]);
  const [eventNote, setEventNote] = useState('');
  const [gridOn, setGridOn] = useState(true);
  const [upgrading, setUpgrading] = useState(false);
  const [upgradeNote, setUpgradeNote] = useState('');

  const selected = useMemo(
    () => footprints.find((item) => item.id === selectedId) ?? null,
    [footprints, selectedId],
  );
  const rangeActive = Boolean(start && end);

  useEffect(() => {
    let cancelled = false;
    setSelectedId(null);
    setHighlighted(new Set());
    setImagedDates(new Map());
    setCoverage([]);
    setStatus('Loading footprints');
    const load =
      group.family === 'landsat'
        ? loadLandsatFootprints().then((items) => ({ items, swath: [] as CoveragePoly[] }))
        : group.family === 'sentinel1'
          ? loadSentinel1Footprints().then((items) => ({ items, swath: [] as CoveragePoly[] }))
          : Promise.all([loadSentinelFootprints(), loadSentinelCoverage()]).then(([items, swath]) => ({ items, swath }));
    load
      .then(({ items, swath }) => {
        if (!cancelled) {
          setFootprints(items);
          setCoverage(swath);
          setStatus('');
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setStatus(err instanceof Error ? err.message : 'Could not load footprints.');
      });
    return () => {
      cancelled = true;
    };
  }, [group.family]);

  useEffect(() => {
    setOrbitNote('');
    if (!estimationEnabled) {
      setTles({});
      return;
    }
    if (group.family === 'sentinel1') {
      setTles({});
      return;
    }
    const stored = readStoredImageryTles();
    const next: Record<string, TlePair> = {};
    const orbitSats = group.sats.filter((sat) => stillImaging(sat));
    for (const sat of orbitSats) {
      const hit = stored[sat.id];
      if (hit?.line1 && hit.line2) next[sat.id] = hit;
    }
    setTles(next);
    if (Object.keys(next).length < orbitSats.length) {
      setOrbitNote('Press Upgrade TLEs to load current orbits for this series.');
    }
  }, [group, estimationEnabled]);

  const upgradeImageryTles = async () => {
    if (group.family === 'sentinel1') {
      setUpgradeNote('Sentinel-1 uses the planned acquisition list. No TLE download is needed.');
      return;
    }
    const orbitSats = group.sats.filter((sat) => stillImaging(sat));
    setUpgrading(true);
    setUpgradeNote('');
    setOrbitNote('');
    try {
      const rows = await Promise.all(
        orbitSats.map((sat) =>
          satelliteApi.fetch(String(sat.norad)).then(({ data }) => {
            const hit = data.find((row) => row.line1 && row.line2) ?? data[0];
            return hit?.line1 && hit.line2 ? ([sat.id, { line1: hit.line1, line2: hit.line2 }] as const) : null;
          }),
        ),
      );
      const next: Record<string, TlePair> = {};
      for (const row of rows) {
        if (row) next[row[0]] = row[1];
      }
      storeImageryTles(next);
      setTles(next);
      setUpgradeNote(
        Object.keys(next).length
          ? `Updated TLEs on ${Object.keys(next).length} satellite${Object.keys(next).length === 1 ? '' : 's'}.`
          : 'No TLE could be updated.',
      );
      if (Object.keys(next).length < orbitSats.length) {
        setOrbitNote('No current orbit for one or more satellites in this series.');
      }
    } catch {
      setOrbitNote('Could not upgrade TLEs for this satellite series.');
    } finally {
      setUpgrading(false);
    }
  };

  useEffect(() => {
    if (!estimationEnabled) {
      setHighlighted(new Set());
      setImagedDates(new Map());
      setBusy(false);
      return;
    }
    if (!rangeActive) {
      setHighlighted(new Set());
      setImagedDates(new Map());
      setBusy(false);
      return;
    }
    if (!footprints.length) return;
    if (utcDayMs(end) < utcDayMs(start)) {
      setHighlighted(new Set());
      setImagedDates(new Map());
      setStatus('The end date must be on or after the start date.');
      return;
    }
    let cancelled = false;
    const run = async () => {
      setBusy(true);
      if (group.family === 'sentinel1') {
        const dates = new Map<string, string[]>();
        const days = new Set(eachUtcDay(start, end));
        for (const item of footprints) {
          if (item.startMs == null) continue;
          const day = utcDayStamp(item.startMs);
          if (days.has(day)) addDate(dates, item.id, day);
        }
        if (!cancelled) {
          setImagedDates(dates);
          setHighlighted(new Set(dates.keys()));
          setStatus(`${dates.size} acquisitions are imaged in this date range.`);
          setBusy(false);
        }
        return;
      }
      if (group.family === 'landsat') {
        const dates = new Map<string, string[]>();
        for (const day of eachUtcDay(start, end)) {
          const cycle = landsatCycleDay(utcDayMs(day));
          for (const item of footprints) {
            if (!item.imaged || item.day8 == null) continue;
            const flown = group.sats.some(
              (sat) => stillImaging(sat) && cycle === landsatPathDay(item.day8 as number, Boolean(sat.landsat9)),
            );
            if (flown) addDate(dates, item.id, day);
          }
        }
        if (!cancelled) {
          setImagedDates(dates);
          setHighlighted(new Set(dates.keys()));
          setStatus(`${dates.size} scenes are imaged in this date range.`);
          setBusy(false);
        }
        return;
      }
      const ready = group.sats.filter((sat) => tles[sat.id]);
      if (!ready.length) {
        setBusy(false);
        return;
      }
      setStatus('Finding the tiles imaged in this date range');
      try {
        const dates = new Map<string, string[]>();
        const days = eachUtcDay(start, end);
        const steps = Math.max(1, days.length * ready.length);
        for (let d = 0; d < days.length; d += 1) {
          const day = days[d];
          const dayStart = utcDayMs(day);
          const dayEnd = dayStart + 86_400_000 - 1000;
          for (let i = 0; i < ready.length; i += 1) {
            const sat = ready[i];
            const tle = tles[sat.id];
            const found = await footprintsImagedBetween(
              tle.line1,
              tle.line2,
              footprints,
              dayStart,
              dayEnd,
              290,
              (done) => {
                if (!cancelled) {
                  const overall = (d * ready.length + i + done) / steps;
                  setStatus(`Finding the tiles imaged in this date range · ${Math.round(overall * 100)}%`);
                }
              },
            );
            for (const id of found) addDate(dates, id, day);
            if (cancelled) return;
          }
        }
        if (!cancelled) {
          setImagedDates(dates);
          setHighlighted(new Set(dates.keys()));
          setStatus(`${dates.size} tiles are imaged in this date range.`);
        }
      } catch (err) {
        if (!cancelled) setStatus(err instanceof Error ? err.message : 'Could not read this orbit.');
      } finally {
        if (!cancelled) setBusy(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [footprints, start, end, rangeActive, group, tles, estimationEnabled]);

  useEffect(() => {
    if (!estimationEnabled) {
      setEvents([]);
      setEventNote('');
      return;
    }
    if (!selected) {
      setEvents([]);
      setEventNote('');
      return;
    }
    if (!selected.imaged) {
      setEvents([]);
      setEventNote('The camera stays off over this box, so it is not imaged.');
      return;
    }
    const today = todayUtc();
    const windowStart = utcDayMs(plusDays(today, -10));
    const windowEnd = utcDayMs(plusDays(today, 20)) + 86_400_000 - 1000;
    const now = Date.now();
    const found: ImagingEvent[] = [];

    if (group.family === 'sentinel1') {
      for (const item of footprints) {
        if (item.startMs == null || item.startMs < windowStart || item.startMs > windowEnd) continue;
        if (item.id !== selected.id && !footprintContains(item, selected.lon, selected.lat)) continue;
        const sat = group.sats.find((entry) => entry.id === item.sat);
        found.push({
          sat: `${sat?.name ?? item.sat ?? 'Sentinel-1'} ${item.mode ?? ''}`.trim(),
          ms: item.startMs,
          past: item.startMs < now,
        });
      }
      setEvents(found.sort((a, b) => a.ms - b.ms));
      setEventNote(found.length ? '' : 'No imaging pass over this area in this 30-day window.');
      return;
    }

    if (group.family === 'landsat' && selected.day8 != null) {
      for (const day of eachUtcDay(plusDays(today, -10), plusDays(today, 20))) {
        const cycle = landsatCycleDay(utcDayMs(day));
        for (const sat of group.sats) {
          if (!stillImaging(sat)) continue;
          if (cycle !== landsatPathDay(selected.day8, Boolean(sat.landsat9))) continue;
          const tle = tles[sat.id];
          if (!tle) continue;
          const ms = closestPassMs(
            tle.line1,
            tle.line2,
            selected.lon,
            selected.lat,
            utcDayMs(day),
            utcDayMs(day) + 86_400_000 - 1000,
            120,
          );
          if (ms == null) continue;
          found.push({ sat: sat.name, ms, past: ms < now });
        }
      }
      setEvents(found.sort((a, b) => a.ms - b.ms));
      const orbitsReady = group.sats.filter((sat) => stillImaging(sat)).every((sat) => tles[sat.id]);
      setEventNote(
        found.length ? '' : orbitsReady ? 'No imaging pass over this box in this 30-day window.' : 'The orbit is still loading.',
      );
      return;
    }

    const ready = group.sats.filter((sat) => tles[sat.id]);
    if (!ready.length) {
      setEvents([]);
      setEventNote('The orbit is still loading.');
      return;
    }
    for (const sat of ready) {
      const tle = tles[sat.id];
      for (const ms of passesOverDays(tle.line1, tle.line2, selected, windowStart, windowEnd, 290)) {
        found.push({ sat: sat.name, ms, past: ms < now });
      }
    }
    setEvents(found.sort((a, b) => a.ms - b.ms));
    setEventNote(found.length ? '' : 'No imaging pass over this box in this 30-day window.');
  }, [selected, group, tles, footprints, estimationEnabled]);

  const rangeDays = useMemo(() => (rangeActive && utcDayMs(end) >= utcDayMs(start) ? eachUtcDay(start, end) : []), [
    rangeActive,
    start,
    end,
  ]);

  const datePaint = useMemo(() => {
    if (!dateScheme || !rangeDays.length) return null;
    const paint: Record<string, { color: string; label: string }> = {};
    for (const [id, days] of imagedDates) {
      const index = Math.max(0, rangeDays.indexOf(days[0]));
      paint[id] = {
        color: DATE_SCHEME_COLORS[index % DATE_SCHEME_COLORS.length],
        label: days.map(dayLabel).join(', '),
      };
    }
    return paint;
  }, [dateScheme, rangeDays, imagedDates]);

  const paths = useMemo(() => {
    if (group.family !== 'landsat' || !rangeActive) return [];
    const set = new Set<number>();
    for (const item of footprints) {
      if (highlighted.has(item.id) && item.path != null) set.add(item.path);
    }
    return [...set].sort((a, b) => a - b);
  }, [footprints, highlighted, group.family, rangeActive]);

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside className="flex h-full w-[340px] max-w-[92vw] shrink-0 flex-col border-r border-white/10 bg-gray-950">
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
          <section>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-cyan-400">Imagery orbits</h2>
            <p className="text-[11px] leading-relaxed text-gray-400">
              Landsat 7, Landsat 8 and Landsat 9 share the USGS WRS-2 scene grid. Landsat 7 stopped imaging on 19 January
              2024 and was decommissioned on 4 June 2025, so the current imaging times are for Landsat 8 and Landsat 9.
              Sentinel-2A, Sentinel-2B and Sentinel-2C share the Sentinel-2 tile grid. Sentinel-1C and Sentinel-1D use the
              Copernicus planned acquisition segments. Soft blue outlines mark the areas the sensor images. Areas that are
              not imaged have no boxes, so the basemap stays visible.
            </p>
          </section>
          <label className="block text-[11px] text-gray-400">
            Satellite series
            <select
              value={groupId}
              onChange={(e) => setGroupId(e.target.value)}
              className="mt-0.5 w-full rounded bg-gray-900 px-2 py-1.5 text-sm text-gray-100 outline-none ring-1 ring-white/10"
            >
              {IMAGERY_GROUPS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-[12px] text-gray-200">
            <input type="checkbox" checked={gridOn} onChange={(e) => setGridOn(e.target.checked)} />
            Coordinate grid
          </label>
          <button
            type="button"
            disabled={upgrading}
            onClick={() => void upgradeImageryTles()}
            className="flex w-full items-center justify-center rounded bg-amber-500 py-2 text-[12px] font-semibold text-gray-950 hover:bg-amber-400 disabled:opacity-50"
          >
            {upgrading ? 'Upgrading…' : 'Upgrade TLEs'}
          </button>
          {upgradeNote && <p className="text-[11px] text-cyan-200">{upgradeNote}</p>}
          {!estimationEnabled && (
            <p className="text-[11px] text-amber-200">
              This function is restricted on your account. The dashboard stays open, but the estimation does not run.
            </p>
          )}
          <div className="grid grid-cols-2 gap-2">
            <label className="text-[11px] text-gray-400">
              Start date (UTC)
              <input
                type="date"
                value={start}
                onChange={(e) => setStart(e.target.value)}
                className="mt-0.5 w-full rounded bg-gray-900 px-2 py-1.5 text-sm text-gray-100 outline-none ring-1 ring-white/10"
              />
            </label>
            <label className="text-[11px] text-gray-400">
              End date (UTC)
              <input
                type="date"
                value={end}
                onChange={(e) => setEnd(e.target.value)}
                className="mt-0.5 w-full rounded bg-gray-900 px-2 py-1.5 text-sm text-gray-100 outline-none ring-1 ring-white/10"
              />
            </label>
          </div>
          {rangeActive && (
            <button
              type="button"
              onClick={() => {
                setStart('');
                setEnd('');
                setStatus('');
              }}
              className="text-[11px] text-cyan-300 underline"
            >
              Clear date range
            </button>
          )}
          {rangeActive && rangeDays.length > 0 && (
            <label className="flex items-center gap-2 text-[12px] text-gray-200">
              <input type="checkbox" checked={dateScheme} onChange={(e) => setDateScheme(e.target.checked)} />
              View color scheme for each date
            </label>
          )}
          {rangeActive && dateScheme && rangeDays.length > 0 && (
            <ul className="space-y-1">
              {rangeDays.map((day, index) => (
                <li key={day} className="flex items-center gap-2 text-[11px] text-gray-200">
                  <span
                    className="inline-block h-2.5 w-2.5 rounded-sm"
                    style={{ background: DATE_SCHEME_COLORS[index % DATE_SCHEME_COLORS.length] }}
                  />
                  {dayLabel(day)}
                </li>
              ))}
            </ul>
          )}
          <p className="text-[11px] text-gray-500">
            The date range stays inactive until both dates are selected. A bright gold outline then marks the boxes imaged
            on those dates. View color scheme for each date paints each day in the range with its own color. Click a box to
            open its imaging times from 10 days before today through 20 days ahead. Past
            times are white. Upcoming times are yellow. Times are Pakistan time. Coordinate grid shows latitude and
            longitude lines, with the pointer coordinates under the cursor. Uncheck it to hide the grid.
          </p>
          {orbitNote && <p className="text-[11px] text-amber-200">{orbitNote}</p>}
          {(busy || (rangeActive && status)) && (
            <p className="flex items-start gap-2 text-[11px] text-amber-200">
              {busy && <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin" />}
              <span>{status}</span>
            </p>
          )}
          {!rangeActive && status && status !== 'Loading footprints' && (
            <p className="text-[11px] text-amber-200">{status}</p>
          )}
          {!rangeActive && status === 'Loading footprints' && (
            <p className="text-[11px] text-amber-200">{status}</p>
          )}
          {paths.length > 0 && (
            <p className="text-[11px] leading-relaxed text-gray-300">Paths in this range: {paths.join(', ')}</p>
          )}
        </div>
      </aside>
      <div className="relative min-h-0 flex-1">
        <ImageryMap
          footprints={footprints}
          coverage={coverage}
          highlighted={highlighted}
          selectedId={selectedId}
          gridOn={gridOn}
          datePaint={datePaint}
          onSelect={setSelectedId}
        />
        {selected && (
          <div className="absolute right-3 top-3 z-[800] w-[320px] max-w-[calc(100%-1.5rem)] rounded-lg border border-white/15 bg-gray-950/95 p-3 shadow-xl">
            <div className="mb-2 flex items-start justify-between gap-2">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-cyan-400">Imaging window</p>
                <p className="text-sm text-gray-100">
                  {group.family === 'landsat'
                    ? `Path/row ${selected.label}`
                    : group.family === 'sentinel1'
                      ? `Acquisition ${selected.label}`
                      : `Tile ${selected.label}`}
                </p>
                <p className="text-[11px] text-gray-400">
                  {selected.lat.toFixed(3)}°, {selected.lon.toFixed(3)}°
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="rounded p-1 text-gray-400 hover:bg-white/10 hover:text-white"
                aria-label="Close imaging window"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mb-2 text-[11px] text-gray-500">
              From 10 days before today through 20 days ahead. White times are past. Yellow times are still ahead.
              {group.family === 'landsat' ? ' Landsat 7 no longer acquires images.' : ''}
            </p>
            {eventNote && <p className="text-[12px] text-amber-100">{eventNote}</p>}
            <ul className="max-h-[50vh] space-y-1 overflow-y-auto">
              {events.map((event) => (
                <li key={`${event.sat}-${event.ms}`} className={`text-[12px] ${event.past ? 'text-white' : 'text-yellow-300'}`}>
                  {event.sat} · {whenLabel(event.ms)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
