import { useEffect, useRef, useState } from 'react';
import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { readBoundaryPayload, shiftGeometry } from './history/areas';
import type { DrawTool, HistoryArea, HistoryMotion, HistoryPath } from './history/types';
import { LANDMARKS } from './landmarks';
import { portsAreOn, PortsButton, subscribePorts } from './portsLayer';
import { EventToolbar, type MapNote, type NoteTool } from './mapNotes';
import { formatCursorDeg, formatGridDeg, GridButton, gridIsMajor, gridStep, gridTicks, useGridOn } from './mapGrid';
import { centroidOfGeometry, geodesicCirclePolygon, haversineKm } from './predict/geometry';
import { COUNTRY_MARKER } from './watch/details';

interface Props {
  areas: HistoryArea[];
  hotIds: string[];
  paths: HistoryPath[];
  motions: HistoryMotion[];
  when: Date;
  drawTool: DrawTool | null;
  focusId: string | null;
  pakistan: number;
  india: number;
  added: number;
  onDrawn: (geometry: GeoJSON.Polygon, label: string) => void;
  onAreaMoved: (id: string, geometry: GeoJSON.Geometry) => void;
  onDropText: (text: string) => void;
  onDropFiles: (files: FileList) => void;
  notes?: MapNote[];
  onNotes?: (notes: MapNote[]) => void;
}

const IMAGERY =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const PLACES =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';

function frameEarth(viewer: Cesium.Viewer, duration: number) {
  const sphere = new Cesium.BoundingSphere(Cesium.Cartesian3.fromDegrees(72, 20, 0), 4_000_000);
  const offset = new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-48), 16_000_000);
  const unlock = () => viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  if (duration <= 0) {
    viewer.camera.viewBoundingSphere(sphere, offset);
    unlock();
    return;
  }
  viewer.camera.flyToBoundingSphere(sphere, { duration, offset, complete: unlock, cancel: unlock });
}

function pickLonLat(viewer: Cesium.Viewer, position: Cesium.Cartesian2): { lon: number; lat: number } | null {
  const cartesian = viewer.camera.pickEllipsoid(position, viewer.scene.globe.ellipsoid);
  if (!cartesian) return null;
  const cartographic = Cesium.Cartographic.fromCartesian(cartesian);
  return {
    lon: Cesium.Math.toDegrees(cartographic.longitude),
    lat: Cesium.Math.toDegrees(cartographic.latitude),
  };
}

function ringPositions(ring: number[][]): Cesium.Cartesian3[] {
  const closed =
    ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1];
  const coords = closed ? ring.slice(0, -1) : ring;
  return coords
    .filter((coord) => Number.isFinite(coord[0]) && Number.isFinite(coord[1]))
    .map(([lon, lat]) => Cesium.Cartesian3.fromDegrees(lon, lat));
}

function hierarchies(geom: GeoJSON.Geometry): Cesium.PolygonHierarchy[] {
  if (geom.type === 'Polygon') {
    const [outer, ...holes] = geom.coordinates;
    if (!outer?.length) return [];
    return [
      new Cesium.PolygonHierarchy(
        ringPositions(outer),
        holes.map((hole) => new Cesium.PolygonHierarchy(ringPositions(hole))),
      ),
    ];
  }
  if (geom.type === 'MultiPolygon') {
    return geom.coordinates.flatMap((poly) => hierarchies({ type: 'Polygon', coordinates: poly }));
  }
  if (geom.type === 'GeometryCollection') return geom.geometries.flatMap(hierarchies);
  return [];
}

function extentOf(geom: GeoJSON.Geometry): { west: number; south: number; east: number; north: number } | null {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  let count = 0;
  const visit = (lon: number, lat: number) => {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
    count += 1;
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  };
  const walk = (item: GeoJSON.Geometry) => {
    if (item.type === 'Point') visit(item.coordinates[0], item.coordinates[1]);
    else if (item.type === 'MultiPoint' || item.type === 'LineString') item.coordinates.forEach((c) => visit(c[0], c[1]));
    else if (item.type === 'MultiLineString' || item.type === 'Polygon') item.coordinates.forEach((ring) => ring.forEach((c) => visit(c[0], c[1])));
    else if (item.type === 'MultiPolygon') item.coordinates.forEach((poly) => poly.forEach((ring) => ring.forEach((c) => visit(c[0], c[1]))));
    else if (item.type === 'GeometryCollection') item.geometries.forEach(walk);
  };
  walk(geom);
  if (!count || east - west > 180) return null;
  const padLon = Math.max(0.4, (east - west) * 0.25);
  const padLat = Math.max(0.4, (north - south) * 0.25);
  return {
    west: Math.max(-180, west - padLon),
    south: Math.max(-85, south - padLat),
    east: Math.min(180, east + padLon),
    north: Math.min(85, north + padLat),
  };
}

