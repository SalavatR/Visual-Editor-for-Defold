// What a frame drawn on the screen touches.

/** Left, bottom, right, top. */
export type Rect = [number, number, number, number];
type Outline = number[][];

/** The smallest convex outline around points, counterclockwise. */
export function hull(points: number[][]): Outline {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length < 3) return sorted;
  const half = (list: number[][]) => {
    const out: number[][] = [];
    for (const p of list) {
      while (out.length > 1) {
        const [a, b] = [out[out.length - 2], out[out.length - 1]];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

export function touches(outline: Outline, [l, b, r, t]: Rect): boolean {
  if (!outline.length) return false;
  const x = outline.map(p => p[0]);
  const y = outline.map(p => p[1]);
  if (Math.max(...x) < l || Math.min(...x) > r || Math.max(...y) < b || Math.min(...y) > t) return false;
  // Two convex shapes are apart when the side of one has all of the other in front of it.
  const corners = [[l, b], [r, b], [r, t], [l, t]];
  return !(outline.length > 1 && outline.some((p, i) => {
    const q = outline[(i + 1) % outline.length];
    const side = (c: number[]) => (q[0] - p[0]) * (c[1] - p[1]) - (q[1] - p[1]) * (c[0] - p[0]);
    // A line has no inside: the frame has to be on one side of it.
    return outline.length > 2 ? corners.every(c => side(c) < 0) : corners.every(c => side(c) < 0) || corners.every(c => side(c) > 0);
  }));
}
/** The whole frame is inside. */
export function surrounds(outline: Outline, [l, b, r, t]: Rect): boolean {
  if (outline.length < 3) return false;
  return [[l, b], [r, b], [r, t], [l, t]].every(c => outline.every((p, i) => {
    const q = outline[(i + 1) % outline.length];
    return (q[0] - p[0]) * (c[1] - p[1]) - (q[1] - p[1]) * (c[0] - p[0]) >= 0;
  }));
}
/** All of it is in the frame. */
export const inFrame = (outline: Outline, [l, b, r, t]: Rect): boolean => outline.length > 0 && outline.every(([x, y]) => x >= l && x <= r && y >= b && y <= t);
