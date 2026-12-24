// Lays out the texts of all GUIs and prepares the materials of all scenes of real projects, read-only:
//   node dist/test/look-check.js <project dir> [...]
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGui } from '../src/core/gui';
import { lookOf } from '../src/core/look';
import { buildMaterial, fontJob, readTexts, SceneText } from '../src/core/material';
import { Resources } from '../src/core/resources';
import type { SceneNode } from '../src/core/scene';
import { sceneShader } from '../src/core/shading';
import { findDefold } from '../src/host/defold';
import { PreviewRuntime } from '../src/host/previewRuntime';
import { ProjectSource } from '../src/host/project';

void (async () => {
  const defold = findDefold(process.env.DEFOLD)!;
  const dir = mkdtempSync(join(tmpdir(), 'look-'));
  const runtime = new PreviewRuntime(defold, dir, join(__dirname, '../java'));
  try {
    for (const root of process.argv.slice(2)) {
      const source = new ProjectSource(root, defold.jar);
      const res = new Resources(source);
      const times: number[] = [];
      const missing = new Map<string, Set<string>>();
      let [texts, empty, bytes] = [0, 0, 0];
      const problems: string[] = [];
      const guis = (await source.list(['gui'])).filter(p => source.toFile(p));
      for (const path of guis) {
        const fonts = new Map<string, SceneText[]>();
        const walk = (n: SceneNode) => {
          const v = n.visual;
          if (v?.kind === 'gui' && v.text?.value) {
            const list = fonts.get(v.text.font.path) ?? [];
            fonts.set(v.text.font.path, list);
            list.push({ text: v.text.value, size: v.size!, lineBreak: v.text.lineBreak, leading: v.text.leading, tracking: v.text.tracking, fontSize: v.text.fontSize, pivot: v.text.pivot, colors: [[...v.color, v.alpha], v.text.outline, v.text.shadow] });
          }
          n.children.forEach(walk);
        };
        try {
          (await buildGui(res, await res.message(path), path, '')).nodes.forEach(walk);
        } catch (e) {
          problems.push(`${path}: ${(e as Error).message}`);
          continue;
        }
        for (const [font, items] of fonts) {
          try {
            const at = Date.now();
            const data = await runtime.texts(await fontJob(res, await res.message(font)), items);
            times.push(Date.now() - at);
            bytes = Math.max(bytes, data.length);
            const t = readTexts(data);
            texts += t.items.length;
            t.items.forEach((x, i) => !x.count && items[i].text.trim() && (empty++, problems.push(`${path}: nothing for "${items[i].text}"`)));
            for (const c of t.missing) missing.set(font, (missing.get(font) ?? new Set()).add(c));
          } catch (e) {
            problems.push(`${path} ${font}: ${(e as Error).message}`);
          }
        }
      }
      times.sort((a, b) => a - b);
      console.log(`${root}: ${texts} texts in ${guis.length} GUIs, ${empty} empty; ${times.length} layouts, median ${times[times.length >> 1]} ms, longest ${times[times.length - 1]} ms, largest ${Math.round(bytes / 1024)} KB`);
      for (const [f, c] of missing) console.log('  not in', f, [...c].join(''));
      const looks: string[] = [];
      for (const path of (await source.list(['material'])).filter(p => source.toFile(p))) {
        const look = await lookOf(res, path);
        if (!look?.custom) continue;
        const m = await buildMaterial(res, await res.message(path), j => runtime.shader(j));
        const s = sceneShader(m);
        looks.push(`${path} ${m.vertex.error ?? m.fragment.error ?? ''}[${Object.keys(s.attributes)}] [${s.uniforms.map(u => u.name)}] [${s.samplers}]${look.moves ? ' moves' : ''}`);
      }
      console.log(looks.map(l => '  ' + l).join('\n'));
      problems.slice(0, 15).forEach(p => console.log('  !', p));
    }
  } finally {
    runtime.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
})();
