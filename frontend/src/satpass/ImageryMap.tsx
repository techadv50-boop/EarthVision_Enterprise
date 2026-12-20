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
  gridOn: boolean;
  datePaint: Record<string, { color: string; label: string }> | null;
  onSelect: (id: string) => void;
}

function withAlpha(hex: string, alpha: number): string {
  const value = Number.parseInt(hex.slice(1), 16);
  const red = (value >> 16) & 255;
  const green = (value >> 8) & 255;
  const blue = value & 255;
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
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

function gridStep(zoom: number): number {
  if (zoom <= 2) return 30;
  if (zoom <= 4) return 10;
  if (zoom <= 6) return 5;
  if (zoom <= 8) return 2;
  return 1;
}

function formatLat(lat: number): string {
  if (lat === 0) return '0°';
  return `${Math.abs(lat)}°${lat > 0 ? 'N' : 'S'}`;
}

function formatLon(lon: number): string {
  if (lon === 0) return '0°';
  return `${Math.abs(lon)}°${lon > 0 ? 'E' : 'W'}`;
}

function formatCoord(lat: number, lon: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${ns}, ${Math.abs(lon).toFixed(2)}°${ew}`;
}

function drawGrid(ctx: CanvasRenderingContext2D, map: L.Map, width: number, height: number) {
  const bounds = map.getBounds();
  const step = gridStep(map.getZoom());
  const south = Math.floor(bounds.getSouth() / step) * step;
  const north = Math.ceil(bounds.getNorth() / step) * step;
  const west = Math.floor(bounds.getWest() / step) * step;
  const east = Math.ceil(bounds.getEast() / step) * step;

  ctx.save();
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.45)';
  ctx.fillStyle = '#f8fafc';
  ctx.lineWidth = 1;
  ctx.font = '600 11px Inter, sans-serif';

  for (let lon = west; lon <= east; lon += step) {
    if (lon < -180 || lon > 180) continue;
    const top = map.latLngToContainerPoint([Math.min(85, bounds.getNorth()), lon]);
    const bottom = map.latLngToContainerPoint([Math.max(-85, bounds.getSouth()), lon]);
    ctx.beginPath();
    ctx.moveTo(top.x, 0);
    ctx.lineTo(bottom.x, height);
    ctx.stroke();
    const label = formatLon(lon);
    const x = Math.min(width - 28, Math.max(28, top.x));
    ctx.textAlign = 'center';
    ctx.fillText(label, x, height - 8);
  }

  for (let lat = south; lat <= north; lat += step) {
    if (lat < -85 || lat > 85) continue;
    const left = map.latLngToContainerPoint([lat, bounds.getWest()]);
    const right = map.latLngToContainerPoint([lat, bounds.getEast()]);
    ctx.beginPath();
    ctx.moveTo(0, left.y);
    ctx.lineTo(width, right.y);
    ctx.stroke();
    ctx.textAlign = 'left';
    ctx.fillText(formatLat(lat), 8, Math.min(height - 16, Math.max(14, left.y - 4)));
  }
  ctx.restore();
}

function footprintAt(items: Footprint[], lon: number, lat: number): Footprint | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (!item.imaged) continue;
    if (lat < item.south || lat > item.north) continue;
    const crossesDate = item.east - item.west > 180;
    if (!crossesDate && (lon < item.west || lon > item.east)) continue;
    if (item.rings.some((ring) => pieces(ring).some((part) => ringContains(part, lon, lat)))) return item;
  }
  return null;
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

export default function ImageryMap({
  footprints,
  coverage,
  highlighted,
  selectedId,
  gridOn,
  datePaint,
  onSelect,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hoverRef = useRef<HTMLDivElement | null>(null);
  const coordRef = useRef<HTMLDivElement | null>(null);
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const dataRef = useRef({ footprints, coverage, highlighted, selectedId, gridOn, datePaint });
  dataRef.current = { footprints, coverage, highlighted, selectedId, gridOn, datePaint };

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

    const coord = L.DomUtil.create('div') as HTMLDivElement;
    coord.style.cssText =
      'position:absolute;z-index:710;display:none;pointer-events:none;padding:1px 6px;border-radius:4px;background:rgba(3,7,18,0.94);color:#f8fafc;font:600 12px Inter,sans-serif;white-space:nowrap';
    containerRef.current.appendChild(coord);
    coordRef.current = coord;

    const redraw = () => draw(map);
    const onClick = (ev: L.LeafletMouseEvent) => {
      const hit = footprintAt(dataRef.current.footprints, ev.latlng.lng, ev.latlng.lat);
      if (hit) selectRef.current(hit.id);
    };
    const onMove = (ev: L.LeafletMouseEvent) => {
      const point = map.latLngToContainerPoint(ev.latlng);
      const hit = footprintAt(dataRef.current.footprints, ev.latlng.lng, ev.latlng.lat);
      if (dataRef.current.gridOn) {
        coord.textContent = formatCoord(ev.latlng.lat, ev.latlng.lng);
        coord.style.display = 'block';
        coord.style.left = `${point.x + 12}px`;
        coord.style.top = `${point.y + 18}px`;
      } else {
        coord.style.display = 'none';
      }
      if (!hit) {
        hover.style.display = 'none';
        return;
      }
      const painted = dataRef.current.datePaint?.[hit.id];
      hover.textContent = painted ? `${hit.label} · ${painted.label}` : hit.label;
      hover.style.display = 'block';
      hover.style.left = `${point.x + 12}px`;
      hover.style.top = `${point.y - 22}px`;
    };
    const onLeave = () => {
      hover.style.display = 'none';
      coord.style.display = 'none';
    };
    map.on('moveend', redraw);
    map.on('zoomend', redraw);
    map.on('resize', redraw);
    map.on('click', onClick);
    map.on('mousemove', onMove);
    map.on('mouseout', onLeave);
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
      map.off('mouseout', onLeave);
      canvas.remove();
      hover.remove();
      coord.remove();
      map.remove();
      mapRef.current = null;
      canvasRef.current = null;
      hoverRef.current = null;
      coordRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (map) draw(map);
  }, [footprints, coverage, highlighted, selectedId, gridOn, datePaint]);

  useEffect(() => {
    if (!gridOn && coordRef.current) coordRef.current.style.display = 'none';
  }, [gridOn]);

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
    const { footprints: items, highlighted: hot, selectedId: selected, gridOn: showGrid, datePaint: paint } = dataRef.current;
    if (showGrid) drawGrid(ctx, map, size.x, size.y);
    const bounds = map.getBounds().pad(0.25);
    const zoom = map.getZoom();
    const showLabel = zoom >= 7;
    const visible = (item: Footprint) => {
      if (!item.imaged) return false;
      if (item.north < bounds.getSouth() || item.south > bounds.getNorth()) return false;
      if (item.east - item.west <= 180 && (item.east < bounds.getWest() || item.west > bounds.getEast())) return false;
      return true;
    };
    const trace = (item: Footprint) => {
      ctx.beginPath();
      for (const ring of item.rings) traceRing(ctx, map, ring);
    };

    ctx.lineJoin = 'round';
    for (const item of items) {
      if (!visible(item) || hot.has(item.id) || item.id === selected) continue;
      trace(item);
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.78)';
      ctx.lineWidth = 1.05;
      ctx.stroke();
    }
    for (const item of items) {
      if (!visible(item) || !hot.has(item.id) || item.id === selected) continue;
      const color = paint?.[item.id]?.color ?? '#fde047';
      const many = (paint?.[item.id]?.label ?? '').includes(',');
      trace(item);
      ctx.fillStyle = withAlpha(color, 0.2);
      ctx.fill();
      ctx.strokeStyle = withAlpha(color, 0.45);
      ctx.lineWidth = 8;
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = 3.2;
      ctx.stroke();
      if (many) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }
    for (const item of items) {
      if (!visible(item) || item.id !== selected) continue;
      trace(item);
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.4)';
      ctx.lineWidth = 7;
      ctx.stroke();
      ctx.strokeStyle = '#67e8f9';
      ctx.lineWidth = 2.6;
      ctx.stroke();
    }
    for (const item of items) {
      if (!visible(item)) continue;
      const on = hot.has(item.id);
      const chosen = item.id === selected;
      if (!(chosen || showLabel)) continue;
      const point = map.latLngToContainerPoint([item.lat, item.lon]);
      ctx.fillStyle = chosen ? '#ecfeff' : on ? paint?.[item.id]?.color ?? '#fef08a' : '#e0f2fe';
      ctx.font = on || chosen ? '700 11px Inter, sans-serif' : '600 10px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(item.label, point.x, point.y);
    }
  }

  return <div ref={containerRef} className="absolute inset-0 h-full w-full" style={{ background: '#0b1622' }} />;
}
