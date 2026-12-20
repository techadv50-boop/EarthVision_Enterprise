import { useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { satelliteApi } from '@/services/api';
import ImageryMap from './ImageryMap';
import {
  IMAGERY_SATS,
  eachUtcDay,
  landsatCycleDay,
  landsatPathDay,
  loadLandsatFootprints,
  loadSentinelCoverage,
  loadSentinelFootprints,
  nextLandsatDays,
  utcDayMs,
  utcDayStamp,
  type CoveragePoly,
  type Footprint,
} from './imagery/footprints';
import { closestPassMs, footprintsImagedBetween, nextPassOver } from './imagery/schedule';
import { clockInZone } from './predict/time';
import { tleEpochMs, formatTleDate } from './predict/tleAge';

const ZONE = 'Asia/Karachi';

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
  const [satId, setSatId] = useState(IMAGERY_SATS[0].id);
  const sat = IMAGERY_SATS.find((item) => item.id === satId) ?? IMAGERY_SATS[0];
  const [start, setStart] = useState(todayUtc);
  const [end, setEnd] = useState(() => plusDays(todayUtc(), 0));
  const [footprints, setFootprints] = useState<Footprint[]>([]);
  const [coverage, setCoverage] = useState<CoveragePoly[]>([]);
  const [highlighted, setHighlighted] = useState<Set<string>>(new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tle, setTle] = useState<{ line1: string; line2: string } | null>(null);
  const [status, setStatus] = useState('Loading footprints');
  const [orbitNote, setOrbitNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [nextText, setNextText] = useState('');

  const selected = useMemo(
    () => footprints.find((item) => item.id === selectedId) ?? null,
    [footprints, selectedId],
  );

  useEffect(() => {
    let cancelled = false;
    setSelectedId(null);
    setHighlighted(new Set());
    setCoverage([]);
    setStatus('Loading footprints');
    const load =
      sat.family === 'landsat'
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
  }, [sat.family]);

  useEffect(() => {
    let cancelled = false;
    setTle(null);
    setOrbitNote('');
    satelliteApi
      .fetch(String(sat.norad))
      .then(({ data }) => {
        const hit = data.find((row) => row.line1 && row.line2) ?? data[0];
        if (!cancelled && hit?.line1 && hit?.line2) setTle({ line1: hit.line1, line2: hit.line2 });
        else if (!cancelled) setOrbitNote('No current orbit for this satellite.');
      })
      .catch(() => {
        if (!cancelled) setOrbitNote('Could not load the orbit for this satellite.');
      });
    return () => {
      cancelled = true;
    };
  }, [sat.norad]);

  useEffect(() => {
    if (!footprints.length || !start || !end) return;
    if (utcDayMs(end) < utcDayMs(start)) {
      setStatus('The end date must be on or after the start date.');
      return;
    }
    let cancelled = false;
    const run = async () => {
      setBusy(true);
      if (sat.family === 'landsat') {
        const days = new Set(eachUtcDay(start, end).map((day) => landsatCycleDay(utcDayMs(day))));
        const hot = new Set<string>();
        for (const item of footprints) {
          if (!item.imaged || item.day8 == null) continue;
          if (days.has(landsatPathDay(item.day8, Boolean(sat.landsat9)))) hot.add(item.id);
        }
        if (!cancelled) {
          setHighlighted(hot);
          setStatus(`${hot.size} scenes in the imaging area are covered in this date range.`);
          setBusy(false);
        }
        return;
      }
      if (!tle) {
        setBusy(false);
        return;
      }
      setStatus('Finding the tiles imaged in this date range');
      try {
        const hot = await footprintsImagedBetween(
          tle.line1,
          tle.line2,
          footprints,
          utcDayMs(start),
          utcDayMs(end) + 86_400_000 - 1000,
          290,
          (done) => {
            if (!cancelled) setStatus(`Finding the tiles imaged in this date range · ${Math.round(done * 100)}%`);
          },
        );
        if (!cancelled) {
          setHighlighted(hot);
          setStatus(`${hot.size} tiles in the imaging area are covered in this date range.`);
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
  }, [footprints, start, end, sat, tle]);

  useEffect(() => {
    if (!selected) {
      setNextText('');
      return;
    }
    if (!selected.imaged) {
      setNextText('The camera stays off over open ocean, so this box is not imaged.');
      return;
    }
    if (sat.family === 'landsat' && selected.day8 != null) {
      const days = nextLandsatDays(selected.day8, Boolean(sat.landsat9), Date.now(), 2);
      if (!tle) {
        setNextText(days[0] ? `Next imaged on ${days[0]} UTC. The orbit is still loading.` : 'No upcoming pass found.');
        return;
      }
      const lines = days.map((day) => {
        const ms = closestPassMs(tle.line1, tle.line2, selected.lon, selected.lat, utcDayMs(day), utcDayMs(day) + 86_400_000 - 1000, 120);
        return ms ? whenLabel(ms) : `${day} UTC`;
      });
      setNextText(lines.length ? `Next imaged ${lines[0]}${lines[1] ? `. Then ${lines[1]}` : ''}.` : 'No upcoming pass found.');
      return;
    }
    if (!tle) {
      setNextText('The orbit is still loading.');
      return;
    }
    const ms = nextPassOver(tle.line1, tle.line2, selected, Date.now(), 290, 16);
    setNextText(ms ? `Next imaged ${whenLabel(ms)}.` : 'No pass over this tile in the next 16 days.');
  }, [selected, sat, tle]);

  const tleDate = tle ? formatTleDate(tleEpochMs(tle.line1) ?? Date.now(), ZONE) : null;
  const paths = useMemo(() => {
    if (sat.family !== 'landsat') return [];
    const set = new Set<number>();
    for (const item of footprints) {
      if (highlighted.has(item.id) && item.path != null) set.add(item.path);
    }
    return [...set].sort((a, b) => a - b);
  }, [footprints, highlighted, sat.family]);

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside className="flex h-full w-[340px] max-w-[92vw] shrink-0 flex-col border-r border-white/10 bg-gray-950">
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
          <section>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-cyan-400">Imagery orbits</h2>
            <p className="text-[11px] leading-relaxed text-gray-400">
              Landsat 8 and Landsat 9 use the USGS WRS-2 scene boundaries. A red scene is one the Long Term Acquisition
              Plan schedules, and the scene edge is where that camera opens and closes. Sentinel-2A, Sentinel-2B and
              Sentinel-2C use the fixed tile grid. The red area is the Copernicus nominal swath, from the planned
              camera-on start to the camera-off end. Black is outside that swath.
            </p>
          </section>
          <label className="block text-[11px] text-gray-400">
            Satellite
            <select
              value={satId}
              onChange={(e) => setSatId(e.target.value)}
              className="mt-0.5 w-full rounded bg-gray-900 px-2 py-1.5 text-sm text-gray-100 outline-none ring-1 ring-white/10"
            >
              {IMAGERY_SATS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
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
          <p className="text-[11px] text-gray-500">
            Red is where the camera is open. Black is where it stays closed. A yellow outline marks the path, row, or tile
            imaged in this date range. Click a box to see when it is imaged next. Times are Pakistan time.
          </p>
          {tleDate && <p className="text-[11px] text-cyan-200">TLE date {tleDate}</p>}
          {orbitNote && <p className="text-[11px] text-amber-200">{orbitNote}</p>}
          {(busy || status) && (
            <p className="flex items-start gap-2 text-[11px] text-amber-200">
              {busy && <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin" />}
              <span>{status}</span>
            </p>
          )}
          {paths.length > 0 && (
            <p className="text-[11px] leading-relaxed text-gray-300">
              Paths in this range: {paths.join(', ')}
            </p>
          )}
          <section className="rounded bg-gray-900/80 px-3 py-2 ring-1 ring-white/10">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Selected box</h3>
            {!selected && <p className="mt-1 text-[12px] text-gray-500">Click a footprint on the map.</p>}
            {selected && (
              <div className="mt-1 space-y-1 text-[12px] text-gray-200">
                <p>
                  {sat.family === 'landsat' ? `Path/row ${selected.label}` : `Tile ${selected.label}`}
                </p>
                <p className="text-gray-400">
                  {selected.lat.toFixed(3)}°, {selected.lon.toFixed(3)}°
                </p>
                <p className="text-cyan-100">{nextText}</p>
              </div>
            )}
          </section>
        </div>
      </aside>
      <div className="relative min-h-0 flex-1">
        <ImageryMap
          footprints={footprints}
          coverage={coverage}
          highlighted={highlighted}
          selectedId={selectedId}
          onSelect={setSelectedId}
        />
      </div>
    </div>
  );
}
