/** A TLE older than this is replaced from Celestrak before it is used. */
export const TLE_FRESH_MS = 12 * 60 * 60 * 1000;

export function noradFromLine1(line1: string): number | null {
  const n = parseInt(line1.slice(2, 7).trim(), 10);
  return Number.isFinite(n) ? n : null;
}

/** UTC milliseconds of the epoch written in TLE line 1, or null when the line is unreadable. */
export function tleEpochMs(line1: string): number | null {
  if (line1.length < 32) return null;
  const year2 = Number(line1.slice(18, 20));
  const day = Number(line1.slice(20, 32));
  if (!Number.isFinite(year2) || !Number.isFinite(day)) return null;
  const year = year2 < 57 ? 2000 + year2 : 1900 + year2;
  return Date.UTC(year, 0, 1) + (day - 1) * 86_400_000;
}

export function tleIsFresh(line1: string, now = Date.now()): boolean {
  const epoch = tleEpochMs(line1);
  if (epoch == null) return false;
  return Math.abs(now - epoch) < TLE_FRESH_MS;
}

/** Calendar date of a TLE epoch, such as 15 Dec 2026. */
export function formatTleDate(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(ms));
}

/** One date when every TLE shares a day, otherwise the earliest and latest. */
export function tleDateSummary(lines: string[], timeZone: string): string | null {
  const stamps = lines
    .map((line) => tleEpochMs(line))
    .filter((ms): ms is number => ms != null)
    .sort((a, b) => a - b);
  if (!stamps.length) return null;
  const first = formatTleDate(stamps[0], timeZone);
  const last = formatTleDate(stamps[stamps.length - 1], timeZone);
  return first === last ? first : `${first} – ${last}`;
}

type TleLines = { line1: string; line2: string; noradId?: number | null };

/** Replace lines whose epoch is older than 12 hours. Pass force to replace every satellite. A failed lookup keeps the saved lines. */
export async function replaceStaleTles<T extends TleLines>(
  sats: T[],
  fetchOne: (norad: number) => Promise<{ line1: string; line2: string } | null>,
  force = false,
): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < sats.length; i += 4) {
    const chunk = await Promise.all(
      sats.slice(i, i + 4).map(async (sat) => {
        const norad = sat.noradId ?? noradFromLine1(sat.line1);
        if (norad == null || (!force && tleIsFresh(sat.line1))) return sat;
        try {
          const hit = await fetchOne(norad);
          if (!hit?.line1 || !hit.line2) return sat;
          return { ...sat, line1: hit.line1, line2: hit.line2, noradId: sat.noradId ?? norad };
        } catch {
          return sat;
        }
      }),
    );
    out.push(...chunk);
  }
  return out;
}
