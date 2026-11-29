import { formatSpan } from './time';
import type { Crossing, HistoryArea } from './types';

function line(crossing: Crossing): string {
  const when = formatSpan(crossing.startMs, crossing.endMs);
  const verb = crossing.kind === 'swath' ? 'swath covers' : 'crosses';
  return `${crossing.satName} ${verb} ${crossing.areaName} ${when}`;
}

/** One day's crossings, grouped by area, for every area on the globe. */
export function buildDayReport(dayStamp: string, areas: HistoryArea[], crossings: Crossing[]): string {
  const lines = [`Day report ${dayStamp}`, `${areas.length} area${areas.length === 1 ? '' : 's'}`, ''];
  for (const area of areas) {
    lines.push(area.name);
    const rows = crossings.filter((crossing) => crossing.areaId === area.id);
    if (!rows.length) lines.push('  No enlisted satellite crosses this area on this day.');
    else for (const crossing of rows) lines.push(`  ${line(crossing)}`);
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

export function downloadReport(text: string, dayStamp: string) {
  const blob = new Blob([text], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `history-${dayStamp}.txt`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
