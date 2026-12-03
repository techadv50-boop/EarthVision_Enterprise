import { enterLeaveLine } from './time';
import type { Crossing, HistoryArea } from './types';

function line(crossing: Crossing): string {
  return `${crossing.satName} ${enterLeaveLine(crossing.startMs, crossing.endMs)}`;
}

/** One day's boundary crossings: when each enlisted satellite enters and leaves each area. */
export function buildDayReport(dayStamp: string, areas: HistoryArea[], crossings: Crossing[]): string {
  const entries = crossings.filter((crossing) => crossing.kind === 'cross');
  const lines = [`Day report ${dayStamp}`, `${areas.length} area${areas.length === 1 ? '' : 's'}`, ''];
  for (const area of areas) {
    lines.push(area.name);
    const rows = entries.filter((crossing) => crossing.areaId === area.id);
    if (!rows.length) lines.push('  No enlisted satellite enters or leaves this area on this day.');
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
