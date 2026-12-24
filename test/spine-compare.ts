// Compares our own Spine calculation with the plugin each project depends on:
//   node dist/test/spine-compare.js <project dir> [...]
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { duration, pose, regions, skeletonOf, SpinePart } from '../src/core/spine';
import { mixName, variant } from '../src/core/spineMix';
import { readBake } from '../src/core/spineBake';
import { parse, str } from '../src/core/textproto';
import { findDefold } from '../src/host/defold';
import { ProjectSource } from '../src/host/project';
import { SpineRuntime } from '../src/host/spineRuntime';

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (/^(build|node_modules|\..*)$/.test(e.name)) continue;
    if (e.isDirectory()) yield* walk(join(dir, e.name));
    else if (e.name.endsWith('.spinescene')) yield join(dir, e.name);
  }
}
/** Largest distance between two sets of parts relative to the size of the picture, or what differs. */
function difference(a: SpinePart[], b: SpinePart[]): number | string {
  // The number of vertices of clipped parts depends on the method, so compare those by their bounds.
  const group = (parts: SpinePart[]) => {
    const out: SpinePart[][] = [];
    for (const p of parts) (out[out.length - 1]?.[0].region === p.region ? out[out.length - 1] : (out.push([]), out[out.length - 1])).push(p);
    return out;
  };
  // Almost invisible parts come and go with rounding.
  const [ga, gb] = [a, b].map(list => group(list.filter(p => p.color[3] > 0.02)));
  if (ga.map(g => g[0].region).join() !== gb.map(g => g[0].region).join()) {
    const [x, y] = [ga, gb].map(g => g.map(p => p[0].region));
    const i = x.findIndex((r, k) => r !== y[k]);
    return `images: ${x.length} for ${y.length}, first ${x[i]} for ${y[i < 0 ? x.length : i]}`;
  }
  const bounds = (g: SpinePart[]) => {
    const all = g.flatMap(p => p.indices.map(i => [p.positions[i * 2], p.positions[i * 2 + 1]]));
    return [Math.min(...all.map(p => p[0])), Math.min(...all.map(p => p[1])), Math.max(...all.map(p => p[0])), Math.max(...all.map(p => p[1]))];
  };
  const whole = bounds(b);
  const size = Math.max(whole[2] - whole[0], whole[3] - whole[1], 1);
  let worst = 0;
  ga.forEach((g, i) => {
    const [x, y] = [bounds(g), bounds(gb[i])];
    x.forEach((v, k) => (worst = Math.max(worst, Math.abs(v - y[k]) / size)));
    g[0].color.forEach((v, k) => (worst = Math.max(worst, Math.abs(v - gb[i][0].color[k]))));
    if (g[0].blend !== gb[i][0].blend) worst = Infinity;
    if (!process.env.NODARK) [0, 1, 2].forEach(k => (worst = Math.max(worst, Math.abs((g[0].dark?.[k] ?? 0) - (gb[i][0].dark?.[k] ?? 0)))));
  });
  return worst;
}

const storage = mkdtempSync(join(tmpdir(), 'spine-'));
void (async () => {
  const defold = findDefold();
  for (const root of process.argv.slice(2)) {
    const source = new ProjectSource(root, defold?.jar);
    const runtime = new SpineRuntime(source, defold, storage, join(__dirname, '../../resources/java'));
    const results: { where: string; d: number | string; note: string }[] = [];
    let [firstMs, restMs, count, bytes] = [0, 0, 0, 0];
    for (const file of walk(root)) {
      const scene = parse(readFileSync(file, 'utf8'));
      const json = str(scene, 'spine_json');
      const data = (await source.readBytes(json))!;
      const plain = skeletonOf(variant(json, data, { skin: '' }));
      const own = [...plain.skins.keys()].filter(k => k !== 'default');
      // MARKS=1 looks at the bones, MIX=1 at skins put together.
      const marks = process.env.MARKS === '1';
      const choices = process.env.MIX === '1' ? (own.length > 1 ? [mixName(own.slice(0, 2)), mixName(own.slice(0, 3).reverse())] : []) : plain.skins.size > 1 ? [...plain.skins.keys()].slice(0, 6) : [''];
      for (const skin of choices) {
        const s = skeletonOf(variant(json, data, { skin, marks }));
        const names = regions(s);
        for (const [animation, a] of [['', undefined] as const, ...s.animations]) {
          const where = `${file.slice(root.length)} ${skin} ${animation}`;
          const frames = Math.min(90, Math.max(1, Math.round(duration(a) * 30)));
          const start = performance.now();
          try {
            const data = await runtime.pose({ json, names, skin, marks, animation, fps: 30, frames });
            const ms = performance.now() - start;
            count++ ? (restMs += ms) : (firstMs = ms);
            bytes += data.length;
            const bake = readBake(data, names);
            let worst: number | string = 0;
            for (const f of new Set([0, 0.2, 0.45, 0.7, 0.95].map(k => Math.floor(k * frames)))) {
              const d = difference(pose(s, skin || 'default', animation, f / 30), bake.parts(f));
              if (typeof d === 'string') worst = `${d} at ${f}`;
              else if (typeof worst === 'number') worst = Math.max(worst, d);
            }
            results.push({ where, d: worst, note: s.unsupported.join() });
          } catch (e) {
            results.push({ where, d: 'failed: ' + (e as Error).message, note: '' });
          }
        }
      }
    }
    runtime.dispose();
    const same = results.filter(r => typeof r.d === 'number' && r.d < 0.002).length;
    console.log(`${root}: ${results.length} animations, ${same} the same; first ${firstMs.toFixed(0)} ms, then ${(restMs / count).toFixed(1)} ms each, ${(bytes / 1e6).toFixed(0)} MB in all`);
    for (const r of results.filter(r => typeof r.d === 'string' || r.d >= 0.002).sort((a, b) => (typeof b.d === 'number' ? b.d : 9) - (typeof a.d === 'number' ? a.d : 9)).slice(0, Number(process.env.SHOW ?? 25))) console.log(`  ${typeof r.d === 'number' ? r.d.toFixed(3) : r.d}  ${r.where} ${r.note && `(${r.note})`}`);
  }
  rmSync(storage, { recursive: true });
})();
