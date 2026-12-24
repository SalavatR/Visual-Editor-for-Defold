// Tries the settings form on real projects, in memory: node dist/test/settings-check.js <project dir> [...]
// Then lets Defold fetch a library from a server on this machine, and makes a file from every template.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describeSettings, Setting, setSetting } from '../src/core/settings';
import { parse } from '../src/core/textproto';
import { ROOT_TYPES } from '../src/core/schema';
import { Builder } from '../src/host/build';
import { findDefold } from '../src/host/defold';
import { ProjectSource } from '../src/host/project';
import { fileFromTemplate, templates } from '../src/host/templates';

const defold = findDefold(process.env.DEFOLD)!;
const settingsOf = (text: string, metas: string[]) => describeSettings(text, metas).groups.flatMap(g => g.categories).flatMap(c => c.settings);
void (async () => {
  for (const dir of process.argv.slice(2)) {
    const source = new ProjectSource(dir, defold.jar);
    const metas = await source.settingsMeta();
    const text = readFileSync(join(dir, 'game.project'), 'utf8');
    const all = settingsOf(text, metas);
    const set = all.filter(s => s.value !== undefined);
    let edits = 0;
    const same = (a: Setting[], b: Setting[], except: string) => assert.deepEqual(a.filter(s => s.value !== undefined && s.key !== except).map(s => [s.key, s.value]), b.filter(s => s.value !== undefined && s.key !== except).map(s => [s.key, s.value]));
    for (const s of all) {
      const id = [s.category, s.key] as const;
      if (s.value !== undefined) assert.equal(s.value === s.def ? text : setSetting(text, ...id, s.value, metas), text, `${id} stays`);
      const next = Array.isArray(s.value) || s.type === 'list' ? [...(s.value ?? []), 'x'] : 'zz';
      const changed = setSetting(text, ...id, next, metas);
      const after = settingsOf(changed, metas);
      assert.deepEqual(after.find(o => o.category === s.category && o.key === s.key)?.value, next, `${id}`);
      same(all, after, s.key);
      const back = setSetting(changed, ...id, s.value ?? null, metas);
      if (s.value !== s.def) assert.equal(back.trimEnd(), text.trimEnd(), `${id} back`);
      edits++;
    }
    console.log(dir, `${metas.length} descriptions, ${all.length} settings, ${set.length} set, ${set.filter(s => s.unknown).length} unknown, ${edits} edits undone`);
    console.log('  problems:', all.filter(s => s.problem).map(s => `${s.category}.${s.key}: ${s.problem}`), 'unknown:', set.filter(s => s.unknown).map(s => `${s.category}.${s.key}`).join(' '));
  }

  const root = mkdtempSync(join(tmpdir(), 'fetch-'));
  const lib = join(root, 'src/lib-1.0');
  mkdirSync(join(lib, 'lib'), { recursive: true });
  writeFileSync(join(lib, 'game.project'), '[project]\ntitle = lib\n\n[library]\ninclude_dirs = lib\n');
  writeFileSync(join(lib, 'lib/ext.properties'), '[lib]\nspeed.type = number\nspeed.default = 2\n');
  execFileSync('zip', ['-qr', '../lib.zip', 'lib-1.0'], { cwd: join(root, 'src') });
  const server = createServer((q, r) => (q.url!.startsWith('/lib.zip') ? r.end(readFileSync(join(root, 'lib.zip'))) : r.writeHead(404).end())).listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/lib.zip?private_token=hush`;
  const project = join(root, 'p');
  mkdirSync(project);
  writeFileSync(join(project, 'game.project'), setSetting('[project]\ntitle = t\n', 'project', 'dependencies', [url]));
  const builder = new Builder(defold, join(root, 'cache'), join(__dirname, '../java'), () => {});
  try {
    const source = new ProjectSource(project, defold.jar);
    assert.deepEqual(await source.fetched([url]), { [url]: false });
    await builder.fetch(project);
    source.librariesChanged();
    assert.deepEqual(await source.fetched([url]), { [url]: true });
    assert.equal(settingsOf('', await source.settingsMeta()).find(s => s.category === 'lib')?.def, '2');
    writeFileSync(join(project, 'game.project'), `[project]\ntitle = t\ndependencies#0 = ${url.replace('lib.zip', 'gone.zip')}\n`);
    await assert.rejects(builder.fetch(project), (e: Error) => (console.log('  message:', e.message), /404/.test(e.message) && !/hush/.test(e.message)));
    console.log('Defold fetched a library', readdirSync(join(project, '.internal/lib')).length);

    const list = await templates(source);
    for (const t of list) {
      const text = fileFromTemplate(t, 'some.thing.' + t.ext);
      assert.ok(!text.includes('{{'), t.ext);
      if (ROOT_TYPES[t.ext]) parse(text);
    }
    console.log(list.length, 'templates:', list.map(t => t.label).join(', '));
  } finally {
    builder.dispose();
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
})();
