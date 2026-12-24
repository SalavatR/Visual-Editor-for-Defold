// Renames images of real projects in memory and checks that nothing else changes. Nothing is written.
//   node dist/test/names-corpus.js <project>...
import assert from 'node:assert/strict';
import { moved } from '../src/core/refs';
import { ProjectSource } from '../src/host/project';
import { findBroken, findOldNames, planMoves, RefSource } from '../src/host/references';
import { findDefold } from '../src/host/defold';

void (async () => {
  for (const root of process.argv.slice(2)) {
    const disk = new ProjectSource(root, findDefold()?.jar);
    const own = await disk.own();
    const all = await disk.list([]);
    const texts = new Map<string, string | undefined>();
    const readText = async (p: string) => {
      if (!texts.has(p)) texts.set(p, (await disk.readText(p))?.replace(/^\uFEFF/, ''));
      return texts.get(p);
    };
    const problems = async (s: RefSource) => (await findBroken(s)).reduce((n, f) => n + f.problems.length, 0);
    const before = await problems({ own: async () => own, list: async () => all, readText, readBytes: p => disk.readBytes(p) });
    let checked = 0;
    const images = own.filter(p => p.endsWith('.png'));
    const step = Math.max(1, Math.floor(images.length / Number(process.env.COUNT ?? 40)));
    let [files, edits, code, slowest, users] = [0, 0, 0, 0, 0];
    for (let i = 0; i < images.length; i += step) {
      const move = [{ from: images[i], to: images[i].replace(/([^/]+)\.png$/, 'zz_$1_new.png') }];
      const t = performance.now();
      const plan = await planMoves({ own: async () => own, list: async () => all, readText, readBytes: async () => undefined }, move);
      slowest = Math.max(slowest, performance.now() - t);
      const next = new Map(plan.map(f => [f.path, f.edits.reduceRight((s, e) => s.slice(0, e.start) + e.text + s.slice(e.end), f.text)]));
      const names = own.map(p => moved(p, move));
      const after: RefSource = { own: async () => names, list: async () => all.map(p => moved(p, move)), readText: async p => next.get(p) ?? readText(p), readBytes: p => disk.readBytes(p) };
      const played = plan.filter(f => !f.path.endsWith('.atlas'));
      users += played.length;
      if (played.length && ++checked % 10 === 0) assert.ok((await problems(after)) <= before, images[i]);
      code += (await findOldNames(after, move)).reduce((n, f) => n + f.problems.length, 0);
      for (const f of await planMoves(after, [{ from: move[0].to, to: move[0].from }])) {
        const back = f.edits.reduceRight((s, e) => s.slice(0, e.start) + e.text + s.slice(e.end), f.text);
        assert.equal(back, await readText(f.path), `${images[i]} in ${f.path}`);
      }
      files += plan.length;
      edits += plan.reduce((n, f) => n + f.edits.length, 0);
    }
    console.log(root, images.length, 'images;', Math.ceil(images.length / step), 'renamed;', files, 'files,', users, 'of them not atlases,', edits, 'edits;', code, 'old names left in code or skeletons; slowest plan', Math.round(slowest), 'ms; broken before', before);
  }
})();
