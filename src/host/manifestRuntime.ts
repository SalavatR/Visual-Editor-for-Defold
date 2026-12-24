import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ManifestForm } from '../core/appManifest';
import { JavaHelper, Launch } from './javaHelper';
import type { DefoldInstall } from './defold';

/** The form for app manifests of the installed Defold editor. */
export class ManifestRuntime extends JavaHelper {
  constructor(defold: DefoldInstall | undefined, storage: string, classes: string) {
    super(defold, storage, classes, 'The app manifest helper');
    // Starting takes a few seconds, so it waits longer for the next change.
    this.idle = 60000;
  }
  protected async prepare(defold: DefoldInstall): Promise<Launch> {
    // The editor may not start without what its launcher allows it, and that differs between versions.
    const config = await readFile(join(dirname(dirname(defold.jar)), 'config'), 'utf8').catch(() => '');
    const allowed = (/^vmargs\s*=\s*(.*)$/m.exec(config)?.[1] ?? '').split(',').map(o => o.trim()).filter(o => /^--add-(opens|exports)=/.test(o));
    return { main: 'AppManifestBridge', args: [], options: ['-Xmx512m', '-Dfile.encoding=UTF-8', '-Djavafx.macosx.embedded=true', '-Dapple.awt.UIElement=true', ...allowed], classPath: [] };
  }

  /** The fields for a text, after a setting was changed if one is given. */
  async form(text: string, change?: { id: string; value: string }): Promise<ManifestForm> {
    const answer = Buffer.from(await this.request([text, change?.id ?? '', change?.value ?? ''])).toString('utf8');
    const end = answer.indexOf('\n\n');
    const fields = answer.slice(0, end).split('\n').filter(Boolean).map(l => {
      const [id, label, help, kind, value, ...rest] = l.split('\t');
      const options: [string, string][] = [];
      for (let i = 0; i + 1 < rest.length; i += 2) options.push([rest[i], rest[i + 1]]);
      return { id, label, help, kind: kind as 'bool' | 'choice', value, options };
    });
    return { fields, text: answer.slice(end + 2) };
  }
}
