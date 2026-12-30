import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  addBaseMap,
  createSatPassMap,
  frameIndiaPakistan,
  INDIA_PAKISTAN_BOUNDS,
  paneCanvas,
  setCountryNamesVisible,
  setLandmarksVisible,
} from './baseMap';
import MapGrid, { CursorReadout } from './mapGrid';
import MapMeasureTools from './MapMeasureTools';
import MapNotesLayer, { type MapNote } from './mapNotes';
import { AOI_COLORS, type PassRow, type PredictResult, type PredictTarget } from './predict/types';
import { formatPassPopup, leafletDashArray, passPaintColor } from './predict/catalog';
import { clockInZone, durationLabel, formatInZone, formatUtc } from './predict/time';
import { libraryFeatureId, targetFromLatLon } from './predict/places';
import { targetFromGeometry, trackAsDisplayed } from './predict/passes';
import { headingAlongTrack, pointAlongTrack, projectOntoTrack } from './passLabels';
import { accountSessionKey } from './sharedDrawings';

export type AoiDrawMode = 'off' | 'point' | 'polygon' | 'rectangle' | 'circle';

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] || ch);
}

function ringCenter(coords: number[][]): [number, number] | null {
  let lon = 0;
  let lat = 0;
  let count = 0;
  coords.forEach(([x, y], index) => {
    const closing = index === coords.length - 1 && x === coords[0]?.[0] && y === coords[0]?.[1];
    if (closing || !Number.isFinite(x) || !Number.isFinite(y)) return;
    lon += x;
    lat += y;
    count += 1;
  });
  return count ? [lat / count, lon / count] : null;
}

/** [lat, lon] inside the area, where its text is drawn. */
function areaLabelPoint(geometry: GeoJSON.Geometry): [number, number] | null {
  if (geometry.type === 'Point') return [geometry.coordinates[1], geometry.coordinates[0]];
  if (geometry.type === 'LineString') return ringCenter(geometry.coordinates);
  if (geometry.type === 'Polygon') return ringCenter(geometry.coordinates[0] || []);
  if (geometry.type === 'MultiPolygon') return ringCenter(geometry.coordinates[0]?.[0] || []);
  if (geometry.type === 'GeometryCollection') {
    for (const part of geometry.geometries) {
      const at = areaLabelPoint(part);
      if (at) return at;
    }
  }
  return null;
}

function areaTextIcon(text: string, color: string) {
  return L.divIcon({
    className: '',
    iconSize: [0, 0],
    html: `<div style="position:absolute;left:0;top:0;width:8px;height:8px;margin:-4px 0 0 -4px;border-radius:50%;background:${color};border:1px solid #041018;pointer-events:none"></div><div style="position:absolute;left:0;top:0;transform:translate(-50%,-18px);white-space:nowrap;pointer-events:none;color:#f8fafc;font:600 12px Inter,sans-serif;text-shadow:0 1px 2px #000,0 0 2px #000">${escapeHtml(text)}</div>`,
  });
}

interface Props {
  targets?: PredictTarget[];
  result: PredictResult | null;
  hiddenSats: Set<string>;
  hiddenPasses: Set<string>;
  showLabels: boolean;
  showTarget: boolean;
  /** City names. Country names stay either way. */
  showLandmarks?: boolean;
  /** Country names such as Pakistan and India. Borders stay either way. */
  showCountryNames?: boolean;
  /** Satellite ids whose swath corridor is drawn. Empty shows the ground track only. */
  swathOn?: Set<string>;
  /** Satellite ids whose clock labels are hidden. */
  timeHidden?: Set<string>;
  timeZone: string;
  aoiDraw?: AoiDrawMode;
  bufferKm?: number;
  aoiName?: string;
  libraryGeojson?: GeoJSON.FeatureCollection | null;
  selectedFeatureIds?: Set<string>;
  showLibrary?: boolean;
  onLibraryFeatureClick?: (id: string) => void;
  adminGeojson?: GeoJSON.FeatureCollection | null;
  onAdminAoi?: (feature: GeoJSON.Feature) => void;
  onCursor?: (text: string) => void;
  onAoiDrawn?: (target: PredictTarget) => void;
  onAoiCancel?: () => void;
  notes?: MapNote[];
  onNotes?: (notes: MapNote[]) => void;
  /** Add-on. Off keeps the full pole-to-pole ground track. */
  aoiPassesOnly?: boolean;
  /** False while another SatPass tab is open, so this map can stay in memory. */
  active?: boolean;
  /** False while the pass report covers the map. The zoom stays put. */
  shown?: boolean;
  /** Chosen swath and track colors, keyed by pass id. */
  passColors?: Record<string, string>;
  onPassColor?: (passId: string, color: string) => void;
  /** The event window is hidden. Marks already on the map stay. */
  chromeHidden?: boolean;
  /** The sidebar is hidden, so the map box changes width. */
  sidebarHidden?: boolean;
  onHideEvent?: () => void;
  /** Dark or colored edge around satellite names and pass times. */
  wordOutline?: boolean;
  outlineColor?: string;
}

function rectanglePolygon(a: L.LatLng, b: L.LatLng): GeoJSON.Polygon | null {
  const west = Math.min(a.lng, b.lng);
  const east = Math.max(a.lng, b.lng);
  const south = Math.min(a.lat, b.lat);
  const north = Math.max(a.lat, b.lat);
  if (east - west < 0.001 && north - south < 0.001) return null;
  return {
    type: 'Polygon',
    coordinates: [
      [
        [west, south],
        [east, south],
        [east, north],
        [west, north],
        [west, south],
      ],
    ],
  };
}

/** Circle in map degrees, so it stays round on the equirectangular screen. */
function mapCirclePolygon(center: L.LatLng, edge: L.LatLng): GeoJSON.Polygon | null {
  const radius = Math.hypot(edge.lat - center.lat, edge.lng - center.lng);
  if (radius < 0.002) return null;
  const ring: [number, number][] = [];
  const steps = 64;
  for (let i = 0; i <= steps; i += 1) {
    const theta = (i / steps) * Math.PI * 2;
    ring.push([center.lng + radius * Math.sin(theta), center.lat + radius * Math.cos(theta)]);
  }
  return { type: 'Polygon', coordinates: [ring] };
}

function ringFromLatLngs(pts: L.LatLng[]): GeoJSON.Polygon {
  const ring: [number, number][] = pts.map((p) => [p.lng, p.lat]);
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first && last && (first[0] !== last[0] || first[1] !== last[1])) ring.push([first[0], first[1]]);
  return { type: 'Polygon', coordinates: [ring] };
}

