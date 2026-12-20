import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { addBaseMap, createSatPassMap } from './baseMap';
import type { CoveragePoly, Footprint } from './imagery/footprints';

interface Props {
  footprints: Footprint[];
  coverage: CoveragePoly[];
  highlighted: Set<string>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

function pieces(ring: number[]): [number, number][][] {
  const out: [number, number][][] = [[]];
  let prev: number | null = null;
  for (let i = 0; i + 1 < ring.length; i += 2) {
    const lon = ring[i];
    const lat = ring[i + 1];
    if (prev != null && Math.abs(lon - prev) > 180) out.push([]);
    out[out.length - 1].push([lon, lat]);
    prev = lon;
  }
  return out.filter((part) => part.length >= 3);
}

function ringContains(ring: [number, number][], lon: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const crosses = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-12) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

function footprintAt(items: Footprint[], lon: number, lat: number): Footprint | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (lat < item.south || lat > item.north) continue;
    const crossesDate = item.east - item.west > 180;
    if (!crossesDate && (lon < item.west || lon > item.east)) continue;
    if (item.rings.some((ring) => pieces(ring).some((part) => ringContains(part, lon, lat)))) return item;
  }
  return null;
}

function coverageContains(coverage: CoveragePoly[], lon: number, lat: number): boolean {
  for (const poly of coverage) {
    if (lat < poly.south || lat > poly.north || lon < poly.west || lon > poly.east) continue;
    const outer = pieces(poly.ring).some((part) => ringContains(part, lon, lat));
    if (!outer) continue;
    const hole = poly.holes.some((ring) => pieces(ring).some((part) => ringContains(part, lon, lat)));
    if (!hole) return true;
  }
  return false;
}

