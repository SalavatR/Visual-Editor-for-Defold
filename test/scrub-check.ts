// Jumps to a moment in every particle effect of real projects, read-only: it has to look like playing up to there.
//   node dist/test/scrub-check.js <project dir> [...]
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FPS, particleLimit, readChunk, readParticles } from '../src/core/particles';
import { Resources } from '../src/core/resources';
import { findDefold } from '../src/host/defold';
import { ParticleRuntime } from '../src/host/particleRuntime';
import { ProjectSource } from '../src/host/project';

void (async () => {
  const defold = findDefold(process.env.DEFOLD)!;
  const dir = mkdtempSync(join(tmpdir(), 'scrub-'));
  const runtime = new ParticleRuntime(defold, dir, join(__dirname, '../java'));
  try {
    for (const root of process.argv.slice(2)) {
      const source = new ProjectSource(root, defold.jar);
      const res = new Resources(source);
      const limit = await particleLimit(res);
      let [ok, slowest, late] = [0, 0, 0];
      const list = await source.list(['particlefx']);
      for (const path of list) {
        const msg = await res.message(path);
        const { info, animations } = await readParticles(res, msg, path);
        const at = Math.floor((info.length * FPS) / 2);
        const run = (name: string, start: number, frames: number) => runtime.simulate({ name, text: msg.src, animations, limit, start, frames, fps: FPS });
        const played = readChunk(await run('a' + path, 0, at + 1));
        // Once back from further on, and once forward from the start.
        await run('a' + path, 0, 3);
        const forward = readChunk(await run('a' + path, at, 1));
        const begin = Date.now();
        const jumped = readChunk(await run('a' + path, at, 1));
        slowest = Math.max(slowest, Date.now() - begin);
        const bytes = (c: typeof played, f: number) => JSON.stringify((c.frames[f] ?? []).map(e => [e.count, ...new Uint8Array(c.data.buffer, c.data.byteOffset + e.offset, e.count * 84)]));
        const ended = played.frames.length <= at;
        if (ended) late++;
        else if (jumped.first !== at || bytes(played, at) !== bytes(jumped, 0) || bytes(played, at) !== bytes(forward, 0)) {
          console.log(' ', path, 'differs at frame', at);
          continue;
        }
        ok++;
      }
      console.log(root, `${ok} of ${list.length} effects, ${late} end before their middle, slowest jump ${slowest} ms`);
    }
  } finally {
    runtime.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
})();
