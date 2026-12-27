// Every field of every format, set through our editor and read back by the Defold it came from.
//   node dist/test/fields-check.js <java> <Defold.app>... [-- <project>...]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { applyOp, Op, Path, Value } from '../src/core/edit';
import { describe, Section } from '../src/core/properties';
import { Resources } from '../src/core/resources';
import { enumOf, extOf, FieldDef, fieldsOf, ROOT_TYPES, useSchema } from '../src/core/schema';
import { parse } from '../src/core/textproto';
import { readInstall } from '../src/host/defold';
import { installedSchema } from '../src/host/schemas';

const cut = process.argv.indexOf('--');
const [java, ...apps] = process.argv.slice(2, cut < 0 ? undefined : cut);
const projects = cut < 0 ? [] : process.argv.slice(cut + 1);
const classes = join(__dirname, '..', 'java');

const other = (f: FieldDef): Exclude<Value, null> =>
  f.type === 'bool' ? !f.default : f.type === 'enum' ? enumOf(f.ref!).map(e => e[0]).reverse().find(v => v !== f.default) ?? String(f.default)
  : f.type === 'string' ? '/some "text"\nнад' : /float|double/.test(f.type) ? 2.5 : 7;
const VECTOR = /^dmMath\.(Point3|Vector|Quat)/;

/** One change for a field, and the one that takes it back. */
function change(f: FieldDef, path: Path): [Op, Op] {
  if (f.repeated) return [{ op: 'add', path, name: f.name, ...(f.type === 'message' ? { body: '' } : { value: other(f) }) } as Op, { op: 'remove', path: [...path, f.name, 0] }];
  if (f.type === 'message') return VECTOR.test(f.ref!) ? [{ op: 'set', path, names: [f.name, 'x'], value: 3 }, { op: 'set', path, names: [f.name], value: null }] : [{ op: 'add', path, name: f.name, body: '' }, { op: 'remove', path: [...path, f.name, 0] }];
  return [{ op: 'set', path, names: [f.name], value: other(f) }, { op: 'set', path, names: [f.name], value: null }];
}

async function main() {
  for (const app of apps) {
    const defold = readInstall(app)!;
    const storage = mkdtempSync(join(tmpdir(), 'fields-'));
    const folder = mkdtempSync(join(tmpdir(), 'texts-'));
    try {
      const started = Date.now();
      const schema = await installedSchema(defold, storage, classes);
      assert.ok(schema, 'no answer from Defold');
      const time = Date.now() - started;
      // Turkish has another lower case for I.
      const turkish = execFileSync(defold.java, ['-Duser.language=tr', '-cp', [classes, defold.jar].join(delimiter), 'SchemaBridge'], { encoding: 'utf8', maxBuffer: 1 << 26 });
      assert.deepEqual(JSON.parse(turkish), schema, 'the fields depend on the language of the system');
      useSchema(schema, defold.version);
      let count = 0;
      const write = (type: string, text: string) => writeFileSync(join(folder, `${type}@${count++}`), text);
      const seen = new Set<string>();
      const walk = (type: string) => {
        if (seen.has(type) || !type.startsWith('dm')) return;
        seen.add(type);
        const fields = fieldsOf(type).filter(f => !f.runtime && f.type !== 'bytes');
        // The smallest text that Defold accepts, as when an entry is added in the form.
        let base = '';
        for (const f of fields) if (f.required && !f.repeated) base = applyOp(base, type, f.type === 'message' ? { op: 'add', path: [], name: f.name, body: '' } : { op: 'set', path: [], names: [f.name], value: null });
        for (const f of fields) if (f.required && f.type !== 'message' && !base.includes(`${f.name}:`)) base = applyOp(base, type, { op: 'set', path: [], names: [f.name], value: other(f) });
        write(type, base);
        let full = base;
        for (const f of fields) {
          if (f.ref && f.type === 'message') walk(f.ref);
          if (f.required && f.type === 'message') continue;
          const [there, back] = change(f, []);
          const text = applyOp(base, type, there);
          assert.notEqual(text, base, `${type}.${f.name}: nothing changed`);
          write(type, text);
          if (!f.required) assert.equal(applyOp(text, type, back), base, `${type}.${f.name}: not the same after taking it back`);
          full = applyOp(full, type, there);
        }
        write(type, full);
      };
      Object.values(ROOT_TYPES).forEach(walk);
      const out = execFileSync(java, ['-cp', defold.jar, 'test/java/ParseCheck.java', folder], { encoding: 'utf8', maxBuffer: 1 << 26 });
      const failed = out.split('\n').filter(l => l.startsWith('FAILED'));
      console.log(`Defold ${defold.version}: ${seen.size} formats, ${count} texts, ${failed.length} refused, fields listed in ${time} ms`);
      failed.slice(0, 12).forEach(l => console.log('  ' + l));

      for (const root of projects) {
        const files = execFileSync('git', ['--no-optional-locks', '-C', root, 'ls-files'], { encoding: 'utf8', maxBuffer: 1 << 27 }).split('\n').filter(f => ROOT_TYPES[extOf(f)]);
        const names = new Map<string, number>();
        const res = new Resources({ readText: async () => undefined, readBytes: async () => undefined });
        const visit = (list: Section[], ext: string) => {
          for (const s of list) for (const f of s.fields) {
            if (f.kind === 'unknown') names.set(`${ext}: ${f.name}`, (names.get(`${ext}: ${f.name}`) ?? 0) + 1);
            if (f.kind === 'message') visit([f.section], ext);
            if (f.kind === 'messages') visit(f.items, ext);
          }
        };
        let read = 0;
        for (const f of files) {
          try {
            visit(await describe(res, parse(readFileSync(join(root, f), 'utf8')), ROOT_TYPES[extOf(f)], []), extOf(f));
            read++;
          } catch { /* Not a text we can read, counted below. */ }
        }
        console.log(`  ${root.replace(/^.*\//, '')}: ${read} of ${files.length} files, unknown fields: ${[...names].map(([n, c]) => `${n} ×${c}`).join(', ') || 'none'}`);
      }
      process.exitCode ||= failed.length ? 1 : 0;
    } finally {
      rmSync(storage, { recursive: true, force: true });
      rmSync(folder, { recursive: true, force: true });
    }
  }
}
void main();
