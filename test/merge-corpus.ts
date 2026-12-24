// Merges what real projects have merged before and compares with what came out. Only reads from git:
//   node dist/test/merge-corpus.js <repository> [...]
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { merge, sameContent } from '../src/core/merge';
import { extOf } from '../src/core/schema';
import { GitFiles } from '../src/host/git';

const run = promisify(execFile);
const VISUAL = /\.(collection|go|gui|atlas|tpatlas|particlefx|spinescene|tilemap|tilesource|sprite|label|factory|collectionfactory|collectionproxy|collisionobject|sound|camera|model|mesh|material|font|spinemodel|input_binding|render|render_target|display_profiles|texture_profiles|project)$/;
void (async () => {
  for (const repo of process.argv.slice(2)) {
    const git = async (...args: string[]) => (await run('git', ['--no-optional-locks', '-C', repo, ...args], { maxBuffer: 1 << 28 })).stdout.trim();
    const files = new GitFiles(repo);
    const merges = (await git('log', '--all', '--merges', '--since=12 months ago', '--format=%H %P')).split('\n').map(l => l.split(' ')).filter(l => l.length === 3).slice(0, 900);
    const n = { merges: merges.length, files: 0, noConflict: 0, conflicts: 0, sameAsPeople: 0, problems: 0, slowest: 0 };
    const other: string[] = [];
    const failed: string[] = [];
    const titles: string[] = [];
    const next = merges.values();
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (const [commit, a, b] of next) {
        const base = await git('merge-base', a, b).catch(() => '');
        if (!base) continue;
        const [x, y] = await Promise.all([a, b].map(async c => new Set((await git('diff', '--name-only', '--no-renames', base, c)).split('\n').filter(f => VISUAL.test(f)))));
        for (const f of x) {
          if (!y.has(f)) continue;
          const [o, l, r, result] = (await Promise.all([base, a, b, commit].map(c => files.read(`${c}:${f}`)))).map(v => v?.data.toString('utf8'));
          if (l === undefined || r === undefined || result === undefined) continue;
          n.files++;
          const at = Date.now();
          try {
            const m = merge(extOf(f), o ?? '', l, r);
            n.slowest = Math.max(n.slowest, Date.now() - at);
            if (m.problems.length) { n.problems++; other.push(`problem ${commit.slice(0, 9)} ${f}: ${m.problems[0]}`); }
            if (m.conflicts.length) {
              n.conflicts++;
              titles.push(`${commit.slice(0, 9)} ${f}: ${m.conflicts.length}, ${m.conflicts[0].title}: ${f.endsWith('.project') ? '' : JSON.stringify(m.conflicts[0].details[0])}`);
            } else {
              n.noConflict++;
              if (sameContent(extOf(f), m.text, result)) n.sameAsPeople++;
              else other.push(`${commit.slice(0, 9)} ${f}`);
            }
          } catch (e) {
            failed.push(`${commit.slice(0, 9)} ${f}: ${(e as Error).message}`);
          }
        }
      }
    }));
    files.dispose();
    console.log(repo, n, '\nfailed', failed.length, failed.slice(0, 5), '\ndiffers', other.length, other.slice(0, 12), '\nconflicts', titles.slice(0, 14));
  }
})();
