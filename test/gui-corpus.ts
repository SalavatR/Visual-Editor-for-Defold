// Loads every .gui of real projects, edits it in memory and checks that the edit can be taken back:
//   node dist/test/gui-corpus.js <project dir> [...]
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildGui, flatten } from '../src/core/gui';
import * as gui from '../src/core/guiOps';
import { Resources } from '../src/core/resources';
import type { SceneNode } from '../src/core/scene';
import { parse } from '../src/core/textproto';
import { findDefold } from '../src/host/defold';
import { findProjectRoot, ProjectSource } from '../src/host/project';

const stats = { files: 0, nodes: 0, inherited: 0, clipping: 0, edits: 0, slowestMs: 0 };
const problems = new Map<string, string[]>();
const note = (what: string, where: string) => problems.set(what, [...(problems.get(what) ?? []), where]);
function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (/^(build|node_modules|\..*)$/.test(e.name)) continue;
    if (e.isDirectory()) yield* walk(join(dir, e.name));
    else if (e.name.endsWith('.gui')) yield join(dir, e.name);
  }
}
const projects = new Map<string, { source: ProjectSource; res: Resources }>();
void (async () => {
  for (const dir of process.argv.slice(2))
    for (const file of walk(dir)) {
      const root = findProjectRoot(file);
      if (!root) continue;
      if (!projects.has(root)) {
        const source = new ProjectSource(root, findDefold()?.jar);
        projects.set(root, { source, res: new Resources(source) });
      }
      const { source, res } = projects.get(root)!;
      const self = source.toResource(file);
      const text = readFileSync(file, 'utf8');
      stats.files++;
      try {
        const start = performance.now();
        const { nodes, gui: info } = await buildGui(res, parse(text), self, '');
        stats.slowestMs = Math.max(stats.slowestMs, Math.round(performance.now() - start));
        const visit = (list: SceneNode[]) => list.forEach(n => {
          stats.nodes++;
          if (n.inherited) stats.inherited++;
          if (n.error) note(n.error.replace(/".*?"|\/\S+/g, '…'), `${self} ${n.key}: ${n.error}`);
          visit(n.children);
        });
        visit(nodes);
        stats.clipping += info.paint.filter(p => p.step === 'mask').length;
        const flat = await flatten(res, parse(text), '', self);
        for (const n of [...flat.filter(f => !f.inherited).slice(0, 3), ...flat.filter(f => f.inherited && !f.overridden.has('position') && text.includes(`"${f.id}"`)).slice(0, 3)]) {
          if (flat.filter(f => f.id === n.id).length > 1) continue;
          const op = (value: number | null, names = ['position', 'x']) => [{ op: 'set' as const, path: ['node', n.id], names, value }];
          const was = n.msg.fields.find(f => f.name === 'position');
          if (!n.inherited && was) continue;
          const once = gui.edit(text, '', flat, op(12.5));
          const back = gui.edit(once, '', await flatten(res, parse(once), '', self), n.inherited ? op(null, ['position']) : op(0));
          stats.edits++;
          if (once === text) note('edit had no effect', self);
          if (back !== text) {
            const [a, b] = [text.split('\n'), back.split('\n')];
            const at = a.findIndex((l, i) => l !== b[i]);
            note('edit is not reversible', `${self} ${n.id}, line ${at + 1}: ${JSON.stringify(a.slice(at, at + 3))} -> ${JSON.stringify(b.slice(at, at + 3))}`);
          }
        }
      } catch (e) {
        note('failed', `${self}: ${(e as Error).message}`);
      }
    }
  console.log(stats);
  for (const [k, v] of [...problems].sort((a, b) => b[1].length - a[1].length)) console.log(`${k}: ${v.length}\n   ${v.slice(0, 4).join('\n   ')}`);
})();
