import L from 'leaflet';
import { LANDMARKS } from './landmarks';
import { portsAreOn, subscribePorts } from './portsLayer';

const OCEANS: { name: string; lat: number; lon: number }[] = [
  { name: 'NORTH PACIFIC OCEAN', lat: 25, lon: -160 },
  { name: 'SOUTH PACIFIC OCEAN', lat: -30, lon: -125 },
  { name: 'NORTH ATLANTIC OCEAN', lat: 32, lon: -42 },
  { name: 'SOUTH ATLANTIC OCEAN', lat: -30, lon: -18 },
  { name: 'INDIAN OCEAN', lat: -22, lon: 78 },
  { name: 'SOUTHERN OCEAN', lat: -62, lon: 40 },
  { name: 'ARCTIC OCEAN', lat: 80, lon: 0 },
];

function textIcon(text: string, style: string, rank = 8, anchor: 'center' | 'side' = 'center') {
  const transform = anchor === 'side' ? 'translate(8px,-50%)' : 'translate(-50%,-50%)';
  return L.divIcon({
    className: '',
    iconSize: [0, 0],
    html: `<div class="satpass-place" data-rank="${rank}" data-anchor="${anchor}" style="display:inline-block;position:absolute;transform:${transform};white-space:nowrap;pointer-events:none;${style}">${text}</div>`,
  });
}

/** A mark whose center is the coordinate. The name beside it can move; this dot does not. */
function placeDot(kind: 'port' | 'station') {
  const shape =
    kind === 'port'
      ? 'border-radius:50%;background:#67e8f9'
      : 'border-radius:1px;background:#fbbf24;transform:translate(-50%,-50%) rotate(45deg);margin:0';
  const box = kind === 'port' ? 'margin:-4px 0 0 -4px' : 'margin:0';
  return L.divIcon({
    className: '',
    iconSize: [0, 0],
    html: `<div style="position:absolute;width:8px;height:8px;box-sizing:border-box;border:1px solid #041018;pointer-events:none;${box};${shape}"></div>`,
  });
}

/** Keep country fills under tracks even when the GeoJSON arrives late. */
export function ensureBaseMapPanes(map: L.Map) {
  if (!map.getPane('basemapPane')) {
    const pane = map.createPane('basemapPane');
    pane.style.zIndex = '250';
    pane.style.pointerEvents = 'none';
  }
  if (!map.getPane('basemapLabelsPane')) {
    const pane = map.createPane('basemapLabelsPane');
    pane.style.zIndex = '260';
    pane.style.pointerEvents = 'none';
  }
  const overlay = map.getPane('overlayPane');
  if (overlay) overlay.style.zIndex = '450';
  const marker = map.getPane('markerPane');
  if (marker) marker.style.zIndex = '600';
}

function landmarkIcon(name: string, kind: 'city' | 'port' | 'station', rank: number) {
  const style =
    kind === 'port'
      ? 'color:#67e8f9;font:600 10px Inter,sans-serif;text-shadow:0 1px 2px #000'
      : kind === 'station'
        ? 'color:#fcd34d;font:600 10px Inter,sans-serif;text-shadow:0 1px 2px #000'
        : 'color:#fde68a;font:600 11px Inter,sans-serif;text-shadow:0 1px 2px #000';
  return textIcon(name, style, rank, kind === 'city' ? 'center' : 'side');
}

