import { curveAt, CurvePoint } from '../core/particles';
import { h } from './dom';

const [W, H, PAD] = [280, 130, 12];
const NS = 'http://www.w3.org/2000/svg';
function s(tag: string, props: Record<string, unknown>, ...children: Node[]) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(props)) el.setAttribute(k, String(v));
  el.append(...children);
  return el;
}
const tidy = (n: number, digits = 4) => Number(n.toPrecision(digits)) + 0;

export interface CurveState {
  /** Index of the point that is being worked on. */
  selected: number;
}
/** Draws a curve and lets the user change it. `commit` gets the result of a whole gesture. */
export function curveEditor(label: string, original: CurvePoint[], state: CurveState, readonly: boolean, commit: (points: CurvePoint[]) => void, number: (name: string, value: number, set: (v: number) => void) => HTMLElement): HTMLElement {
  let points = original.map(p => [...p] as CurvePoint);
  state.selected = Math.min(state.selected, points.length - 1);
  const samples = Array.from({ length: 65 }, (_, i) => i / 64);
  // The range stays the same during a gesture, or the point would run away from the pointer.
  const seen = [...points.map(p => p[1]), ...samples.map(x => curveAt(points, x))];
  let [low, high] = [Math.min(...seen), Math.max(...seen)];
  const room = (high - low) * 0.12 || Math.max(1, Math.abs(high) * 0.5);
  low -= room;
  high += room;
  const px = (x: number) => PAD + x * (W - 2 * PAD);
  const py = (y: number) => H - PAD - ((y - low) / (high - low)) * (H - 2 * PAD);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'curve', role: 'application', tabindex: 0, 'aria-label': `${label} curve. Double-click adds a point, Delete removes the selected one.` }) as SVGSVGElement;
  const at = (e: MouseEvent): [number, number] => {
    const r = svg.getBoundingClientRect();
    return [((((e.clientX - r.left) / r.width) * W - PAD) / (W - 2 * PAD)), low + ((H - PAD - ((e.clientY - r.top) / r.height) * H) / (H - 2 * PAD)) * (high - low)];
  };
  /** Where the handle of a tangent is on screen. */
  const handle = (p: CurvePoint) => {
    const [dx, dy] = [p[2] * (W - 2 * PAD), (-p[3] / (high - low)) * (H - 2 * PAD)];
    const length = Math.hypot(dx, dy) || 1;
    return [(dx / length) * 34, (dy / length) * 34];
  };
  const draw = () => {
    const zero = py(0);
    svg.replaceChildren(
      s('rect', { x: PAD, y: PAD, width: W - 2 * PAD, height: H - 2 * PAD, class: 'paper' }),
      ...(zero > PAD && zero < H - PAD ? [s('line', { x1: PAD, x2: W - PAD, y1: zero, y2: zero, class: 'zero' })] : []),
      s('polyline', { points: samples.map(x => `${px(x).toFixed(1)},${py(curveAt(points, x)).toFixed(1)}`).join(' '), class: 'line' }),
      ...points.flatMap((p, i) => {
        const [x, y] = [px(p[0]), py(p[1])];
        const dot = s('circle', { cx: x, cy: y, r: i === state.selected ? 5 : 4, class: i === state.selected ? 'point selected' : 'point', 'data-i': i });
        if (i !== state.selected || readonly) return [dot];
        const [dx, dy] = handle(p);
        return [s('line', { x1: x - dx, y1: y - dy, x2: x + dx, y2: y + dy, class: 'tangent' }), ...[-1, 1].map(d => s('circle', { cx: x + dx * d, cy: y + dy * d, r: 3.5, class: 'tangent', 'data-i': i, 'data-d': d })), dot];
      }),
      s('text', { x: PAD + 3, y: PAD + 10 }, document.createTextNode(String(tidy(high, 3)))),
      s('text', { x: PAD + 3, y: H - PAD - 4 }, document.createTextNode(String(tidy(low, 3)))),
    );
  };
  const finish = () => {
    const now = points.map(p => [tidy(p[0]), tidy(p[1]), tidy(p[2], 7), tidy(p[3], 7)] as CurvePoint);
    if (JSON.stringify(now) !== JSON.stringify(original)) commit(now);
  };
  const removePoint = (i: number) => {
    // The ends hold the curve together.
    if (i <= 0 || i >= points.length - 1) return;
    points.splice(i, 1);
    state.selected = i - 1;
    finish();
  };
  if (!readonly) {
    svg.addEventListener('pointerdown', e => {
      const target = e.target as SVGElement;
      if (target.dataset.i === undefined || e.button) return;
      const i = Number(target.dataset.i);
      const side = Number(target.dataset.d ?? 0);
      state.selected = i;
      svg.setPointerCapture(e.pointerId);
      const p = points[i];
      const move = (m: PointerEvent) => {
        const [x, y] = at(m);
        if (side) {
          const [dx, dy] = [Math.max(1e-4, (x - p[0]) * side), (y - p[1]) * side];
          const length = Math.hypot(dx, dy);
          [p[2], p[3]] = [dx / length, dy / length];
        } else {
          p[1] = y;
          if (i > 0 && i < points.length - 1) p[0] = Math.max(points[i - 1][0] + 0.005, Math.min(points[i + 1][0] - 0.005, x));
        }
        draw();
      };
      const end = () => {
        svg.removeEventListener('pointermove', move);
        finish();
        fields.replaceChildren(...details());
      };
      svg.addEventListener('pointermove', move);
      svg.addEventListener('pointerup', end, { once: true });
      draw();
    });
    svg.addEventListener('dblclick', e => {
      const i = (e.target as SVGElement).dataset.i;
      if (i !== undefined) return removePoint(Number(i));
      const [x] = at(e);
      const place = points.findIndex(p => p[0] > x);
      if (x <= 0.005 || place <= 0) return;
      // The curve keeps its shape as far as possible.
      const slope = (curveAt(points, Math.min(1, x + 1e-3)) - curveAt(points, x - 1e-3)) / 2e-3;
      const length = Math.hypot(1, slope);
      points.splice(place, 0, [x, curveAt(points, x), 1 / length, slope / length]);
      state.selected = place;
      finish();
    });
    svg.addEventListener('keydown', e => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      e.preventDefault();
      e.stopPropagation();
      removePoint(state.selected);
    });
  }
  const details = () => {
    const i = state.selected;
    const p = points[i];
    if (!p) return [];
    const set = (n: 0 | 1) => (v: number) => {
      points = points.map((q, k) => (k === i ? (q.map((o, c) => (c === n ? v : o)) as CurvePoint) : q));
      if (n === 0) points[i][0] = Math.max((points[i - 1]?.[0] ?? -0.005) + 0.005, Math.min((points[i + 1]?.[0] ?? 1.005) - 0.005, v));
      finish();
    };
    const inner = i > 0 && i < points.length - 1;
    return [
      h('span', { class: 'dim' }, `Point ${i + 1} of ${points.length}`),
      ...(inner ? [number('Time', p[0], set(0))] : []), number('Value', p[1], set(1)),
      ...(inner && !readonly ? [h('button', { title: 'Remove this point', 'aria-label': 'Remove this point', onclick: () => removePoint(i) }, '×')] : []),
    ];
  };
  const fields = h('div', { class: 'curve-point' }, ...details());
  draw();
  return h('div', { class: 'curve-box' }, svg as unknown as HTMLElement, fields);
}
