// Loads every .atlas of real projects, edits it in memory and checks that the edit can be taken back:
//   node dist/test/atlas-corpus.js <project dir> [...]
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as atlas from '../src/core/atlas';
import { Resources } from '../src/core/resources';
import { parse } from '../src/core/textproto';
import { findDefold } from '../src/host/defold';
import { findProjectRoot, ProjectSource } from '../src/host/project';

const stats = { files: 0, images: 0, animations: 0, frames: 0, sized: 0, edits: 0, slowestMs: 0, slowest: '' };
const problems = new Map<string, string[]>();
const note = (what: string, where: string) => problems.set(what, [...(problems.get(what) ?? []), where]);
function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (/^(build|node_modules|\..*)$/.test(e.name)) continue;
    if (e.isDirectory()) yield* walk(join(dir, e.name));
    else if (e.name.endsWith('.atlas')) yield join(dir, e.name);
  }
}
const projects = new Map<string, ProjectSource>();
void (async () => {
  for (const dir of process.argv.slice(2))
    for (const file of walk(dir)) {
      const root = findProjectRoot(file);
      if (!root) continue;
      if (!projects.has(root)) projects.set(root, new ProjectSource(root, findDefold()?.jar));
      const text = readFileSync(file, 'utf8');
      stats.files++;
      try {
        const start = performance.now();
        const { atlas: a } = await atlas.buildAtlas(new Resources(projects.get(root)!), parse(text.replace(/\r\n/g, '\n')));
        const ms = Math.round(performance.now() - start);
        if (ms > stats.slowestMs) Object.assign(stats, { slowestMs: ms, slowest: `${file.replace(/^.*\//, '')} (${a.images.length} images)` });
        const all = [...a.images, ...a.animations.flatMap(n => n.frames)];
        stats.images += a.images.length;
        stats.animations += a.animations.length;
        stats.frames += all.length - a.images.length;
        stats.sized += all.filter(i => i.size).length;
        for (const i of [...a.images, ...a.animations]) if (i.error) note(i.error.replace(/".*?"/, '…').replace(/\/.*/, '…'), `${file} ${i.key}`);

        const same = (what: string, out: string) => (stats.edits++, out === text || note(`${what}: text differs after taking it back`, file));
        const added = atlas.addImages(text, ['/__test/__one.png', '/__test/__two.png']);
        same('add images', atlas.removeItems(added.text, [['images', a.images.length], ['images', a.images.length + 1]]));
        const animation = atlas.addAnimation(text, a.images.slice(0, 3).map(i => i.path));
        same('add animation', atlas.removeItems(animation.text, [['animations', a.animations.length]]));
        for (const n of a.animations.filter(n => n.frames.length > 1)) {
          const last = n.frames.length;
          same('move frame', atlas.moveFrames(atlas.moveFrames(text, n.path, [0], last).text, n.path, [last - 1], 0).text);
          const more = atlas.addFrames(text, n.path, [n.frames[0].path], 1).text;
          same('add frame', atlas.removeItems(more, [[...n.path, 'images', 1]]));
        }
      } catch (e) {
        note((e as Error).message.slice(0, 120), file);
      }
    }
  console.log(stats);
  for (const [what, where] of problems) console.log(`${where.length} × ${what}\n    ${where.slice(0, 5).join('\n    ')}`);
})();
