import { useEffect, useRef, useState } from 'react';
import { Play, Trash2, Upload } from 'lucide-react';
import { usePluginHost } from '../../plugins/PluginHostContext';

type AoiChoice = '' | 'rect' | 'poly';

/**
 * Host-owned Object / Shape Search controls.
 * Flow: check tool → choose how to add/draw AOI → optional KML → Apply
 * (Apply stays inactive until an AOI exists on the map).
 */
export function ShapeSearchHostPanel() {
  const host = usePluginHost();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState(
    'Eye-On NIR ready · Step 1: choose how to add an area, then Apply for red-dot high-NIR objects.',
  );
  const [aoiReady, setAoiReady] = useState(false);
  const [aoiLabel, setAoiLabel] = useState('Area: not set — Apply is inactive');
  const [aoiChoice, setAoiChoice] = useState<AoiChoice>('');
  const [templateLabel, setTemplateLabel] = useState(
    'Template: none — will search all non-water objects',
  );
  const [confidence, setConfidence] = useState(35);
  const [templateGeojson, setTemplateGeojson] = useState<GeoJSON.FeatureCollection | null>(
    null,
  );
  const [templateName, setTemplateName] = useState<string | null>(null);

  const sceneOk = !!(host.sceneContext && host.sceneContext.scene_id);
  const canApply = sceneOk && aoiReady && !busy;

  const getImageryHandlers = host.getImageryHandlers;

  useEffect(() => {
    let cancelled = false;
    async function refreshAoi() {
      try {
        const handlers = getImageryHandlers();
        if (!handlers?.getAoiGeometry) {
          if (!cancelled) {
            setAoiReady(false);
            setAoiLabel('Area: not set — Apply is inactive');
          }
          return;
        }
        const res = await handlers.getAoiGeometry();
        if (cancelled) return;
        if (res?.ok && res.geometry) {
          const b = Array.isArray(res.bbox) ? res.bbox : [];
          setAoiReady(true);
          setAoiLabel(
            b.length === 4
              ? `Area ready · bbox ${b.map((x) => Number(x).toFixed(4)).join(', ')}`
              : 'Area ready — Apply is active',
          );
        } else {
          setAoiReady(false);
          setAoiLabel('Area: not set — Apply is inactive');
        }
      } catch {
        if (!cancelled) {
          setAoiReady(false);
          setAoiLabel('Area: not set — Apply is inactive');
        }
      }
    }
    void refreshAoi();
    const t = window.setInterval(() => void refreshAoi(), 1500);
    return () => {
      cancelled = true;
      window.clearInterval(t);
    };
  }, [getImageryHandlers]);

  async function startAoiDraw(mode: 'rect' | 'poly') {
    setError(null);
    setAoiChoice(mode);
    const handlers = host.getImageryHandlers();
    if (!handlers?.requestAoiDraw) {
      setError('Host AOI draw is not ready');
      return;
    }
    try {
      const res = await handlers.requestAoiDraw({ mode });
      setStatus(
        typeof res.message === 'string'
          ? res.message
          : mode === 'rect'
            ? 'Draw a rectangle on the map…'
            : 'Draw a polygon on the map…',
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not start AOI draw');
    }
  }

  function onAoiDropdown(value: string) {
    if (value === 'rect' || value === 'poly') {
      void startAoiDraw(value);
      return;
    }
    setAoiChoice('');
  }

  async function onFile(file: File | null) {
    if (!file) return;
    if (!aoiReady) {
      setError('Draw an area first, then upload a KML/KMZ template.');
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    setError(null);
    setBusy(true);
    setStatus(`Importing ${file.name}…`);
    try {
      const handlers = host.getImageryHandlers();
      if (!handlers?.importVector) {
        throw new Error('Host vector import is not ready');
      }
      const b64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const s = String(reader.result || '');
          const i = s.indexOf(',');
          resolve(i >= 0 ? s.slice(i + 1) : s);
        };
        reader.onerror = () => reject(new Error('failed to read file'));
        reader.readAsDataURL(file);
      });
      const ext = (file.name.split('.').pop() || 'kml').toLowerCase();
      const res = await handlers.importVector({
        filename: file.name,
        content_base64: b64,
        format: ext,
      });
      const geo = (res.geojson as GeoJSON.FeatureCollection | undefined) || null;
      setTemplateGeojson(geo);
      setTemplateName(file.name);
      const n = typeof res.feature_count === 'number' ? res.feature_count : 0;
      setTemplateLabel(`Template: ${file.name} · ${n} feature(s) — shape match mode`);
      setStatus(typeof res.message === 'string' ? res.message : 'Template ready');
    } catch (err: unknown) {
      setTemplateGeojson(null);
      setTemplateName(null);
      setTemplateLabel('Template: none — will search all non-water objects');
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setBusy(false);
    }
  }

  function clearTemplate() {
    setTemplateGeojson(null);
    setTemplateName(null);
    setTemplateLabel('Template: none — will search all non-water objects');
    if (fileRef.current) fileRef.current.value = '';
    setStatus('Template cleared');
  }

  async function applySearch() {
    if (!aoiReady) {
      setError('Draw an area first. Apply stays inactive until an AOI exists.');
      return;
    }
    setError(null);
    setBusy(true);
    setStatus('Executing…');
    host.setToolRunStatus({
      pluginId: 'object_shape_search',
      displayName: 'Object / Shape Search',
      status: 'processing',
      message: 'Searching AOI for shapes / objects…',
      updatedAt: new Date().toISOString(),
    });
    try {
      const handlers = host.getImageryHandlers();
      if (!handlers?.runShapeSearch) {
        throw new Error('Host shape search is not ready');
      }
      const aoi = await handlers.getAoiGeometry?.();
      if (!(aoi?.ok && aoi.geometry)) {
        setAoiReady(false);
        throw new Error('Draw an AOI over the cloud-free area first.');
      }
      const res = await handlers.runShapeSearch({
        plugin_id: 'object_shape_search',
        confidence_min: confidence / 100,
        max_results: 40,
        template_geojson: templateGeojson,
        template_filename: templateName || undefined,
      });
      const msg =
        typeof res.message === 'string'
          ? res.message
          : `Done${typeof res.count === 'number' ? ` · matches: ${res.count}` : ''}`;
      setStatus(msg);
      host.setToolRunStatus({
        pluginId: 'object_shape_search',
        displayName: 'Object / Shape Search',
        status: 'applied',
        message: msg,
        updatedAt: new Date().toISOString(),
      });
      host.setAnalysisResult({
        pluginId: 'object_shape_search',
        version: '1.1.1',
        title: 'Object / Shape Search',
        summary: msg,
        metrics: [
          { label: 'Mode', value: typeof res.mode === 'string' ? res.mode : '—' },
          {
            label: 'Matches',
            value: typeof res.count === 'number' ? res.count : '—',
          },
          {
            label: 'Scene',
            value: host.sceneContext?.family || host.sceneContext?.collection || '—',
          },
          {
            label: 'Template',
            value: templateName || '(none — non-water objects)',
          },
        ],
        updatedAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Could not apply tool';
      setError(message);
      setStatus('Result: —');
      host.setToolRunStatus({
        pluginId: 'object_shape_search',
        displayName: 'Object / Shape Search',
        status: 'failed',
        message,
        updatedAt: new Date().toISOString(),
      });
    } finally {
      setBusy(false);
    }
  }

  async function clearResults() {
    setError(null);
    const handlers = host.getImageryHandlers();
    try {
      if (handlers?.clearMapLayer) {
        await handlers.clearMapLayer({
          layer_id: 'shape-search-result',
          label_includes: 'Shape matches',
          restore_scenes: true,
        });
        await handlers.clearMapLayer({
          label_includes: 'Objects except water',
          restore_scenes: true,
        });
      }
      setStatus('Results cleared');
      host.clearToolRun('object_shape_search');
      host.clearAnalysisResult('object_shape_search');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Clear failed');
    }
  }

  return (
    <section
      className="border-b border-[var(--line)] bg-[var(--bg)] px-3 py-3"
      data-testid="shape-search-host-panel"
    >
      <h3 className="text-sm font-semibold text-[var(--ink)]">Object / Shape Search</h3>
      <p className="mt-0.5 text-[11px] text-[var(--muted)]">
        Eye-On → NIR band · exclude water/cloud reflectance · red dots on high-NIR objects
      </p>

      <div
        className={`mt-2 rounded border px-2 py-1.5 text-[11px] ${
          sceneOk
            ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
            : 'border-amber-200 bg-amber-50 text-amber-950'
        }`}
      >
        {sceneOk
          ? `Active · ${host.sceneContext?.family || host.sceneContext?.collection || 'scene'} · ${String(host.sceneContext?.scene_id || '').slice(0, 28)}`
          : 'Turn Eye On for a scene on the map first.'}
      </div>

      <p className="mt-2 text-[11px] text-[var(--muted)]">
        Without a KML template, Apply uses the scene <strong>NIR</strong> band: water stays in a
        low reflectance range, cloud sheets are excluded, and other high-NIR objects get{' '}
        <strong>red dots</strong> on the map.
      </p>

      <label className="mt-3 block text-[11px] font-semibold uppercase tracking-wide text-[var(--ink)]">
        1 · Add / draw area
        <select
          className="mt-1 block w-full rounded-md border border-[var(--line)] bg-white px-2 py-2 text-xs font-semibold text-[var(--ink)] disabled:opacity-50"
          value={aoiChoice}
          disabled={busy || !sceneOk}
          onChange={(e) => onAoiDropdown(e.target.value)}
          data-testid="shape-aoi-dropdown"
        >
          <option value="">Choose how to add an area…</option>
          <option value="rect">Draw rectangle AOI</option>
          <option value="poly">Draw polygon AOI</option>
        </select>
      </label>
      <p
        className={`mt-1 text-[11px] ${aoiReady ? 'font-semibold text-emerald-800' : 'text-[var(--muted)]'}`}
        data-testid="shape-aoi-state"
      >
        {aoiLabel}
      </p>
      {aoiChoice && !aoiReady && (
        <p className="mt-1 text-[11px] text-amber-900">
          Finish drawing on the map. Apply stays inactive until the area is complete.
        </p>
      )}

      <div className="mt-3">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink)]">
          2 · Optional shape template
        </div>
        <div className="mt-1 flex flex-wrap gap-1.5">
          <label
            className={`inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--line)] bg-white px-2.5 py-1.5 text-[11px] font-semibold ${
              busy || !sceneOk || !aoiReady ? 'pointer-events-none opacity-50' : ''
            }`}
            title={!aoiReady ? 'Draw an area first' : 'Upload KML or KMZ'}
          >
            <Upload className="h-3 w-3" />
            Upload KML / KMZ
            <input
              ref={fileRef}
              type="file"
              className="hidden"
              accept=".kml,.kmz,.json,.geojson,application/vnd.google-earth.kml+xml,application/vnd.google-earth.kmz"
              disabled={busy || !sceneOk || !aoiReady}
              onChange={(e) => void onFile(e.target.files?.[0] || null)}
              data-testid="shape-kml-input"
            />
          </label>
          <button
            type="button"
            disabled={busy || !templateGeojson}
            className="rounded-md border border-[var(--line)] bg-white px-2.5 py-1.5 text-[11px] font-semibold disabled:opacity-50"
            onClick={clearTemplate}
          >
            Clear template
          </button>
        </div>
        <p className="mt-1 text-[11px] text-[var(--muted)]">{templateLabel}</p>
      </div>

      <label className="mt-3 block text-[11px] font-semibold text-[var(--ink)]">
        Confidence{' '}
        <span className="font-normal text-[var(--muted)]">{(confidence / 100).toFixed(2)}</span>
        <input
          type="range"
          min={15}
          max={80}
          value={confidence}
          disabled={busy}
          className="mt-1 block w-full"
          onChange={(e) => setConfidence(Number(e.target.value))}
        />
      </label>

      {error && (
        <p className="mt-2 rounded border border-red-200 bg-red-50 px-2 py-1.5 text-[11px] text-red-700">
          {error}
        </p>
      )}

      <div className="mt-3 flex flex-wrap gap-1.5">
        <button
          type="button"
          disabled={!canApply}
          title={
            !sceneOk
              ? 'Turn Eye On for a scene first'
              : !aoiReady
                ? 'Draw an area first — Apply stays inactive until AOI exists'
                : 'Run search in the AOI'
          }
          className="inline-flex items-center gap-1 rounded-md bg-[var(--accent)] px-3 py-2 text-xs font-bold text-white disabled:cursor-not-allowed disabled:opacity-40"
          onClick={() => void applySearch()}
          data-testid="shape-apply"
        >
          <Play className="h-3.5 w-3.5" />
          Apply / Execute
        </button>
        <button
          type="button"
          disabled={busy}
          className="inline-flex items-center gap-1 rounded-md border border-[var(--line)] bg-white px-2.5 py-2 text-[11px] font-semibold disabled:opacity-50"
          onClick={() => void clearResults()}
          data-testid="shape-clear"
        >
          <Trash2 className="h-3 w-3" />
          Clear results
        </button>
      </div>
      {!aoiReady && (
        <p className="mt-1 text-[10px] text-[var(--muted)]" data-testid="shape-apply-hint">
          Apply / Execute is inactive until you draw an area from the dropdown.
        </p>
      )}
      <p className="mt-2 whitespace-pre-wrap text-[11px] text-[var(--muted)]">{status}</p>
    </section>
  );
}
