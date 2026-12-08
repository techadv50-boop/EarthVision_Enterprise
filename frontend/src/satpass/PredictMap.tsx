import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { addBaseMap, createSatPassMap, frameIndiaPakistan, INDIA_PAKISTAN_BOUNDS } from './baseMap';
import MapGrid, { CursorReadout } from './mapGrid';
import MapMeasureTools from './MapMeasureTools';
import MapNotesLayer, { type MapNote } from './mapNotes';
import { AOI_COLORS, type PassRow, type PredictResult, type PredictTarget } from './predict/types';
import { formatPassPopup, leafletDashArray, passPaintColor } from './predict/catalog';
import { clockInZone, durationLabel, formatInZone, formatUtc, spansAmAndPm } from './predict/time';
import { libraryFeatureId, targetFromLatLon } from './predict/places';
import { targetFromGeometry, trackAsDisplayed } from './predict/passes';
import { planPassLabels, trackHeadingDeg } from './passLabels';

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

function timeIcon(text: string, color: string, side: 'above' | 'below') {
  const safe = escapeHtml(text);
  const anchor: [number, number] = side === 'above' ? [48, 18] : [48, 0];
  return L.divIcon({
    className: '',
    iconSize: [96, 18],
    iconAnchor: anchor,
    html: `<div data-pass-label title="Drag to move. Double-click to edit." style="min-width:72px;height:18px;display:flex;align-items:center;justify-content:center;cursor:grab;color:${color};font:600 11px Inter,sans-serif;text-shadow:0 1px 2px #000,0 0 2px #000;white-space:nowrap;padding:0 4px">${safe}</div>`,
  });
}

function areaFrame(areas: PredictTarget[]): L.LatLngBounds | null {
  let bounds: L.LatLngBounds | null = null;
  for (const area of areas) {
    let next: L.LatLngBounds;
    if (area.kind === 'point' || area.geometry.type === 'Point') {
      const dLat = (area.bufferKm ?? 20) / 110.574;
      const dLon = dLat / Math.max(0.2, Math.cos((area.lat * Math.PI) / 180));
      next = L.latLngBounds([area.lat - dLat, area.lon - dLon], [area.lat + dLat, area.lon + dLon]);
    } else {
      next = L.geoJSON(area.geometry as GeoJSON.GeoJsonObject).getBounds();
    }
    if (!next.isValid()) continue;
    bounds = bounds ? bounds.extend(next) : next;
  }
  return bounds;
}

