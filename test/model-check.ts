// How every model of real projects is drawn: with its shaders, waiting for a script, or plainly. Read-only:
//   node dist/test/model-check.js <project dir> [...]
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMaterial, MaterialPreview } from '../src/core/material';
import { Resources } from '../src/core/resources';
import { buildScene, SceneNode } from '../src/core/scene';
import { sceneShader } from '../src/core/shading';
import { extOf } from '../src/core/schema';
import { findDefold } from '../src/host/defold';
import { PreviewRuntime } from '../src/host/previewRuntime';
import { ProjectSource } from '../src/host/project';
import { unfit } from '../src/webview/shade';

void (async () => {
  const defold = findDefold(process.env.DEFOLD)!;
  const dir = mkdtempSync(join(tmpdir(), 'models-'));
  const runtime = new PreviewRuntime(defold, dir, join(__dirname, '../java'));
  try {
    for (const root of process.argv.slice(2)) {
      const source = new ProjectSource(root, defold.jar);
      const res = new Resources(source);
      const materials = new Map<string, Promise<string>>();
      const count = new Map<string, number>();
      const how = (path: string) => {
        let p = materials.get(path);
        if (!p) materials.set(path, (p = (async () => {
          const m: MaterialPreview = await buildMaterial(res, await res.message(path), j => runtime.shader(j));
          return m.vertex.error ?? m.fragment.error ?? unfit({ ...m, shader: sceneShader(m) }, 'model', !!process.env.TRY) ?? 'its shaders';
        })()));
        return p;
      };
      const add = (k: string) => count.set(k, (count.get(k) ?? 0) + 1);
      for (const file of (await source.list(['go', 'model'])).filter(p => source.toFile(p))) {
        const text = (await source.readText(file))!;
        if (!file.endsWith('.model') && !text.includes('type: "model"')) continue;
        const nodes: SceneNode[] = file.endsWith('.model') ? await buildScene(res, (await import('../src/core/textproto')).parse(`components { id: "m" component: "${file}" }`), 'go', '/x.go') : await buildScene(res, await res.message(file), extOf(file), file);
        for (const n of nodes) if (n.error) add(`error ${n.error}`); else if (n.visual?.kind === 'model') for (const m of n.visual.materials) add(m.look?.custom || m.look?.waits ? `${m.look.material}: ${await how(m.look.material).catch(e => (e as Error).message)}${m.look.waits ? ', waits for a script' : ''}` : 'plain');
      }
      console.log(root, Object.fromEntries(count));
    }
  } finally {
    runtime.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
})();
