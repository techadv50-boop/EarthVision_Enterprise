import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { addBaseMap, createSatPassMap } from './baseMap';
import { readBoundaryPayload, shiftGeometry } from './history/areas';
import type { DrawTool, HistoryArea, HistoryMotion, HistoryPath } from './history/types';
import { centroidOfGeometry, geodesicCirclePolygon, haversineKm } from './predict/geometry';
import { COUNTRY_MARKER } from './watch/details';

interface Props {
  areas: HistoryArea[];
  hotIds: string[];
  paths: HistoryPath[];
  motions: HistoryMotion[];
  drawTool: DrawTool | null;
  focusId: string | null;
  pakistan: number;
  india: number;
  added: number;
  onDrawn: (geometry: GeoJSON.Polygon, label: string) => void;
  onAreaMoved: (id: string, geometry: GeoJSON.Geometry) => void;
  onDropText: (text: string) => void;
  onDropFiles: (files: FileList) => void;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] || ch);
}

function rectangleGeometry(bounds: L.LatLngBounds): GeoJSON.Polygon {
  const west = bounds.getWest();
  const east = bounds.getEast();
  const south = bounds.getSouth();
  const north = bounds.getNorth();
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

export default function HistoryMap({
  areas,
  hotIds,
  paths,
  motions,
  drawTool,
  focusId,
  pakistan,
  india,
  added,
  onDrawn,
  onAreaMoved,
  onDropText,
  onDropFiles,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const areasRef = useRef<L.LayerGroup | null>(null);
  const tracksRef = useRef<L.LayerGroup | null>(null);
  const motionRef = useRef<L.LayerGroup | null>(null);
  const markersRef = useRef<Map<string, L.CircleMarker>>(new Map());
  const legendRef = useRef<HTMLDivElement | null>(null);
  const finishDrawRef = useRef<(() => void) | null>(null);
  const onDrawnRef = useRef(onDrawn);
  const onAreaMovedRef = useRef(onAreaMoved);
  const drawToolRef = useRef(drawTool);
  onDrawnRef.current = onDrawn;
  onAreaMovedRef.current = onAreaMoved;
  drawToolRef.current = drawTool;
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = createSatPassMap(containerRef.current);
    map.setView([20, 0], 1);
    mapRef.current = map;
    areasRef.current = L.layerGroup().addTo(map);
    tracksRef.current = L.layerGroup().addTo(map);
    motionRef.current = L.layerGroup().addTo(map);
    const legend = new L.Control({ position: 'topright' });
    legend.onAdd = () => {
      const box = L.DomUtil.create('div');
      box.style.cssText =
        'background:rgba(11,22,34,.92);color:#e5e7eb;padding:6px 8px;border-radius:8px;font:12px/1.5 sans-serif;box-shadow:0 1px 4px rgba(0,0,0,.35)';
      L.DomEvent.disableClickPropagation(box);
      legendRef.current = box;
      return box;
    };
    legend.addTo(map);
    addBaseMap(map);
    setReady(true);
    const invalidate = () => map.invalidateSize();
    const t1 = window.setTimeout(invalidate, 50);
    const t2 = window.setTimeout(invalidate, 250);
    const observer = new ResizeObserver(invalidate);
    observer.observe(containerRef.current);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      observer.disconnect();
      map.remove();
      mapRef.current = null;
      areasRef.current = null;
      tracksRef.current = null;
      motionRef.current = null;
      markersRef.current.clear();
      legendRef.current = null;
      setReady(false);
    };
  }, []);

  useEffect(() => {
    const box = legendRef.current;
    if (!box || !ready) return;
    box.replaceChildren();
    const rows: [string, string, number][] = [
      ['Pakistan', COUNTRY_MARKER.pakistan, pakistan],
      ['India', COUNTRY_MARKER.india, india],
    ];
    if (added) rows.push(['Added', '#22d3ee', added]);
    for (const [label, color, count] of rows) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:8px';
      const dot = document.createElement('span');
      dot.style.cssText = `width:10px;height:10px;border-radius:50%;background:${color};display:inline-block`;
      const name = document.createElement('span');
      name.textContent = label;
      const value = document.createElement('span');
      value.textContent = String(count);
      value.style.cssText = 'margin-left:auto;font-variant-numeric:tabular-nums;font-weight:600;padding-left:10px';
      row.append(dot, name, value);
      box.append(row);
    }
  }, [pakistan, india, added, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !focusId) return;
    const area = areas.find((item) => item.id === focusId);
    if (!area) return;
    const layer = L.geoJSON(area.geometry as GeoJSON.GeoJsonObject);
    const bounds = layer.getBounds();
    if (bounds.isValid()) map.fitBounds(bounds.pad(0.35), { maxZoom: 4, animate: false });
    // Fit only when a new area is chosen. Dragging that area must not pull the globe back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, ready]);

  useEffect(() => {
    const map = mapRef.current;
    const group = areasRef.current;
    if (!map || !group || !ready) return;
    group.clearLayers();
    const hot = new Set(hotIds);
    for (const area of areas) {
      const active = hot.has(area.id);
      const layer = L.geoJSON(area.geometry as GeoJSON.GeoJsonObject, {
        pane: 'overlayPane',
        style: {
          color: active ? '#ffffff' : area.fixed ? '#fbbf24' : '#38bdf8',
          weight: active ? 3 : area.fixed ? 2.4 : 1.6,
          fillColor: area.fixed ? '#fbbf24' : '#38bdf8',
          fillOpacity: active ? 0.34 : 0.16,
        },
      });
      layer.eachLayer((shape) => {
        const path = shape as L.Path;
        path.on('mousedown', (event) => {
          if (area.fixed || drawToolRef.current) return;
          L.DomEvent.stopPropagation(event);
          map.dragging.disable();
          const origin = event.latlng;
          const base = area.geometry;
          let draft: GeoJSON.Geometry | null = null;
          let preview: L.GeoJSON | null = null;
          const move = (ev: L.LeafletMouseEvent) => {
            draft = shiftGeometry(base, ev.latlng.lat - origin.lat, ev.latlng.lng - origin.lng);
            preview?.remove();
            preview = L.geoJSON(draft as GeoJSON.GeoJsonObject, {
              pane: 'overlayPane',
              interactive: false,
              style: { color: '#e0f2fe', weight: 2, dashArray: '4 3', fillOpacity: 0.12 },
            }).addTo(map);
          };
          const up = () => {
            map.off('mousemove', move);
            window.removeEventListener('mouseup', up);
            preview?.remove();
            if (!drawToolRef.current) map.dragging.enable();
            if (draft) onAreaMovedRef.current(area.id, draft);
          };
          map.on('mousemove', move);
          window.addEventListener('mouseup', up);
        });
      });
      group.addLayer(layer);
      layer.eachLayer((shape) => {
        const el = (shape as L.Path).getElement?.() as SVGElement | undefined;
        if (el) el.style.cursor = area.fixed || drawTool ? 'default' : 'move';
      });
      const center = centroidOfGeometry(area.geometry);
      if (!center) continue;
      const label = area.fixed ? `${area.name} · fixed` : area.name;
      group.addLayer(
        L.marker([center.lat, center.lon], {
          interactive: false,
          pane: 'markerPane',
          icon: L.divIcon({
            className: '',
            html: `<div style="transform:translate(-50%,-120%);background:rgba(11,22,34,.9);color:#e5e7eb;border-radius:4px;padding:1px 5px;font:11px/1.3 sans-serif;white-space:nowrap;max-width:160px;overflow:hidden;text-overflow:ellipsis">${escapeHtml(label)}</div>`,
            iconSize: [0, 0],
          }),
        }),
      );
    }
  }, [areas, hotIds, drawTool, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    finishDrawRef.current = null;
    if (!drawTool) {
      map.dragging.enable();
      map.doubleClickZoom.enable();
      return;
    }
    const previewStyle = { color: '#38bdf8', weight: 1.5, dashArray: '4 3', fillOpacity: 0.12 };
    if (drawTool === 'polygon') {
      map.dragging.enable();
      map.doubleClickZoom.disable();
      const points: L.LatLng[] = [];
      let preview: L.Polyline | null = null;
      const redraw = (cursor?: L.LatLng) => {
        preview?.remove();
        const line = cursor ? [...points, cursor] : [...points];
        if (line.length < 2) return;
        preview = L.polyline(line, previewStyle).addTo(map);
      };
      const close = () => {
        if (points.length < 3) return;
        const ring = points.map((point) => [point.lng, point.lat] as [number, number]);
        ring.push(ring[0]);
        points.length = 0;
        preview?.remove();
        preview = null;
        onDrawnRef.current({ type: 'Polygon', coordinates: [ring] }, 'Polygon');
      };
      finishDrawRef.current = close;
      const addPoint = (event: L.LeafletMouseEvent) => {
        if (points.length >= 3) {
          const first = map.latLngToContainerPoint(points[0]);
          const here = map.latLngToContainerPoint(event.latlng);
          if (first.distanceTo(here) < 14) {
            close();
            return;
          }
        }
        points.push(event.latlng);
        redraw();
      };
      const move = (event: L.LeafletMouseEvent) => redraw(event.latlng);
      const double = (event: L.LeafletMouseEvent) => {
        L.DomEvent.stop(event.originalEvent);
        while (points.length && points[points.length - 1].distanceTo(event.latlng) < 5000) points.pop();
        close();
      };
      map.on('click', addPoint);
      map.on('mousemove', move);
      map.on('dblclick', double);
      return () => {
        finishDrawRef.current = null;
        map.off('click', addPoint);
        map.off('mousemove', move);
        map.off('dblclick', double);
        preview?.remove();
        map.doubleClickZoom.enable();
      };
    }
    map.dragging.disable();
    let start: L.LatLng | null = null;
    let rect: L.Rectangle | null = null;
    let circle: L.Circle | null = null;
    let listening = false;
    const clearPreview = () => {
      rect?.remove();
      circle?.remove();
      rect = null;
      circle = null;
    };
    const finish = (end: L.LatLng) => {
      if (!start) return;
      const origin = start;
      start = null;
      clearPreview();
      if (listening) {
        window.removeEventListener('mouseup', onWindowUp);
        listening = false;
      }
      if (drawTool === 'circle') {
        const km = haversineKm(origin.lat, origin.lng, end.lat, end.lng);
        if (km < 1) return;
        onDrawnRef.current(geodesicCirclePolygon(origin.lat, origin.lng, km), 'Circle');
        return;
      }
      const bounds = L.latLngBounds(origin, end);
      const height = Math.abs(bounds.getNorth() - bounds.getSouth());
      const width = Math.abs(bounds.getEast() - bounds.getWest());
      if (height < 0.02 && width < 0.02) return;
      onDrawnRef.current(rectangleGeometry(bounds), 'Rectangle');
    };
    const onWindowUp = (event: MouseEvent) => {
      if (!start || !mapRef.current) return;
      finish(mapRef.current.mouseEventToLatLng(event));
    };
    const down = (event: L.LeafletMouseEvent) => {
      start = event.latlng;
      if (drawTool === 'circle') circle = L.circle(start, { radius: 1, ...previewStyle }).addTo(map);
      else rect = L.rectangle(L.latLngBounds(start, start), previewStyle).addTo(map);
      if (!listening) {
        window.addEventListener('mouseup', onWindowUp);
        listening = true;
      }
    };
    const move = (event: L.LeafletMouseEvent) => {
      if (!start) return;
      if (circle) circle.setRadius(Math.max(1, haversineKm(start.lat, start.lng, event.latlng.lat, event.latlng.lng) * 1000));
      else rect?.setBounds(L.latLngBounds(start, event.latlng));
    };
    map.on('mousedown', down);
    map.on('mousemove', move);
    return () => {
      map.off('mousedown', down);
      map.off('mousemove', move);
      if (listening) window.removeEventListener('mouseup', onWindowUp);
      clearPreview();
      if (!drawToolRef.current) map.dragging.enable();
    };
  }, [drawTool, ready]);

  useEffect(() => {
    const group = tracksRef.current;
    if (!group || !ready) return;
    group.clearLayers();
    for (const path of paths) {
      for (const segment of path.segments) {
        if (segment.length < 2) continue;
        group.addLayer(
          L.polyline(
            segment.map((point) => L.latLng(point.lat, point.lon)),
            { pane: 'overlayPane', color: path.color, weight: 1.6, opacity: 0.8 },
          ),
        );
      }
    }
  }, [paths, ready]);

  useEffect(() => {
    const group = motionRef.current;
    if (!group || !ready) return;
    const seen = new Set<string>();
    for (const motion of motions) {
      seen.add(motion.id);
      let marker = markersRef.current.get(motion.id);
      if (!marker) {
        marker = L.circleMarker([motion.lat, motion.lon], {
          pane: 'markerPane',
          radius: motion.active ? 8 : 5,
          color: '#fff',
          weight: 2,
          fillColor: motion.color,
          fillOpacity: 1,
        });
        marker.bindTooltip(`<b>${escapeHtml(motion.name)}</b>`, { direction: 'top', offset: [0, -6] });
        group.addLayer(marker);
        markersRef.current.set(motion.id, marker);
      }
      marker.setLatLng([motion.lat, motion.lon]);
      marker.setStyle({ radius: motion.active ? 8 : 5, fillColor: motion.color });
      const flagged = marker as L.CircleMarker & { satpassActive?: boolean };
      if (flagged.satpassActive !== motion.active) {
        flagged.satpassActive = motion.active;
        if (motion.active) marker.openTooltip();
        else if (marker.isTooltipOpen()) marker.closeTooltip();
      }
    }
    for (const [id, marker] of markersRef.current) {
      if (seen.has(id)) continue;
      marker.remove();
      markersRef.current.delete(id);
    }
  }, [motions, ready]);

  return (
    <div
      className="absolute inset-0"
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = event.dataTransfer.files?.length ? 'copy' : 'copy';
      }}
      onDrop={(event) => {
        event.preventDefault();
        if (event.dataTransfer.files?.length) {
          onDropFiles(event.dataTransfer.files);
          return;
        }
        const text = event.dataTransfer.getData('text/plain');
        if (readBoundaryPayload(text)) onDropText(text);
      }}
    >
      <div ref={containerRef} className="h-full w-full" style={{ background: '#0b1622', cursor: drawTool ? 'crosshair' : undefined }} />
      <button
        type="button"
        onClick={() => mapRef.current?.setView([20, 0], 1)}
        className="absolute bottom-3 right-3 z-[1000] rounded bg-gray-950/90 px-2.5 py-1 text-[12px] text-cyan-100 ring-1 ring-white/15 hover:bg-gray-900"
      >
        Globe
      </button>
      {drawTool && (
        <div className="absolute left-16 top-3 z-[1000] flex items-center gap-2 rounded bg-gray-950/90 px-2 py-1 text-[12px] text-cyan-100 ring-1 ring-cyan-400/40">
          <span>
            {drawTool === 'circle'
              ? 'Drag from the center out to the edge.'
              : drawTool === 'polygon'
                ? 'Click each corner. Click the first point again, or Finish.'
                : 'Drag a rectangle, then release.'}
          </span>
          {drawTool === 'polygon' && (
            <button
              type="button"
              onClick={() => finishDrawRef.current?.()}
              className="rounded bg-cyan-600 px-2 py-0.5 text-[11px] font-medium text-white"
            >
              Finish
            </button>
          )}
        </div>
      )}
    </div>
  );
}
