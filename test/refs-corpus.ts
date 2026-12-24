// Times the search in real projects and tries moves in memory. Nothing is written.
//   node dist/test/refs-corpus.js <project>...
import { moved } from '../src/core/refs';
import { findDefold } from '../src/host/defold';
import { ProjectSource } from '../src/host/project';
import { findBroken, findReferences, lineIndex, planMoves, RefSource } from '../src/host/references';

const seconds = (t: number) => ((performance.now() - t) / 1000).toFixed(2) + ' s';
void (async () => {
  for (const root of process.argv.slice(2)) {
    const disk = new ProjectSource(root, findDefold()?.jar);
    let t = performance.now();
    const own = await disk.own();
    console.log('==', root, own.length, 'files, listed in', seconds(t));
    const first = own.find(p => p.endsWith('.atlas'))!;
    t = performance.now();
    await findReferences(disk, first);
    console.log('search from disk', seconds(t));
    t = performance.now();
    const bad = await findBroken(disk);
    const lines = bad.flatMap(f => f.problems.map(r => `${f.path}:${lineIndex(f.text)(r.start)[0] + 1} ${r.message}`));
    console.log('broken:', lines.length, 'in', seconds(t));
    for (const l of lines.slice(0, 400)) console.log('  ' + l);

    // The rest works on a copy in memory.
    const texts = new Map<string, string>();
    const all = await disk.list([]);
    const memory = (files: string[], text: Map<string, string>): RefSource => ({ own: async () => files, list: async () => files, readText: async p => text.get(p), readBytes: async () => undefined });
    await planMoves({ own: async () => own, list: async () => all, readText: async p => { const s = await disk.readText(p); if (s !== undefined) texts.set(p, s.replace(/^\uFEFF/, '')); return s; }, readBytes: async () => undefined }, [{ from: '/no such file', to: '/x' }]);
    const kinds = new Map<string, string[]>();
    for (const p of own) { const e = p.replace(/^.*\./, ''); kinds.set(e, [...(kinds.get(e) ?? []), p]); }
    const picks = [...kinds].filter(([e]) => /^(go|collection|gui|atlas|lua|script|gui_script|material|vp|fp|glsl|png|font|spinescene|spinejson|particlefx|ogg|model|glb|render_script|input_binding)$/.test(e)).flatMap(([, l]) => [l[0], l[Math.floor(l.length / 2)]]);
    const folders = [...new Set(own.map(p => p.split('/').slice(0, 3).join('/')).filter(p => !/\.\w+$/.test(p) && p.split('/').length === 3))].slice(0, 12);
    const top = [...new Set(own.map(p => p.split('/').slice(0, 2).join('/')).filter(p => own.some(o => o.startsWith(p + '/'))))].slice(0, 6);
    let edits = 0;
    let problems = 0;
    let most = 0;
    t = performance.now();
    const before = (await findBroken({ ...memory(own, texts), list: async () => all })).reduce((n, f) => n + f.problems.length, 0);
    const targets = [...new Set([...picks, ...folders, ...top])];
    for (const from of targets) {
      // The name of an image is also the name of its animation, so images only change their folder.
      const to = from.endsWith('.png') ? from.replace(/([^/]+)$/, 'moved_dir/$1') : /\.\w+$/.test(from) ? from.replace(/([^/]+)(\.\w+)$/, 'moved_dir/$1_renamed$2') : from + '_renamed';
      const move = [{ from, to }];
      const plan = await planMoves(memory(own, texts), move);
      const next = new Map([...texts].map(([p, s]) => [moved(p, move), s]));
      for (const f of plan) {
        let s = f.text;
        for (const e of [...f.edits].reverse()) s = s.slice(0, e.start) + e.text + s.slice(e.end);
        next.set(moved(f.path, move), s);
        edits += f.edits.length;
      }
      most = Math.max(most, plan.length);
      const files = own.map(p => moved(p, move));
      const ownSet = new Set(own);
      const known = [...files, ...all.filter(p => !ownSet.has(p))];
      const after = (await findBroken({ ...memory(files, next), list: async () => known })).reduce((n, f) => n + f.problems.length, 0);
      const left = (await findReferences(memory(files, next), from)).length;
      const back = await planMoves(memory(files, next), [{ from: to, to: from }]);
      for (const f of back) {
        let s = f.text;
        for (const e of [...f.edits].reverse()) s = s.slice(0, e.start) + e.text + s.slice(e.end);
        next.set(f.path, s);
      }
      const same = [...texts].every(([p, s]) => next.get(moved(p, move)) === s);
      if (after !== before || left || !same) problems++, console.log('PROBLEM', from, { before, after, left, same });
    }
    console.log(`${targets.length} moves in memory, ${edits} edits, most files in one move ${most}, ${problems} problems, ${seconds(t)}`);
  }
})();
