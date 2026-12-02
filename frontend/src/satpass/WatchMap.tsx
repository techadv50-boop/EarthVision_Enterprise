import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { addBaseMap, createSatPassMap } from './baseMap';
import MapGrid from './mapGrid';
import MapNotesLayer, { type MapNote } from './mapNotes';
import { destinationPoint } from './predict/footprint';
import { haversineKm } from './predict/geometry';
import type { WatchHit } from './watch/scan';
import { COUNTRY_MARKER, countryMarkerColor, isNationalImaging, markerGroup, originOf, type MarkerGroup } from './watch/details';

export type WatchLayerRole = 'select' | 'guide-country' | 'guide-province';

export interface WatchLayer {
  role: WatchLayerRole;
  data: GeoJSON.FeatureCollection;
}

export interface WatchTrackLine {
  key: string;
  name: string;
  color: string;
  showPath: boolean;
  swathKm: number | null;
  segments: { lat: number; lon: number }[][];
  swath: GeoJSON.Polygon[];
}

export interface WatchTrackMotion {
  key: string;
  name: string;
  color: string;
  lat: number;
  lon: number;
  altKm: number;
  speedKmS: number;
  headingDeg: number | null;
}

interface Props {
  layers: WatchLayer[];
  selectedName: string | null;
  guideName: string | null;
  hits: WatchHit[];
  onArea: (feature: GeoJSON.Feature) => void;
  onSat: (hit: WatchHit) => void;
  onTrackKey: (key: string) => void;
  trackedKeys: string[];
  trackLines: WatchTrackLine[];
  trackMotion: WatchTrackMotion[];
  counts: Record<MarkerGroup, number>;
  highlight: MarkerGroup | null;
  onHighlight: (group: MarkerGroup) => void;
  showNational: boolean;
  scanning: boolean;
  notes?: MapNote[];
  onNotes?: (notes: MapNote[]) => void;
}

function featureName(feature: GeoJSON.Feature | undefined): string {
  return String((feature?.properties as { name?: string } | null)?.name || '');
}

function boundaryStyle(name: string, selectedName: string | null): L.PathOptions {
  const on = Boolean(selectedName && name === selectedName);
  return {
    color: on ? '#fbbf24' : '#67e8f9',
    weight: on ? 2.5 : 1,
    fillColor: on ? '#fbbf24' : '#155e75',
    fillOpacity: on ? 0.38 : 0.16,
  };
}

function layerStyle(role: WatchLayerRole, name: string, selectedName: string | null, guideName: string | null): L.PathOptions {
  if (role === 'guide-country') {
    return { color: '#e2e8f0', weight: 1.8, opacity: 0.9, fillOpacity: 0 };
  }
  if (role === 'guide-province') {
    const on = Boolean(guideName && name === guideName);
    return {
      color: on ? '#fbbf24' : '#38bdf8',
      weight: on ? 2.2 : 1,
      opacity: 0.95,
      fillOpacity: 0,
    };
  }
  return boundaryStyle(name, selectedName);
}