function trackNameIcon(text: string, angle: number) {
  const safe = escapeHtml(text);
  return L.divIcon({
    className: '',
    iconSize: [180, 22],
    iconAnchor: [90, 11],
    html: `<div data-pass-label title="Drag to move. Double-click to edit." style="min-width:80px;height:22px;display:flex;align-items:center;justify-content:center;transform:rotate(${angle.toFixed(1)}deg);transform-origin:center;cursor:grab;color:#f8fafc;font:700 12px Inter,sans-serif;letter-spacing:0.2px;text-shadow:0 1px 2px #000,0 0 3px #000;white-space:nowrap;padding:0 6px">${safe}</div>`,
  });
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
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const overlayRef = useRef<L.LayerGroup | null>(null);
  const fittedKeyRef = useRef<string>('');
  const openedRef = useRef(false);
  const adminFitRef = useRef<GeoJSON.FeatureCollection | null>(null);
  const onAdminAoiRef = useRef(onAdminAoi);
  onAdminAoiRef.current = onAdminAoi;
  const lastFitRef = useRef<{ bounds: L.LatLngBounds; maxZoom: number } | null>(null);
  const finishPolyRef = useRef<() => void>(() => undefined);
  const onAoiDrawnRef = useRef(onAoiDrawn);
  const onAoiCancelRef = useRef(onAoiCancel);
  onAoiDrawnRef.current = onAoiDrawn;
  onAoiCancelRef.current = onAoiCancel;
  const [leafletMap, setLeafletMap] = useState<L.Map | null>(null);
  const [pinnedPassId, setPinnedPassId] = useState<string | null>(null);
  const [labelEpoch, setLabelEpoch] = useState(0);
  const draggedLabels = useRef(new Map<string, { lat: number; lon: number; text?: string }>());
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
    lastFitRef.current = null;
    setLeafletMap(map);
    addBaseMap(map);
    overlayRef.current = L.layerGroup().addTo(map);
    const onMove = (e: L.LeafletMouseEvent) => {
      onCursor?.(`${e.latlng.lat.toFixed(4)}°, ${e.latlng.lng.toFixed(4)}°`);
    };
    map.on('mousemove', onMove);
    let homeSet = false;
    const applyStoredFit = () => {
      map.invalidateSize();
      const size = map.getSize();
      if (size.x < 80 || size.y < 80) return;
      const stored = lastFitRef.current;
      if (!stored) {
        if (!homeSet) homeSet = frameIndiaPakistan(map);
        return;
      }
      const c = stored.bounds.getCenter();
      map.setView(c, stored.maxZoom, { animate: false });
      map.fitBounds(stored.bounds, { padding: [40, 40], maxZoom: stored.maxZoom, animate: false });
    };
    const raf = window.setTimeout(applyStoredFit, 50);
    const ro = new ResizeObserver(applyStoredFit);
    ro.observe(containerRef.current);
    return () => {
      map.off('mousemove', onMove);
      window.clearTimeout(raf);
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      overlayRef.current = null;
      lastFitRef.current = null;
      setLeafletMap(null);
    };
  }, [onCursor]);

  useEffect(() => {
    const map = mapRef.current;
    const overlay = overlayRef.current;
    if (!map || !overlay) return;
    overlay.clearLayers();
    const passById = new Map((result?.passes || []).map((p) => [p.passId, p]));

    if (aoiDraw === 'off' && adminGeojson?.features?.length) {
      const admin = L.geoJSON(adminGeojson as GeoJSON.GeoJsonObject, {
        pane: 'overlayPane',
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
      const lib = L.geoJSON(libraryGeojson as GeoJSON.GeoJsonObject, {
        pane: 'overlayPane',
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
        const layer = L.geoJSON(area.geometry as GeoJSON.GeoJsonObject, {
          pane: 'overlayPane',
          pointToLayer: (_f, latlng) =>
            L.circleMarker(latlng, {
              pane: 'overlayPane',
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

      const paint = passPaintColor(track.passId, track.satelliteId);

      if (swathOn?.has(track.satelliteId) && track.footprint) {
        const poly = L.geoJSON(track.footprint as GeoJSON.GeoJsonObject, {
          pane: 'overlayPane',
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
          seg.map((p) => L.latLng(p.lat, p.lon)),
          {
            pane: 'overlayPane',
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
      const addDragLabel = (key: string, lat: number, lon: number, text: string, iconFor: (value: string) => L.DivIcon) => {
        const saved = draggedLabels.current.get(key);
        const shown = saved?.text ?? text;
        const marker = L.marker([saved?.lat ?? lat, saved?.lon ?? lon], {
          pane: 'markerPane',
          draggable: true,
          autoPan: true,
          icon: iconFor(shown),
          zIndexOffset: 800,
        });
        marker.on('add', () => {
          const root = marker.getElement();
          const el = root?.querySelector('[data-pass-label]') as HTMLElement | null;
          if (!root || !el) return;
          L.DomEvent.disableScrollPropagation(root);
          L.DomEvent.on(el, 'dblclick', (ev: Event) => {
            L.DomEvent.stop(ev);
            if (el.isContentEditable) return;
            marker.dragging?.disable();
            const before = el.textContent || shown;
            el.contentEditable = 'true';
            el.style.cursor = 'text';
            el.style.background = 'rgba(7,12,18,.92)';
            el.style.outline = '1px solid #e2e8f0';
            el.focus();
            const range = document.createRange();
            range.selectNodeContents(el);
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(range);
            const hold = (event: Event) => event.stopPropagation();
            el.addEventListener('mousedown', hold);
            el.addEventListener('pointerdown', hold);
            let closed = false;
            const finish = (keep: boolean) => {
              if (closed) return;
              closed = true;
              const next = (el.textContent || '').replace(/\s+/g, ' ').trim();
              const value = keep && next ? next : before;
              el.textContent = value;
              el.contentEditable = 'false';
              el.style.cursor = 'grab';
              el.style.background = '';
              el.style.outline = '';
              el.removeEventListener('mousedown', hold);
              el.removeEventListener('pointerdown', hold);
              marker.dragging?.enable();
              const at = marker.getLatLng();
              draggedLabels.current.set(key, { lat: at.lat, lon: at.lng, text: value });
              el.removeEventListener('blur', onBlur);
              el.removeEventListener('keydown', onKey);
            };
            const onBlur = () => finish(true);
            const onKey = (event: KeyboardEvent) => {
              event.stopPropagation();
              if (event.key === 'Enter') {
                event.preventDefault();
                el.blur();
              } else if (event.key === 'Escape') {
                el.textContent = before;
                finish(false);
              }
            };
            el.addEventListener('blur', onBlur);
            el.addEventListener('keydown', onKey);
          });
        });
        marker.on('dragend', () => {
          const at = marker.getLatLng();
          const prev = draggedLabels.current.get(key);
          draggedLabels.current.set(key, { lat: at.lat, lon: at.lng, text: prev?.text });
        });
        overlay.addLayer(marker);
      };
      sourceTracks.forEach((track) => {
        if (timeHidden?.has(track.satelliteId)) return;
        const pass = passById.get(track.passId);
        const plan = planPassLabels(track.samples, track.aoiSamples, targets);
        if (!plan) return;
        const paint = passPaintColor(track.passId, track.satelliteId);
        const meridiem = spansAmAndPm(
          (result?.passes || [])
            .filter((item) => item.satelliteId === track.satelliteId)
            .map((item) => Date.parse(item.startUtc)),
          timeZone,
        );
        const name = `${pass?.satelliteName || track.satelliteName}${pass ? ` P${pass.passNumber}` : ''}`;
        const heading =
          plan.nameAt.utcMs <= plan.nameNear.utcMs
            ? trackHeadingDeg(plan.nameAt, plan.nameNear)
            : trackHeadingDeg(plan.nameNear, plan.nameAt);
        addDragLabel(`${track.passId}:name`, plan.nameAt.lat, plan.nameAt.lon, name, (value) => trackNameIcon(value, heading));
        const named = targets.filter((area) => area.name === pass?.targetName);
        const frame = areaFrame(named.length ? named : targets);
        const stagger = (sourceTracks.indexOf(track) % 5) * 26;
        let above = L.latLng(plan.enter.lat, plan.enter.lon);
        let below = L.latLng(plan.leave.lat, plan.leave.lon);
        if (frame) {
          const midLon = (frame.getWest() + frame.getEast()) / 2;
          const top = map.latLngToContainerPoint([frame.getNorth(), midLon]);
          const bottom = map.latLngToContainerPoint([frame.getSouth(), midLon]);
          above = map.containerPointToLatLng(L.point(top.x + stagger, top.y - 4));
          below = map.containerPointToLatLng(L.point(bottom.x + stagger, bottom.y + 4));
        }
        const enterText = clockInZone(plan.enter.utcMs, timeZone, meridiem);
        const leaveText = clockInZone(plan.leave.utcMs, timeZone, meridiem);
        addDragLabel(`${track.passId}:enter`, above.lat, above.lng, enterText, (value) => timeIcon(value, paint, 'above'));
        addDragLabel(`${track.passId}:leave`, below.lat, below.lng, leaveText, (value) => timeIcon(value, paint, 'below'));
      });
    }

    const anchor = targets[0];
    const fitKey = `${aoiPassesOnly ? 'aoi' : 'full'}:${targets.map((area) => `${area.name}:${area.lat}:${area.lon}:${area.bufferKm ?? ''}`).join('|')}:${result?.passes.map((p) => p.passId).join(',') || 'none'}`;
    if (anchor && fitKey !== fittedKeyRef.current) {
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
        lastFitRef.current = { bounds: padded, maxZoom };
        const apply = () => {
          map.invalidateSize();
          const size = map.getSize();
          if (size.x < 80 || size.y < 80) return;
          map.fitBounds(padded, { padding: [28, 28], maxZoom, animate: false });
        };
        apply();
        window.setTimeout(apply, 80);
        window.setTimeout(apply, 250);
      }
      fittedKeyRef.current = fitKey;
    }

    if (adminGeojson?.features?.length && adminGeojson !== adminFitRef.current) {
      adminFitRef.current = adminGeojson;
      const bounds = L.geoJSON(adminGeojson as GeoJSON.GeoJsonObject).getBounds();
      if (bounds.isValid()) map.fitBounds(bounds, { padding: [28, 28], maxZoom: 6, animate: false });
    }
  }, [
    targets,
    result,
    hiddenSats,
    hiddenPasses,
    showLabels,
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
    labelEpoch,
  ]);

  useEffect(() => {
    if (!leafletMap) return;
    const bump = () => setLabelEpoch((value) => value + 1);
    leafletMap.on('zoomend', bump);
    return () => {
      leafletMap.off('zoomend', bump);
    };
  }, [leafletMap]);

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

  return (
    <>
      <div ref={containerRef} className="absolute inset-0 h-full w-full" style={{ background: '#0b1622' }} />
      <MapMeasureTools map={leafletMap} disabled={drawing} />
      <MapGrid map={leafletMap} />
      <CursorReadout map={leafletMap} active={drawing} />
      <MapNotesLayer map={leafletMap} notes={notes} onChange={onNotes ?? (() => undefined)} suspended={drawing} />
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
      {pinnedPass ? (
        <div
          className="pointer-events-auto absolute bottom-3 right-3 z-[1000] max-h-[min(70%,28rem)] w-72 overflow-y-auto rounded bg-gray-950/95 p-2.5 text-gray-100 shadow-lg ring-1 ring-cyan-500/50"
          dangerouslySetInnerHTML={{ __html: popupHtml(pinnedPass, timeZone, pinnedPass.passId) }}
        />
      ) : null}
    </>
  );
}
