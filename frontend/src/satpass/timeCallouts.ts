export type ScreenBox = { x: number; y: number; w: number; h: number };

export function boxesOverlap(a: ScreenBox, b: ScreenBox) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function calloutSize(text: string) {
  return { w: Math.min(240, Math.ceil(text.length * 6.15 + 14)), h: 18 };
}

/** Pixel offset from the track point to a cloud that does not cover one already placed. */
export function placeCallout(
  anchor: { x: number; y: number },
  text: string,
  used: ScreenBox[],
  bounds: { w: number; h: number },
  prefer: number,
): { dx: number; dy: number; box: ScreenBox } {
  const { w, h } = calloutSize(text);
  const angles = Array.from({ length: 8 }, (_, index) => (prefer * 45 + index * 45) % 360);
  const radii = [0, 36, 58, 82, 108];
  let quietest: { dx: number; dy: number; box: ScreenBox; hits: number } | null = null;
  for (const radius of radii) {
    const dirs = radius === 0 ? [270] : angles;
    for (const deg of dirs) {
      const rad = (deg * Math.PI) / 180;
      const dx = radius === 0 ? 0 : Math.cos(rad) * radius;
      const dy = radius === 0 ? -16 : Math.sin(rad) * radius;
      const box = { x: anchor.x + dx - w / 2, y: anchor.y + dy - h / 2, w, h };
      if (box.x < 2 || box.y < 2 || box.x + box.w > bounds.w - 2 || box.y + box.h > bounds.h - 2) continue;
      const hits = used.reduce((count, other) => count + (boxesOverlap(box, other) ? 1 : 0), 0);
      if (hits === 0) return { dx, dy, box };
      if (!quietest || hits < quietest.hits) quietest = { dx, dy, box, hits };
    }
  }
  if (quietest) return quietest;
  const dx = 32 + (prefer % 4) * 14;
  const dy = -34 - (prefer % 3) * 18;
  return { dx, dy, box: { x: anchor.x + dx - w / 2, y: anchor.y + dy - h / 2, w, h } };
}
