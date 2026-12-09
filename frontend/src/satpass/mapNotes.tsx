import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { CursorReadout } from './mapGrid';
import { sharedList } from './sharedDrawings';

export interface MapNote {
  id: string;
  name: string;
  color: string;
  weight: number;
  /** Saved areas stay on the map after a reload and are never a Predict target. */
  fixed?: boolean;
  /** Outline only. The interior is not filled. */
  hollow?: boolean;
  geometry: GeoJSON.Point | GeoJSON.LineString | GeoJSON.Polygon;
}

const FIXED_AREAS_KEY = 'satpass.event.fixed-areas';

function isFixedArea(value: unknown): value is MapNote {
  if (!value || typeof value !== 'object') return false;
  const note = value as MapNote;
  return (
    typeof note.id === 'string' &&
    typeof note.name === 'string' &&
    typeof note.color === 'string' &&
    typeof note.weight === 'number' &&
    note.geometry?.type === 'Polygon' &&
    Array.isArray(note.geometry.coordinates)
  );
}

function fixedAreas(value: unknown): MapNote[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isFixedArea).map((note) => ({ ...note, fixed: true }));
}

const eventAreas = sharedList<MapNote>('/satpass/shared/event-areas', FIXED_AREAS_KEY, fixedAreas);

/** Areas the Event panel has saved. They are drawn only; Predict never reads this list. */
export function loadFixedEventAreas(): MapNote[] {
  return eventAreas.readLocal();
}

/** Load the shared event areas. Every signed-in user sees this same list. */
export function hydrateFixedEventAreas(): Promise<MapNote[]> {
  return eventAreas.hydrate();
}

export function storeFixedEventAreas(notes: MapNote[]) {
  eventAreas.store(notes.filter((note) => note.fixed && note.geometry.type === 'Polygon'));
}

export const NOTE_COLORS = ['#f87171', '#fb923c', '#facc15', '#4ade80', '#38bdf8', '#c084fc', '#ffffff'];
export const NOTE_WEIGHTS = [1, 2, 4, 8];

export type NoteTool = 'off' | 'point' | 'line' | 'polygon';

