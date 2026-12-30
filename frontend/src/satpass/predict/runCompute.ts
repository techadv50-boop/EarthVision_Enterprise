import { computePassesForTargets } from './passes';
import type { ComputeOptions, PredictResult, PredictSatellite, PredictTarget } from './types';

export interface ComputeJob {
  satellites: PredictSatellite[];
  targets: PredictTarget[];
  options: ComputeOptions;
}

interface Done {
  id: number;
  result?: PredictResult;
  error?: string;
}

interface Slot {
  resolve: (result: PredictResult) => void;
  reject: (err: Error) => void;
}

interface Lane {
  worker: Worker;
  busy: boolean;
}

const POOL = 4;

function poolSize(): number {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
  return Math.max(1, Math.min(POOL, cores));
}

/**
 * Runs the pass calculation off the page.
 * Several satellites can be worked out at once, and the tab stays usable.
 * If a worker cannot start, the same calculation runs on the page.
 */
export function createComputeRunner() {
  let seq = 0;
  let stopping = false;
  let pageOnly = false;
  const lanes: Lane[] = [];
  const waiting: { id: number; payload: unknown }[] = [];
  const pending = new Map<number, Slot>();

  const failAll = (err: Error) => {
    for (const slot of pending.values()) slot.reject(err);
    pending.clear();
    waiting.length = 0;
  };

  const payloadOf = (id: number, job: ComputeJob) => ({
    id,
    satellites: job.satellites,
    targets: job.targets,
    options: {
      ...job.options,
      startUtc: job.options.startUtc.toISOString(),
      endUtc: job.options.endUtc.toISOString(),
    },
  });

  const pump = () => {
    if (stopping || pageOnly) return;
    for (const lane of lanes) {
      if (lane.busy) continue;
      const next = waiting.shift();
      if (!next) return;
      lane.busy = true;
      lane.worker.postMessage(next.payload);
    }
  };

  const openLane = () => {
    const worker = new Worker(new URL('./compute.worker.ts', import.meta.url), { type: 'module' });
    const lane: Lane = { worker, busy: false };
    worker.onmessage = (ev: MessageEvent<Done>) => {
      lane.busy = false;
      const slot = pending.get(ev.data.id);
      if (slot) {
        pending.delete(ev.data.id);
        if (ev.data.error || !ev.data.result) slot.reject(new Error(ev.data.error || 'Compute failed.'));
        else slot.resolve(ev.data.result);
      }
      pump();
    };
    worker.onerror = () => {
      if (stopping) return;
      pageOnly = true;
      for (const laneItem of lanes) laneItem.worker.terminate();
      lanes.length = 0;
      failAll(new Error('The background calculation stopped.'));
    };
    lanes.push(lane);
    return lane;
  };

  const ensure = () => {
    if (pageOnly || lanes.length) return;
    const count = poolSize();
    for (let i = 0; i < count; i += 1) openLane();
  };

  return {
    async run(job: ComputeJob): Promise<PredictResult> {
      if (stopping) throw new Error('cancelled');
      try {
        ensure();
      } catch {
        pageOnly = true;
      }
      if (pageOnly || !lanes.length) {
        return computePassesForTargets(job.satellites, job.targets, job.options);
      }
      const id = ++seq;
      try {
        return await new Promise<PredictResult>((resolve, reject) => {
          pending.set(id, { resolve, reject });
          waiting.push({ id, payload: payloadOf(id, job) });
          pump();
        });
      } catch (err) {
        pending.delete(id);
        if (err instanceof Error && (err.message === 'cancelled' || stopping)) throw err;
        return computePassesForTargets(job.satellites, job.targets, job.options);
      }
    },
    stop() {
      stopping = true;
      for (const lane of lanes) lane.worker.terminate();
      lanes.length = 0;
      failAll(new Error('cancelled'));
    },
  };
}
