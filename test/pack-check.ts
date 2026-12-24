// Packs all atlases of real projects, read-only, and compares every image with its place on the page:
//   node dist/test/pack-check.js <project dir> [...]
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packJob } from '../src/core/atlas';
import { readPacked } from '../src/core/packed';
import { Resources } from '../src/core/resources';
import { num } from '../src/core/textproto';
import { findDefold } from '../src/host/defold';
import { PackRuntime } from '../src/host/packRuntime';
import { ProjectSource } from '../src/host/project';

void (async () => {
  const defold = findDefold(process.env.DEFOLD)!;
  const dir = mkdtempSync(join(tmpdir(), 'pack-'));
  const times: [number, string][] = [];
  try {
    await Promise.all(process.argv.slice(2).map(async (root, n) => {
      const source = new ProjectSource(root, defold.jar);
      const runtime = new PackRuntime(source, defold, join(dir, String(n)), join(__dirname, '../java'));
      const res = new Resources(source);
      let ok = 0;
      const list = (await source.list(['atlas'])).filter(p => process.env.OWN !== '1' || source.toFile(p));
      for (const path of list) {
        const start = Date.now();
        try {
          const msg = await res.message(path);
          const p = readPacked(await runtime.pack(packJob(msg)));
          for (const i of p.images) {
            const size = (await res.imageSize(i.image))!;
            const [xs, ys] = [0, 1].map(o => i.points.filter((_, k) => k % 2 === o));
            const [w, h] = [xs, ys].map(v => Math.max(...v) - Math.min(...v));
            const page = p.pages[i.page];
            // Defold counts the inner padding as part of the image.
            const pad = 2 * num(msg, 'inner_padding');
            const [ew, eh] = (i.rotated ? [size[1], size[0]] : size).map(v => v + pad);
            if (w > ew + 0.1 || h > eh + 0.1 || (!/sprite_trim_mode/.test(msg.src) && (Math.abs(w - ew) > 0.1 || Math.abs(h - eh) > 0.1)) || Math.min(...xs, ...ys) < -0.1 || Math.max(...xs) > page.w + 0.1 || Math.max(...ys) > page.h + 0.1)
              throw new Error(`${i.image} is at the wrong place: ${i.points} of ${size}`);
          }
          ok++;
          times.push([Date.now() - start, `${path} ${p.pages.map(g => `${g.w}x${g.h} ${Math.round(g.used * 100)}% ${Math.round(g.png.length / 1024)}K`).join(', ')} ${p.images.length} images`]);
          if (process.env.SHOW === path) writeFileSync(process.env.OUT!, p.pages[0].png);
        } catch (e) {
          console.log(' ', path, (e as Error).message.slice(0, 300));
        }
      }
      console.log(root, `${ok} of ${list.length} atlases`);
      runtime.dispose();
    }));
    times.sort((a, b) => b[0] - a[0]);
    console.log(times.slice(0, 6).map(t => `${t[0]} ms ${t[1]}`).join('\n'), `\nmedian ${times[times.length >> 1]?.[0]} ms`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();