function noteId() {
  return `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function EventToolbar({
  tool,
  onTool,
  color,
  onColor,
  weight,
  onWeight,
  name,
  onName,
  notes,
  onDelete,
  onUpdate,
  onFinish,
  canFinish = false,
  onSave,
  canSave = false,
  suspended = false,
  onHide,
}: {
  tool: NoteTool;
  onTool: (tool: NoteTool) => void;
  color: string;
  onColor: (color: string) => void;
  weight: number;
  onWeight: (weight: number) => void;
  name: string;
  onName: (name: string) => void;
  notes: MapNote[];
  onDelete: (id: string) => void;
  onUpdate: (id: string, patch: Partial<Pick<MapNote, 'name' | 'color' | 'weight' | 'fixed' | 'hollow'>>) => void;
  onFinish?: () => void;
  canFinish?: boolean;
  onSave?: () => void;
  canSave?: boolean;
  suspended?: boolean;
  onHide?: () => void;
}) {
  const active = (id: NoteTool) =>
    tool === id ? 'bg-amber-400 text-black' : 'bg-white/5 text-gray-200 hover:bg-white/10';
  return (
    <div className="pointer-events-auto absolute left-[7.25rem] top-2 z-[1200] w-[220px] max-w-[calc(100%-8.5rem)] rounded-md bg-gray-950/92 px-1.5 py-1 text-[10px] text-gray-200 shadow-lg ring-1 ring-white/15">
      <div className="flex flex-wrap items-center gap-0.5">
        <span
          className="mr-0.5 font-semibold uppercase tracking-wide text-amber-200"
          title="Save keeps an area for everyone who uses SatPass. It is drawn on the map and left out of the pass calculation."
        >
          Event
        </span>
        {(
          [
            ['off', 'Pan'],
            ['point', 'Mark'],
            ['line', 'Line'],
            ['polygon', 'Area'],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" onClick={() => onTool(id)} className={`rounded px-1 py-0 ${active(id)}`}>
            {label}
          </button>
        ))}
        {canFinish ? (
          <button type="button" onClick={onFinish} className="rounded bg-amber-500 px-1 py-0 font-medium text-black">
            Finish
          </button>
        ) : null}
        {canSave ? (
          <button
            type="button"
            onClick={onSave}
            title="Save this area for everyone. It stays on the map and is not used in the pass calculation."
            className="rounded bg-emerald-500 px-1 py-0 font-medium text-black"
          >
            Save
          </button>
        ) : null}
        {onHide ? (
          <button
            type="button"
            onClick={onHide}
            title="Hide the event window"
            className="ml-auto rounded bg-white/10 px-1 py-0 text-gray-100 hover:bg-white/20"
          >
            Hide
          </button>
        ) : null}
      </div>
      <div className="mt-1 flex items-center gap-0.5">
        {NOTE_COLORS.map((swatch) => (
          <button
            key={swatch}
            type="button"
            aria-label={`Next sketch ${swatch}`}
            onClick={() => onColor(swatch)}
            className="h-3 w-3 rounded-full ring-1 ring-offset-1 ring-offset-gray-950"
            style={{ background: swatch, boxShadow: color === swatch ? '0 0 0 1px #fff' : undefined }}
          />
        ))}
        <span className="ml-auto flex items-center gap-0.5">
          {NOTE_WEIGHTS.map((value) => (
            <button
              key={value}
              type="button"
              aria-label={`Thickness ${value}`}
              onClick={() => onWeight(value)}
              className={`rounded px-1 py-0 ${weight === value ? 'bg-white text-black' : 'bg-white/5 text-gray-300'}`}
            >
              {value}
            </button>
          ))}
        </span>
      </div>
      <input
        value={name}
        onChange={(event) => onName(event.target.value)}
        placeholder="Text for the next sketch"
        title="Not used by Predict"
        className="mt-1 w-full rounded bg-gray-900 px-1.5 py-0.5 text-[10px] text-gray-100 outline-none ring-1 ring-white/10 focus:ring-amber-400"
      />
      {suspended ? <p className="mt-1 text-[10px] text-amber-200">Finish the area drawing first.</p> : null}
      {tool !== 'off' && !suspended ? (
        <p className="mt-1 text-[10px] text-gray-400">
          {tool === 'point'
            ? 'Drag the map to move it. Click to drop a mark. Degrees sit under the pointer.'
            : 'Drag the map to move it. Click points, then Save. Degrees sit under the pointer.'}
        </p>
      ) : null}
      {notes.length > 0 ? (
        <ul className="mt-1 max-h-24 space-y-1 overflow-y-auto">
          {notes.map((note) => (
            <li key={note.id} className="rounded bg-black/30 p-1">
              <div className="flex items-center gap-1">
                <input
                  value={note.name}
                  aria-label={`Text on ${note.name || 'sketch'}`}
                  placeholder="Text on this sketch"
                  onChange={(event) => onUpdate(note.id, { name: event.target.value })}
                  className="min-w-0 flex-1 rounded bg-gray-900 px-1 py-0.5 text-[11px] text-gray-100 outline-none ring-1 ring-white/10 focus:ring-amber-400"
                />
                {note.geometry.type === 'Polygon' ? (
                  <button
                    type="button"
                    title="Draw the outline only"
                    onClick={() => onUpdate(note.id, { hollow: !note.hollow })}
                    className={note.hollow ? 'text-amber-200' : 'text-gray-300 hover:text-white'}
                  >
                    {note.hollow ? 'Hollow' : 'Filled'}
                  </button>
                ) : null}
                {note.geometry.type === 'Polygon' ? (
                  note.fixed ? (
                    <span className="text-emerald-300" title="Saved for everyone. It is not used in the pass calculation.">
                      Saved
                    </span>
                  ) : (
                    <button
                      type="button"
                      title="Save this area for everyone. It stays on the map and is not used in the pass calculation."
                      onClick={() => onUpdate(note.id, { fixed: true })}
                      className="text-amber-200 hover:text-amber-100"
                    >
                      Save
                    </button>
                  )
                ) : null}
                <button type="button" onClick={() => onDelete(note.id)} className="text-gray-400 hover:text-red-300">
                  Delete
                </button>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1">
                {NOTE_COLORS.map((swatch) => (
                  <button
                    key={swatch}
                    type="button"
                    aria-label={`${note.name || 'sketch'} ${swatch}`}
                    onClick={() => onUpdate(note.id, { color: swatch })}
                    className="h-3.5 w-3.5 rounded-full"
                    style={{ background: swatch, boxShadow: note.color === swatch ? '0 0 0 2px #fff' : undefined }}
                  />
                ))}
                {NOTE_WEIGHTS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => onUpdate(note.id, { weight: value })}
                    className={`rounded px-1 py-0.5 ${note.weight === value ? 'bg-white text-black' : 'bg-white/5 text-gray-300'}`}
                  >
                    {value}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] || ch);
}

function noteAnchor(note: MapNote): [number, number] | null {
  const geometry = note.geometry;
  if (geometry.type === 'Point') return [geometry.coordinates[1], geometry.coordinates[0]];
  const coords = geometry.type === 'LineString' ? geometry.coordinates : geometry.coordinates[0];
  if (!coords?.length) return null;
  let lon = 0;
  let lat = 0;
  let count = 0;
  coords.forEach(([x, y], index) => {
    const closing = geometry.type === 'Polygon' && index === coords.length - 1 && x === coords[0][0] && y === coords[0][1];
    if (closing) return;
    lon += x;
    lat += y;
    count += 1;
  });
  return count ? [lat / count, lon / count] : null;
}

function noteLabel(lat: number, lon: number, note: MapNote) {
  return L.marker([lat, lon], {
    pane: 'markerPane',
    interactive: false,
    keyboard: false,
    icon: L.divIcon({
      className: '',
      iconSize: [0, 0],
      html: `<div style="position:absolute;left:0;top:0;width:8px;height:8px;margin:-4px 0 0 -4px;border-radius:50%;background:${note.color};border:1px solid #041018;pointer-events:none"></div><div style="position:absolute;left:0;top:0;transform:translate(-50%,-18px);white-space:nowrap;pointer-events:none;color:#f8fafc;font:600 12px Inter,sans-serif;text-shadow:0 1px 2px #000,0 0 2px #000">${escapeHtml(note.fixed ? `${note.name} · fixed` : note.name)}</div>`,
    }),
  });
}

function drawNote(note: MapNote): L.Layer {
  const group = L.featureGroup();
  if (note.geometry.type === 'Point') {
    const [lon, lat] = note.geometry.coordinates;
    group.addLayer(
      L.circleMarker([lat, lon], {
        pane: 'markerPane',
        radius: 4 + note.weight,
        color: '#ffffff',
        weight: 1,
        fillColor: note.color,
        fillOpacity: 1,
      }),
    );
  } else if (note.geometry.type === 'LineString') {
    group.addLayer(
      L.polyline(
        note.geometry.coordinates.map(([lon, lat]) => [lat, lon] as [number, number]),
        { pane: 'overlayPane', color: note.color, weight: note.weight, opacity: 0.95 },
      ),
    );
  } else {
    group.addLayer(
      L.polygon(
        note.geometry.coordinates[0].map(([lon, lat]) => [lat, lon] as [number, number]),
        {
          pane: 'overlayPane',
          color: note.color,
          weight: note.weight,
          fillColor: note.color,
          fillOpacity: note.hollow ? 0 : 0.18,
        },
      ),
    );
  }
  const at = note.name.trim() ? noteAnchor(note) : null;
  if (at) group.addLayer(noteLabel(at[0], at[1], note));
  return group;
}

export default function MapNotesLayer({
  map,
  notes,
  onChange,
  suspended = false,
  chromeHidden = false,
  onHide,
}: {
  map: L.Map | null;
  notes: MapNote[];
  onChange: (notes: MapNote[]) => void;
  suspended?: boolean;
  /** Hide the event window. Marks already on the map stay. */
  chromeHidden?: boolean;
  onHide?: () => void;
}) {
  const [tool, setTool] = useState<NoteTool>('off');
  const [color, setColor] = useState(NOTE_COLORS[0]);
  const [weight, setWeight] = useState(2);
  const [name, setName] = useState('');
  const [draftCount, setDraftCount] = useState(0);
  const toolRef = useRef(tool);
  const pointsRef = useRef<L.LatLng[]>([]);
  toolRef.current = tool;
  const draftRef = useRef<L.LayerGroup | null>(null);
  const notesRef = useRef(notes);
  const colorRef = useRef(color);
  const weightRef = useRef(weight);
  const nameRef = useRef(name);
  const onChangeRef = useRef(onChange);
  notesRef.current = notes;
  colorRef.current = color;
  weightRef.current = weight;
  nameRef.current = name;
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!map) return;
    const group = L.layerGroup().addTo(map);
    for (const note of notes) group.addLayer(drawNote(note));
    return () => {
      map.removeLayer(group);
    };
  }, [map, notes]);

  useEffect(() => {
    if (!map) return;
    const group = L.layerGroup().addTo(map);
    draftRef.current = group;
    return () => {
      map.removeLayer(group);
      draftRef.current = null;
    };
  }, [map]);

  const clearDraft = () => {
    pointsRef.current = [];
    draftRef.current?.clearLayers();
    setDraftCount(0);
  };

  const paintDraft = () => {
    const group = draftRef.current;
    if (!group) return;
    group.clearLayers();
    const pts = pointsRef.current;
    for (const point of pts) {
      group.addLayer(
        L.circleMarker(point, {
          radius: 4,
          color: '#fff',
          weight: 1,
          fillColor: colorRef.current,
          fillOpacity: 1,
          interactive: false,
        }),
      );
    }
    if (pts.length >= 2) {
      group.addLayer(L.polyline(pts, { color: colorRef.current, weight: weightRef.current, dashArray: '4 4', interactive: false }));
    }
    setDraftCount(pts.length);
  };

  const commit = (geometry: MapNote['geometry']) => {
    const label = nameRef.current.trim() || `Event ${notesRef.current.length + 1}`;
    const note: MapNote = {
      id: noteId(),
      name: label,
      color: colorRef.current,
      weight: weightRef.current,
      geometry,
    };
    onChangeRef.current([...notesRef.current, note]);
    clearDraft();
    setTool('off');
    setName('');
  };

  const finish = () => {
    const pts = pointsRef.current;
    if (toolRef.current === 'line') {
      if (pts.length < 2) return;
      commit({ type: 'LineString', coordinates: pts.map((point) => [point.lng, point.lat]) });
      return;
    }
    if (toolRef.current === 'polygon') {
      if (pts.length < 3) return;
      const ring = pts.map((point) => [point.lng, point.lat] as [number, number]);
      ring.push(ring[0]);
      commit({ type: 'Polygon', coordinates: [ring] });
    }
  };

  const saveArea = () => {
    if (tool === 'polygon' && pointsRef.current.length >= 3) {
      const ring = pointsRef.current.map((point) => [point.lng, point.lat] as [number, number]);
      ring.push(ring[0]);
      const label = nameRef.current.trim() || `Event ${notesRef.current.length + 1}`;
      const note: MapNote = {
        id: noteId(),
        name: label,
        color: colorRef.current,
        weight: weightRef.current,
        fixed: true,
        geometry: { type: 'Polygon', coordinates: [ring] },
      };
      onChangeRef.current([...notesRef.current, note]);
      clearDraft();
      setTool('off');
      setName('');
      return;
    }
    const next = notesRef.current.map((note) =>
      note.geometry.type === 'Polygon' ? { ...note, fixed: true } : note,
    );
    notesRef.current = next;
    onChangeRef.current(next);
  };

  const capturing = tool !== 'off' && !suspended && Boolean(map);

  useEffect(() => {
    if (!map || !capturing) return;
    map.dragging.enable();
    map.doubleClickZoom.disable();
    map.getContainer().style.cursor = 'crosshair';
    const onClick = (event: L.LeafletMouseEvent) => {
      const current = toolRef.current;
      if (current === 'off') return;
      if (current === 'point') {
        commit({ type: 'Point', coordinates: [event.latlng.lng, event.latlng.lat] });
        return;
      }
      pointsRef.current = [...pointsRef.current, event.latlng];
      paintDraft();
    };
    const onDouble = (event: L.LeafletMouseEvent) => {
      L.DomEvent.stop(event);
      finish();
    };
    map.on('click', onClick);
    map.on('dblclick', onDouble);
    return () => {
      map.off('click', onClick);
      map.off('dblclick', onDouble);
      map.doubleClickZoom.enable();
      map.dragging.enable();
      if (map.getContainer()) map.getContainer().style.cursor = '';
    };
  }, [map, capturing]);

  return (
    <>
      <CursorReadout map={map} active={capturing} />
      {chromeHidden ? null : (
      <EventToolbar
        tool={tool}
        onTool={(next) => {
          clearDraft();
          setTool(next);
        }}
        color={color}
        onColor={setColor}
        weight={weight}
        onWeight={setWeight}
        name={name}
        onName={setName}
        notes={notes}
        onDelete={(id) => onChange(notes.filter((note) => note.id !== id))}
        onUpdate={(id, patch) => {
          const next = notesRef.current.map((note) => (note.id === id ? { ...note, ...patch } : note));
          notesRef.current = next;
          onChangeRef.current(next);
        }}
        onFinish={finish}
        canFinish={(tool === 'line' && draftCount >= 2) || (tool === 'polygon' && draftCount >= 3)}
        onSave={saveArea}
        canSave={
          (tool === 'polygon' && draftCount >= 3) ||
          notes.some((note) => note.geometry.type === 'Polygon' && !note.fixed)
        }
        suspended={suspended}
        onHide={onHide}
      />
      )}
    </>
  );
}
