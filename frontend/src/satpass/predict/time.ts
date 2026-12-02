export function formatInZone(isoUtc: string, timeZone: string, withSeconds = true): string {
  const d = new Date(isoUtc);
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: withSeconds ? '2-digit' : undefined,
    hour12: false,
  });
  return `${fmt.format(d)} ${timeZone}`;
}

export function formatDateInZone(isoUtc: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(isoUtc));
}

export function formatUtc(isoUtc: string, withSeconds = true): string {
  const d = new Date(isoUtc);
  const pad = (n: number) => String(n).padStart(2, '0');
  const core = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${withSeconds ? `:${pad(d.getUTCSeconds())}` : ''}`;
  return `${core} UTC`;
}

export function hourInZone(ms: number, timeZone: string): number {
  const value = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    hourCycle: 'h23',
  })
    .formatToParts(new Date(ms))
    .find((part) => part.type === 'hour')?.value;
  const hour = Number(value ?? 0);
  return hour === 24 ? 0 : hour;
}

/** True when the clocks include a morning time and an evening time. */
export function spansAmAndPm(timesMs: number[], timeZone: string): boolean {
  const hours = timesMs.map((ms) => hourInZone(ms, timeZone));
  return hours.some((hour) => hour < 12) && hours.some((hour) => hour >= 12);
}

export function clockInZone(ms: number, timeZone: string, meridiem: boolean, withSeconds = false): string {
  return new Intl.DateTimeFormat(meridiem ? 'en-US' : 'en-GB', {
    timeZone,
    hour: meridiem ? 'numeric' : '2-digit',
    minute: '2-digit',
    second: withSeconds ? '2-digit' : undefined,
    hour12: meridiem,
  }).format(new Date(ms));
}

export function durationLabel(sec: number): string {
  const s = Math.round(sec);
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m`;
  }
  return `${m}m ${r}s`;
}

function zoneParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  let hour = get('hour');
  if (hour === 24) hour = 0;
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour,
    minute: get('minute'),
    second: get('second'),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Format a UTC instant as a datetime-local value in `timeZone`. */
export function localInputFromDate(d: Date, timeZone = 'UTC'): string {
  const p = zoneParts(d, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/**
 * Interpret a datetime-local string as wall time in `timeZone` and return the UTC instant.
 * Internal prediction always uses UTC Date objects; this is the only local→UTC boundary.
 */
export function dateFromLocalInput(value: string, timeZone = 'UTC'): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return new Date(value);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  let utc = Date.UTC(year, month - 1, day, hour, minute, 0);
  for (let i = 0; i < 4; i += 1) {
    const p = zoneParts(new Date(utc), timeZone);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const wanted = Date.UTC(year, month - 1, day, hour, minute, 0);
    const delta = wanted - asUtc;
    if (delta === 0) break;
    utc += delta;
  }
  return new Date(utc);
}

/** Today's calendar day as datetime-local 12:00 AM → 11:59 PM in `timeZone`. */
export function calendarDayRange(timeZone: string, at: Date = new Date()): { start: string; end: string } {
  const p = zoneParts(at, timeZone);
  const date = `${p.year}-${pad(p.month)}-${pad(p.day)}`;
  return { start: `${date}T00:00`, end: `${date}T23:59` };
}

/** Start 12:00 AM today through 11:59 PM of today + `days`. */
export function defaultPredictWindow(timeZone: string, days = 7): { start: string; end: string } {
  const today = calendarDayRange(timeZone);
  const startUtc = dateFromLocalInput(today.start, timeZone);
  const endAt = new Date(startUtc.getTime() + days * 86400000);
  return { start: today.start, end: calendarDayRange(timeZone, endAt).end };
}

export const COMMON_TIMEZONES = [
  'UTC',
  'Asia/Karachi',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Europe/London',
  'Europe/Paris',
  'America/New_York',
  'America/Los_Angeles',
  'America/Chicago',
  'Australia/Sydney',
  'Pacific/Auckland',
];
