import { join } from 'node:path';
import type { SpineRequest } from '../core/protocol';
import { stripAtlas } from '../core/spineBake';
import { mixOf, variant } from '../core/spineMix';
import { isSkel } from '../core/spineSkel';
import type { DefoldInstall } from './defold';
import { JavaHelper, Launch } from './javaHelper';
import type { ProjectSource } from './project';
import { unpack } from './zip';

const LIBRARY: Record<string, string> = {
  'darwin arm64': 'arm64-osx/libSpineExt.dylib', 'darwin x64': 'x86_64-osx/libSpineExt.dylib', 'linux x64': 'x86_64-linux/libSpineExt.so',
  'linux arm64': 'arm64-linux/libSpineExt.so', 'win32 x64': 'x86_64-win32/libSpineExt.dll', 'win32 arm64': 'x86_64-win32/libSpineExt.dll',
};
const JAR = '/defold-spine/plugins/share/pluginSpineExt.jar';

/** Runs the Spine plugin from the project's dependencies. */
export class SpineRuntime extends JavaHelper {
  constructor(private source: ProjectSource, defold: DefoldInstall | undefined, storage: string, classes: string) {
    super(defold, storage, classes, 'The Spine plugin');
  }

  protected async prepare(): Promise<Launch> {
    const library = LIBRARY[`${process.platform} ${process.arch}`];
    const origin = library && (await this.source.origin(JAR));
    if (!origin) throw new Error('game.project has no fetched dependency with the Spine extension');
    // One folder for each version of the plugin.
    const dir = join(this.storage, 'spine-' + origin);
    for (const [path, name] of [[JAR, 'plugin.jar'], ['/defold-spine/plugins/lib/' + library, library.replace(/^.*\//, '')]])
      await unpack(join(dir, name), async () => {
        const data = await this.source.readBytes(path);
        if (!data) throw new Error(`The Spine extension has no ${path}`);
        return data;
      });
    return { main: 'SpineBridge', args: [], options: [`-Djna.library.path=${dir}`], classPath: [join(dir, 'plugin.jar')] };
  }

  /** Throws when the plugin cannot be used; the caller then falls back to its own calculation. */
  async pose(r: SpineRequest, source = this.source): Promise<Uint8Array> {
    const data = await source.readBytes(r.json);
    if (!data) throw new Error(`File not found: ${r.json}`);
    const changed = r.marks || mixOf(r.skin).length > 1;
    const text = changed ? Buffer.from(JSON.stringify(variant(r.json, data, r))) : data;
    // The C code reads a text up to a zero byte. What a file is, the plugin sees by its name.
    const [path, content] = !changed && isSkel(r.json) ? [r.json, text] : [r.json.replace(/\.skel$/i, '.spinejson'), Buffer.concat([text, Buffer.from([0])])];
    return this.request([path, content, stripAtlas(r.names), r.skin, r.animation, { float: r.fps }, { int: r.frames }]);
  }
}
