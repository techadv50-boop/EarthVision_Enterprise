import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { addBaseMap, createSatPassMap } from './baseMap';
import { readBoundaryPayload, shiftGeometry } from './history/areas';
import type { HistoryArea, HistoryTrack } from './history/types';
import { centroidOfGeometry } from './predict/geometry';
import { COUNTRY_MARKER } from './watch/details';

interface Props {
  areas: HistoryArea[];
  hotIds: string[];
  tracks: HistoryTrack[];
  drawMode: boolean;
  focusId: string | null;
  pakistan: number;
  india: number;
  onDrawn: (geometry: GeoJSON.Polygon) => void;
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
  tracks,
  drawMode,
  focusId,
  pakistan,
  india,
  onDrawn,
  onAreaMoved,
  onDropText,
  onDropFiles,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const areasRef = useRef<L.LayerGroup | null>(null);
  const tracksRef = useRef<L.LayerGroup | null>(null);
  const legendRef = useRef<HTMLDivElement | null>(null);
  const onDrawnRef = useRef(onDrawn);
  const onAreaMovedRef = useRef(onAreaMoved);
  const drawModeRef = useRef(drawMode);
  onDrawnRef.current = onDrawn;
  onAreaMovedRef.current = onAreaMoved;
  drawModeRef.current = drawMode;
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = createSatPassMap(containerRef.current);
    map.setView([20, 0], 1);
    mapRef.current = map;
    areasRef.current = L.layerGroup().addTo(map);
    tracksRef.current = L.layerGroup().addTo(map);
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
  }, [pakistan, india, ready]);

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
          if (area.fixed || drawModeRef.current) return;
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
            if (!drawModeRef.current) map.dragging.enable();
            if (draft) onAreaMovedRef.current(area.id, draft);
          };
          map.on('mousemove', move);
          window.addEventListener('mouseup', up);
        });
      });
      group.addLayer(layer);
      layer.eachLayer((shape) => {
        const el = (shape as L.Path).getElement?.() as SVGElement | undefined;
        if (el) el.style.cursor = area.fixed || drawMode ? 'default' : 'move';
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
  }, [areas, hotIds, drawMode, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    if (!drawMode) {
      map.dragging.enable();
      return;
    }
    map.dragging.disable();
    let start: L.LatLng | null = null;
    let rect: L.Rectangle | null = null;
    let listening = false;
    const finish = (end: L.LatLng) => {
      if (!start) return;
      const origin = start;
      start = null;
      rect?.remove();
      rect = null;
      if (listening) {
        window.removeEventListener('mouseup', onWindowUp);
        listening = false;
      }
      const bounds = L.latLngBounds(origin, end);
      const height = Math.abs(bounds.getNorth() - bounds.getSouth());
      const width = Math.abs(bounds.getEast() - bounds.getWest());
      if (height < 0.02 && width < 0.02) return;
      onDrawnRef.current(rectangleGeometry(bounds));
    };
    const onWindowUp = (event: MouseEvent) => {
      if (!start || !mapRef.current) return;
      const point = mapRef.current.mouseEventToLatLng(event);
      finish(point);
    };
    const down = (event: L.LeafletMouseEvent) => {
      start = event.latlng;
      rect = L.rectangle(L.latLngBounds(start, start), {
        color: '#38bdf8',
        weight: 1.5,
        dashArray: '4 3',
        fillOpacity: 0.12,
      }).addTo(map);
      if (!listening) {
        window.addEventListener('mouseup', onWindowUp);
        listening = true;
      }
    };
    const move = (event: L.LeafletMouseEvent) => {
      if (!start || !rect) return;
      rect.setBounds(L.latLngBounds(start, event.latlng));
    };
    map.on('mousedown', down);
    map.on('mousemove', move);
    return () => {
      map.off('mousedown', down);
      map.off('mousemove', move);
      if (listening) window.removeEventListener('mouseup', onWindowUp);
      rect?.remove();
      if (!drawModeRef.current) map.dragging.enable();
    };
  }, [drawMode, ready]);

  useEffect(() => {
    const group = tracksRef.current;
    if (!group || !ready) return;
    group.clearLayers();
    const ordered = [...tracks].sort((a, b) => Number(a.active) - Number(b.active));
    for (const track of ordered) {
      for (const segment of track.segments) {
        if (segment.length < 2) continue;
        group.addLayer(
          L.polyline(
            segment.map((point) => L.latLng(point.lat, point.lon)),
            { pane: 'overlayPane', color: track.color, weight: track.active ? 3.5 : 2, opacity: track.active ? 1 : 0.85 },
          ),
        );
      }
      const marker = L.circleMarker([track.lat, track.lon], {
        pane: 'markerPane',
        radius: track.active ? 8 : 5,
        color: '#fff',
        weight: 2,
        fillColor: track.color,
        fillOpacity: 1,
      });
      marker.bindTooltip(`<b>${escapeHtml(track.name)}</b><br>${track.lat.toFixed(2)}, ${track.lon.toFixed(2)}`, {
        permanent: track.active,
        direction: 'top',
        offset: [0, -6],
      });
      group.addLayer(marker);
    }
  }, [tracks, ready]);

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
      <div ref={containerRef} className="h-full w-full" style={{ background: '#0b1622', cursor: drawMode ? 'crosshair' : undefined }} />
      <button
        type="button"
        onClick={() => mapRef.current?.setView([20, 0], 1)}
        className="absolute bottom-3 right-3 z-[1000] rounded bg-gray-950/90 px-2.5 py-1 text-[12px] text-cyan-100 ring-1 ring-white/15 hover:bg-gray-900"
      >
        Globe
      </button>
      {drawMode && (
        <div className="pointer-events-none absolute left-16 top-3 z-[1000] rounded bg-gray-950/90 px-2 py-1 text-[12px] text-cyan-100 ring-1 ring-cyan-400/40">
          Drag a rectangle on the globe, then release to add that boundary.
        </div>
      )}
    </div>
  );
}
