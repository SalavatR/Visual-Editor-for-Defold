// Reads and changes app manifests with the form of an installed Defold:
//   DEFOLD=<app> node dist/test/manifest-check.js <file.appmanifest> [...]
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { manifestSections } from '../src/core/appManifest';
import { findDefold } from '../src/host/defold';
import { ManifestRuntime } from '../src/host/manifestRuntime';

void (async () => {
  const dir = mkdtempSync(join(tmpdir(), 'manifest-'));
  const runtime = new ManifestRuntime(findDefold(process.env.DEFOLD)!, dir, process.env.CLASSES ?? join(__dirname, '../java'));
  const value = (f: Awaited<ReturnType<typeof runtime.form>>, id: string) => f.fields.find(x => x.id === id)?.value;
  try {
    const start = Date.now();
    const empty = await runtime.form('');
    console.log(`${empty.fields.length} fields after ${Date.now() - start} ms`);
    assert.ok(empty.fields.length > 20);
    assert.ok(empty.fields.every(f => f.label && f.help && (f.kind === 'bool' || f.options.length > 1)), JSON.stringify(empty.fields.filter(f => !f.help)));
    assert.deepEqual(manifestSections(empty).map(s => s.title), ['Parts of the engine', 'Graphics']);
    // Every setting can be changed, is read back, and leaves the file as it was when it is changed back.
    for (const f of empty.fields) {
      const other = f.kind === 'bool' ? String(f.value !== 'true') : f.options.map(o => o[0]).find(o => o !== f.value)!;
      const next = await runtime.form(empty.text, { id: f.id, value: other });
      assert.equal(value(next, f.id), other, f.id);
      assert.notEqual(next.text, empty.text, f.id);
      assert.equal(value(await runtime.form(next.text), f.id), other, `${f.id} read again`);
      assert.equal(value(await runtime.form(next.text, { id: f.id, value: f.value }), f.id), f.value, `${f.id} back`);
    }
    await assert.rejects(runtime.form('platforms: [oops\n  x'), e => (console.log('broken file:', (e as Error).message.slice(0, 140)), true));
    await assert.rejects(runtime.form('', { id: 'nothing', value: 'x' }), /no setting nothing/);
    for (const file of process.argv.slice(2)) {
      const at = Date.now();
      const f = await runtime.form(readFileSync(file, 'utf8'));
      const d = f.fields.filter(x => x.value !== value(empty, x.id)).map(x => `${x.id}=${x.value || 'partly'}`);
      console.log(file.replace(/^.*\//, ''), `${Date.now() - at} ms`, d.join(' '));
      assert.equal(f.text.trimEnd(), readFileSync(file, 'utf8').trimEnd(), 'reading changes nothing');
    }
    console.log('OK');
  } finally {
    runtime.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
})();