function sampleAtTime<T extends { utcMs: number }>(samples: T[], ms: number): T {
  let best = samples[0];
  let bestGap = Infinity;
  for (const sample of samples) {
    const gap = Math.abs(sample.utcMs - ms);
    if (gap < bestGap) {
      best = sample;
      bestGap = gap;
    }
  }
  return best;
}

function cssColor(value: string, fallback: string) {
  return /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : fallback;
}

const LABEL_EDITS_KEY = 'satpass.predict.labels';

type LabelSpot = {
  lat: number;
  lon: number;
  text?: string;
  color?: string;
  size?: number;
  outline?: boolean;
  outlineColor?: string;
};

function clampLabelSize(value: number | undefined, fallback: number) {
  const n = value == null ? fallback : value;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(32, Math.max(8, Math.round(n)));
}

function readLabelEdits(): Map<string, LabelSpot> {
  try {
    const raw = sessionStorage.getItem(accountSessionKey(LABEL_EDITS_KEY));
    if (!raw) return new Map();
    const parsed = JSON.parse(raw) as Record<string, LabelSpot>;
    const spots = new Map<string, LabelSpot>();
    for (const [key, value] of Object.entries(parsed)) {
      if (!value || !Number.isFinite(value.lat) || !Number.isFinite(value.lon)) continue;
      spots.set(key, value);
    }
    return spots;
  } catch {
    return new Map();
  }
}

function writeLabelEdits(spots: Map<string, LabelSpot>) {
  const stored: Record<string, LabelSpot> = {};
  spots.forEach((value, key) => {
    stored[key] = value;
  });
  try {
    sessionStorage.setItem(accountSessionKey(LABEL_EDITS_KEY), JSON.stringify(stored));
  } catch {
    /* The browser refused the write. The labels still stay for this visit. */
  }
}

function haloShadow(px: number, outline: boolean, outlineColor: string, rings = 0) {
  if (!outline) return '0 1px 2px #000,0 0 2px #000';
  const ink = cssColor(outlineColor, '#041018');
  const radius = rings > 0 ? rings : Math.max(2, Math.round(px / 5));
  const parts: string[] = [];
  for (let ring = 1; ring <= radius; ring += 1) {
    parts.push(
      `${ring}px 0 0 ${ink}`,
      `-${ring}px 0 0 ${ink}`,
      `0 ${ring}px 0 ${ink}`,
      `0 -${ring}px 0 ${ink}`,
      `${ring}px ${ring}px 0 ${ink}`,
      `${ring}px -${ring}px 0 ${ink}`,
      `-${ring}px ${ring}px 0 ${ink}`,
      `-${ring}px -${ring}px 0 ${ink}`,
    );
  }
  return parts.join(',');
}

function wordEdge(px: number, outline: boolean, outlineColor: string, rings = 0) {
  return `text-shadow:${haloShadow(px, outline, outlineColor, rings)}`;
}

function withoutPassTag(value: string) {
  return value.replace(/ P\d+$/, '').trim();
}

function passLabelIcon(
  text: string,
  angle: number,
  color: string,
  size: number,
  outline: boolean,
  outlineColor: string,
  kind: 'name' | 'time',
) {
  const words = kind === 'name' ? withoutPassTag(text) : text;
  const safe = escapeHtml(words);
  const paint = cssColor(color, kind === 'name' ? '#f8fafc' : '#38bdf8');
  const px = clampLabelSize(size, kind === 'name' ? 13 : 12);
  const pad = outline ? Math.max(4, Math.round(px / 4)) : 0;
  const height = px + (kind === 'name' ? 10 : 8) + pad * 2;
  const width = Math.max(kind === 'name' ? 88 : 108, Math.ceil(words.length * px * (kind === 'name' ? 0.64 : 0.62)) + 16 + pad * 2);
  const title = kind === 'name'
    ? 'Drag along the pass. Click to edit the name, color, and size.'
    : 'Drag along the pass. Click to edit the time, color, and size.';
  const edge = wordEdge(px, outline, outlineColor, kind === 'name' ? 1 : 0);
  return L.divIcon({
    className: '',
    iconSize: [width, height],
    iconAnchor: [Math.round(width / 2), Math.round(height / 2)],
    html: `<div data-pass-label title="${title}" style="width:${width}px;height:${height}px;display:flex;align-items:center;justify-content:center;transform:rotate(${angle.toFixed(1)}deg);transform-origin:center;cursor:grab;background:transparent;color:${paint};-webkit-text-fill-color:${paint};font:${kind === 'name' ? 700 : 600} ${px}px Inter,sans-serif;letter-spacing:0.2px;${edge};white-space:nowrap">${safe}</div>`,
  });
}

function drawnGeoJSON(data: GeoJSON.GeoJsonObject, options: L.GeoJSONOptions & { renderer: L.Renderer }) {
  return L.geoJSON(data, options as L.GeoJSONOptions);
}

function geometrySig(geometry: GeoJSON.Geometry): string {
  const coords = 'coordinates' in geometry ? geometry.coordinates : [];
  let count = 0;
  let first = '';
  const walk = (value: unknown) => {
    if (!Array.isArray(value)) return;
    if (typeof value[0] === 'number') {
      count += 1;
      if (!first) first = `${value[0]},${value[1]}`;
      return;
    }
    for (const item of value) walk(item);
  };
  walk(coords);
  return `${geometry.type}:${count}:${first}`;
}

function thinList<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const last = items.length - 1;
  const step = Math.ceil(last / (max - 1));
  const out: T[] = [];
  for (let i = 0; i < last; i += step) out.push(items[i]);
  out.push(items[last]);
  return out;
}

/** Keep a long swath from turning into tens of thousands of corners. */
function thinDrawnGeometry(geometry: GeoJSON.Geometry): GeoJSON.Geometry {
  if (geometry.type === 'Polygon') {
    return { ...geometry, coordinates: geometry.coordinates.map((ring) => thinList(ring, 720)) };
  }
  if (geometry.type === 'MultiPolygon') {
    return {
      ...geometry,
      coordinates: geometry.coordinates.map((poly) => poly.map((ring) => thinList(ring, 720))),
    };
  }
  if (geometry.type === 'GeometryCollection') {
    return { ...geometry, geometries: geometry.geometries.map((item) => thinDrawnGeometry(item)) };
  }
  return geometry;
}

