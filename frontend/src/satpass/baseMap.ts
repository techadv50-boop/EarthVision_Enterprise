import L from 'leaflet';
import { LANDMARKS } from './landmarks';

const OCEANS: { name: string; lat: number; lon: number }[] = [
  { name: 'NORTH PACIFIC OCEAN', lat: 25, lon: -160 },
  { name: 'SOUTH PACIFIC OCEAN', lat: -30, lon: -125 },
  { name: 'NORTH ATLANTIC OCEAN', lat: 32, lon: -42 },
  { name: 'SOUTH ATLANTIC OCEAN', lat: -30, lon: -18 },
  { name: 'INDIAN OCEAN', lat: -22, lon: 78 },
  { name: 'SOUTHERN OCEAN', lat: -62, lon: 40 },
  { name: 'ARCTIC OCEAN', lat: 80, lon: 0 },
];

function placeTransform(anchor: string, rise: string, dx = 0, dy = 0) {
  const x = anchor === 'east' ? `6px + ${dx}px` : anchor === 'west' ? `-100% - 6px + ${dx}px` : `-50% + ${dx}px`;
  const y = rise === 'north' ? `-100% - 4px + ${dy}px` : `-50% + ${dy}px`;
  return `translate(calc(${x}), calc(${y}))`;
}

