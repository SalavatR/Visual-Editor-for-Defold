// Read-only: what the largest skeletons cost.
//   npm run time:spine -- <.spinescene file> [...]
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as THREE from 'three';
import { Resources } from '../src/core/resources';
import { duration, skeletonOf } from '../src/core/spine';
import { readBake } from '../src/core/spineBake';
import { loadSkeleton, mixName, mixOf, variant } from '../src/core/spineMix';
import { buildSpineScene } from '../src/core/spineScene';
import { parse } from '../src/core/textproto';
import { findDefold } from '../src/host/defold';
import { findProjectRoot, ProjectSource } from '../src/host/project';
import { SpineRuntime } from '../src/host/spineRuntime';
import { SpineView } from '../src/webview/spine';

const ms = (t: number) => (performance.now() - t).toFixed(1);
(async () => {
  await Promise.all(process.argv.slice(2).map(async file => {
    const out: string[] = [file.replace(/^.*\//, '')];
    const source = new ProjectSource(findProjectRoot(file)!, findDefold()?.jar);
    const res = new Resources(source);
    const runtime = new SpineRuntime(source, findDefold(), tmpdir(), join(__dirname, '../java'));
    try {
      let t = performance.now();
      const { scene } = await buildSpineScene(res, parse(readFileSync(file, 'utf8')));
      out.push(`open ${ms(t)} ms, ${scene.bones} bones, ${scene.slots} slots, ${scene.animations.length} animations, ${scene.skins.length} skins, ${new Set(Object.values(scene.frames).map(f => f.image)).size} pictures`);
      let { skin } = scene;
      let s = loadSkeleton(scene.json, (await source.readBytes(scene.json))!);
      const sizes = await Promise.all([...new Set(Object.values(scene.frames).map(f => f.image))].map(p => res.imageSize(p)));
      out.push(`all pictures: ${(sizes.reduce((n, z) => n + (z ? z[0] * z[1] * 4 : 0), 0) / 1048576).toFixed(0)} MB of memory`);
      if (scene.skins.length > 1) {
        // Every second skin at once: more than anybody wears.
        skin = mixName(scene.skins.filter((_, i) => i % 2));
        t = performance.now();
        const j = variant(scene.json, (await source.readBytes(scene.json))!, { skin });
        out.push(`${mixOf(skin).length} skins together: ${ms(t)} ms`);
        s = skeletonOf(j);
      }
      const long = [...scene.animations].sort((a, b) => b.duration - a.duration)[0];
      const animation = long?.name ?? '';
      const names = Object.keys(scene.frames);
      const texture = new THREE.Texture();
      const view = new SpineView(s, { json: scene.json, frames: scene.frames, animation, skin }, { tint: [1, 1, 1, 1], blend: 'ALPHA', dark: true, material: () => new THREE.MeshBasicMaterial(), image: () => ({ texture, w: 1024, h: 1024 }) });
      const play = (what: string) => {
        const end = duration(s.animations.get(animation));
        const n = 200;
        for (let i = 0; i < n; i++) view.update((end * i) / n);
        t = performance.now();
        for (let i = 0; i < n; i++) view.update((end * (i + 0.5)) / n);
        out.push(`${what}: ${((performance.now() - t) / n).toFixed(2)} ms a frame, ${view.mesh.geometry.getAttribute('position')?.count} vertices, ${(view.mesh.material as unknown[]).length} draws`);
      };
      play('own');
      const frames = Math.max(1, Math.ceil(long.duration * 30) + 1);
      for (const [what, count] of [['first pose', 1], ['all poses', frames]] as const) {
        t = performance.now();
        const data = await runtime.pose({ json: scene.json, names, skin, animation, fps: 30, frames: count });
        out.push(`${what} (${count}): ${ms(t)} ms, ${(data.length / 1048576).toFixed(1)} MB`);
        if (count > 1) {
          view.use(readBake(data, names));
          play('plugin');
        }
      }
    } catch (e) { out.push(String(e)); }
    runtime.dispose();
    console.log(out.join('\n  '));
  }));
})();
