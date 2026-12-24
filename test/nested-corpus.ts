// Sets every script property inside the nested collections of real projects and takes it back, without writing:
//   node dist/test/nested-corpus.js <project dir> [...]
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describeInside } from '../src/core/properties';
import { Resources } from '../src/core/resources';
import { buildScene, SceneNode } from '../src/core/scene';
import { setScriptProperty } from '../src/core/sceneOps';
import { ROOT_TYPES } from '../src/core/schema';
import { parse } from '../src/core/textproto';
import { ProjectSource } from '../src/host/project';

const T = ROOT_TYPES.collection;
function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'build' || e.name === 'node_modules' || e.name.startsWith('.')) continue;
    if (e.isDirectory()) yield* walk(join(dir, e.name));
    else if (e.name.endsWith('.collection')) yield join(dir, e.name);
  }
}
void (async () => {
  for (const root of process.argv.slice(2)) {
    const res = new Resources(new ProjectSource(root));
    const n = { files: 0, objects: 0, nested: 0, properties: 0, slowest: 0 };
    const wrong: string[] = [];
    for (const file of walk(root)) {
      const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
      const start = Date.now();
      const nodes = await buildScene(res, parse(text), 'collection', '/' + relative(root, file));
      n.slowest = Math.max(n.slowest, Date.now() - start);
      n.files++;
      const visit = async (list: SceneNode[]): Promise<void> => {
        for (const node of list) {
          await visit(node.children);
          if (!node.inside) continue;
          n.objects++;
          if (node.inside.instance) n.nested++;
          for (const s of await describeInside(res, parse(text), T, node.inside))
            for (const p of s.script!.props) {
              if (p.override !== undefined) continue;
              n.properties++;
              const set = (t: string, v: string | null) => setScriptProperty(t, T, s.path, s.script!.componentId, p, v, s.script!.instance);
              const once = set(text, 'x');
              const again = (await describeInside(res, parse(once), T, node.inside)).find(o => o.title === s.title)!.script!.props.find(o => o.id === p.id)!;
              if (again.override !== 'x' || set(once, null) !== text) wrong.push(`${file} ${node.key} ${p.id}`);
            }
        }
      };
      await visit(nodes);
    }
    console.log(root, n, wrong.length ? wrong.slice(0, 5) : 'all restored');
  }
})();