function textIcon(
  text: string,
  style: string,
  rank = 8,
  anchor: 'center' | 'east' | 'west' = 'center',
  rise = '',
) {
  return L.divIcon({
    className: '',
    iconSize: [0, 0],
    html: `<div class="satpass-place" data-rank="${rank}" data-anchor="${anchor}" data-rise="${rise}" style="display:inline-block;position:absolute;transform:${placeTransform(anchor, rise)};white-space:nowrap;pointer-events:none;${style}">${text}</div>`,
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

function landmarkIcon(
  name: string,
  kind: 'city' | 'port' | 'station',
  rank: number,
  side?: 'east' | 'west',
  rise?: 'north',
) {
  const style =
    kind === 'port'
      ? 'color:#67e8f9;font:600 10px Inter,sans-serif;text-shadow:0 1px 2px #000'
      : kind === 'station'
        ? 'color:#fcd34d;font:600 10px Inter,sans-serif;text-shadow:0 1px 2px #000'
        : 'color:#fde68a;font:600 11px Inter,sans-serif;text-shadow:0 1px 2px #000';
  return textIcon(name, style, rank, side ?? 'center', rise ?? '');
}

function labelTransform(label: HTMLElement, dx = 0, dy = 0) {
  return placeTransform(label.dataset.anchor || 'center', label.dataset.rise || '', dx, dy);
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

const canvasByPane = new WeakMap<L.Map, Map<string, L.Canvas>>();

/** One canvas for a pane. Zoom then moves that picture instead of every outline. */
export function paneCanvas(map: L.Map, pane: string): L.Canvas {
  let panes = canvasByPane.get(map);
  if (!panes) {
    panes = new Map();
    canvasByPane.set(map, panes);
  }
  let renderer = panes.get(pane);
  if (!renderer) {
    renderer = L.canvas({ pane });
    const canvas = renderer as L.Canvas & {
      _ctx?: CanvasRenderingContext2D;
      _redraw?: () => void;
    };
    const redraw = canvas._redraw?.bind(canvas);
    canvas._redraw = () => {
      if (!canvas._ctx || !redraw) return;
      redraw();
    };
    panes.set(pane, renderer);
  }
  return renderer;
}

const landmarkControls = new WeakMap<L.Map, { layer: L.LayerGroup; paint: () => void }>();
const countryNameControls = new WeakMap<L.Map, { layer: L.LayerGroup; visible: boolean }>();

function countryNameControl(map: L.Map) {
  let control = countryNameControls.get(map);
  if (!control) {
    control = { layer: L.layerGroup(), visible: true };
    countryNameControls.set(map, control);
    control.layer.addTo(map);
  }
  return control;
}

/** Show or hide country names. Borders, oceans, and city names stay. */
export function setCountryNamesVisible(map: L.Map, visible: boolean) {
  const control = countryNameControl(map);
  control.visible = visible;
  if (visible) {
    if (!map.hasLayer(control.layer)) control.layer.addTo(map);
  } else if (map.hasLayer(control.layer)) {
    map.removeLayer(control.layer);
  }
  if (map.getContainer()?.isConnected) spreadMapLabels(map);
}

/** Show or hide the city names. Country names and borders stay. */
export function setLandmarksVisible(map: L.Map, visible: boolean) {
  const control = landmarkControls.get(map);
  if (!control) return;
  const { layer, paint } = control;
  if (visible) {
    if (!map.hasLayer(layer)) layer.addTo(map);
    paint();
  } else if (map.hasLayer(layer)) {
    map.removeLayer(layer);
  }
}

/** Cities from the wide view. A name appears once the map is close enough. */
export function addLandmarks(map: L.Map) {
  ensureBaseMapPanes(map);
  const layer = L.layerGroup().addTo(map);
  const items = LANDMARKS.map((mark) => ({
    mark,
    marker: L.marker([mark.lat, mark.lon], {
      pane: 'basemapLabelsPane',
      interactive: false,
      keyboard: false,
      icon: landmarkIcon(mark.name, mark.kind, mark.minZoom, mark.side, mark.rise),
    }).addTo(layer),
  }));
  const paint = () => {
    if (!map.getContainer()?.isConnected) return;
    const zoom = map.getZoom();
    for (const item of items) {
      const el = item.marker.getElement();
      if (!el) continue;
      el.style.display = zoom < item.mark.minZoom ? 'none' : '';
    }
    spreadMapLabels(map);
  };
  map.whenReady(() => {
    paint();
    window.requestAnimationFrame(paint);
  });
  landmarkControls.set(map, { layer, paint });
  map.on('zoomend', paint);
  map.on('unload', () => {
    map.off('zoomend', paint);
    landmarkControls.delete(map);
  });
  document.fonts?.ready.then(() => {
    if (map.getContainer()?.isConnected) paint();
  });
}

const LAND = { fillColor: '#1c2c3d', fillOpacity: 1, color: '#3d5670', weight: 0.8 };

/** Pakistan’s outline is parrot green. India’s outline is orange. Every other border stays gray. */
export function countryBoundaryStyle(name: string): L.PathOptions {
  if (name === 'Pakistan') return { ...LAND, color: '#39e61a', weight: 1.8 };
  if (name === 'India') return { ...LAND, color: '#ff8c00', weight: 1.8 };
  return LAND;
}

/** Offline Natural Earth countries + labels used by Track, Predict, and Who is overhead. */
export function addBaseMap(map: L.Map) {
  ensureBaseMapPanes(map);
  addLandmarks(map);
  fetch('/world-countries-110m.txt')
    .then((r) => r.json())
    .then((geo: GeoJSON.FeatureCollection) => {
      const countryName = (feature?: GeoJSON.Feature) =>
        String((feature?.properties as { NAME?: string } | null)?.NAME ?? '');
      const land = paneCanvas(map, 'basemapPane');
      L.geoJSON(geo, {
        pane: 'basemapPane',
        renderer: land,
        interactive: false,
        style: () => ({ ...LAND }),
      } as L.GeoJSONOptions).addTo(map);
      const outlined = geo.features.filter((feature) => {
        const name = countryName(feature);
        return name === 'Pakistan' || name === 'India';
      });
      const outlines: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: outlined };
      L.geoJSON(
        outlines,
        {
          pane: 'basemapPane',
          renderer: land,
          interactive: false,
          style: (feature) => ({ ...countryBoundaryStyle(countryName(feature)), fillOpacity: 0 }),
        } as L.GeoJSONOptions,
      ).addTo(map);

      const names = countryNameControl(map);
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
        }).addTo(names.layer);
      }
      if (!names.visible && map.hasLayer(names.layer)) map.removeLayer(names.layer);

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

/** Mainland and islands of Pakistan and India, west to east and south to north. */
export const INDIA_PAKISTAN_BOUNDS = L.latLngBounds([6.4, 60.5], [37.5, 97.6]);

/** Frame both countries. Returns false when the map has not been given a size yet. */
export function frameIndiaPakistan(map: L.Map): boolean {
  map.invalidateSize();
  const size = map.getSize();
  if (size.x < 80 || size.y < 80) return false;
  map.fitBounds(INDIA_PAKISTAN_BOUNDS, { padding: [16, 16], maxZoom: 6, animate: false });
  return true;
}

export function createSatPassMap(container: HTMLElement, options?: L.MapOptions): L.Map {
  const map = L.map(container, {
    crs: L.CRS.EPSG4326,
    center: [22, 79],
    zoom: 4,
    minZoom: 0,
    maxZoom: 8,
    worldCopyJump: false,
    attributionControl: false,
    maxBounds: [
      [-90, -180],
      [90, 180],
    ],
    maxBoundsViscosity: 1,
    ...options,
  });
  ensureBaseMapPanes(map);
  let framed = false;
  const frame = () => {
    if (framed) return;
    framed = frameIndiaPakistan(map);
  };
  map.whenReady(() => {
    frame();
    window.setTimeout(frame, 60);
    window.setTimeout(frame, 240);
  });
  return map;
}