function labelTransform(label: HTMLElement, dx = 0, dy = 0) {
  if (label.dataset.anchor === 'side') return `translate(calc(8px + ${dx}px), calc(-50% + ${dy}px))`;
  return `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
}

const LABEL_SHIFTS: [number, number][] = [
  [0, 0],
  [0, -16],
  [0, 16],
  [0, -32],
  [0, 32],
  [14, -16],
  [-14, -16],
  [14, 16],
  [-14, 16],
  [0, -48],
  [0, 48],
  [28, -8],
  [-28, -8],
  [28, 20],
  [-28, 20],
];

function boxesOverlap(a: DOMRect, b: DOMRect) {
  return a.left < b.right + 3 && a.right + 3 > b.left && a.top < b.bottom + 3 && a.bottom + 3 > b.top;
}

/** Move a name off any name already placed. The more important name keeps its point. */
function spreadMapLabels(map: L.Map) {
  const pane = map.getPane('basemapLabelsPane');
  if (!pane) return;
  const labels = [...pane.querySelectorAll('.satpass-place')] as HTMLElement[];
  for (const label of labels) {
    label.style.transform = labelTransform(label);
    if (Number(label.dataset.rank ?? 9) >= 8 && label.parentElement) label.parentElement.style.display = '';
  }
  const visible = labels.filter((label) => (label.parentElement as HTMLElement | null)?.style.display !== 'none');
  visible.sort(
    (a, b) =>
      Number(a.dataset.rank ?? 9) - Number(b.dataset.rank ?? 9) ||
      (a.textContent?.length ?? 0) - (b.textContent?.length ?? 0),
  );
  const taken: DOMRect[] = [];
  for (const label of visible) {
    let fitted = false;
    for (const [dx, dy] of LABEL_SHIFTS) {
      label.style.transform = labelTransform(label, dx, dy);
      const box = label.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) continue;
      if (taken.some((other) => boxesOverlap(box, other))) continue;
      taken.push(box);
      fitted = true;
      break;
    }
    if (!fitted && label.parentElement) label.parentElement.style.display = 'none';
  }
}

function portCovers(mark: { lat: number; lon: number; kind: 'city' | 'port' | 'station' }, zoom: number) {
  if (mark.kind !== 'city' || zoom < 4) return false;
  return LANDMARKS.some(
    (port) =>
      port.kind === 'port' && Math.abs(port.lat - mark.lat) < 1.1 && Math.abs(port.lon - mark.lon) < 1.1,
  );
}

/** Cities from the wide view. Ports replace a nearby city once the coastline is close. */
export function addLandmarks(map: L.Map) {
  ensureBaseMapPanes(map);
  const layer = L.layerGroup().addTo(map);
  const items = LANDMARKS.map((mark) => ({
    mark,
    dot:
      mark.kind === 'city'
        ? null
        : L.marker([mark.lat, mark.lon], {
            pane: 'basemapLabelsPane',
            interactive: false,
            keyboard: false,
            icon: placeDot(mark.kind),
          }).addTo(layer),
    marker: L.marker([mark.lat, mark.lon], {
      pane: 'basemapLabelsPane',
      interactive: false,
      keyboard: false,
      icon: landmarkIcon(mark.name, mark.kind, mark.minZoom),
    }).addTo(layer),
  }));
  const paint = () => {
    if (!map.getContainer()?.isConnected) return;
    const zoom = map.getZoom();
    const showPorts = portsAreOn();
    for (const item of items) {
      const el = item.marker.getElement();
      if (!el) continue;
      const hidden =
        (item.mark.kind === 'port' && !showPorts) || zoom < item.mark.minZoom || (showPorts && portCovers(item.mark, zoom));
      el.style.display = hidden ? 'none' : '';
      const dot = item.dot?.getElement();
      if (dot) dot.style.display = hidden ? 'none' : '';
    }
    spreadMapLabels(map);
  };
  map.whenReady(() => {
    paint();
    window.requestAnimationFrame(paint);
  });
  map.on('zoomend', paint);
  const stopPorts = subscribePorts(paint);
  map.on('unload', () => {
    stopPorts();
    map.off('zoomend', paint);
  });
  document.fonts?.ready.then(() => {
    if (map.getContainer()?.isConnected) paint();
  });
}

/** Offline Natural Earth countries + labels used by Track, Predict, and Who is overhead. */
export function addBaseMap(map: L.Map) {
  ensureBaseMapPanes(map);
  addLandmarks(map);
  fetch('/world-countries-110m.txt')
    .then((r) => r.json())
    .then((geo: GeoJSON.FeatureCollection) => {
      L.geoJSON(geo, {
        pane: 'basemapPane',
        interactive: false,
        style: {
          color: '#3d5670',
          weight: 0.8,
          fillColor: '#1c2c3d',
          fillOpacity: 1,
        },
      }).addTo(map);

      for (const f of geo.features) {
        const p = (f.properties || {}) as Record<string, unknown>;
        const rank = Number(p.LABELRANK);
        const lon = Number(p.LABEL_X);
        const lat = Number(p.LABEL_Y);
        const name = String(p.NAME ?? '');
        if (!name || Number.isNaN(lon) || Number.isNaN(lat) || rank > 2) continue;
        L.marker([lat, lon], {
          pane: 'basemapLabelsPane',
          interactive: false,
          keyboard: false,
          icon: textIcon(
            name.toUpperCase(),
            'color:#c7d4e0;font:600 10px Inter,sans-serif;letter-spacing:0.5px;text-shadow:0 1px 2px #000',
          ),
        }).addTo(map);
      }

      for (const o of OCEANS) {
        L.marker([o.lat, o.lon], {
          pane: 'basemapLabelsPane',
          interactive: false,
          keyboard: false,
          icon: textIcon(
            o.name,
            'color:#5b86ad;font:italic 500 11px Inter,sans-serif;letter-spacing:1px;opacity:0.8',
            9,
          ),
        }).addTo(map);
      }
      spreadMapLabels(map);
    })
    .catch(() => undefined);
}

export function createSatPassMap(container: HTMLElement): L.Map {
  const map = L.map(container, {
    crs: L.CRS.EPSG4326,
    center: [20, 0],
    zoom: 2,
    minZoom: 0,
    maxZoom: 8,
    worldCopyJump: false,
    attributionControl: false,
    maxBounds: [
      [-90, -180],
      [90, 180],
    ],
    maxBoundsViscosity: 1,
  });
  ensureBaseMapPanes(map);
  return map;
}
