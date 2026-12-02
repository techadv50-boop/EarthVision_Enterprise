import { useEffect, useState } from 'react';
import L from 'leaflet';
import { ensureBaseMapPanes } from './baseMap';

const STEPS = [30, 15, 10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05];

let gridOn = false;
const listeners = new Set<(on: boolean) => void>();

export function useGridOn() {
  const [on, setOn] = useState(gridOn);
  useEffect(() => {
    const hear = (next: boolean) => setOn(next);
    listeners.add(hear);
    return () => {
      listeners.delete(hear);
    };
  }, []);
  const toggle = () => {
    gridOn = !gridOn;
    listeners.forEach((hear) => hear(gridOn));
  };
  return [on, toggle] as const;
}

export function gridStep(span: number) {
  const target = Math.max(span, 0.05) / 6;
  for (const step of STEPS) {
    if (step <= target * 1.35) return step;
  }
  return STEPS[STEPS.length - 1];
}

export function gridTicks(min: number, max: number, step: number) {
  const start = Math.ceil((min - 1e-8) / step) * step;
  const out: number[] = [];
  for (let value = start; value <= max + 1e-8 && out.length < 24; value += step) {
    out.push(Number((Math.round(value / step) * step).toFixed(4)));
  }
  return out;
}

export function gridIsMajor(value: number, step: number) {
  const coarse = step >= 10 ? 30 : step * 5;
  return Math.abs(value / coarse - Math.round(value / coarse)) < 1e-6;
}

export function formatGridDeg(value: number, axis: 'lat' | 'lon', step: number) {
  const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  const abs = Math.abs(value).toFixed(digits);
  if (Math.abs(value) < step / 4) return '0°';
  if (axis === 'lat') return `${abs}°${value > 0 ? 'N' : 'S'}`;
  return `${abs}°${value > 0 ? 'E' : 'W'}`;
}

function labelIcon(text: string, strong: boolean) {
  return L.divIcon({
    className: '',
    iconSize: [0, 0],
    html: `<div style="transform:translate(-50%,-50%);white-space:nowrap;pointer-events:none;color:${strong ? '#f8fafc' : '#cbd5e1'};font:600 10px Inter,sans-serif;text-shadow:0 1px 2px #000,0 0 2px #000">${text}</div>`,
  });
}

function paintGrid(map: L.Map, group: L.LayerGroup) {
  group.clearLayers();
  const bounds = map.getBounds();
  const south = Math.max(-80, bounds.getSouth());
  const north = Math.min(80, bounds.getNorth());
  const west = Math.max(-180, bounds.getWest());
  const east = Math.min(180, bounds.getEast());
  if (!(north > south) || !(east > west)) return;
  const step = gridStep(Math.max(east - west, north - south));
  const lons = gridTicks(west, east, step);
  const lats = gridTicks(south, north, step);
  const line = (pts: [number, number][], major: boolean) =>
    L.polyline(pts, {
      pane: 'gridPane',
      color: '#e2e8f0',
      weight: major ? 1.25 : 0.7,
      opacity: major ? 0.72 : 0.38,
      interactive: false,
    });
  for (const lon of lons) {
    const major = gridIsMajor(lon, step);
    group.addLayer(line([[south, lon], [north, lon]], major));
    group.addLayer(
      L.marker([north - (north - south) * 0.06, lon], {
        pane: 'gridPane',
        interactive: false,
        keyboard: false,
        icon: labelIcon(formatGridDeg(lon, 'lon', step), major),
      }),
    );
  }
  for (const lat of lats) {
    const major = gridIsMajor(lat, step);
    group.addLayer(line([[lat, west], [lat, east]], major));
    group.addLayer(
      L.marker([lat, west + (east - west) * 0.04], {
        pane: 'gridPane',
        interactive: false,
        keyboard: false,
        icon: labelIcon(formatGridDeg(lat, 'lat', step), major),
      }),
    );
  }
}

export function attachLeafletGrid(map: L.Map) {
  ensureBaseMapPanes(map);
  if (!map.getPane('gridPane')) {
    const pane = map.createPane('gridPane');
    pane.style.zIndex = '270';
    pane.style.pointerEvents = 'none';
  }
  const group = L.layerGroup().addTo(map);
  const paint = () => {
    if (!map.getContainer()?.isConnected) return;
    paintGrid(map, group);
  };
  paint();
  map.on('moveend', paint);
  map.on('zoomend', paint);
  return () => {
    map.off('moveend', paint);
    map.off('zoomend', paint);
    map.removeLayer(group);
  };
}

export function GridButton({ className }: { className: string }) {
  const [on, toggle] = useGridOn();
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={on ? 'Hide grid' : 'Show grid'}
      title={on ? 'Hide the lat/lon grid' : 'Show the lat/lon grid'}
      onClick={toggle}
      className={`pointer-events-auto rounded px-2 py-1 text-[11px] font-semibold ring-1 ${
        on ? 'bg-cyan-600 text-white ring-cyan-400' : 'bg-gray-950/90 text-gray-200 ring-white/15 hover:bg-gray-900'
      } ${className}`}
    >
      Grid
    </button>
  );
}

export default function MapGrid({ map }: { map: L.Map | null }) {
  const [on] = useGridOn();
  useEffect(() => {
    if (!map || !on) return;
    return attachLeafletGrid(map);
  }, [map, on]);
  return <GridButton className="absolute left-14 top-2.5 z-[1100]" />;
}
