import { computePassesForTargets } from './passes';
import type { ComputeOptions, PredictResult, PredictSatellite, PredictTarget } from './types';

interface Job {
  id: number;
  satellites: PredictSatellite[];
  target?: PredictTarget;
  targets?: PredictTarget[];
  options: Omit<ComputeOptions, 'startUtc' | 'endUtc'> & { startUtc: string; endUtc: string };
}

interface Done {
  id: number;
  result?: PredictResult;
  error?: string;
}

const scope = self as unknown as {
  onmessage: ((ev: MessageEvent<Job>) => void) | null;
  postMessage: (data: Done) => void;
};

scope.onmessage = async (ev) => {
  const job = ev.data;
  try {
    const targets = job.targets?.length ? job.targets : job.target ? [job.target] : [];
    const result = await computePassesForTargets(job.satellites, targets, {
      ...job.options,
      startUtc: new Date(job.options.startUtc),
      endUtc: new Date(job.options.endUtc),
    });
    scope.postMessage({ id: job.id, result });
  } catch (err) {
    scope.postMessage({ id: job.id, error: err instanceof Error ? err.message : 'Compute failed.' });
  }
};
