// Poses every animation of real skeletons and looks for broken numbers and missing images:
//   node dist/test/spine-corpus.js <project dir> [...]
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Resources } from '../src/core/resources';
import { duration, parseSkeleton, pose, regions } from '../src/core/spine';
import { buildSpineScene } from '../src/core/spineScene';
import { parse, str } from '../src/core/textproto';
import { findProjectRoot, ProjectSource } from '../src/host/project';

const stats = { scenes: 0, animations: 0, poses: 0, parts: 0, slowestPoseMs: 0, events: 0 };
const problems = new Map<string, string[]>();
const note = (what: string, where: string) => problems.set(what, [...(problems.get(what) ?? []), where]);
function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (/^(build|node_modules|\..*)$/.test(e.name)) continue;
    if (e.isDirectory()) yield* walk(join(dir, e.name));
    else if (e.name.endsWith('.spinescene')) yield join(dir, e.name);
  }
}
const projects = new Map<string, Resources>();
void (async () => {
  for (const dir of process.argv.slice(2))
    for (const file of walk(dir)) {
      const root = findProjectRoot(file);
      if (!root) continue;
      if (!projects.has(root)) projects.set(root, new Resources(new ProjectSource(root)));
      const res = projects.get(root)!;
      stats.scenes++;
      try {
        const scene = parse(readFileSync(file, 'utf8'));
        const { scene: shown } = await buildSpineScene(res, scene);
        stats.events += shown.animations.reduce((n, x) => n + x.events.length, 0);
        for (const p of shown.problems) note(p.replace(/\/.*/, ''), `${file}: ${p}`);
        if (shown.animations.some(x => x.events.some(e => e.time > x.duration))) note('event after the end', file);
        if (!shown.skins.includes(shown.skin)) note('no skin to start with', file);
        const s = parseSkeleton((await res.source.readText(str(scene, 'spine_json')))!);
        const frames = await res.frames(str(scene, 'atlas'));
        const missing = regions(s).filter(r => !frames.has(r) && !frames.has(r.replace(/^.*\//, '')));
        if (missing.length) note('images not in the atlas', `${file}: ${missing.slice(0, 4)}`);
        for (const u of s.unsupported) note(u, file);
        for (const skin of s.skins.size > 1 ? s.skins.keys() : ['default'])
          for (const [name, a] of [['', undefined] as const, ...s.animations]) {
            stats.animations++;
            const end = duration(a);
            for (const t of a ? [0, 0.31, 0.77, 1] : [0]) {
              const start = performance.now();
              const parts = pose(s, skin, name, end * t);
              stats.slowestPoseMs = Math.max(stats.slowestPoseMs, performance.now() - start);
              stats.poses++;
              stats.parts += parts.length;
              if (parts.some(p => p.positions.some(v => !Number.isFinite(v)) || p.color.some(v => !Number.isFinite(v)))) note('broken numbers', `${file} ${name}`);
              if (parts.some(p => p.indices.some(i => i >= p.positions.length / 2) || p.uvs.length !== p.positions.length)) note('broken mesh', `${file} ${name}`);
            }
          }
      } catch (e) {
        note('failed', `${file}: ${(e as Error).message}`);
      }
    }
  console.log(stats);
  for (const [k, v] of problems) console.log(`${k}: ${v.length}\n   ${v.slice(0, 5).join('\n   ')}`);
})();
