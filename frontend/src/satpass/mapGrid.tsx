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

/** Decimal degrees under the pointer, for example 21.6410° N, 69.6090° E. */
export function formatCursorDeg(lat: number, lon: number) {
  const latHem = lat >= 0 ? 'N' : 'S';
  const lonHem = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(4)}° ${latHem}, ${Math.abs(lon).toFixed(4)}° ${lonHem}`;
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
    html: `<div class="satpass-grid-label" style="display:inline-block;transform:translate(-50%,-50%);white-space:nowrap;pointer-events:none;color:${strong ? '#f8fafc' : '#e2e8f0'};font:600 10px Inter,sans-serif;line-height:14px;background:rgba(7,16,24,.92);border:1px solid rgba(226,232,240,.5);border-radius:3px;padding:0 4px">${text}</div>`,
  });
}

type Box = { x: number; y: number; w: number; h: number };

function overlaps(a: Box, b: Box) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** Panels and buttons that sit on the map. Labels must stay clear of these. */
function chromeBoxes(map: L.Map): Box[] {
  const container = map.getContainer();
  const parent = container.parentElement ?? container;
  const origin = container.getBoundingClientRect();
  const nodes = new Set<Element>([
    ...parent.querySelectorAll('.pointer-events-auto'),
    ...container.querySelectorAll('.leaflet-control'),
  ]);
  const boxes: Box[] = [];
  for (const el of nodes) {
    if (!(el instanceof HTMLElement) || el.closest('.leaflet-pane')) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 12 || rect.height < 12) continue;
    boxes.push({
      x: rect.left - origin.left - 6,
      y: rect.top - origin.top - 6,
      w: rect.width + 12,
      h: rect.height + 12,
    });
  }
  return boxes;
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
  const size = map.getSize();
  const blocked = chromeBoxes(map);
  const placed: Box[] = [];
  const labelRow = blocked
    .filter((box) => box.y < 64 && box.h < 90)
    .reduce((y, box) => Math.max(y, box.y + box.h + 2), 12);
  const labelCol = blocked
    .filter((box) => box.x < 80 && box.w < 90)
    .reduce((x, box) => Math.max(x, box.x + box.w + 2), 12);
  const line = (pts: [number, number][], major: boolean) =>
    L.polyline(pts, {
      pane: 'gridPane',
      color: '#e2e8f0',
      weight: major ? 1.25 : 0.7,
      opacity: major ? 0.72 : 0.38,
      interactive: false,
    });
  const addLabel = (lat: number, lon: number, text: string, strong: boolean) => {
    const pt = map.latLngToContainerPoint([lat, lon]);
    const box: Box = {
      x: pt.x - (text.length * 6.4 + 10) / 2,
      y: pt.y - 8,
      w: text.length * 6.4 + 10,
      h: 16,
    };
    if (box.x < 4 || box.y < 4 || box.x + box.w > size.x - 4 || box.y + box.h > size.y - 4) return false;
    if ([...blocked, ...placed].some((other) => overlaps(box, other))) return false;
    placed.push(box);
    group.addLayer(
      L.marker([lat, lon], {
        pane: 'gridPane',
        interactive: false,
        keyboard: false,
        icon: labelIcon(text, strong),
      }),
    );
    return true;
  };
  for (const lon of lons) {
    const major = gridIsMajor(lon, step);
    group.addLayer(line([[south, lon], [north, lon]], major));
    const text = formatGridDeg(lon, 'lon', step);
    const x = map.latLngToContainerPoint([0, lon]).x;
    const lat = map.containerPointToLatLng([x, labelRow]).lat;
    if (lat >= south && lat <= north) addLabel(lat, lon, text, major);
  }
  for (const lat of lats) {
    const major = gridIsMajor(lat, step);
    group.addLayer(line([[lat, west], [lat, east]], major));
    const text = formatGridDeg(lat, 'lat', step);
    const y = map.latLngToContainerPoint([lat, 0]).y;
    const lon = map.containerPointToLatLng([labelCol, y]).lng;
    if (lon < west || lon > east || addLabel(lat, lon, text, major)) continue;
    const hit = blocked.find((box) => box.x < labelCol + 40 && box.y < y && box.y + box.h > y);
    if (!hit) continue;
    const clear = map.containerPointToLatLng([hit.x + hit.w + 4, y]).lng;
    if (clear >= west && clear <= east) addLabel(lat, clear, text, major);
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
  let frame = 0;
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      paint();
    });
  };
  schedule();
  map.on('move', schedule);
  map.on('zoom', schedule);
  return () => {
    if (frame) cancelAnimationFrame(frame);
    map.off('move', schedule);
    map.off('zoom', schedule);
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

/** Decimal degrees just under the pointer. Grid already draws its own copy. */
export function CursorReadout({ map, active }: { map: L.Map | null; active: boolean }) {
  const [grid] = useGridOn();
  useEffect(() => {
    if (!map || !active || grid) return;
    const tip = document.createElement('div');
    tip.className = 'satpass-cursor-deg';
    tip.style.cssText =
      'position:absolute;z-index:1250;display:none;pointer-events:none;transform:translate(-50%, 8px);white-space:nowrap;border-radius:4px;background:rgba(3,7,18,0.94);padding:1px 6px;font:600 12px/1.35 ui-monospace,monospace;color:#fff;box-shadow:0 1px 4px #000;';
    const host = map.getContainer();
    host.appendChild(tip);
    const show = (event: L.LeafletMouseEvent) => {
      const target = event.originalEvent.target as HTMLElement | null;
      if (target?.closest?.('button, input, textarea, a, select')) {
        tip.style.display = 'none';
        return;
      }
      tip.style.display = 'block';
      tip.style.left = `${event.containerPoint.x}px`;
      tip.style.top = `${event.containerPoint.y}px`;
      tip.textContent = formatCursorDeg(event.latlng.lat, event.latlng.lng);
    };
    const hide = () => {
      tip.style.display = 'none';
    };
    map.on('mousemove', show);
    map.on('mouseout', hide);
    return () => {
      map.off('mousemove', show);
      map.off('mouseout', hide);
      tip.remove();
    };
  }, [map, active, grid]);
  return null;
}

export default function MapGrid({ map }: { map: L.Map | null }) {
  const [on] = useGridOn();
  useEffect(() => {
    if (!map || !on) return;
    return attachLeafletGrid(map);
  }, [map, on]);
  useEffect(() => {
    if (!map || !on) return;
    const tip = document.createElement('div');
    tip.className = 'satpass-cursor-deg';
    tip.style.cssText =
      'position:absolute;z-index:1250;display:none;pointer-events:none;transform:translate(-50%, 8px);white-space:nowrap;border-radius:4px;background:rgba(3,7,18,0.94);padding:1px 6px;font:600 12px/1.35 ui-monospace,monospace;color:#fff;box-shadow:0 1px 4px #000;';
    const host = map.getContainer();
    host.appendChild(tip);
    const show = (event: L.LeafletMouseEvent) => {
      const target = event.originalEvent.target as HTMLElement | null;
      if (target?.closest?.('button, input, textarea, a, select')) {
        tip.style.display = 'none';
        return;
      }
      tip.style.display = 'block';
      tip.style.left = `${event.containerPoint.x}px`;
      tip.style.top = `${event.containerPoint.y}px`;
      tip.textContent = formatCursorDeg(event.latlng.lat, event.latlng.lng);
    };
    const hide = () => {
      tip.style.display = 'none';
    };
    map.on('mousemove', show);
    map.on('mouseout', hide);
    return () => {
      map.off('mousemove', show);
      map.off('mouseout', hide);
      tip.remove();
    };
  }, [map, on]);
  return (
    <>
      <GridButton className="absolute left-14 top-2.5 z-[1100]" />
    </>
  );
}