function traceRing(ctx: CanvasRenderingContext2D, map: L.Map, ring: number[]) {
  for (const part of pieces(ring)) {
    part.forEach(([lon, lat], index) => {
      const point = map.latLngToContainerPoint([lat, lon]);
      if (index === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    });
    ctx.closePath();
  }
}

export default function ImageryMap({ footprints, coverage, highlighted, selectedId, onSelect }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hoverRef = useRef<HTMLDivElement | null>(null);
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const dataRef = useRef({ footprints, coverage, highlighted, selectedId });
  dataRef.current = { footprints, coverage, highlighted, selectedId };

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = createSatPassMap(containerRef.current);
    map.setMaxZoom(10);
    mapRef.current = map;
    addBaseMap(map);

    const canvas = L.DomUtil.create('canvas') as HTMLCanvasElement;
    canvas.style.pointerEvents = 'none';
    map.getPanes().overlayPane.appendChild(canvas);
    canvasRef.current = canvas;

    const hover = L.DomUtil.create('div') as HTMLDivElement;
    hover.style.cssText =
      'position:absolute;z-index:700;display:none;pointer-events:none;padding:1px 6px;border-radius:4px;background:rgba(3,7,18,0.94);color:#fff;font:600 12px Inter,sans-serif';
    containerRef.current.appendChild(hover);
    hoverRef.current = hover;

    const redraw = () => draw(map);
    const onClick = (ev: L.LeafletMouseEvent) => {
      const hit = footprintAt(dataRef.current.footprints, ev.latlng.lng, ev.latlng.lat);
      if (hit) selectRef.current(hit.id);
    };
    const onMove = (ev: L.LeafletMouseEvent) => {
      const hit = footprintAt(dataRef.current.footprints, ev.latlng.lng, ev.latlng.lat);
      if (!hit) {
        hover.style.display = 'none';
        return;
      }
      const swath = dataRef.current.coverage;
      const cameraOn = swath.length ? coverageContains(swath, ev.latlng.lng, ev.latlng.lat) : hit.imaged;
      hover.textContent = cameraOn ? hit.label : `${hit.label} · camera off`;
      hover.style.display = 'block';
      const point = map.latLngToContainerPoint(ev.latlng);
      hover.style.left = `${point.x + 12}px`;
      hover.style.top = `${point.y + 12}px`;
    };
    map.on('moveend', redraw);
    map.on('zoomend', redraw);
    map.on('resize', redraw);
    map.on('click', onClick);
    map.on('mousemove', onMove);
    const timer = window.setTimeout(() => {
      map.invalidateSize();
      draw(map);
    }, 300);
    return () => {
      window.clearTimeout(timer);
      map.off('moveend', redraw);
      map.off('zoomend', redraw);
      map.off('resize', redraw);
      map.off('click', onClick);
      map.off('mousemove', onMove);
      canvas.remove();
      hover.remove();
      map.remove();
      mapRef.current = null;
      canvasRef.current = null;
      hoverRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (map) draw(map);
  }, [footprints, coverage, highlighted, selectedId]);

  function draw(map: L.Map) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const size = map.getSize();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(size.x * dpr));
    canvas.height = Math.max(1, Math.round(size.y * dpr));
    canvas.style.width = `${size.x}px`;
    canvas.style.height = `${size.y}px`;
    const origin = map.containerPointToLayerPoint([0, 0]);
    canvas.style.transform = 'none';
    L.DomUtil.setPosition(canvas, origin);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.x, size.y);

    const { footprints: items, coverage: swath, highlighted: hot, selectedId: selected } = dataRef.current;
    const bounds = map.getBounds().pad(0.25);
    const zoom = map.getZoom();
    const showLabel = zoom >= 7;
    const swathMode = swath.length > 0;
    for (const item of items) {
      if (item.north < bounds.getSouth() || item.south > bounds.getNorth()) continue;
      if (item.east - item.west <= 180 && (item.east < bounds.getWest() || item.west > bounds.getEast())) continue;
      const on = hot.has(item.id);
      const chosen = item.id === selected;
      ctx.beginPath();
      for (const ring of item.rings) traceRing(ctx, map, ring);
      if (swathMode) {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
        ctx.strokeStyle = item.imaged ? '#ef4444' : '#000000';
        ctx.lineWidth = 0.8;
      } else if (chosen) {
        ctx.fillStyle = 'rgba(34, 211, 238, 0.4)';
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 2.4;
      } else if (on) {
        ctx.fillStyle = 'rgba(239, 68, 68, 0.55)';
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 1.8;
      } else if (item.imaged) {
        ctx.fillStyle = 'rgba(220, 38, 38, 0.42)';
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 1;
      } else {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 0.8;
      }
      ctx.fill();
      ctx.stroke();
    }
    if (swathMode) {
      ctx.fillStyle = 'rgba(220, 38, 38, 0.5)';
      for (const poly of swath) {
        if (poly.north < bounds.getSouth() || poly.south > bounds.getNorth()) continue;
        if (poly.east < bounds.getWest() || poly.west > bounds.getEast()) continue;
        ctx.beginPath();
        traceRing(ctx, map, poly.ring);
        for (const hole of poly.holes) traceRing(ctx, map, hole);
        ctx.fill('evenodd');
      }
      for (const item of items) {
        if (item.north < bounds.getSouth() || item.south > bounds.getNorth()) continue;
        if (item.east - item.west <= 180 && (item.east < bounds.getWest() || item.west > bounds.getEast())) continue;
        const on = hot.has(item.id);
        const chosen = item.id === selected;
        ctx.beginPath();
        for (const ring of item.rings) traceRing(ctx, map, ring);
        if (chosen) {
          ctx.strokeStyle = '#22d3ee';
          ctx.lineWidth = 2.4;
        } else if (on) {
          ctx.strokeStyle = '#fbbf24';
          ctx.lineWidth = 1.8;
        } else {
          ctx.strokeStyle = item.imaged ? 'rgba(254, 202, 202, 0.9)' : 'rgba(0, 0, 0, 0.85)';
          ctx.lineWidth = 0.8;
        }
        ctx.stroke();
      }
    }
    for (const item of items) {
      if (!item.imaged || item.north < bounds.getSouth() || item.south > bounds.getNorth()) continue;
      if (item.east - item.west <= 180 && (item.east < bounds.getWest() || item.west > bounds.getEast())) continue;
      const on = hot.has(item.id);
      const chosen = item.id === selected;
      if (!(chosen || showLabel)) continue;
      const point = map.latLngToContainerPoint([item.lat, item.lon]);
      ctx.fillStyle = chosen ? '#ecfeff' : on ? '#fde68a' : '#fee2e2';
      ctx.font = '600 10px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(item.label, point.x, point.y);
    }
  }

  return <div ref={containerRef} className="absolute inset-0 h-full w-full" style={{ background: '#0b1622' }} />;
}
