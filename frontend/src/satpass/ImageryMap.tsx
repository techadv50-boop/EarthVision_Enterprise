import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { addBaseMap, createSatPassMap, paneCanvas } from './baseMap';
import type { Footprint } from './imagery/footprints';

interface Props {
  footprints: Footprint[];
  highlighted: Set<string>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

function pieces(ring: number[]): L.LatLngExpression[][] {
  const out: L.LatLngExpression[][] = [[]];
  let prev: number | null = null;
  for (let i = 0; i + 1 < ring.length; i += 2) {
    const lon = ring[i];
    const lat = ring[i + 1];
    if (prev != null && Math.abs(lon - prev) > 180) out.push([]);
    out[out.length - 1].push([lat, lon]);
    prev = lon;
  }
  return out.filter((part) => part.length >= 3);
}

function inView(item: Footprint, bounds: L.LatLngBounds): boolean {
  return bounds.contains([item.lat, item.lon]) || bounds.pad(0.4).contains([item.lat, item.lon]);
}

export default function ImageryMap({ footprints, highlighted, selectedId, onSelect }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const dataRef = useRef({ footprints, highlighted, selectedId });
  dataRef.current = { footprints, highlighted, selectedId };

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = createSatPassMap(containerRef.current);
    map.setMaxZoom(10);
    mapRef.current = map;
    addBaseMap(map);
    layerRef.current = L.layerGroup().addTo(map);
    const redraw = () => draw(map);
    map.on('moveend', redraw);
    map.on('zoomend', redraw);
    const timer = window.setTimeout(() => {
      map.invalidateSize();
      draw(map);
    }, 300);
    return () => {
      window.clearTimeout(timer);
      map.off('moveend', redraw);
      map.off('zoomend', redraw);
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (map) draw(map);
  }, [footprints, highlighted, selectedId]);

  function draw(map: L.Map) {
    const layer = layerRef.current;
    if (!layer) return;
    layer.clearLayers();
    const { footprints: items, highlighted: hot, selectedId: selected } = dataRef.current;
    const bounds = map.getBounds();
    const zoom = map.getZoom();
    const renderer = paneCanvas(map, 'overlayPane');
    const showLabel = zoom >= 7;
    for (const item of items) {
      if (!inView(item, bounds)) continue;
      const on = hot.has(item.id);
      const chosen = item.id === selected;
      const color = chosen ? '#22d3ee' : on ? '#fbbf24' : item.imaged ? '#94a3b8' : '#475569';
      for (const part of pieces(item.ring)) {
        const poly = L.polygon(part, {
          renderer,
          color,
          weight: chosen ? 2.5 : on ? 1.8 : item.imaged ? 0.9 : 0.5,
          fillColor: color,
          fillOpacity: on ? 0.32 : item.imaged ? 0.08 : 0.03,
          opacity: item.imaged || on ? 0.95 : 0.4,
        });
        poly.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          selectRef.current(item.id);
        });
        poly.bindTooltip(
          item.imaged ? item.label : `${item.label} · camera off over ocean`,
          { sticky: true },
        );
        layer.addLayer(poly);
      }
      if (item.imaged && (chosen || showLabel)) {
        layer.addLayer(
          L.marker([item.lat, item.lon], {
            interactive: false,
            keyboard: false,
            icon: L.divIcon({
              className: '',
              html: `<div style="color:${on ? '#fde68a' : '#e2e8f0'};font:600 10px Inter,sans-serif;text-shadow:0 1px 2px #000;white-space:nowrap">${item.label}</div>`,
              iconSize: [48, 14],
              iconAnchor: [24, 7],
            }),
          }),
        );
      }
    }
  }

  return <div ref={containerRef} className="absolute inset-0 h-full w-full" style={{ background: '#0b1622' }} />;
}
