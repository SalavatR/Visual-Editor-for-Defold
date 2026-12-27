// Compiles the shaders of all materials and lays out text with all fonts of real projects, read-only:
//   node dist/test/preview-check.js <project dir> [...]
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMaterial, readText, textJob } from '../src/core/material';
import { Resources } from '../src/core/resources';
import { findDefold } from '../src/host/defold';
import { PreviewRuntime } from '../src/host/previewRuntime';
import { ProjectSource } from '../src/host/project';

void (async () => {
  const defold = findDefold(process.env.DEFOLD)!;
  const compiled: string[][] = [];
  const dir = mkdtempSync(join(tmpdir(), 'preview-'));
  const runtime = new PreviewRuntime(defold, dir, join(__dirname, '../java'));
  try {
    for (const root of process.argv.slice(2)) {
      const source = new ProjectSource(root, defold.jar);
      const res = new Resources(source);
      const own = process.env.OWN === '1' ? (p: string) => source.toFile(p) !== undefined : () => true;
      let ok = 0;
      const start = Date.now();
      const materials = (await source.list(['material'])).filter(own);
      for (const path of materials) {
        const m = await buildMaterial(res, await res.message(path), j => runtime.shader(j));
        if (process.env.SHOW === path) console.log(m.vertex.code, m.fragment.code, m.constants);
        const errors = [m.vertex, m.fragment].filter(s => s.error);
        if (errors.length) console.log(' ', path, errors.map(e => e.error!.slice(0, 500)));
        else {
          ok++;
          compiled.push([root + path, m.vertex.code!, m.fragment.code!]);
        }
      }
      console.log(root, `${ok} of ${materials.length} materials in ${Date.now() - start} ms`);
      for (const path of (await source.list(['font'])).filter(own)) {
        try {
          const at = Date.now();
          const job = await textJob(res, await res.message(path), { text: 'Quick <color=#ff0000>fox</color>, 123!\nЭхо 日本', width: 0, scale: 1, colors: [[1, 1, 1, 1], [0, 0, 0, 1], [0, 0, 0, 1]], style: 'default', markup: true, effects: true });
          const { vertices, textures, effects, ...t } = readText(await runtime.text(job));
          console.log(' ', path, JSON.stringify(t), textures.map(x => `${x.x},${x.y} ${x.w}x${x.h}x${x.channels}=${x.pixels.length}`).join(' '), vertices.length, Date.now() - at + ' ms');
        } catch (e) {
          console.log(' ', path, 'FAILED', (e as Error).message);
        }
      }
    }
    if (process.env.MATERIALS) writeFileSync(process.env.MATERIALS, JSON.stringify(compiled));
  } finally {
    runtime.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
})();
