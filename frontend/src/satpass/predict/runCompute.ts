import { computePasses } from './passes';
import type { ComputeOptions, PredictResult, PredictSatellite, PredictTarget } from './types';

export interface ComputeJob {
  satellites: PredictSatellite[];
  target: PredictTarget;
  options: ComputeOptions;
}

interface Done {
  id: number;
  result?: PredictResult;
  error?: string;
}

/**
 * Runs the pass calculation off the page.
 * The tab stays responsive while a satellite is being worked out.
 * If the worker cannot start, the same calculation runs on the page.
 */
export function createComputeRunner() {
  let worker: Worker | null = null;
  let seq = 0;
  let broken = false;
  let stopping = false;
  const pending = new Map<number, { resolve: (result: PredictResult) => void; reject: (err: Error) => void }>();

  const failAll = (err: Error) => {
    for (const slot of pending.values()) slot.reject(err);
    pending.clear();
  };

  const ensure = () => {
    if (broken) throw new Error('worker unavailable');
    if (worker) return worker;
    const next = new Worker(new URL('./compute.worker.ts', import.meta.url), { type: 'module' });
    next.onmessage = (ev: MessageEvent<Done>) => {
      const slot = pending.get(ev.data.id);
      if (!slot) return;
      pending.delete(ev.data.id);
      if (ev.data.error || !ev.data.result) slot.reject(new Error(ev.data.error || 'Compute failed.'));
      else slot.resolve(ev.data.result);
    };
    next.onerror = () => {
      if (stopping) return;
      broken = true;
      worker = null;
      failAll(new Error('The background calculation stopped.'));
    };
    worker = next;
    return next;
  };

  return {
    async run(job: ComputeJob): Promise<PredictResult> {
      const id = ++seq;
      const payload = {
        id,
        satellites: job.satellites,
        target: job.target,
        options: {
          ...job.options,
          startUtc: job.options.startUtc.toISOString(),
          endUtc: job.options.endUtc.toISOString(),
        },
      };
      try {
        const active = ensure();
        return await new Promise<PredictResult>((resolve, reject) => {
          pending.set(id, { resolve, reject });
          active.postMessage(payload);
        });
      } catch (err) {
        pending.delete(id);
        if (err instanceof Error && err.message === 'cancelled') throw err;
        return computePasses(job.satellites, job.target, job.options);
      }
    },
    stop() {
      stopping = true;
      const current = worker;
      worker = null;
      current?.terminate();
      failAll(new Error('cancelled'));
    },
  };
}
