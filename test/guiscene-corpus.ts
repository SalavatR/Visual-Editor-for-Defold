// Read-only: how long scenes with GUI components take, and how much goes to the page.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { Resources } from '../src/core/resources';
import { buildScene, SceneNode } from '../src/core/scene';
import { extOf } from '../src/core/schema';
import { parse } from '../src/core/textproto';
import { findDefold } from '../src/host/defold';
import { ProjectSource } from '../src/host/project';
const all = (n: SceneNode[]): SceneNode[] => n.flatMap(x => [x, ...all(x.children)]);
(async () => {
  for (const root of process.argv.slice(2)) {
    const files = execFileSync('grep', ['-rlE', '\\.gui["\\\\]', '--include=*.collection', '--include=*.go', '--exclude-dir=build', '--exclude-dir=.internal', root], { encoding: 'utf8', maxBuffer: 1e8 }).trim().split('\n');
    const rows: { file: string; ms: number; again: number; kb: number; guis: number; steps: number; errors: string[] }[] = [];
    let empty = 0;
    for (const f of files) {
      const res = new Resources(new ProjectSource(root, findDefold()?.jar));
      const run = async () => { const t = performance.now(); const s = await buildScene(res, parse(readFileSync(f, 'utf8')), extOf(f), f.slice(root.length)); return [performance.now() - t, s] as const; };
      try {
        const [ms, scene] = await run();
        const comps = all(scene).filter(n => n.type === 'gui');
        const guis = comps.flatMap(n => (n.visual?.kind === 'guiScene' ? [n.visual] : []));
        empty += comps.length - guis.length;
        if (!comps.length) continue;
        const [again] = await run();
        rows.push({ file: f.slice(root.length), ms, again, kb: JSON.stringify(scene).length / 1024, guis: guis.length, steps: guis.reduce((n, g) => n + g.paint.length, 0), errors: [...comps, ...guis.flatMap(g => all(g.nodes))].filter(n => n.error).map(n => `${n.key}: ${n.error}`) });
      } catch (e) { console.log('FAILED', f, (e as Error).message); }
    }
    const top = (k: 'ms' | 'again' | 'kb' | 'steps') => rows.sort((a, b) => b[k] - a[k]).slice(0, 2).map(r => `${r[k].toFixed(0)} ${r.file}`).join('; ');
    console.log(`${root}: ${rows.length} files with a GUI, ${rows.reduce((n, r) => n + r.guis, 0)} drawn, ${empty} as an icon\n first ms: ${top('ms')}\n again ms: ${top('again')}\n KB: ${top('kb')}\n steps: ${top('steps')}\n errors ${rows.reduce((n, r) => n + r.errors.length, 0)}: ${rows.flatMap(r => r.errors).slice(0, 6).join(' | ')}`);
  }
})();
