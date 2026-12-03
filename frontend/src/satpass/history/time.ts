export function todayStamp(): string {
  const date = new Date();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Local midnight for a `YYYY-MM-DD` value from a date input. */
export function parseDay(stamp: string): Date {
  const [year, month, day] = stamp.split('-').map(Number);
  return new Date(year, (month || 1) - 1, day || 1, 0, 0, 0, 0);
}

export function nowMinute(): number {
  const date = new Date();
  return date.getHours() * 60 + date.getMinutes();
}

export function nowSecond(): number {
  const date = new Date();
  return date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds();
}

export function dateAtSecond(day: Date, second: number): Date {
  return new Date(day.getTime() + second * 1000);
}

export function secondIndex(day: Date, ms: number): number {
  return Math.max(0, Math.min(86_399, Math.floor((ms - day.getTime()) / 1000)));
}

export function formatSecond(total: number): string {
  const clamped = Math.max(0, Math.min(86_399, total));
  const hour24 = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  const suffix = hour24 >= 12 ? 'PM' : 'AM';
  const hour = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')} ${suffix}`;
}

export function dateAtMinute(day: Date, minute: number): Date {
  return new Date(day.getTime() + minute * 60_000);
}

export function minuteIndex(day: Date, ms: number): number {
  return Math.max(0, Math.min(1439, Math.floor((ms - day.getTime()) / 60_000)));
}

/** A crossing belongs to a slider minute when any part of that minute is inside it. */
export function overlapsMinute(startMs: number, endMs: number, minuteStartMs: number): boolean {
  return startMs < minuteStartMs + 60_000 && endMs >= minuteStartMs;
}

export function formatMinute(minute: number): string {
  const clamped = Math.max(0, Math.min(1439, minute));
  const hour24 = Math.floor(clamped / 60);
  const mins = clamped % 60;
  const suffix = hour24 >= 12 ? 'PM' : 'AM';
  const hour = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour}:${String(mins).padStart(2, '0')} ${suffix}`;
}

export function formatClock(ms: number): string {
  const date = new Date(ms);
  return formatMinute(date.getHours() * 60 + date.getMinutes());
}

/** Local clock with seconds, for an enter or leave time. */
export function formatInstant(ms: number): string {
  const date = new Date(ms);
  return formatSecond(date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds());
}

/** The two times a satellite crosses a boundary. */
export function enterLeaveLine(startMs: number, endMs: number): string {
  const start = formatInstant(startMs);
  const end = formatInstant(endMs);
  if (start === end) return `enters and leaves at ${start}`;
  return `enters at ${start}, leaves at ${end}`;
}

export function formatSpan(startMs: number, endMs: number): string {
  const start = formatClock(startMs);
  const end = formatClock(endMs);
  if (start === end) return `at ${start}`;
  return `from ${start} to ${end}`;
}

export function hourTick(hour: number): string {
  if (hour === 0) return '12a';
  if (hour === 12) return '12p';
  if (hour < 12) return `${hour}a`;
  return `${hour - 12}p`;
}
