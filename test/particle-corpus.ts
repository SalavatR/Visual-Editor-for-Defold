// Reads every .particlefx of the given projects, tries edits on copies in memory, and lets the
// engine simulate them. Never writes to a project.
//   npm run corpus:particles -- <project folder>...

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyOp } from '../src/core/edit';
import { buildParticles, FPS, particleLimit, readChunk, readParticles, setCurve } from '../src/core/particles';
import { describe } from '../src/core/properties';
import { Resources } from '../src/core/resources';
import { ROOT_TYPES } from '../src/core/schema';
import { parse } from '../src/core/textproto';
import { findDefold } from '../src/host/defold';
import { ParticleRuntime } from '../src/host/particleRuntime';
import { ProjectSource } from '../src/host/project';

(async () => {
  const defold = findDefold(process.env.DEFOLD);
  const runtime = new ParticleRuntime(defold, tmpdir(), join(__dirname, '..', 'java'));
  let [files, emitters, edits, failed, empty, most, slowest] = [0, 0, 0, 0, 0, 0, 0];
  const fail = (file: string, message: string) => (failed++, console.log(`${file}: ${message}`));
  for (const root of process.argv.slice(2)) {
    const project = new ProjectSource(root, defold?.jar);
    const res = new Resources(project);
    const limit = await particleLimit(res);
    for (const path of await project.list(['particlefx'])) {
      if (path.startsWith('/builtins') || path.startsWith('/build/')) continue;
      const text = await project.readText(path);
      if (text === undefined) continue;
      files++;
      try {
        const msg = parse(text.replace(/\r\n/g, '\n'));
        const { nodes } = await buildParticles(res, msg, path);
        for (const n of nodes) {
          emitters++;
          if (n.error) fail(path, `${n.id}: ${n.error}`);
          const [s] = await describe(res, msg, ROOT_TYPES.particlefx, n.path!);
          for (const f of s.fields) {
            if (f.kind !== 'curve' || !f.points.length) continue;
            const other = f.points.map((p, i) => (i ? p : [p[0], p[1] + 1, p[2], p[3]] as typeof p));
            const changed = setCurve(text, n.path!, f.list, f.key, other, f.spread);
            if (changed === text) fail(path, `${n.id}: ${f.key} did not change`);
            if (setCurve(text, n.path!, f.list, f.key, f.points, f.spread) !== text) fail(path, `${n.id}: ${f.key} changed by itself`);
            const back = parse(setCurve(changed, n.path!, f.list, f.key, f.points, f.spread).replace(/\r\n/g, '\n'));
            const [again] = await describe(res, back, ROOT_TYPES.particlefx, n.path!);
            const now = again.fields.find(g => g.name === f.name);
            if (now?.kind !== 'curve' || now.points.some((p, i) => p.some((v, c) => Math.abs(v - f.points[i][c]) > 1e-5))) fail(path, `${n.id}: ${f.key} did not come back`);
            edits++;
          }
        }
        const renamed = applyOp(applyOp(text, ROOT_TYPES.particlefx, { op: 'set', path: ['emitters', 0], names: ['id'], value: 'x' }), ROOT_TYPES.particlefx, { op: 'set', path: ['emitters', 0], names: ['id'], value: nodes[0].id || null });
        if (renamed !== text) fail(path, 'renaming and back changed the text');
        const { animations } = await readParticles(res, msg, path);
        const at = performance.now();
        let seen = 0;
        for (let start = 0, over = false; start < 120 && !over; start += 30) {
          const c = readChunk(await runtime.simulate({ name: path, text: msg.src, animations, limit, start, frames: 30, fps: FPS }));
          if (c.first !== start) fail(path, `asked for frame ${start}, got ${c.first}`);
          over = c.over;
          for (const f of c.frames) f.forEach((e, i) => {
            seen = Math.max(seen, f.reduce((n, o) => n + o.count, 0));
            for (let p = 0; p < e.count * 84; p += 84)
              for (let v = 0; v < 80; v += 4) {
                const value = c.data.getFloat32(e.offset + p + v, true);
                if (!Number.isFinite(value)) throw new Error('A coordinate is not a number');
                if (v % 20 === 12 && Math.floor(value / 2) >= animations[i].sizes.length) throw new Error(`Frame ${value / 2} of ${animations[i].sizes.length}`);
              }
          });
        }
        if (!seen) empty++, console.log(`${path}: nothing in the first two seconds`);
        most = Math.max(most, seen);
        slowest = Math.max(slowest, performance.now() - at);
      } catch (e) {
        fail(path, (e as Error).message);
      }
    }
  }
  runtime.dispose();
  console.log(`${files} files, ${emitters} emitters, ${edits} edits, ${failed} problems, ${empty} empty; most particles ${most}, slowest two seconds ${slowest.toFixed(0)} ms`);
})();
