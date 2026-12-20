import { useEffect, useMemo, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { satelliteApi } from '@/services/api';
import ImageryMap from './ImageryMap';
import {
  IMAGERY_GROUPS,
  eachUtcDay,
  landsatCycleDay,
  landsatPathDay,
  loadLandsatFootprints,
  loadSentinelCoverage,
  loadSentinelFootprints,
  utcDayMs,
  utcDayStamp,
  type CoveragePoly,
  type Footprint,
} from './imagery/footprints';
import { closestPassMs, footprintsImagedBetween, passesOverDays } from './imagery/schedule';
import { clockInZone } from './predict/time';

const ZONE = 'Asia/Karachi';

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

function whenLabel(ms: number): string {
  const day = new Intl.DateTimeFormat('en-GB', {
    timeZone: ZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(ms));
  return `${day} ${clockInZone(ms, ZONE, false, true)} PKT`;
}

export default function ImageryView() {
  const [groupId, setGroupId] = useState(IMAGERY_GROUPS[0].id);
  const group = IMAGERY_GROUPS.find((item) => item.id === groupId) ?? IMAGERY_GROUPS[0];
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [footprints, setFootprints] = useState<Footprint[]>([]);
  const [coverage, setCoverage] = useState<CoveragePoly[]>([]);
  const [highlighted, setHighlighted] = useState<Set<string>>(new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tles, setTles] = useState<Record<string, TlePair>>({});
  const [status, setStatus] = useState('Loading footprints');
  const [orbitNote, setOrbitNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [events, setEvents] = useState<ImagingEvent[]>([]);
  const [eventNote, setEventNote] = useState('');
  const [gridOn, setGridOn] = useState(true);

  const selected = useMemo(
    () => footprints.find((item) => item.id === selectedId) ?? null,
    [footprints, selectedId],
  );
  const rangeActive = Boolean(start && end);

  useEffect(() => {
    let cancelled = false;
    setSelectedId(null);
    setHighlighted(new Set());
    setCoverage([]);
    setStatus('Loading footprints');
    const load =
      group.family === 'landsat'
        ? loadLandsatFootprints().then((items) => ({ items, swath: [] as CoveragePoly[] }))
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
    let cancelled = false;
    setTles({});
    setOrbitNote('');
    Promise.all(
      group.sats.map((sat) =>
        satelliteApi.fetch(String(sat.norad)).then(({ data }) => {
          const hit = data.find((row) => row.line1 && row.line2) ?? data[0];
          return hit?.line1 && hit?.line2 ? ([sat.id, { line1: hit.line1, line2: hit.line2 }] as const) : null;
        }),
      ),
    )
      .then((rows) => {
        if (cancelled) return;
        const next: Record<string, TlePair> = {};
        for (const row of rows) {
          if (row) next[row[0]] = row[1];
        }
        setTles(next);
        if (Object.keys(next).length < group.sats.length) setOrbitNote('No current orbit for one or more satellites in this series.');
      })
      .catch(() => {
        if (!cancelled) setOrbitNote('Could not load the orbit for this satellite series.');
      });
    return () => {
      cancelled = true;
    };
  }, [group]);

  useEffect(() => {
    if (!rangeActive) {
      setHighlighted(new Set());
      setBusy(false);
      return;
    }
    if (!footprints.length) return;
    if (utcDayMs(end) < utcDayMs(start)) {
      setHighlighted(new Set());
      setStatus('The end date must be on or after the start date.');
      return;
    }
    let cancelled = false;
    const run = async () => {
      setBusy(true);
      if (group.family === 'landsat') {
        const days = new Set(eachUtcDay(start, end).map((day) => landsatCycleDay(utcDayMs(day))));
        const hot = new Set<string>();
        for (const item of footprints) {
          if (!item.imaged || item.day8 == null) continue;
          const flown = group.sats.some((sat) => days.has(landsatPathDay(item.day8 as number, Boolean(sat.landsat9))));
          if (flown) hot.add(item.id);
        }
        if (!cancelled) {
          setHighlighted(hot);
          setStatus(`${hot.size} scenes are imaged in this date range.`);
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
        const hot = new Set<string>();
        for (let i = 0; i < ready.length; i += 1) {
          const sat = ready[i];
          const tle = tles[sat.id];
          const found = await footprintsImagedBetween(
            tle.line1,
            tle.line2,
            footprints,
            utcDayMs(start),
            utcDayMs(end) + 86_400_000 - 1000,
            290,
            (done) => {
              if (!cancelled) {
                const overall = (i + done) / ready.length;
                setStatus(`Finding the tiles imaged in this date range · ${Math.round(overall * 100)}%`);
              }
            },
          );
          for (const id of found) hot.add(id);
          if (cancelled) return;
        }
        if (!cancelled) {
          setHighlighted(hot);
          setStatus(`${hot.size} tiles are imaged in this date range.`);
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
  }, [footprints, start, end, rangeActive, group, tles]);

  useEffect(() => {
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

    if (group.family === 'landsat' && selected.day8 != null) {
      for (const day of eachUtcDay(plusDays(today, -10), plusDays(today, 20))) {
        const cycle = landsatCycleDay(utcDayMs(day));
        for (const sat of group.sats) {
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
      const orbitsReady = group.sats.every((sat) => tles[sat.id]);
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
  }, [selected, group, tles]);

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
              Landsat 8 and Landsat 9 share the USGS WRS-2 scene grid. Sentinel-2A, Sentinel-2B and Sentinel-2C share the
              Sentinel-2 tile grid. Red outlines mark the boxes the camera images. Areas that are not imaged have no boxes,
              so the basemap stays visible. Boxes have no fill.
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
          <p className="text-[11px] text-gray-500">
            The date range stays inactive until both dates are selected. A yellow outline then marks the boxes imaged on
            those dates. Click a red box to open its imaging times from 10 days before today through 20 days ahead. Past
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
          onSelect={setSelectedId}
        />
        {selected && (
          <div className="absolute right-3 top-3 z-[800] w-[320px] max-w-[calc(100%-1.5rem)] rounded-lg border border-white/15 bg-gray-950/95 p-3 shadow-xl">
            <div className="mb-2 flex items-start justify-between gap-2">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-cyan-400">Imaging window</p>
                <p className="text-sm text-gray-100">
                  {group.family === 'landsat' ? `Path/row ${selected.label}` : `Tile ${selected.label}`}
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
