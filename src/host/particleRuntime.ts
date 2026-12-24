import { join } from 'node:path';
import type { ParticleRun } from '../core/particles';
import type { DefoldInstall } from './defold';
import { JavaHelper, Launch } from './javaHelper';
import { unpack, Zip } from './zip';

/** Runs the particle library of the engine, which the installed Defold editor uses for its own preview. */
export class ParticleRuntime extends JavaHelper {
  constructor(defold: DefoldInstall | undefined, storage: string, classes: string) {
    super(defold, storage, classes, 'The particle library');
  }

  protected async prepare(defold: DefoldInstall): Promise<Launch> {
    const zip = await Zip.open(defold.jar);
    const entry = [...zip.entries.keys()].find(n => /^_unpack\/[^/]+\/(lib|bin)\/(lib)?particle_shared\.(dylib|so|dll)$/.test(n));
    if (!entry) throw new Error('This version of Defold has no particle library');
    const file = join(this.storage, `particle-${defold.sha1.slice(0, 16)}`, entry.replace(/^.*\//, ''));
    await unpack(file, async () => (await zip.read(entry))!);
    return { main: 'ParticleBridge', args: [file], options: [], classPath: [] };
  }

  simulate(r: ParticleRun): Promise<Uint8Array> {
    const spec = Buffer.concat(r.animations.map(a => {
      const b = Buffer.alloc(20 + a.sizes.length * 8);
      [a.sizes.length, a.playback, a.fps, a.flipX ? 1 : 0, a.flipY ? 1 : 0].forEach((v, i) => b.writeInt32BE(v, i * 4));
      a.sizes.flat().forEach((v, i) => b.writeFloatBE(v, 20 + i * 4));
      return b;
    }));
    return this.request([r.name, r.text, spec, { int: r.limit }, { int: r.start }, { int: r.frames }, { float: r.fps }]);
  }
}
