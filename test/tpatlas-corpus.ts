// Loads every .tpatlas of real projects, edits it in memory and checks that the edit can be taken back:
//   node dist/test/tpatlas-corpus.js <project dir> [...]
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Resources } from '../src/core/resources';
import { parse } from '../src/core/textproto';
import * as tp from '../src/core/tpatlas';
import { findProjectRoot, ProjectSource } from '../src/host/project';

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (/^(build|node_modules|\..*)$/.test(e.name)) continue;
    if (e.isDirectory()) yield* walk(join(dir, e.name));
    else if (e.name.endsWith('.tpatlas')) yield join(dir, e.name);
  }
}
void (async () => {
  for (const dir of process.argv.slice(2))
    for (const file of walk(dir)) {
      const text = readFileSync(file, 'utf8');
      const start = performance.now();
      const { atlas: a } = await tp.buildTpAtlas(new Resources(new ProjectSource(findProjectRoot(file) ?? dir)), parse(text.replace(/\r\n/g, '\n')));
      const ms = Math.round(performance.now() - start);
      const names = a.images.map(i => i.sprite!.source);
      const added = tp.addAnimation(text, names.slice(0, 3), names);
      const back = tp.removeItems(added.text, [['animations', a.animations.length]]) === text;
      const errors = [...a.images, ...a.animations].filter(i => i.error);
      console.log(`${file.slice(dir.length + 1)}: ${a.images.length} images (${a.images.filter(i => i.sprite!.rotated).length} turned, ${a.images.filter(i => i.sprite!.shape).length} with shapes), ${a.animations.length} animations, ${a.page?.join('×')}, ${ms} ms${back ? '' : ', EDIT NOT TAKEN BACK'}${a.problem ? `, ${a.problem}` : ''}${errors.length ? `, ${errors.length} errors: ${errors[0].error}` : ''}`);
    }
})();
