// Runs the format layer over real projects without writing to them:
//   npm run corpus -- <project dir> [...]
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyOp, embeddedType, Path } from '../src/core/edit';
import { extOf, fieldDef, ROOT_TYPES } from '../src/core/schema';
import { decodeString, encodeString, formatFloat, Message, parse, rawOf } from '../src/core/textproto';

const stats = { files: 0, strings: 0, floats: 0, edits: 0 };
const failures: Record<string, string[]> = {};
const fail = (kind: string, what: string) => (failures[kind] ??= []).push(what);
const unknown = new Map<string, number>();

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'build' || e.name === '.git' || e.name === 'node_modules') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile() && ROOT_TYPES[extOf(e.name)]) yield p;
  }
}

function check(file: string, msg: Message, type: string, nested: boolean) {
  for (const f of msg.fields) {
    const def = fieldDef(type, f.name);
    if (!def) {
      const k = `${type || '?'}.${f.name}`;
      unknown.set(k, (unknown.get(k) ?? 0) + 1);
    }
    if (f.msg) {
      check(file, f.msg, def?.ref ?? '', nested);
      continue;
    }
    const raw = rawOf(msg, f);
    if (raw[0] === '"') {
      stats.strings++;
      const value = decodeString(raw);
      const from = msg.src.lastIndexOf('\n', f.start - 1) + 1;
      const indent = /^[ \t]*/.exec(msg.src.slice(from))![0];
      const embedded = f.name === 'data' && /Embedded/.test(type);
      if (encodeString(value, nested ? undefined : indent) !== raw) fail(embedded ? 'data string' : 'string', `${file}: ${raw.slice(0, 90)}`);
      if (embedded) check(file, parse(value), embeddedType(type, msg), true);
    } else if (def?.type === 'float') {
      stats.floats++;
      if (formatFloat(Number(raw)) !== raw) fail('float', `${raw} -> ${formatFloat(Number(raw))}`);
    }
  }
}

/** Sets a value and puts it back: the file must come out byte-identical. */
function checkEdit(file: string, text: string, type: string) {
  const root = parse(text);
  for (const name of ['embedded_instances', 'instances', 'collection_instances', 'embedded_components', 'components']) {
    const items = root.fields.filter(f => f.name === name);
    items.slice(0, 3).forEach((item, i) => {
      if (item.msg!.fields.some(f => f.name === 'position')) return;
      const path: Path = [name, i];
      const once = applyOp(text, type, { op: 'set', path, names: ['position', 'x'], value: 12.5 });
      if (once === text) fail('edit had no effect', file);
      const back = applyOp(once, type, { op: 'set', path, names: ['position', 'x'], value: 0 });
      stats.edits++;
      if (back !== text) fail('edit is not reversible', file);
    });
  }
}

for (const dir of process.argv.slice(2))
  for (const file of walk(dir)) {
    const ext = extOf(file);
    const text = readFileSync(file, 'utf8');
    // Spine atlases share the extension but use another format.
    if (ext === 'atlas' && !/^\s*(images|animations|margin|extrude_borders|inner_padding|max_page|rename_patterns|$)/.test(text)) continue;
    stats.files++;
    try {
      check(file, parse(text.replace(/\r\n/g, '\n')), ROOT_TYPES[ext], false);
      if (ext === 'collection' || ext === 'go') checkEdit(file, text, ROOT_TYPES[ext]);
    } catch (e) {
      fail('error', `${file}: ${(e as Error).message}`);
    }
  }
console.log(stats);
for (const [k, v] of Object.entries(failures)) console.log(`${k}: ${v.length}\n   ` + v.slice(0, 8).join('\n   '));
if (unknown.size) console.log('unknown fields:', Object.fromEntries([...unknown].sort((a, b) => b[1] - a[1]).slice(0, 25)));
