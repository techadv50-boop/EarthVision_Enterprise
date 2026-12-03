export interface TleSet {
  name: string;
  line1: string;
  line2: string;
}

function noradOf(line1: string): string {
  return line1.slice(2, 7).trim();
}

/** One or more TLEs. A name line may sit above each pair. */
export function parseTleSets(text: string): TleSet[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const sets: TleSet[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.startsWith('1 ') && lines[index + 1]?.startsWith('2 ')) {
      sets.push({ name: `NORAD ${noradOf(line)}`, line1: line, line2: lines[index + 1] });
      index += 2;
      continue;
    }
    if (!line.startsWith('1 ') && !line.startsWith('2 ') && lines[index + 1]?.startsWith('1 ') && lines[index + 2]?.startsWith('2 ')) {
      sets.push({ name: line, line1: lines[index + 1], line2: lines[index + 2] });
      index += 3;
      continue;
    }
    index += 1;
  }
  return sets;
}