export default function WatchMap({
  layers,
  selectedName,
  guideName,
  hits,
  onArea,
  onSat,
  onTrackKey,
  trackedKeys,
  trackLines,
  trackMotion,
  counts,
  highlight,
  onHighlight,
  showNational,
  scanning,
  notes = [],
  onNotes,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const [leafletMap, setLeafletMap] = useState<L.Map | null>(null);
  const areasRef = useRef<L.GeoJSON | null>(null);
  const marksRef = useRef<L.LayerGroup | null>(null);
  const tracksRef = useRef<L.LayerGroup | null>(null);
  const motionRef = useRef<L.LayerGroup | null>(null);
  const onAreaRef = useRef(onArea);
  onAreaRef.current = onArea;
  const onSatRef = useRef(onSat);
  onSatRef.current = onSat;
  const onTrackKeyRef = useRef(onTrackKey);
  onTrackKeyRef.current = onTrackKey;
  const selectedRef = useRef(selectedName);
  selectedRef.current = selectedName;
  const guideRef = useRef(guideName);
  guideRef.current = guideName;
  const legendRef = useRef<HTMLDivElement | null>(null);
  const onHighlightRef = useRef(onHighlight);
  onHighlightRef.current = onHighlight;
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = createSatPassMap(containerRef.current);
    map.setMaxZoom(8);
    mapRef.current = map;
    areasRef.current = L.geoJSON(undefined, { pane: 'overlayPane' }).addTo(map);
    tracksRef.current = L.layerGroup().addTo(map);
    motionRef.current = L.layerGroup().addTo(map);
    marksRef.current = L.layerGroup().addTo(map);
    const measureLayer = L.layerGroup().addTo(map);
    const measuring = { on: false, points: [] as L.LatLng[] };
    const measure = new L.Control({ position: 'bottomleft' });
    measure.onAdd = () => {
      const wrap = L.DomUtil.create('div');
      wrap.style.cssText =
        'background:rgba(11,22,34,.92);color:#e5e7eb;padding:6px;border-radius:8px;font:12px/1.35 sans-serif;box-shadow:0 1px 4px rgba(0,0,0,.35)';
      L.DomEvent.disableClickPropagation(wrap);
      L.DomEvent.disableScrollPropagation(wrap);
      const button = L.DomUtil.create('button', '', wrap) as HTMLButtonElement;
      button.type = 'button';
      button.textContent = 'Measure';
      button.style.cssText =
        'border:0;border-radius:6px;background:#155e75;color:#fff;padding:4px 8px;cursor:pointer;font:inherit';
      const hint = L.DomUtil.create('div', '', wrap);
      hint.style.cssText = 'margin-top:4px;max-width:190px';
      hint.textContent = 'Click two points. Along the track is the length. Across it is the width.';
      const result = L.DomUtil.create('div', '', wrap);
      result.style.cssText = 'margin-top:4px;font-weight:600';
      const drop = (latlng: L.LatLng) => {
        measuring.points.push(latlng);
        measureLayer.addLayer(
          L.circleMarker(latlng, { radius: 4, color: '#fff', weight: 2, fillColor: '#22d3ee', fillOpacity: 1 }),
        );
        if (measuring.points.length < 2) return;
        const start = measuring.points[measuring.points.length - 2];
        const end = measuring.points[measuring.points.length - 1];
        const km = haversineKm(start.lat, start.lng, end.lat, end.lng);
        measureLayer.addLayer(L.polyline([start, end], { color: '#22d3ee', weight: 2, dashArray: '5 4' }));
        const shown = km < 10 ? `${km.toFixed(2)} km` : `${km.toLocaleString(undefined, { maximumFractionDigits: 1 })} km`;
        result.textContent = shown;
        measureLayer.addLayer(
          L.marker(L.latLng((start.lat + end.lat) / 2, (start.lng + end.lng) / 2), {
            interactive: false,
            icon: L.divIcon({
              className: '',
              html: `<div style="background:#0b1622;color:#e5e7eb;border:1px solid #22d3ee;border-radius:4px;padding:1px 4px;font:11px/1.3 sans-serif;white-space:nowrap">${shown}</div>`,
              iconSize: [80, 18],
              iconAnchor: [40, 9],
            }),
          }),
        );
      };
      (map as L.Map & { satpassMeasure?: (latlng: L.LatLng) => void }).satpassMeasure = (latlng) => {
        if (measuring.on) drop(latlng);
      };
      button.onclick = (event) => {
        L.DomEvent.stopPropagation(event);
        measuring.on = !measuring.on;
        (map as L.Map & { satpassMeasuring?: boolean }).satpassMeasuring = measuring.on;
        button.textContent = measuring.on ? 'Measuring' : 'Measure';
        button.style.background = measuring.on ? '#0891b2' : '#155e75';
        if (!measuring.on) {
          measuring.points = [];
          measureLayer.clearLayers();
          result.textContent = '';
        }
      };
      map.on('click', (event) => {
        if (measuring.on) drop(event.latlng);
      });
      return wrap;
    };
    measure.addTo(map);
    const legend = new L.Control({ position: 'topright' });
    legend.onAdd = () => {
      const box = L.DomUtil.create('div');
      box.style.cssText =
        'background:rgba(11,22,34,.92);color:#e5e7eb;padding:6px;border-radius:8px;font:12px/1.4 sans-serif;box-shadow:0 1px 4px rgba(0,0,0,.35)';
      L.DomEvent.disableClickPropagation(box);
      L.DomEvent.disableScrollPropagation(box);
      legendRef.current = box;
      return box;
    };
    legend.addTo(map);
    addBaseMap(map);
    setLeafletMap(map);
    setReady(true);
    const invalidate = () => map.invalidateSize();
    const t1 = window.setTimeout(invalidate, 50);
    const t2 = window.setTimeout(invalidate, 250);
    const ro = new ResizeObserver(invalidate);
    ro.observe(containerRef.current);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      setLeafletMap(null);
      areasRef.current = null;
      tracksRef.current = null;
      motionRef.current = null;
      marksRef.current = null;
      setReady(false);
    };
  }, []);

  useEffect(() => {
    const box = legendRef.current;
    if (!box || !ready) return;
    const rows: [MarkerGroup, string, string][] = [
      ['pakistan', 'Pakistan', COUNTRY_MARKER.pakistan],
      ['india', 'India', COUNTRY_MARKER.india],
      ['other', 'Other', COUNTRY_MARKER.other],
    ];
    box.replaceChildren();
    for (const [group, label, color] of rows) {
      const button = document.createElement('button');
      button.type = 'button';
      const active = highlight === group;
      button.style.cssText = `display:flex;align-items:center;gap:8px;width:100%;border:0;border-radius:6px;padding:3px 6px;cursor:pointer;color:#e5e7eb;background:${active ? 'rgba(255,255,255,.14)' : 'transparent'};font:inherit;text-align:left`;
      const dot = document.createElement('span');
      dot.style.cssText = `width:10px;height:10px;border-radius:50%;background:${color};display:inline-block;flex:none`;
      const name = document.createElement('span');
      name.textContent = label;
      const count = document.createElement('span');
      count.textContent = String(counts[group]);
      count.style.cssText = 'margin-left:auto;font-variant-numeric:tabular-nums;font-weight:600';
      button.append(dot, name, count);
      button.onclick = (event) => {
        L.DomEvent.stopPropagation(event);
        onHighlightRef.current(group);
      };
      box.append(button);
    }
  }, [counts, highlight, ready]);

  useEffect(() => {
    const map = mapRef.current;
    const areas = areasRef.current;
    if (!map || !areas || !ready) return;
    areas.clearLayers();
    let focus: L.GeoJSON | null = null;
    for (const entry of layers) {
      if (!entry.data.features.length) continue;
      const layer = L.geoJSON(entry.data as GeoJSON.GeoJsonObject, {
        pane: 'overlayPane',
        interactive: true,
        style: (feat) =>
          layerStyle(entry.role, featureName(feat as GeoJSON.Feature), selectedRef.current, guideRef.current),
        onEachFeature: (feat, shape) => {
          const feature = feat as GeoJSON.Feature;
          const name = featureName(feature) || 'Area';
          shape.bindTooltip(name, { sticky: true });
          (shape as L.Path & { feature?: GeoJSON.Feature; watchRole?: WatchLayerRole }).feature = feature;
          (shape as L.Path & { watchRole?: WatchLayerRole }).watchRole = entry.role;
          shape.on('click', (ev) => {
            L.DomEvent.stopPropagation(ev);
            const live = map as L.Map & { satpassMeasuring?: boolean; satpassMeasure?: (latlng: L.LatLng) => void };
            if (live.satpassMeasuring) {
              live.satpassMeasure?.(ev.latlng);
              return;
            }
            onAreaRef.current(feature);
          });
        },
      });
      layer.eachLayer((child) => areas.addLayer(child));
      if (entry.data.features.length) focus = layer;
    }
    if (focus) {
      const bounds = focus.getBounds();
      if (bounds.isValid()) map.fitBounds(bounds, { padding: [28, 28], maxZoom: 6, animate: false });
    }
  }, [layers, ready]);

  useEffect(() => {
    const areas = areasRef.current;
    if (!areas || !ready) return;
    areas.eachLayer((layer) => {
      const path = layer as L.Path & { feature?: GeoJSON.Feature; watchRole?: WatchLayerRole };
      if (!path.setStyle || !path.feature || !path.watchRole) return;
      path.setStyle(layerStyle(path.watchRole, featureName(path.feature), selectedName, guideName));
    });
  }, [selectedName, guideName, ready, layers]);

  const framedKey = useRef('');
  useEffect(() => {
    const map = mapRef.current;
    const areas = areasRef.current;
    if (!showNational) {
      framedKey.current = '';
      return;
    }
    if (!map || !areas || !ready || scanning) return;
    const nationals = hits.filter((hit) => isNationalImaging(hit.name));
    if (!nationals.length) return;
    const key = nationals.map((hit) => hit.noradId ?? hit.name).join(',');
    if (framedKey.current === key) return;
    const bounds = L.latLngBounds(nationals.map((hit) => [hit.lat, hit.lon] as [number, number]));
    if (!bounds.isValid()) return;
    framedKey.current = key;
    map.fitBounds(bounds, { padding: [48, 48], maxZoom: 3, animate: false });
  }, [showNational, scanning, hits, ready, selectedName]);

  useEffect(() => {
    const tracks = tracksRef.current;
    if (!tracks || !ready) return;
    tracks.clearLayers();
    for (const line of trackLines) {
      if (line.showPath) for (const segment of line.segments) {
        if (segment.length < 2) continue;
        tracks.addLayer(
          L.polyline(
            segment.map((point) => L.latLng(point.lat, point.lon)),
            { pane: 'overlayPane', color: line.color, weight: 2.5, opacity: 0.95 },
          ),
        );
      }
      const swathColor = countryMarkerColor(line.name);
      let lengthKm = 0;
      let labelAt: { lat: number; lon: number } | null = null;
      let longest = 0;
      for (const segment of line.segments) {
        for (let i = 1; i < segment.length; i += 1) {
          lengthKm += haversineKm(segment[i - 1].lat, segment[i - 1].lon, segment[i].lat, segment[i].lon);
        }
        if (segment.length > longest) {
          longest = segment.length;
          labelAt = segment[Math.floor(segment.length / 2)];
        }
      }
      if (labelAt && (line.showPath || line.swath.length)) {
        const lengthText =
          lengthKm < 10
            ? `${lengthKm.toFixed(2)} km`
            : `${lengthKm.toLocaleString(undefined, { maximumFractionDigits: 0 })} km`;
        const bits = [`Length ${lengthText}`];
        if (line.swathKm != null && line.swathKm > 0) bits.push(`Width ${line.swathKm} km`);
        tracks.addLayer(
          L.marker([labelAt.lat, labelAt.lon], {
            interactive: false,
            icon: L.divIcon({
              className: '',
              html: `<div style="background:rgba(11,22,34,.92);color:#e5e7eb;border-radius:4px;padding:2px 6px;font:11px/1.3 sans-serif;white-space:nowrap">${bits.join(' · ')}</div>`,
              iconSize: [180, 18],
              iconAnchor: [90, 24],
            }),
          }),
        );
      }
      for (const poly of line.swath) {
        tracks.addLayer(
          L.geoJSON(poly, {
            pane: 'overlayPane',
            style: { color: swathColor, weight: 1, opacity: 0.9, fillColor: swathColor, fillOpacity: 0.28 },
          }),
        );
      }
    }
  }, [trackLines, ready]);

  useEffect(() => {
    const motionLayer = motionRef.current;
    if (!motionLayer || !ready) return;
    motionLayer.clearLayers();
    for (const motion of trackMotion) {
      const here = L.latLng(motion.lat, motion.lon);
      const satMarker = L.circleMarker(here, {
        pane: 'markerPane',
        radius: 7,
        color: '#fff',
        weight: 2,
        fillColor: motion.color,
        fillOpacity: 1,
      }).bindTooltip(
        `<b>${motion.name}</b><br>${motion.lat.toFixed(2)}, ${motion.lon.toFixed(2)} · ${motion.altKm.toFixed(0)} km<br>${motion.speedKmS.toFixed(2)} km/s<br>Click for details`,
        { permanent: true, direction: 'top', offset: [0, -8] },
      );
      satMarker.on('click', (ev) => {
        L.DomEvent.stopPropagation(ev);
        onTrackKeyRef.current(motion.key);
      });
      motionLayer.addLayer(satMarker);
      const satEl = satMarker.getElement() as SVGElement | undefined;
      if (satEl) satEl.style.cursor = 'pointer';
      if (motion.headingDeg != null) {
        const tip = destinationPoint(motion.lat, motion.lon, motion.headingDeg, Math.max(180, motion.altKm * 0.2));
        motionLayer.addLayer(
          L.polyline([here, L.latLng(tip.lat, tip.lon)], {
            pane: 'overlayPane',
            color: motion.color,
            weight: 3,
            opacity: 1,
          }),
        );
      }
    }
  }, [trackMotion, ready]);

  useEffect(() => {
    const marks = marksRef.current;
    if (!marks || !ready) return;
    marks.clearLayers();
    const plotted = hits
      .filter((hit) => hit.relation === 'overhead' || (showNational && isNationalImaging(hit.name)))
      .sort((a, b) => {
        const aOn = highlight != null && markerGroup(a.name) === highlight ? 1 : 0;
        const bOn = highlight != null && markerGroup(b.name) === highlight ? 1 : 0;
        return aOn - bOn;
      });
    const tracked = new Set(trackedKeys);
    for (const hit of plotted) {
      const key = hit.noradId != null ? `n${hit.noradId}` : hit.line1;
      const on = tracked.has(key);
      const color = countryMarkerColor(hit.name);
      const group = markerGroup(hit.name);
      const lit = highlight == null || highlight === group;
      const marker = L.circleMarker([hit.lat, hit.lon], {
        pane: 'markerPane',
        radius: highlight === group ? 9 : 6,
        color: lit ? '#fff' : '#0b1622',
        weight: highlight === group || on ? 2.5 : 1,
        fillColor: color,
        fillOpacity: lit ? 1 : 0.15,
      });
      marker.bindTooltip(
        `<b>${hit.name}</b><br>${originOf(hit.name)?.country ?? 'Other country'} · ${hit.constellation}<br>${hit.relation === 'overhead' ? 'Over the area' : 'Outside the area'}<br>Click for details`,
        { direction: 'top', offset: [0, -4] },
      );
      marker.on('click', (ev) => {
        L.DomEvent.stopPropagation(ev);
        onSatRef.current(hit);
      });
      marks.addLayer(marker);
      const el = marker.getElement() as SVGElement | undefined;
      if (el) el.style.cursor = 'pointer';
    }
  }, [hits, trackedKeys, highlight, showNational, ready]);

  return (
    <>
      <div ref={containerRef} className="absolute inset-0 h-full w-full" style={{ background: '#0b1622' }} />
      <MapNotesLayer map={leafletMap} notes={notes} onChange={onNotes ?? (() => undefined)} />
      <MapGrid map={leafletMap} />
    </>
  );
}