function splitLon(samples: { lat: number; lon: number }[]) {
  const segs: { lat: number; lon: number }[][] = [];
  let cur: { lat: number; lon: number }[] = [];
  let prev: number | null = null;
  for (const s of samples) {
    if (prev !== null && Math.abs(s.lon - prev) > 180) {
      if (cur.length) segs.push(cur);
      cur = [];
    }
    cur.push(s);
    prev = s.lon;
  }
  if (cur.length) segs.push(cur);
  return segs;
}

function popupHtml(pass: PassRow | undefined, timeZone: string, fallback: string): string {
  if (!pass) return fallback;
  return formatPassPopup(pass, timeZone, {
    zone: formatInZone,
    utc: formatUtc,
    duration: durationLabel,
  });
}

export default function PredictMap({
  targets = [],
  result,
  hiddenSats,
  hiddenPasses,
  showLabels,
  showTarget,
  showLandmarks = true,
  showCountryNames = true,
  swathOn,
  timeHidden,
  timeZone,
  aoiDraw = 'off',
  bufferKm = 20,
  aoiName = '',
  libraryGeojson = null,
  selectedFeatureIds,
  showLibrary = false,
  onLibraryFeatureClick,
  adminGeojson = null,
  onAdminAoi,
  onCursor,
  onAoiDrawn,
  onAoiCancel,
  aoiPassesOnly = false,
  notes = [],
  onNotes,
  active = true,
  shown = true,
  passColors,
  onPassColor,
  chromeHidden = false,
  sidebarHidden = false,
  onHideEvent,
  wordOutline = true,
  outlineColor = '#041018',
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const overlayRef = useRef<L.LayerGroup | null>(null);
  const fittedKeyRef = useRef<string>('');
  const pendingFitRef = useRef<(() => void) | null>(null);
  const openedRef = useRef(false);
  const adminFitRef = useRef<GeoJSON.FeatureCollection | null>(null);
  const onAdminAoiRef = useRef(onAdminAoi);
  onAdminAoiRef.current = onAdminAoi;
  const finishPolyRef = useRef<() => void>(() => undefined);
  const onAoiDrawnRef = useRef(onAoiDrawn);
  const onAoiCancelRef = useRef(onAoiCancel);
  onAoiDrawnRef.current = onAoiDrawn;
  onAoiCancelRef.current = onAoiCancel;
  const [leafletMap, setLeafletMap] = useState<L.Map | null>(null);
  const heldViewRef = useRef<{ center: L.LatLng; zoom: number } | null>(null);
  const [pinnedPassId, setPinnedPassId] = useState<string | null>(null);
  const draggedLabels = useRef(readLabelEdits());
  const overlaySigRef = useRef<{ key: string; library: GeoJSON.FeatureCollection | null | undefined; admin: GeoJSON.FeatureCollection | null | undefined }>({
    key: '',
    library: undefined,
    admin: undefined,
  });
  const labelMarkers = useRef(
    new Map<string, { marker: L.Marker; iconFor: (text: string, color: string, size: number, edge: boolean, edgeColor: string) => L.DivIcon; arm: () => void }>(),
  );
  const [labelEditor, setLabelEditor] = useState<{
    key: string;
    kind: 'name' | 'time';
    text: string;
    color: string;
    size: number;
    outline: boolean;
    outlineColor: string;
    openedText: string;
    openedColor: string;
    openedSize: number;
    openedOutline: boolean;
    openedOutlineColor: string;
    x: number;
    y: number;
  } | null>(null);
  const pinnedPass = (result?.passes || []).find((p) => p.passId === pinnedPassId) ?? null;
  useEffect(() => {
    if (pinnedPassId && !result?.passes.some((p) => p.passId === pinnedPassId)) setPinnedPassId(null);
  }, [result, pinnedPassId]);
  const onLibraryFeatureClickRef = useRef(onLibraryFeatureClick);
  onLibraryFeatureClickRef.current = onLibraryFeatureClick;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = createSatPassMap(containerRef.current);
    map.setMaxZoom(12);
    mapRef.current = map;
    fittedKeyRef.current = '';
    pendingFitRef.current = null;
    setLeafletMap(map);
    addBaseMap(map);
    overlayRef.current = L.layerGroup().addTo(map);
    const onMove = (e: L.LeafletMouseEvent) => {
      onCursor?.(`${e.latlng.lat.toFixed(4)}°, ${e.latlng.lng.toFixed(4)}°`);
    };
    map.on('mousemove', onMove);
    let homeSet = false;
    let zooming = false;
    map.on('zoomstart', () => { zooming = true; });
    map.on('zoomend', () => { zooming = false; });
    const onResize = () => {
      if (zooming || !map.getContainer()?.isConnected || !map.getPane('mapPane')) return;
      const rect = map.getContainer().getBoundingClientRect();
      if (rect.width < 80 || rect.height < 80) return;
      map.invalidateSize({ animate: false, pan: false });
      if (!homeSet && !fittedKeyRef.current) homeSet = frameIndiaPakistan(map);
      pendingFitRef.current?.();
    };
    const raf = window.setTimeout(onResize, 50);
    const ro = new ResizeObserver(onResize);
    ro.observe(containerRef.current);
    return () => {
      map.off('mousemove', onMove);
      window.clearTimeout(raf);
      ro.disconnect();
      pendingFitRef.current = null;
      map.remove();
      mapRef.current = null;
      overlayRef.current = null;
      overlaySigRef.current = { key: '', library: undefined, admin: undefined };
      setLeafletMap(null);
    };
  }, [onCursor]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!shown) {
      try {
        heldViewRef.current = { center: map.getCenter(), zoom: map.getZoom() };
      } catch {
        /* The map pane is already gone. */
      }
      return;
    }
    const restore = () => {
      if (!map.getContainer()?.isConnected || !map.getPane('mapPane')) return;
      const held = heldViewRef.current;
      const center = held?.center ?? map.getCenter();
      const zoom = held?.zoom ?? map.getZoom();
      map.invalidateSize({ animate: false, pan: false });
      map.setView(center, zoom, { animate: false });
    };
    const id = window.setTimeout(restore, 30);
    return () => window.clearTimeout(id);
  }, [shown, active, leafletMap, chromeHidden, sidebarHidden]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    setLandmarksVisible(map, showLandmarks);
    setCountryNamesVisible(map, showCountryNames);
  }, [leafletMap, showLandmarks, showCountryNames]);

  useEffect(() => {
    const map = mapRef.current;
    const overlay = overlayRef.current;
    if (!map || !overlay) return;
    let fitFrame = 0;
    const drawKey = [
      targets
        .map(
          (area) =>
            `${area.id ?? ''}|${area.name}|${area.lat}|${area.lon}|${area.color ?? ''}|${area.weight ?? ''}|${area.bufferKm ?? ''}|${area.hollow ?? ''}|${area.label ?? ''}|${area.kind}|${geometrySig(area.geometry)}`,
        )
        .join(';'),
      (result?.passes || []).map((pass) => `${pass.passId}:${pass.startUtc}:${pass.endUtc}:${pass.satelliteName}`).join(';'),
      (result?.tracks || [])
        .map(
          (track) =>
            `${track.passId}:${track.samples.length}:${track.aoiSamples?.length ?? 0}:${track.samples[0]?.lat ?? ''}:${track.samples[track.samples.length - 1]?.lat ?? ''}`,
        )
        .join(';'),
      [...hiddenSats].sort().join(','),
      [...hiddenPasses].sort().join(','),
      showLabels ? '1' : '0',
      wordOutline ? `outline:${outlineColor}` : 'outline:off',
      showTarget ? '1' : '0',
      swathOn ? [...swathOn].sort().join(',') : '',
      timeHidden ? [...timeHidden].sort().join(',') : '',
      timeZone,
      showLibrary ? '1' : '0',
      selectedFeatureIds ? [...selectedFeatureIds].sort().join(',') : '',
      aoiDraw,
      aoiPassesOnly ? '1' : '0',
      pinnedPassId ?? '',
      passColors
        ? Object.entries(passColors)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([id, color]) => `${id}:${color}`)
            .join(',')
        : '',
    ].join('\n');
    const drawSame =
      drawKey === overlaySigRef.current.key &&
      libraryGeojson === overlaySigRef.current.library &&
      adminGeojson === overlaySigRef.current.admin;
    if (!drawSame) {
      overlay.clearLayers();
    const vectors = paneCanvas(map, 'overlayPane');
    const paintFor = (passId: string, satelliteId: string) => {
      const chosen = passColors?.[passId];
      return chosen && /^#[0-9a-fA-F]{6}$/.test(chosen) ? chosen.toLowerCase() : passPaintColor(passId, satelliteId);
    };
    const passById = new Map((result?.passes || []).map((p) => [p.passId, p]));

    if (aoiDraw === 'off' && adminGeojson?.features?.length) {
      const admin = drawnGeoJSON(adminGeojson as GeoJSON.GeoJsonObject, {
        pane: 'overlayPane',
        renderer: vectors,
        style: (feat) => {
          const name = String((feat?.properties as { name?: string } | null)?.name || '');
          const on = Boolean(name && targets.some((area) => area.name === name));
          return {
            color: on ? '#fbbf24' : '#67e8f9',
            weight: on ? 2.5 : 1,
            fillColor: on ? '#fbbf24' : '#155e75',
            fillOpacity: on ? 0.38 : 0.14,
          };
        },
        onEachFeature: (feat, layer) => {
          const name = String((feat.properties as { name?: string } | null)?.name || 'AOI');
          layer.bindTooltip(name, { sticky: true });
          layer.on('click', (ev) => {
            L.DomEvent.stopPropagation(ev);
            onAdminAoiRef.current?.(feat as GeoJSON.Feature);
          });
        },
      });
      overlay.addLayer(admin);
    }

    if (showLibrary && libraryGeojson?.features?.length) {
      const lib = drawnGeoJSON(libraryGeojson as GeoJSON.GeoJsonObject, {
        pane: 'overlayPane',
        renderer: vectors,
        style: (feat) => {
          const fid = feat ? libraryFeatureId(feat as GeoJSON.Feature, 0) : '';
          const on = selectedFeatureIds?.has(fid);
          return {
            color: on ? '#22d3ee' : '#64748b',
            weight: on ? 2 : 1,
            fillColor: on ? '#22d3ee' : '#334155',
            fillOpacity: on ? 0.28 : 0.08,
          };
        },
        onEachFeature: (feat, layer) => {
          const fid = libraryFeatureId(feat as GeoJSON.Feature, 0);
          const name = String(
            (feat.properties as { satpass_name?: string } | null)?.satpass_name || fid,
          );
          layer.bindTooltip(name, { sticky: true });
          layer.on('click', (ev) => {
            L.DomEvent.stopPropagation(ev);
            if (fid) onLibraryFeatureClickRef.current?.(fid);
          });
        },
      });
      overlay.addLayer(lib);
    }

    if (showTarget) {
      targets.forEach((area, index) => {
        const color = area.color || AOI_COLORS[index % AOI_COLORS.length];
        const weight = area.weight ?? 3;
        const layer = drawnGeoJSON(thinDrawnGeometry(area.geometry) as GeoJSON.GeoJsonObject, {
          pane: 'overlayPane',
          renderer: vectors,
          pointToLayer: (_f, latlng) =>
            L.circleMarker(latlng, {
              pane: 'overlayPane',
              renderer: vectors,
              radius: 7,
              color,
              fillColor: color,
              fillOpacity: 0.9,
              weight,
            }),
          style: {
            color,
            weight,
            fillColor: color,
            fillOpacity: area.hollow ? 0 : 0.28,
          },
        });
        overlay.addLayer(layer);
        const at = area.label !== false && area.name.trim() ? areaLabelPoint(area.geometry) : null;
        if (at) {
          overlay.addLayer(
            L.marker(at, {
              pane: 'markerPane',
              interactive: false,
              keyboard: false,
              icon: areaTextIcon(area.name, color),
            }),
          );
        }
      });
    }

    const sourceTracks = (result?.tracks || []).filter(
      (tr) => !hiddenSats.has(tr.satelliteId) && !hiddenPasses.has(tr.passId),
    );
    const visibleTracks = sourceTracks.map((tr) => trackAsDisplayed(tr, aoiPassesOnly));

    const pinPass = (passId: string) => (ev: L.LeafletEvent) => {
      L.DomEvent.stopPropagation(ev);
      setPinnedPassId(passId);
    };

    visibleTracks.forEach((track) => {
      const pass = passById.get(track.passId);
      const dash = leafletDashArray(track.dash);
      const selected = track.passId === pinnedPassId;
      const fillOpacity = 0.22 + ((pass?.passNumber ?? 1) % 3) * 0.06;
      const trackOpacity = pass?.imagingEligible === false ? 0.55 : 0.95;

      const paint = paintFor(track.passId, track.satelliteId);

      if (swathOn?.has(track.satelliteId) && track.footprint) {
        const poly = drawnGeoJSON(thinDrawnGeometry(track.footprint) as GeoJSON.GeoJsonObject, {
          pane: 'overlayPane',
          renderer: vectors,
          style: {
            color: paint,
            weight: selected ? 3 : 2,
            dashArray: dash,
            fillColor: paint,
            fillOpacity: selected ? Math.min(0.45, fillOpacity + 0.12) : fillOpacity,
          },
        });
        poly.on('click', pinPass(track.passId));
        overlay.addLayer(poly);
      }

      for (const seg of splitLon(track.samples)) {
        if (seg.length < 2) continue;
        const line = L.polyline(
          thinList(seg.map((p) => L.latLng(p.lat, p.lon)), 480),
          {
            pane: 'overlayPane',
            renderer: vectors,
            color: paint,
            weight: selected ? 5 : 2.5,
            opacity: trackOpacity,
            dashArray: dash,
          },
        );
        line.on('click', pinPass(track.passId));
        overlay.addLayer(line);
      }
    });

    if (showLabels) {
      labelMarkers.current.clear();
      const addDragLabel = (
        key: string,
        lat: number,
        lon: number,
        text: string,
        color: string,
        kind: 'name' | 'time',
        rail: { lat: number; lon: number }[],
        home: { lat: number; lon: number }[],
      ) => {
        const saved = draggedLabels.current.get(key);
        const bare = kind === 'name' ? withoutPassTag(text) : text;
        const storedWords = saved?.text?.trim();
        const storedBare = storedWords ? withoutPassTag(storedWords) : '';
        const carriedPassNumber = kind === 'name' && storedBare === bare;
        const shown = kind === 'time' || !storedWords || carriedPassNumber ? bare : storedBare;
        const storedInk = saved?.color?.toLowerCase();
        const paint = !storedInk || storedInk === '#f8fafc' ? cssColor(color, color) : cssColor(storedInk, color);
        const px = clampLabelSize(saved?.size, kind === 'name' ? 13 : 12);
        const edgeOn = saved?.outline ?? wordOutline;
        const edgeInk = cssColor(saved?.outlineColor || outlineColor, outlineColor);
        const parked = projectOntoTrack(saved?.lat ?? lat, saved?.lon ?? lon, saved ? rail : home);
        let marker: L.Marker | null = null;
        const iconFor = (value: string, ink: string, size: number, edge: boolean, edgeColor: string) => {
          const at = marker?.getLatLng() ?? L.latLng(parked.lat, parked.lon);
          const onLine = projectOntoTrack(at.lat, at.lng, rail);
          return passLabelIcon(value, headingAlongTrack(rail, onLine.along), ink, size, edge, edgeColor, kind);
        };
        const turn = (at: L.LatLng) => {
          const onLine = projectOntoTrack(at.lat, at.lng, rail);
          const root = marker?.getElement()?.querySelector('[data-pass-label]') as HTMLElement | null;
          if (root) root.style.transform = `rotate(${headingAlongTrack(rail, onLine.along).toFixed(1)}deg)`;
          return onLine;
        };
        marker = L.marker([parked.lat, parked.lon], {
          pane: 'markerPane',
          draggable: true,
          autoPan: false,
          bubblingMouseEvents: false,
          icon: iconFor(shown, paint, px, edgeOn, edgeInk),
          zIndexOffset: 900,
        });
        const arm = () => {
          const root = marker?.getElement();
          if (!root || root.dataset.passArmed) return;
          root.dataset.passArmed = '1';
          root.style.touchAction = 'none';
          root.style.overflow = 'visible';
          // A single finger still drags the label. A pinch or a scroll reaches the map.
          L.DomEvent.on(root, 'mousedown dblclick', L.DomEvent.stopPropagation);
          L.DomEvent.on(root, 'touchstart', (ev: Event) => {
            const touches = (ev as TouchEvent).touches;
            if (touches && touches.length > 1) return;
            L.DomEvent.stopPropagation(ev);
          });
        };
        marker.on('add', arm);
        const remember = (persist: boolean) => {
          const onLine = turn(marker!.getLatLng());
          marker!.setLatLng([onLine.lat, onLine.lon]);
          const prev = draggedLabels.current.get(key);
          draggedLabels.current.set(key, {
            lat: onLine.lat,
            lon: onLine.lon,
            text: prev?.text,
            color: prev?.color,
            size: prev?.size,
            outline: prev?.outline,
            outlineColor: prev?.outlineColor,
          });
          if (persist) writeLabelEdits(draggedLabels.current);
          return onLine;
        };
        marker.on('click', (ev) => {
          L.DomEvent.stop(ev);
          const at = marker!.getLatLng();
          const current = draggedLabels.current.get(key);
          const words = shown;
          const ink = paint;
          const chosen = clampLabelSize(current?.size, kind === 'name' ? 13 : 12);
          const edgeOn = current?.outline ?? wordOutline;
          const edgeInk = cssColor(current?.outlineColor || outlineColor, outlineColor);
          const pt = map.latLngToContainerPoint(at);
          setLabelEditor({
            key,
            kind,
            text: words,
            color: ink,
            size: chosen,
            outline: edgeOn,
            outlineColor: edgeInk,
            openedText: words,
            openedColor: ink,
            openedSize: chosen,
            openedOutline: edgeOn,
            openedOutlineColor: edgeInk,
            x: pt.x,
            y: pt.y,
          });
        });
        marker.on('dragstart', () => {
          map.dragging.disable();
        });
        marker.on('drag', () => remember(false));
        marker.on('dragend', () => {
          map.dragging.enable();
          const at = remember(true);
          const pt = map.latLngToContainerPoint([at.lat, at.lon]);
          setLabelEditor((current) => (current && current.key === key ? { ...current, x: pt.x, y: pt.y } : current));
        });
        labelMarkers.current.set(key, { marker, iconFor, arm });
        overlay.addLayer(marker);
      };
      sourceTracks.forEach((track) => {
        const rail = track.samples;
        if (rail.length < 2) return;
        const span = track.aoiSamples && track.aoiSamples.length >= 2 ? track.aoiSamples : rail;
        const pass = passById.get(track.passId);
        const paint = paintFor(track.passId, track.satelliteId);
        const name = (pass?.satelliteName || track.satelliteName).replace(/ P\d+$/, '');
        const middle = pointAlongTrack(span, 0.5);
        addDragLabel(`${track.passId}:name`, middle.lat, middle.lon, name, paint, 'name', rail, span);
        if (timeHidden?.has(track.satelliteId)) return;
        const enterMs = pass ? Date.parse(pass.startUtc) : span[0].utcMs;
        const leaveMs = pass ? Date.parse(pass.endUtc) : span[span.length - 1].utcMs;
        const enterSample = sampleAtTime(span, enterMs);
        const leaveSample = sampleAtTime(span, leaveMs);
        addDragLabel(
          `${track.passId}:enter`,
          enterSample.lat,
          enterSample.lon,
          clockInZone(enterMs, timeZone, false, true),
          paint,
          'time',
          rail,
          span,
        );
        addDragLabel(
          `${track.passId}:leave`,
          leaveSample.lat,
          leaveSample.lon,
          clockInZone(leaveMs, timeZone, false, true),
          paint,
          'time',
          rail,
          span,
        );
      });
    }

    const anchor = targets[0];
    const passKey = (result?.passes || []).map((pass) => pass.passId).join(',');
    if (anchor && passKey && passKey !== fittedKeyRef.current) {
      const opening = !openedRef.current;
      const worldwide = visibleTracks.length > 0 && !aoiPassesOnly;
      openedRef.current = true;
      const pts: L.LatLng[] = [];
      if (!opening && !worldwide) {
        for (const area of targets) {
          const gb = L.geoJSON(area.geometry as GeoJSON.GeoJsonObject).getBounds();
          if (gb.isValid()) pts.push(gb.getSouthWest(), gb.getNorthEast());
          else pts.push(L.latLng(area.lat, area.lon));
        }
        for (const track of visibleTracks) {
          for (const s of track.samples) {
            if (Math.abs(s.lat) > 78) continue;
            let lon = s.lon;
            let d = lon - anchor.lon;
            while (d > 180) {
              lon -= 360;
              d = lon - anchor.lon;
            }
            while (d < -180) {
              lon += 360;
              d = lon - anchor.lon;
            }
            if (Math.abs(d) > 42) continue;
            pts.push(L.latLng(s.lat, lon));
          }
        }
      }
      const countryView = opening || worldwide || !pts.length;
      if (countryView || pts.length) {
        const bounds = countryView ? INDIA_PAKISTAN_BOUNDS : L.latLngBounds(pts);
        const maxZoom = countryView ? 6 : 8;
        const padded = countryView ? bounds : bounds.pad(visibleTracks.length ? 0.25 : 0.35);
        const apply = () => {
          if (!map.getContainer()?.isConnected || !map.getPane('mapPane')) return;
          const size = map.getSize();
          if (size.x < 80 || size.y < 80) return;
          try {
            map.fitBounds(padded, { padding: [28, 28], maxZoom, animate: false });
            fittedKeyRef.current = passKey;
            pendingFitRef.current = null;
          } catch {
            /* Pane position is not ready on the first paint. */
          }
        };
        pendingFitRef.current = apply;
        fitFrame = window.requestAnimationFrame(apply);
      }
    }

    if (!passKey && adminGeojson?.features?.length && adminGeojson !== adminFitRef.current) {
      adminFitRef.current = adminGeojson;
      const bounds = L.geoJSON(adminGeojson as GeoJSON.GeoJsonObject).getBounds();
      if (bounds.isValid()) {
        try {
          map.fitBounds(bounds, { padding: [28, 28], maxZoom: 6, animate: false });
        } catch {
          /* Pane position is not ready on the first paint. */
        }
      }
    }
      overlaySigRef.current = { key: drawKey, library: libraryGeojson ?? null, admin: adminGeojson ?? null };
    }

    const placeEditor = () => {
      setLabelEditor((current) => {
        if (!current) return current;
        const slot = labelMarkers.current.get(current.key);
        if (!slot) return current;
        try {
          const pt = map.latLngToContainerPoint(slot.marker.getLatLng());
          if (Math.abs(pt.x - current.x) < 0.5 && Math.abs(pt.y - current.y) < 0.5) return current;
          return { ...current, x: pt.x, y: pt.y };
        } catch {
          return current;
        }
      });
    };
    const closeEditor = () => setLabelEditor(null);
    map.on('move', placeEditor);
    map.on('click', closeEditor);
    return () => {
      if (fitFrame) window.cancelAnimationFrame(fitFrame);
      map.off('move', placeEditor);
      map.off('click', closeEditor);
    };
  }, [
    targets,
    result,
    hiddenSats,
    hiddenPasses,
    showLabels,
    wordOutline,
    outlineColor,
    showTarget,
    swathOn,
    timeHidden,
    timeZone,
    leafletMap,
    libraryGeojson,
    selectedFeatureIds,
    showLibrary,
    adminGeojson,
    aoiDraw,
    aoiPassesOnly,
    pinnedPassId,
    passColors,
  ]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || aoiDraw === 'off') return;
    const draft = L.layerGroup().addTo(map);
    const pts: L.LatLng[] = [];
    let origin: L.LatLng | null = null;
    let preview: L.Layer | null = null;
    const stroke = { color: '#fbbf24', weight: 2, dashArray: '4 4', fillColor: '#fbbf24', fillOpacity: 0.12, interactive: false };
    const covered: { el: HTMLElement; prev: string }[] = [];
    const cover = (layer: L.Layer) => {
      if (layer === draft) return;
      const element = (layer as L.Layer & { getElement?: () => HTMLElement | undefined }).getElement?.();
      if (element) {
        covered.push({ el: element, prev: element.style.pointerEvents });
        element.style.pointerEvents = 'none';
      }
      const group = layer as L.LayerGroup;
      if (typeof group.eachLayer === 'function') group.eachLayer(cover);
    };
    map.eachLayer(cover);
    map.dragging.enable();
    map.doubleClickZoom.disable();
    map.getContainer().style.cursor = 'crosshair';

    const vertex = () =>
      L.divIcon({
        className: '',
        iconSize: [10, 10],
        iconAnchor: [5, 5],
        html: `<span style="display:block;width:10px;height:10px;border-radius:50%;background:#fbbf24;border:2px solid #fff"></span>`,
      });

    const clearPreview = () => {
      if (preview) {
        draft.removeLayer(preview);
        preview = null;
      }
    };

    const publish = (geom: GeoJSON.Polygon, fallback: string) => {
      const t = targetFromGeometry(geom, aoiName.trim() || fallback);
      if (t) onAoiDrawnRef.current?.({ ...t, source: 'map' });
    };

    const finishPolygon = () => {
      if (pts.length < 3) return;
      publish(ringFromLatLngs(pts), 'Drawn AOI');
    };
    finishPolyRef.current = finishPolygon;

    const finishShape = (end: L.LatLng) => {
      if (!origin) return;
      if (aoiDraw === 'rectangle') {
        const geom = rectanglePolygon(origin, end);
        if (geom) publish(geom, 'Rectangle');
        return;
      }
      const geom = mapCirclePolygon(origin, end);
      if (geom) publish(geom, 'Circle');
    };

    const onClick = (e: L.LeafletMouseEvent) => {
      L.DomEvent.stopPropagation(e);
      if (aoiDraw === 'point') {
        onAoiDrawnRef.current?.(
          targetFromLatLon(e.latlng.lat, e.latlng.lng, aoiName.trim() || 'Map point', bufferKm),
        );
        return;
      }
      if (aoiDraw === 'rectangle' || aoiDraw === 'circle') {
        if (!origin) {
          origin = e.latlng;
          draft.addLayer(L.marker(origin, { icon: vertex(), interactive: false }));
          return;
        }
        finishShape(e.latlng);
        return;
      }
      pts.push(e.latlng);
      draft.addLayer(L.marker(e.latlng, { icon: vertex(), interactive: false }));
      if (pts.length >= 2) {
        draft.addLayer(L.polyline(pts, { color: '#fbbf24', weight: 2, dashArray: '4 4' }));
      }
    };

    const onMove = (e: L.LeafletMouseEvent) => {
      if (aoiDraw === 'polygon' && pts.length) {
        clearPreview();
        preview = L.polyline([...pts, e.latlng], { color: '#fbbf24', weight: 1.5, dashArray: '3 4' });
        draft.addLayer(preview);
        return;
      }
      if ((aoiDraw !== 'rectangle' && aoiDraw !== 'circle') || !origin) return;
      clearPreview();
      const circle = aoiDraw === 'circle' ? mapCirclePolygon(origin, e.latlng) : null;
      preview =
        aoiDraw === 'rectangle'
          ? L.rectangle(L.latLngBounds(origin, e.latlng), stroke)
          : circle
            ? L.polygon(
                circle.coordinates[0].map(([lon, lat]) => [lat, lon] as [number, number]),
                stroke,
              )
            : null;
      if (preview) draft.addLayer(preview);
    };

    const onDbl = (e: L.LeafletMouseEvent) => {
      if (aoiDraw !== 'polygon') return;
      L.DomEvent.stop(e);
      if (pts.length && pts[pts.length - 1].distanceTo(e.latlng) > 40) pts.push(e.latlng);
      finishPolygon();
    };

    const onKey = (ev: KeyboardEvent) => {
      const tag = (ev.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (ev.key === 'Escape') onAoiCancelRef.current?.();
      if (ev.key === 'Enter' && aoiDraw === 'polygon') finishPolygon();
    };

    map.on('click', onClick);
    map.on('mousemove', onMove);
    map.on('dblclick', onDbl);
    window.addEventListener('keydown', onKey);
    return () => {
      map.off('click', onClick);
      map.off('mousemove', onMove);
      map.off('dblclick', onDbl);
      window.removeEventListener('keydown', onKey);
      map.removeLayer(draft);
      covered.forEach(({ el, prev }) => {
        el.style.pointerEvents = prev;
      });
      map.dragging.enable();
      map.doubleClickZoom.enable();
      map.getContainer().style.cursor = '';
    };
  }, [leafletMap, aoiDraw, bufferKm, aoiName]);

  const drawing = aoiDraw !== 'off';

  const updateLabel = (
    key: string,
    text: string,
    color: string,
    fallback: string,
    size: number,
    outline: boolean,
    edgeColor: string,
  ) => {
    const ink = cssColor(color, fallback);
    const px = clampLabelSize(size, 12);
    const edgeInk = cssColor(edgeColor, '#041018');
    const slot = labelMarkers.current.get(key);
    const at = slot?.marker.getLatLng();
    const prev = draggedLabels.current.get(key);
    const spot = { text, color: ink, size: px, outline, outlineColor: edgeInk };
    if (at) draggedLabels.current.set(key, { lat: at.lat, lon: at.lng, ...spot });
    else if (prev) draggedLabels.current.set(key, { ...prev, ...spot });
    writeLabelEdits(draggedLabels.current);
    if (slot) {
      slot.marker.setIcon(slot.iconFor(text.trim() ? text : ' ', ink, px, outline, edgeInk));
      slot.arm();
    }
    setLabelEditor((current) =>
      current && current.key === key ? { ...current, text, color: ink, size: px, outline, outlineColor: edgeInk } : current,
    );
  };

  return (
    <>
      <div ref={containerRef} className="absolute inset-0 h-full w-full" style={{ background: '#0b1622' }} />
      <MapMeasureTools map={leafletMap} disabled={drawing} />
      <MapGrid map={leafletMap} />
      <CursorReadout map={leafletMap} active={drawing} />
      <MapNotesLayer
        map={leafletMap}
        notes={notes}
        onChange={onNotes ?? (() => undefined)}
        suspended={drawing}
        chromeHidden={chromeHidden}
        onHide={onHideEvent}
      />
      {drawing ? (
        <div className="pointer-events-auto absolute bottom-3 left-1/2 z-[1100] flex -translate-x-1/2 items-center gap-2 rounded bg-gray-950/90 px-3 py-1.5 text-[11px] text-amber-200 ring-1 ring-amber-500/40">
          <span>
            {aoiDraw === 'point'
              ? 'Click anywhere on the globe to place a point AOI'
              : aoiDraw === 'rectangle'
                ? 'Drag the map to move it. Click one corner, then the opposite corner.'
                : aoiDraw === 'circle'
                  ? 'Drag the map to move it. Click the center, then a point on the edge.'
                  : 'Drag the map to move it. Click vertices · double-click or Finish to close · Esc to cancel'}
          </span>
          {aoiDraw === 'polygon' ? (
            <button
              type="button"
              onClick={() => finishPolyRef.current()}
              className="rounded bg-amber-500 px-2 py-0.5 font-medium text-black hover:bg-amber-400"
            >
              Finish
            </button>
          ) : null}
          <button
            type="button"
            onClick={onAoiCancel}
            className="rounded bg-white/10 px-2 py-0.5 text-gray-200 hover:bg-white/20"
          >
            Cancel
          </button>
        </div>
      ) : null}
      {labelEditor ? (
        <form
          className="pointer-events-auto absolute z-[1300] max-h-[min(70vh,24rem)] w-56 overflow-y-auto rounded bg-gray-950/95 p-2 text-gray-100 shadow-lg ring-1 ring-white/25"
          style={{
            left: Math.max(8, Math.min(labelEditor.x, (containerRef.current?.clientWidth ?? 320) - 232)),
            top: Math.max(8, Math.min(labelEditor.y + 12, (containerRef.current?.clientHeight ?? 360) - 280)),
          }}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onSubmit={(event) => {
            event.preventDefault();
            const text = labelEditor.text.trim();
            updateLabel(
              labelEditor.key,
              text || labelEditor.openedText,
              labelEditor.color,
              labelEditor.openedColor,
              labelEditor.size,
              labelEditor.outline,
              labelEditor.outlineColor,
            );
            setLabelEditor(null);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            updateLabel(
              labelEditor.key,
              labelEditor.openedText,
              labelEditor.openedColor,
              labelEditor.openedColor,
              labelEditor.openedSize,
              labelEditor.openedOutline,
              labelEditor.openedOutlineColor,
            );
            setLabelEditor(null);
          }}
        >
          <div className="mb-1 text-[10px] uppercase tracking-wide text-gray-400">
            {labelEditor.kind === 'name' ? 'Satellite name' : 'Pass time'}
          </div>
          <input
            autoFocus
            value={labelEditor.text}
            aria-label={labelEditor.kind === 'name' ? 'Satellite name' : 'Pass time'}
            onChange={(event) =>
              updateLabel(
                labelEditor.key,
                event.target.value,
                labelEditor.color,
                labelEditor.openedColor,
                labelEditor.size,
                labelEditor.outline,
                labelEditor.outlineColor,
              )
            }
            className="mb-2 w-full rounded bg-gray-900 px-2 py-1 text-sm outline-none ring-1 ring-white/15"
          />
          <label className="flex items-center gap-2 text-xs text-gray-300">
            Color
            <input
              type="color"
              aria-label={labelEditor.kind === 'name' ? 'Name color' : 'Time color'}
              value={labelEditor.color}
              onChange={(event) =>
                updateLabel(
                  labelEditor.key,
                  labelEditor.text,
                  event.target.value,
                  labelEditor.openedColor,
                  labelEditor.size,
                  labelEditor.outline,
                  labelEditor.outlineColor,
                )
              }
              className="h-7 w-10 cursor-pointer bg-transparent"
            />
          </label>
          <label className="mt-2 flex items-center gap-2 text-xs text-gray-300">
            Outline color
            <input
              type="color"
              aria-label="Outline color"
              value={labelEditor.outlineColor}
              onChange={(event) =>
                updateLabel(
                  labelEditor.key,
                  labelEditor.text,
                  labelEditor.color,
                  labelEditor.openedColor,
                  labelEditor.size,
                  true,
                  event.target.value,
                )
              }
              className="h-7 w-10 cursor-pointer bg-transparent"
            />
            <button
              type="button"
              onClick={() =>
                updateLabel(
                  labelEditor.key,
                  labelEditor.text,
                  labelEditor.color,
                  labelEditor.openedColor,
                  labelEditor.size,
                  !labelEditor.outline,
                  labelEditor.outlineColor,
                )
              }
              className={`ml-auto rounded px-1.5 py-0.5 text-[10px] ${labelEditor.outline ? 'bg-cyan-600 text-white' : 'bg-white/10 text-gray-300'}`}
            >
              {labelEditor.outline ? 'On' : 'Off'}
            </button>
          </label>
          <div className="mt-2 flex items-center gap-2 text-xs text-gray-300">
            Size
            <button
              type="button"
              aria-label="Smaller text"
              onClick={() =>
                updateLabel(
                  labelEditor.key,
                  labelEditor.text,
                  labelEditor.color,
                  labelEditor.openedColor,
                  labelEditor.size - 1,
                  labelEditor.outline,
                  labelEditor.outlineColor,
                )
              }
              className="h-6 w-6 rounded bg-white/10 text-sm leading-none hover:bg-white/20"
            >
              −
            </button>
            <span className="w-6 text-center tabular-nums">{labelEditor.size}</span>
            <button
              type="button"
              aria-label="Larger text"
              onClick={() =>
                updateLabel(
                  labelEditor.key,
                  labelEditor.text,
                  labelEditor.color,
                  labelEditor.openedColor,
                  labelEditor.size + 1,
                  labelEditor.outline,
                  labelEditor.outlineColor,
                )
              }
              className="h-6 w-6 rounded bg-white/10 text-sm leading-none hover:bg-white/20"
            >
              +
            </button>
          </div>
          <div
            className="mt-2 rounded bg-black/40 px-2 py-1 text-center"
            style={{
              color: labelEditor.color,
              fontWeight: 700,
              fontSize: labelEditor.size,
              textShadow: haloShadow(labelEditor.size, labelEditor.outline, labelEditor.outlineColor),
            }}
          >
            {labelEditor.text.trim() || ' '}
          </div>
          <p className="mt-1 text-[10px] leading-4 text-gray-500">Drag the label to move it. Enter keeps this. Escape restores it.</p>
        </form>
      ) : null}
      {pinnedPass ? (
        <div
          className="pointer-events-auto absolute bottom-3 left-3 z-[1500] max-h-[min(70%,28rem)] w-72 overflow-y-auto rounded bg-gray-950/95 p-2.5 text-gray-100 shadow-lg ring-1 ring-cyan-500/50"
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs text-gray-200">
              Swath color
              <input
                type="color"
                aria-label="Swath color"
                value={
                  passColors?.[pinnedPass.passId] && /^#[0-9a-fA-F]{6}$/.test(passColors[pinnedPass.passId])
                    ? passColors[pinnedPass.passId]
                    : passPaintColor(pinnedPass.passId, pinnedPass.satelliteId)
                }
                onChange={(event) => onPassColor?.(pinnedPass.passId, event.target.value)}
                className="h-7 w-10 cursor-pointer bg-transparent"
              />
            </label>
            <button
              type="button"
              onClick={() => setPinnedPassId(null)}
              className="rounded bg-white/10 px-2 py-0.5 text-[11px] text-gray-200 hover:bg-white/20"
            >
              Close
            </button>
          </div>
          <div dangerouslySetInnerHTML={{ __html: popupHtml(pinnedPass, timeZone, pinnedPass.passId) }} />
        </div>
      ) : null}
    </>
  );
}
