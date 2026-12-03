import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { addBaseMap, createSatPassMap } from './baseMap';
import MapGrid, { CursorReadout } from './mapGrid';
import { placeCallout } from './timeCallouts';
import MapMeasureTools from './MapMeasureTools';
import MapNotesLayer, { type MapNote } from './mapNotes';
import { AOI_COLORS, type PassRow, type PredictResult, type PredictTarget } from './predict/types';
import { formatPassPopup, leafletDashArray, passPaintColor } from './predict/catalog';
import { durationLabel, formatInZone, formatUtc } from './predict/time';
import { libraryFeatureId, targetFromLatLon } from './predict/places';
import { targetFromGeometry, trackAsDisplayed } from './predict/passes';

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

function timeIcon(text: string, color: string, dx: number, dy: number) {
  const safe = escapeHtml(text);
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const reach = Math.max(0, len - 12);
  const hx = ux * reach;
  const hy = uy * reach;
  const ex = ux * (reach + 7);
  const ey = uy * (reach + 7);
  const px = -uy * 3.4;
  const py = ux * 3.4;
  const leader =
    len > 20
      ? `<svg style="position:absolute;left:0;top:0;overflow:visible;pointer-events:none" width="1" height="1"><line x1="0" y1="0" x2="${hx.toFixed(1)}" y2="${hy.toFixed(1)}" stroke="${color}" stroke-width="1.25"/><polygon points="${ex.toFixed(1)},${ey.toFixed(1)} ${(hx + px).toFixed(1)},${(hy + py).toFixed(1)} ${(hx - px).toFixed(1)},${(hy - py).toFixed(1)}" fill="${color}"/></svg>`
      : '';
  return L.divIcon({
    className: '',
    iconSize: [0, 0],
    html: `<div style="position:absolute;left:0;top:0;pointer-events:none">${leader}<div style="position:absolute;left:-3px;top:-3px;width:6px;height:6px;border-radius:50%;background:${color};border:1px solid #041018"></div><div style="position:absolute;left:${dx.toFixed(1)}px;top:${dy.toFixed(1)}px;transform:translate(-50%,-50%);white-space:nowrap;color:${color};font:600 10px Inter,sans-serif;background:rgba(7,12,18,.94);padding:2px 7px;border-radius:11px;border:1px solid ${color};box-shadow:0 1px 3px #000">${safe}</div></div>`,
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
    const applyStoredFit = () => {
      map.invalidateSize();
      const stored = lastFitRef.current;
      const size = map.getSize();
      if (!stored || size.x < 80 || size.y < 80) return;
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

    const visibleTracks = (result?.tracks || [])
      .filter((tr) => !hiddenSats.has(tr.satelliteId) && !hiddenPasses.has(tr.passId))
      .map((tr) => trackAsDisplayed(tr, aoiPassesOnly));

    const pinPass = (passId: string) => (ev: L.LeafletEvent) => {
      L.DomEvent.stopPropagation(ev);
      setPinnedPassId(passId);
    };

    const pendingLabels: { lat: number; lon: number; text: string; color: string }[] = [];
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

      if (showLabels && !timeHidden?.has(track.satelliteId)) {
        const tag = pass ? `${pass.satelliteName} P${pass.passNumber} ` : '';
        for (const lab of track.labels) {
          pendingLabels.push({
            lat: lab.lat,
            lon: lab.lon,
            text: `${tag}${lab.text}`,
            color: paint,
          });
        }
      }
    });

    const placed: { x: number; y: number; w: number; h: number }[] = [];
    const view = map.getSize();
    pendingLabels.forEach((lab, index) => {
      const anchor = map.latLngToContainerPoint([lab.lat, lab.lon]);
      const spot = placeCallout(anchor, lab.text, placed, { w: view.x, h: view.y }, index);
      placed.push(spot.box);
      overlay.addLayer(
        L.marker([lab.lat, lab.lon], {
          pane: 'markerPane',
          interactive: false,
          icon: timeIcon(lab.text, lab.color, spot.dx, spot.dy),
        }),
      );
    });

    const anchor = targets[0];
    const fitKey = `${aoiPassesOnly ? 'aoi' : 'full'}:${targets.map((area) => `${area.name}:${area.lat}:${area.lon}:${area.bufferKm ?? ''}`).join('|')}:${result?.passes.map((p) => p.passId).join(',') || 'none'}`;
    if (anchor && fitKey !== fittedKeyRef.current) {
      const pts: L.LatLng[] = [];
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
      if (pts.length) {
        const hasTrack = visibleTracks.length > 0;
        const bounds =
          hasTrack && !aoiPassesOnly
            ? L.latLngBounds(
                [85, Math.min(...pts.map((p) => p.lng), anchor.lon) - 6],
                [-85, Math.max(...pts.map((p) => p.lng), anchor.lon) + 6],
              )
            : L.latLngBounds(pts);
        const maxZoom = hasTrack && !aoiPassesOnly ? 3 : 8;
        const padded = bounds.pad(hasTrack && !aoiPassesOnly ? 0.02 : hasTrack ? 0.25 : 0.35);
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