function rectangleGeometry(a: { lon: number; lat: number }, b: { lon: number; lat: number }): GeoJSON.Polygon | null {
  const west = Math.min(a.lon, b.lon);
  const east = Math.max(a.lon, b.lon);
  const south = Math.min(a.lat, b.lat);
  const north = Math.max(a.lat, b.lat);
  if (east - west < 0.02 && north - south < 0.02) return null;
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

function areaColor(active: boolean, fixed: boolean): Cesium.Color {
  const hex = active ? '#ffffff' : fixed ? '#fbbf24' : '#38bdf8';
  return Cesium.Color.fromCssColorString(hex).withAlpha(active ? 0.38 : 0.22);
}

function removeByPrefix(viewer: Cesium.Viewer, prefix: string) {
  const drop: Cesium.Entity[] = [];
  for (const entity of viewer.entities.values) {
    if (String(entity.id).startsWith(prefix)) drop.push(entity);
  }
  for (const entity of drop) viewer.entities.remove(entity);
}

export default function HistoryMap({
  areas,
  hotIds,
  paths,
  motions,
  when,
  drawTool,
  focusId,
  pakistan,
  india,
  added,
  onDrawn,
  onAreaMoved,
  onDropText,
  onDropFiles,
  notes = [],
  onNotes,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Cesium.Viewer | null>(null);
  const areasRef = useRef(areas);
  const hotRef = useRef(hotIds);
  const drawToolRef = useRef(drawTool);
  const onDrawnRef = useRef(onDrawn);
  const onAreaMovedRef = useRef(onAreaMoved);
  const polyPointsRef = useRef<{ lon: number; lat: number }[]>([]);
  const finishDrawRef = useRef<(() => void) | null>(null);
  areasRef.current = areas;
  hotRef.current = hotIds;
  drawToolRef.current = drawTool;
  onDrawnRef.current = onDrawn;
  onAreaMovedRef.current = onAreaMoved;
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState('');
  const [eventTool, setEventTool] = useState<NoteTool>('off');
  const [eventColor, setEventColor] = useState('#f87171');
  const [eventWeight, setEventWeight] = useState(2);
  const [eventName, setEventName] = useState('');
  const [eventDraft, setEventDraft] = useState<[number, number][]>([]);
  const [gridOn] = useGridOn();
  const cursorRef = useRef<HTMLDivElement>(null);
  const eventToolRef = useRef<NoteTool>('off');
  const eventColorRef = useRef(eventColor);
  const eventWeightRef = useRef(eventWeight);
  const eventNameRef = useRef(eventName);
  const notesRef = useRef(notes);
  const onNotesRef = useRef(onNotes);
  const finishEventRef = useRef<(() => void) | null>(null);
  eventToolRef.current = eventTool;
  eventColorRef.current = eventColor;
  eventWeightRef.current = eventWeight;
  eventNameRef.current = eventName;
  notesRef.current = notes;
  onNotesRef.current = onNotes;

  useEffect(() => {
    if (!containerRef.current || viewerRef.current) return;
    let viewer: Cesium.Viewer;
    try {
      viewer = new Cesium.Viewer(containerRef.current, {
        animation: false,
        timeline: false,
        baseLayerPicker: false,
        geocoder: false,
        homeButton: false,
        sceneModePicker: false,
        navigationHelpButton: false,
        fullscreenButton: false,
        infoBox: false,
        selectionIndicator: false,
        scene3DOnly: true,
        baseLayer: new Cesium.ImageryLayer(
          new Cesium.UrlTemplateImageryProvider({
            url: IMAGERY,
            maximumLevel: 18,
            credit: 'Esri, Maxar, Earthstar Geographics, and the GIS User Community',
          }),
        ),
        terrainProvider: new Cesium.EllipsoidTerrainProvider(),
      });
    } catch (err) {
      setFailed(err instanceof Error ? err.message : 'The globe could not start.');
      return;
    }
    viewer.imageryLayers.addImageryProvider(
      new Cesium.UrlTemplateImageryProvider({
        url: PLACES,
        maximumLevel: 18,
        credit: 'Esri',
      }),
    );
    viewer.scene.globe.enableLighting = false;
    viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString('#16324a');
    if (viewer.scene.skyAtmosphere) viewer.scene.skyAtmosphere.show = true;
    viewer.clock.shouldAnimate = false;
    viewer.cesiumWidget.screenSpaceEventHandler.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    frameEarth(viewer, 0);
    for (const mark of LANDMARKS) {
      viewer.entities.add({
        id: `landmark:${mark.kind}:${mark.name}`,
        position: Cesium.Cartesian3.fromDegrees(mark.lon, mark.lat, 12_000),
        label: {
          text: mark.name,
          font: mark.kind === 'city' ? '13px sans-serif' : '11px sans-serif',
          fillColor: Cesium.Color.fromCssColorString(
            mark.kind === 'station' ? '#fcd34d' : mark.kind === 'port' ? '#a5f3fc' : '#fde68a',
          ),
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cesium.Cartesian2(mark.side === 'west' ? -8 : mark.side === 'east' ? 8 : 0, mark.rise === 'north' ? -6 : 0),
          horizontalOrigin:
            mark.side === 'west'
              ? Cesium.HorizontalOrigin.RIGHT
              : mark.side === 'east'
                ? Cesium.HorizontalOrigin.LEFT
                : Cesium.HorizontalOrigin.CENTER,
          verticalOrigin: mark.rise === 'north' ? Cesium.VerticalOrigin.BOTTOM : Cesium.VerticalOrigin.CENTER,
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, mark.maxDistance),
        },
      });
    }
    const spreadLabels = () => {
      const placed: { x: number; y: number; w: number; h: number }[] = [];
      const marks = [...LANDMARKS].sort((a, b) => a.minZoom - b.minZoom || a.name.length - b.name.length);
      for (const mark of marks) {
        const entity = viewer.entities.getById(`landmark:${mark.kind}:${mark.name}`);
        if (!entity?.label || !entity.position) continue;
        const cartesian = entity.position.getValue(viewer.clock.currentTime);
        if (mark.kind === 'port' && !portsAreOn()) {
          entity.label.show = new Cesium.ConstantProperty(false);
          if (entity.point) entity.point.show = new Cesium.ConstantProperty(false);
          continue;
        }
        const nearPort =
          mark.kind === 'city' &&
          portsAreOn() &&
          LANDMARKS.some(
            (port) =>
              port.kind === 'port' && Math.abs(port.lat - mark.lat) < 1.1 && Math.abs(port.lon - mark.lon) < 1.1,
          );
        if (!cartesian || nearPort) {
          entity.label.show = new Cesium.ConstantProperty(false);
          continue;
        }
        const distance = Cesium.Cartesian3.distance(viewer.camera.positionWC, cartesian);
        if (distance > mark.maxDistance) {
          entity.label.show = new Cesium.ConstantProperty(false);
          if (entity.point) entity.point.show = new Cesium.ConstantProperty(false);
          continue;
        }
        if (entity.point) entity.point.show = new Cesium.ConstantProperty(true);
        const windowPos = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, cartesian);
        if (!windowPos) {
          entity.label.show = new Cesium.ConstantProperty(false);
          continue;
        }
        const width = mark.name.length * 6.6 + (mark.kind === 'city' ? 8 : 14);
        const height = 14;
        const x0 = mark.side === 'west' ? -8 : mark.side === 'east' ? 8 : 0;
        const y0 = mark.rise === 'north' ? -6 : 0;
        const shifts: [number, number][] = [
          [x0, y0],
          [x0, y0 - 16],
          [x0, y0 + 16],
          [x0, y0 - 32],
          [x0, y0 + 32],
        ];
        let chosen: [number, number] | null = null;
        for (const shift of shifts) {
          const left =
            shift[0] < 0 ? windowPos.x + shift[0] - width : shift[0] > 0 ? windowPos.x + shift[0] : windowPos.x - width / 2;
          const top = windowPos.y + shift[1] - (mark.rise === 'north' ? height : height / 2);
          const box = { x: left, y: top, w: width, h: height };
          if (placed.some((other) => other.x < box.x + box.w + 3 && other.x + other.w + 3 > box.x && other.y < box.y + box.h + 3 && other.y + other.h + 3 > box.y)) {
            continue;
          }
          placed.push(box);
          chosen = shift;
          break;
        }
        entity.label.show = new Cesium.ConstantProperty(chosen != null);
        if (!chosen) continue;
        entity.label.pixelOffset = new Cesium.ConstantProperty(new Cesium.Cartesian2(chosen[0], chosen[1]));
        entity.label.horizontalOrigin = new Cesium.ConstantProperty(
          chosen[0] < 0 ? Cesium.HorizontalOrigin.RIGHT : chosen[0] > 0 ? Cesium.HorizontalOrigin.LEFT : Cesium.HorizontalOrigin.CENTER,
        );
        entity.label.verticalOrigin = new Cesium.ConstantProperty(
          mark.rise === 'north' ? Cesium.VerticalOrigin.BOTTOM : Cesium.VerticalOrigin.CENTER,
        );
      }
    };
    spreadLabels();
    viewer.camera.moveEnd.addEventListener(spreadLabels);
    const stopPorts = subscribePorts(spreadLabels);
    viewerRef.current = viewer;
    setReady(true);

    const controller = viewer.scene.screenSpaceCameraController;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    let mode: 'idle' | 'rect' | 'circle' | 'area' = 'idle';
    let start: { lon: number; lat: number } | null = null;
    let originGeom: GeoJSON.Geometry | null = null;
    let dragAreaId: string | null = null;

    const setPreview = (geometry: GeoJSON.Polygon | null) => {
      const existing = viewer.entities.getById('draw-preview');
      if (!geometry) {
        if (existing) viewer.entities.remove(existing);
        return;
      }
      const hierarchy = hierarchies(geometry)[0];
      if (!hierarchy) return;
      if (existing?.polygon) {
        existing.polygon.hierarchy = new Cesium.ConstantProperty(hierarchy);
        return;
      }
      viewer.entities.add({
        id: 'draw-preview',
        polygon: {
          hierarchy,
          material: Cesium.Color.fromCssColorString('#38bdf8').withAlpha(0.28),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString('#e0f2fe'),
        },
      });
    };

    const paintArea = (area: HistoryArea, active: boolean) => {
      removeByPrefix(viewer, `area:${area.id}:`);
      const parts = hierarchies(area.geometry);
      parts.forEach((hierarchy, index) => {
        viewer.entities.add({
          id: `area:${area.id}:${index}`,
          polygon: {
            hierarchy,
            material: areaColor(active, area.fixed),
            outline: true,
            outlineColor: Cesium.Color.fromCssColorString(active ? '#ffffff' : area.fixed ? '#fbbf24' : '#38bdf8'),
          },
        });
      });
      const center = centroidOfGeometry(area.geometry);
      if (!center) return;
      viewer.entities.add({
        id: `area:${area.id}:label`,
        position: Cesium.Cartesian3.fromDegrees(center.lon, center.lat, 20_000),
        label: {
          text: area.fixed ? `${area.name} · fixed` : area.name,
          font: '12px sans-serif',
          fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          pixelOffset: new Cesium.Cartesian2(0, -12),
        },
      });
    };

    const closePolygon = () => {
      const points = polyPointsRef.current;
      if (points.length < 3) return;
      const ring = points.map((point) => [point.lon, point.lat] as [number, number]);
      ring.push(ring[0]);
      polyPointsRef.current = [];
      setPreview(null);
      onDrawnRef.current({ type: 'Polygon', coordinates: [ring] }, 'Polygon');
    };
    finishDrawRef.current = closePolygon;

    handler.setInputAction((event: { position: Cesium.Cartesian2 }) => {
      if (eventToolRef.current !== 'off') return;
      if (drawToolRef.current !== 'polygon') return;
      const here = pickLonLat(viewer, event.position);
      if (!here) return;
      const points = polyPointsRef.current;
      if (points.length >= 3) {
        const first = Cesium.SceneTransforms.worldToWindowCoordinates(
          viewer.scene,
          Cesium.Cartesian3.fromDegrees(points[0].lon, points[0].lat),
        );
        if (first && Cesium.Cartesian2.distance(first, event.position) < 14) {
          closePolygon();
          return;
        }
      }
      polyPointsRef.current = [...points, here];
      const line = polyPointsRef.current.map((point) => [point.lon, point.lat] as [number, number]);
      if (line.length >= 3) setPreview({ type: 'Polygon', coordinates: [[...line, line[0]]] });
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

    handler.setInputAction((event: { position: Cesium.Cartesian2 }) => {
      if (eventToolRef.current !== 'off') return;
      const tool = drawToolRef.current;
      const here = pickLonLat(viewer, event.position);
      if (tool === 'polygon') return;
      if (!here) return;
      if (tool === 'rectangle' || tool === 'circle') {
        mode = tool === 'rectangle' ? 'rect' : 'circle';
        start = here;
        controller.enableRotate = false;
        controller.enableTilt = false;
        controller.enableLook = false;
        return;
      }
      const picked = viewer.scene.pick(event.position) as { id?: Cesium.Entity } | undefined;
      const id = picked?.id?.id;
      if (typeof id !== 'string' || !id.startsWith('area:')) return;
      const areaId = id.split(':')[1];
      const area = areasRef.current.find((item) => item.id === areaId);
      if (!area || area.fixed) return;
      mode = 'area';
      start = here;
      originGeom = area.geometry;
      dragAreaId = areaId;
      controller.enableRotate = false;
      controller.enableTilt = false;
      controller.enableLook = false;
    }, Cesium.ScreenSpaceEventType.LEFT_DOWN);

    handler.setInputAction((event: { endPosition: Cesium.Cartesian2 }) => {
      if (mode === 'idle' || !start) return;
      const here = pickLonLat(viewer, event.endPosition);
      if (!here) return;
      if (mode === 'rect') {
        setPreview(rectangleGeometry(start, here));
        return;
      }
      if (mode === 'circle') {
        const km = haversineKm(start.lat, start.lon, here.lat, here.lon);
        if (km < 1) return;
        setPreview(geodesicCirclePolygon(start.lat, start.lon, km));
        return;
      }
      if (mode === 'area' && originGeom && dragAreaId) {
        const draft = shiftGeometry(originGeom, here.lat - start.lat, here.lon - start.lon);
        const area = areasRef.current.find((item) => item.id === dragAreaId);
        if (!area) return;
        paintArea({ ...area, geometry: draft }, hotRef.current.includes(dragAreaId));
      }
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    handler.setInputAction((event: { position: Cesium.Cartesian2 }) => {
      const here = pickLonLat(viewer, event.position);
      if (mode === 'rect' && start && here) {
        const geometry = rectangleGeometry(start, here);
        if (geometry) onDrawnRef.current(geometry, 'Rectangle');
      } else if (mode === 'circle' && start && here) {
        const km = haversineKm(start.lat, start.lon, here.lat, here.lon);
        if (km >= 1) onDrawnRef.current(geodesicCirclePolygon(start.lat, start.lon, km), 'Circle');
      } else if (mode === 'area' && start && here && originGeom && dragAreaId) {
        onAreaMovedRef.current(dragAreaId, shiftGeometry(originGeom, here.lat - start.lat, here.lon - start.lon));
      }
      const finished = mode;
      mode = 'idle';
      start = null;
      originGeom = null;
      dragAreaId = null;
      if (finished !== 'idle') setPreview(null);
      const tool = drawToolRef.current;
      const drawing = tool === 'rectangle' || tool === 'circle';
      controller.enableRotate = !drawing;
      controller.enableTilt = !drawing;
      controller.enableLook = !drawing;
    }, Cesium.ScreenSpaceEventType.LEFT_UP);

    const resize = () => viewer.resize();
    const observer = new ResizeObserver(resize);
    observer.observe(containerRef.current);
    const t1 = window.setTimeout(resize, 50);
    const t2 = window.setTimeout(resize, 250);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      observer.disconnect();
      handler.destroy();
      stopPorts();
      viewer.camera.moveEnd.removeEventListener(spreadLabels);
      finishDrawRef.current = null;
      viewer.destroy();
      viewerRef.current = null;
      setReady(false);
    };
  }, []);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !ready) return;
    const controller = viewer.scene.screenSpaceCameraController;
    const drawing = drawTool === 'rectangle' || drawTool === 'circle';
    controller.enableRotate = !drawing;
    controller.enableTilt = !drawing;
    controller.enableLook = !drawing;
    if (drawTool !== 'polygon') polyPointsRef.current = [];
  }, [drawTool, ready]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !ready) return;
    viewer.clock.currentTime = Cesium.JulianDate.fromDate(when);
  }, [when, ready]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !ready || !focusId) return;
    const area = areas.find((item) => item.id === focusId);
    if (!area) return;
    const extent = extentOf(area.geometry);
    if (!extent) return;
    viewer.camera.flyTo({
      destination: Cesium.Rectangle.fromDegrees(extent.west, extent.south, extent.east, extent.north),
      duration: 0.8,
    });
    // Fit only when a new area is chosen. Dragging that area must not pull the globe back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, ready]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !ready) return;
    const keep = new Set(areas.map((area) => area.id));
    const drop: Cesium.Entity[] = [];
    for (const entity of viewer.entities.values) {
      const id = String(entity.id);
      if (!id.startsWith('area:')) continue;
      const areaId = id.split(':')[1];
      if (!keep.has(areaId)) drop.push(entity);
    }
    for (const entity of drop) viewer.entities.remove(entity);
    const hot = new Set(hotIds);
    for (const area of areas) {
      removeByPrefix(viewer, `area:${area.id}:`);
      const active = hot.has(area.id);
      hierarchies(area.geometry).forEach((hierarchy, index) => {
        viewer.entities.add({
          id: `area:${area.id}:${index}`,
          polygon: {
            hierarchy,
            material: areaColor(active, area.fixed),
            outline: true,
            outlineColor: Cesium.Color.fromCssColorString(active ? '#ffffff' : area.fixed ? '#fbbf24' : '#38bdf8'),
          },
        });
      });
      const center = centroidOfGeometry(area.geometry);
      if (!center) continue;
      viewer.entities.add({
        id: `area:${area.id}:label`,
        position: Cesium.Cartesian3.fromDegrees(center.lon, center.lat, 20_000),
        label: {
          text: area.fixed ? `${area.name} · fixed` : area.name,
          font: '12px sans-serif',
          fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          pixelOffset: new Cesium.Cartesian2(0, -12),
        },
      });
    }
  }, [areas, hotIds, ready]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !ready) return;
    removeByPrefix(viewer, 'path:');
    paths.forEach((path, pathIndex) => {
      path.segments.forEach((segment, index) => {
        if (segment.length < 2) return;
        viewer.entities.add({
          id: `path:${pathIndex}:${index}`,
          polyline: {
            positions: segment.map((point) => Cesium.Cartesian3.fromDegrees(point.lon, point.lat, 30_000)),
            width: 2,
            material: Cesium.Color.fromCssColorString(path.color),
            arcType: Cesium.ArcType.NONE,
          },
        });
      });
    });
  }, [paths, ready]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !ready) return;
    const seen = new Set<string>();
    for (const motion of motions) {
      seen.add(motion.id);
      const position = Cesium.Cartesian3.fromDegrees(motion.lon, motion.lat, 80_000);
      const existing = viewer.entities.getById(`sat:${motion.id}`);
      const pixelSize = motion.active ? 14 : 9;
      if (!existing) {
        viewer.entities.add({
          id: `sat:${motion.id}`,
          position,
          point: {
            pixelSize,
            color: Cesium.Color.fromCssColorString(motion.color),
            outlineColor: Cesium.Color.WHITE,
            outlineWidth: 2,
          },
          label: {
            text: motion.name,
            font: '12px sans-serif',
            fillColor: Cesium.Color.WHITE,
            outlineColor: Cesium.Color.BLACK,
            outlineWidth: 3,
            style: Cesium.LabelStyle.FILL_AND_OUTLINE,
            showBackground: true,
            backgroundColor: Cesium.Color.fromCssColorString('#0b1622').withAlpha(0.82),
            pixelOffset: new Cesium.Cartesian2(12, 0),
            horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
          },
        });
        continue;
      }
      existing.position = new Cesium.ConstantPositionProperty(position);
      if (existing.point) existing.point.pixelSize = new Cesium.ConstantProperty(pixelSize);
      if (existing.label) existing.label.text = new Cesium.ConstantProperty(motion.name);
    }
    const drop: Cesium.Entity[] = [];
    for (const entity of viewer.entities.values) {
      const id = String(entity.id);
      if (id.startsWith('sat:') && !seen.has(id.slice(4))) drop.push(entity);
    }
    for (const entity of drop) viewer.entities.remove(entity);
  }, [motions, ready]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !ready) return;
    const paint = () => {
      removeByPrefix(viewer, 'grid:');
      if (!gridOn) return;
      const canvas = viewer.scene.canvas;
      const picked = viewer.camera.pickEllipsoid(
        new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2),
        viewer.scene.globe.ellipsoid,
      );
      const carto = picked
        ? Cesium.Cartographic.fromCartesian(picked)
        : viewer.camera.positionCartographic;
      const lat0 = Cesium.Math.toDegrees(carto.latitude);
      const lon0 = Cesium.Math.toDegrees(carto.longitude);
      const span = Math.min(220, (viewer.camera.positionCartographic.height / 6_371_000) * 80);
      const step = gridStep(Math.max(span, 0.4));
      const lats = gridTicks(Math.max(-80, lat0 - span / 2), Math.min(80, lat0 + span / 2), step);
      const lons = new Set<number>();
      for (const lon of gridTicks(lon0 - span / 2, lon0 + span / 2, step)) {
        let wrapped = lon;
        while (wrapped > 180) wrapped -= 360;
        while (wrapped < -180) wrapped += 360;
        lons.add(Number(wrapped.toFixed(4)));
      }
      const addLine = (id: string, positions: Cesium.Cartesian3[], major: boolean) => {
        viewer.entities.add({
          id,
          polyline: {
            positions,
            width: major ? 1.4 : 0.8,
            material: Cesium.Color.WHITE.withAlpha(major ? 0.55 : 0.28),
            arcType: Cesium.ArcType.RHUMB,
          },
        });
      };
      for (const lon of lons) {
        const major = gridIsMajor(lon, step);
        const meridian: number[] = [];
        for (let lat = -80; lat <= 80; lat += 10) meridian.push(lon, lat);
        addLine(`grid:lon:${lon}`, Cesium.Cartesian3.fromDegreesArray(meridian), major);
        viewer.entities.add({
          id: `grid:lon-label:${lon}`,
          position: Cesium.Cartesian3.fromDegrees(lon, Math.max(-70, Math.min(70, lat0)), 20_000),
          label: {
            text: formatGridDeg(lon, 'lon', step),
            font: '12px sans-serif',
            fillColor: Cesium.Color.WHITE,
            outlineColor: Cesium.Color.BLACK,
            outlineWidth: 3,
            style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          },
        });
      }
      for (const lat of lats) {
        const major = gridIsMajor(lat, step);
        const coords: number[] = [];
        for (let lon = -180; lon <= 180; lon += 10) coords.push(lon, lat);
        addLine(`grid:lat:${lat}`, Cesium.Cartesian3.fromDegreesArray(coords), major);
        viewer.entities.add({
          id: `grid:lat-label:${lat}`,
          position: Cesium.Cartesian3.fromDegrees(lon0, lat, 20_000),
          label: {
            text: formatGridDeg(lat, 'lat', step),
            font: '12px sans-serif',
            fillColor: Cesium.Color.WHITE,
            outlineColor: Cesium.Color.BLACK,
            outlineWidth: 3,
            style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          },
        });
      }
    };
    paint();
    viewer.camera.moveEnd.addEventListener(paint);
    return () => {
      viewer.camera.moveEnd.removeEventListener(paint);
      removeByPrefix(viewer, 'grid:');
    };
  }, [gridOn, ready]);

  useEffect(() => {
    const viewer = viewerRef.current;
    const tip = cursorRef.current;
    if (!viewer || !ready || !tip) return;
    if (!gridOn) {
      tip.style.display = 'none';
      return;
    }
    const canvas = viewer.scene.canvas;
    const onMove = (event: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const cartesian = viewer.camera.pickEllipsoid(
        new Cesium.Cartesian2(event.clientX - rect.left, event.clientY - rect.top),
        viewer.scene.globe.ellipsoid,
      );
      if (!cartesian) {
        tip.style.display = 'none';
        return;
      }
      const carto = Cesium.Cartographic.fromCartesian(cartesian);
      const host = tip.parentElement?.getBoundingClientRect();
      tip.style.display = 'block';
      tip.style.left = `${event.clientX - (host?.left ?? rect.left)}px`;
      tip.style.top = `${event.clientY - (host?.top ?? rect.top) + 16}px`;
      tip.style.transform = 'translate(-50%, 0)';
      tip.textContent = formatCursorDeg(
        Cesium.Math.toDegrees(carto.latitude),
        Cesium.Math.toDegrees(carto.longitude),
      );
    };
    const hide = () => {
      tip.style.display = 'none';
    };
    canvas.addEventListener('mousemove', onMove);
    canvas.addEventListener('mouseleave', hide);
    return () => {
      canvas.removeEventListener('mousemove', onMove);
      canvas.removeEventListener('mouseleave', hide);
      tip.style.display = 'none';
    };
  }, [gridOn, ready]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !ready) return;
    removeByPrefix(viewer, 'note:');
    for (const note of notes) {
      const color = Cesium.Color.fromCssColorString(note.color);
      if (note.geometry.type === 'Point') {
        const [lon, lat] = note.geometry.coordinates;
        viewer.entities.add({
          id: `note:${note.id}`,
          position: Cesium.Cartesian3.fromDegrees(lon, lat, 30_000),
          point: {
            pixelSize: 8 + note.weight,
            color,
            outlineColor: Cesium.Color.WHITE,
            outlineWidth: 1,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
          label: {
            text: note.fixed ? `${note.name} · fixed` : note.name,
            font: '13px sans-serif',
            fillColor: color,
            outlineColor: Cesium.Color.BLACK,
            outlineWidth: 3,
            style: Cesium.LabelStyle.FILL_AND_OUTLINE,
            pixelOffset: new Cesium.Cartesian2(0, -16),
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
        });
        continue;
      }
      const positions =
        note.geometry.type === 'LineString'
          ? note.geometry.coordinates.map(([lon, lat]) => Cesium.Cartesian3.fromDegrees(lon, lat, 30_000))
          : (() => {
              const ring = ringPositions(note.geometry.coordinates[0]).map((position) => {
                const cartographic = Cesium.Cartographic.fromCartesian(position);
                return Cesium.Cartesian3.fromRadians(cartographic.longitude, cartographic.latitude, 30_000);
              });
              if (ring.length) ring.push(ring[0]);
              return ring;
            })();
      viewer.entities.add({
        id: `note:${note.id}`,
        polyline: {
          positions,
          width: note.weight,
          material: color,
          clampToGround: false,
        },
      });
      if (note.geometry.type === 'Polygon') {
        const parts = hierarchies(note.geometry);
        parts.forEach((hierarchy, index) => {
          viewer.entities.add({
            id: `note:${note.id}:fill:${index}`,
            polygon: {
              hierarchy,
              material: color.withAlpha(note.hollow ? 0 : 0.28),
              outline: false,
            },
          });
        });
      }
      const center = centroidOfGeometry(note.geometry);
      if (center) {
        viewer.entities.add({
          id: `note:${note.id}:label`,
          position: Cesium.Cartesian3.fromDegrees(center.lon, center.lat, 40_000),
          point: {
            pixelSize: 8,
            color,
            outlineColor: Cesium.Color.BLACK,
            outlineWidth: 1,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
          label: {
            text: note.fixed ? `${note.name} · fixed` : note.name,
            font: '13px sans-serif',
            fillColor: Cesium.Color.WHITE,
            outlineColor: Cesium.Color.BLACK,
            outlineWidth: 3,
            style: Cesium.LabelStyle.FILL_AND_OUTLINE,
            pixelOffset: new Cesium.Cartesian2(0, -14),
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
        });
      }
    }
    if (eventDraft.length >= 2) {
      viewer.entities.add({
        id: 'note:draft',
        polyline: {
          positions: eventDraft.map(([lon, lat]) => Cesium.Cartesian3.fromDegrees(lon, lat, 40_000)),
          width: eventWeight,
          material: Cesium.Color.fromCssColorString(eventColor),
        },
      });
    }
  }, [notes, eventDraft, eventColor, eventWeight, ready]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !ready || eventTool === 'off' || drawTool) return;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    const points: { lon: number; lat: number }[] = [];
    const publish = () => setEventDraft(points.map((point) => [point.lon, point.lat]));
    const commit = (geometry: MapNote['geometry']) => {
      const label = eventNameRef.current.trim() || `Event ${notesRef.current.length + 1}`;
      const note: MapNote = {
        id: `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name: label,
        color: eventColorRef.current,
        weight: eventWeightRef.current,
        geometry,
      };
      onNotesRef.current?.([...notesRef.current, note]);
      points.length = 0;
      setEventDraft([]);
      setEventTool('off');
      setEventName('');
    };
    const finish = () => {
      const tool = eventToolRef.current;
      if (tool === 'line' && points.length >= 2) {
        commit({ type: 'LineString', coordinates: points.map((point) => [point.lon, point.lat]) });
      } else if (tool === 'polygon' && points.length >= 3) {
        const ring = points.map((point) => [point.lon, point.lat] as [number, number]);
        ring.push(ring[0]);
        commit({ type: 'Polygon', coordinates: [ring] });
      }
    };
    finishEventRef.current = finish;
    handler.setInputAction((event: { position: Cesium.Cartesian2 }) => {
      const here = pickLonLat(viewer, event.position);
      if (!here) return;
      if (eventToolRef.current === 'point') {
        commit({ type: 'Point', coordinates: [here.lon, here.lat] });
        return;
      }
      points.push(here);
      publish();
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    handler.setInputAction(() => finish(), Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    return () => {
      handler.destroy();
      finishEventRef.current = null;
      setEventDraft([]);
    };
  }, [ready, eventTool, drawTool]);

  const legend: [string, string, number][] = [
    ['Pakistan', COUNTRY_MARKER.pakistan, pakistan],
    ['India', COUNTRY_MARKER.india, india],
  ];
  if (added) legend.push(['Added', '#22d3ee', added]);

  return (
    <div
      className="satpass-history-globe absolute inset-0"
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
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
      <div ref={containerRef} className="h-full w-full" style={{ background: '#071018', cursor: drawTool ? 'crosshair' : undefined }} />
      {failed && (
        <div className="absolute inset-0 flex items-center justify-center bg-gray-950/80 p-6 text-center text-[13px] text-red-200">
          {failed}
        </div>
      )}
      <div className="pointer-events-none absolute right-3 top-3 z-10 rounded-lg bg-gray-950/90 px-2 py-1.5 text-[12px] leading-5 text-gray-100 shadow">
        {legend.map(([label, color, count]) => (
          <div key={label} className="flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: color }} />
            <span>{label}</span>
            <span className="ml-auto pl-3 font-semibold tabular-nums">{count}</span>
          </div>
        ))}
      </div>
      <div
        ref={cursorRef}
        className="pointer-events-none absolute z-[1250] rounded bg-gray-950/90 px-1.5 py-0.5 font-mono text-[12px] font-semibold text-white shadow"
        style={{ display: 'none' }}
      />
      <PortsButton className="absolute bottom-3 right-36 z-10" />
      <GridButton className="absolute bottom-3 right-20 z-10" />
      <button
        type="button"
        onClick={() => {
          const viewer = viewerRef.current;
          if (viewer) frameEarth(viewer, 1.1);
        }}
        className="absolute bottom-3 right-3 z-10 rounded bg-gray-950/90 px-2.5 py-1 text-[12px] text-cyan-100 ring-1 ring-white/15 hover:bg-gray-900"
      >
        Globe
      </button>
      <EventToolbar
        tool={eventTool}
        onTool={(next) => {
          setEventDraft([]);
          setEventTool(next);
        }}
        color={eventColor}
        onColor={setEventColor}
        weight={eventWeight}
        onWeight={setEventWeight}
        name={eventName}
        onName={setEventName}
        notes={notes}
        onDelete={(id) => onNotes?.(notes.filter((note) => note.id !== id))}
        onUpdate={(id, patch) => {
          const next = notesRef.current.map((note) => (note.id === id ? { ...note, ...patch } : note));
          notesRef.current = next;
          onNotesRef.current?.(next);
        }}
        onFinish={() => finishEventRef.current?.()}
        canFinish={(eventTool === 'line' && eventDraft.length >= 2) || (eventTool === 'polygon' && eventDraft.length >= 3)}
        onSave={() => {
          if (eventTool === 'polygon' && eventDraft.length >= 3) {
            const ring = eventDraft.map(([lon, lat]) => [lon, lat] as [number, number]);
            ring.push(ring[0]);
            const note: MapNote = {
              id: `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
              name: eventName.trim() || `Event ${notes.length + 1}`,
              color: eventColor,
              weight: eventWeight,
              fixed: true,
              geometry: { type: 'Polygon', coordinates: [ring] },
            };
            onNotes?.([...notes, note]);
            setEventDraft([]);
            setEventTool('off');
            setEventName('');
            return;
          }
          onNotes?.(notes.map((note) => (note.geometry.type === 'Polygon' ? { ...note, fixed: true } : note)));
        }}
        canSave={
          (eventTool === 'polygon' && eventDraft.length >= 3) ||
          notes.some((note) => note.geometry.type === 'Polygon' && !note.fixed)
        }
        suspended={drawTool != null}
      />
      {drawTool && (
        <div className="absolute left-3 top-3 z-10 flex items-center gap-2 rounded bg-gray-950/90 px-2 py-1 text-[12px] text-cyan-100 ring-1 ring-cyan-400/40">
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
