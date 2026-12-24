// Lays out text along an arc with every Defold that knows it: node dist/test/arc-check.js <Defold.app> [...]
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fontJob, readTexts, SceneText } from '../src/core/material';
import { Resources } from '../src/core/resources';
import { findDefold } from '../src/host/defold';
import { PreviewRuntime } from '../src/host/previewRuntime';
import { ProjectSource } from '../src/host/project';

void (async () => {
  for (const app of process.argv.slice(2)) {
    const defold = findDefold(app)!;
    const dir = mkdtempSync(join(tmpdir(), 'arc-'));
    const runtime = new PreviewRuntime(defold, dir, join(__dirname, '../java'));
    try {
      const res = new Resources(new ProjectSource(dir, defold.jar));
      const job = await fontJob(res, await res.message('/builtins/fonts/default.font'));
      const base: SceneText = { text: 'Text on an arc', size: [200, 40], lineBreak: false, leading: 1, tracking: 0, fontSize: 0, pivot: 'PIVOT_CENTER', colors: [[1, 1, 1, 1], [0, 0, 0, 1], [0, 0, 0, 1]] };
      const { items } = readTexts(await runtime.texts(job, [base, { ...base, arc: [100, 180] }, { ...base, arc: [-100, 90] }, { ...base, text: '', arc: [100, 180] }]));
      /** Distance of the middle of each letter from the origin. */
      const far = (n: number) => {
        const { vertices, stride, count } = items[n];
        const v = new DataView(vertices.buffer, vertices.byteOffset);
        const at = Array.from({ length: count }, (_, i) => [v.getFloat32(i * stride, true), v.getFloat32(i * stride + 4, true)]);
        return Array.from({ length: count / 6 }, (_, q) => { const s = at.slice(q * 6, q * 6 + 6); const [x, y] = [0, 1].map(k => (Math.min(...s.map(p => p[k])) + Math.max(...s.map(p => p[k]))) / 2); return Math.hypot(x, y); });
      };
      const knows = !!items[1].arc;
      console.log(app, readFileSync(join(app, 'Contents/Resources/config'), 'utf8').match(/^version = (.*)$/m)?.[1], knows ? 'bends text' : 'does not know arcs', items.map(i => i.arc?.map(Math.round)), far(1).map(Math.round).join(' '));
      assert.equal(items[0].arc, undefined);
      if (knows) for (const n of [1, 2]) assert.ok(far(n).every(d => d > 85 && d < 125), `letters of ${n}: ${far(n)}`);
      else assert.deepEqual(items[1].vertices, items[0].vertices);
    } finally {
      runtime.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }
})();
