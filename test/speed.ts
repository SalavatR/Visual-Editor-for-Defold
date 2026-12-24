// Read-only: what opening, reopening and changing scenes costs in real projects.
//   npm run time:scenes -- <project dir> [...]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ToWebview } from '../src/core/protocol';
import { Resources } from '../src/core/resources';
import { extOf } from '../src/core/schema';
import { findDefold } from '../src/host/defold';
import { ProjectSource } from '../src/host/project';
import { EditorSession } from '../src/host/session';

const EXTS = ['collection', 'go', 'gui', 'atlas', 'tpatlas', 'particlefx'];
const mb = () => { (globalThis as { gc?: () => void }).gc?.(); return process.memoryUsage().heapUsed / 1048576; };
const time = async <T>(run: () => Promise<T>) => { const t = performance.now(); const v = await run(); return [performance.now() - t, v] as const; };

(async () => {
  for (const root of process.argv.slice(2)) {
    const source = new ProjectSource(root, findDefold()?.jar);
    const before = mb();
    const [listing, files] = await time(() => source.list([]));
    console.log(`\n${root}: ${files.length} files, listing ${listing.toFixed(0)} ms, ${(mb() - before).toFixed(0)} MB`);
    const res = new Resources(source);
    const own = new Set(await source.own());
    const script = files.find(f => own.has(f) && f.endsWith('.lua')) ?? '/none.lua';
    const rows: { file: string; first: number; again: number; lua: number; kb: number }[] = [];
    let failed = 0;
    for (const file of files.filter(f => own.has(f) && EXTS.includes(extOf(f)))) {
      const text = readFileSync(join(root, file), 'utf8');
      let last: ToWebview | undefined;
      const session = new EditorSession({ getText: () => text, setText: async () => {}, post: m => (last = /^(scene|atlas)$/.test(m.type) ? m : last), pickResource: async () => undefined, pickResources: async () => [], openResource: () => {}, resourceUri: p => p }, res, file, extOf(file));
      try {
        res.invalidate();
        const [first] = await time(() => session.refresh());
        const [again] = await time(() => session.refresh());
        res.invalidate(script);
        const [lua] = await time(() => session.refresh());
        if (last) rows.push({ file, first, again, lua, kb: JSON.stringify(last).length / 1024 });
      } catch { failed++; }
    }
    const sum = (k: 'first' | 'again' | 'lua' | 'kb') => rows.reduce((n, r) => n + r[k], 0);
    console.log(` ${rows.length} scenes (${failed} failed): first ${sum('first').toFixed(0)}, again ${sum('again').toFixed(0)}, after a script edit ${sum('lua').toFixed(0)} ms, ${(sum('kb') / 1024).toFixed(1)} MB to the page; heap ${mb().toFixed(0)} MB`);
    for (const k of ['first', 'lua', 'kb'] as const)
      console.log(` ${k}: ` + [...rows].sort((a, b) => b[k] - a[k]).slice(0, 5).map(r => `${r[k].toFixed(0)} ${r.file}`).join('; '));
  }
})();
