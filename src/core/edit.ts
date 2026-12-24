import { all, decodeString, encodeString, Field, formatFloat, get, Message, parse, rawOf, str } from './textproto';
import { FieldDef, fieldDef, fieldsOf, ROOT_TYPES } from './schema';

/**
 * Address of a message inside a file: alternating field name and occurrence index.
 * `'@'` steps into the text-format document stored in the string field before it, e.g.
 * `['embedded_instances', 0, 'data', 0, '@', 'embedded_components', 1]`.
 */
export type Path = (string | number)[];
export type Value = string | number | boolean | null;

export type Op =
  /** Set a (possibly nested) singular field; `null` resets it to the default. */
  | { op: 'set'; path: Path; names: string[]; value: Value }
  /** Replace the n-th value of a repeated scalar field. */
  | { op: 'replace'; path: Path; name: string; index: number; value: Value }
  /** Append to a repeated field. `body` holds the message's fields, empty for defaults; scalars use `value`. */
  | { op: 'add'; path: Path; name: string; body?: string; value?: Value }
  /** Remove the field occurrence that `path` points at. */
  | { op: 'remove'; path: Path };

/** Message type of the document embedded in `field`, given the message that holds it. */
export function embeddedType(ownerType: string, owner: Message): string {
  if (ownerType === 'dmGameObjectDDF.EmbeddedInstanceDesc') return ROOT_TYPES.go;
  return ROOT_TYPES[str(owner, 'type')] ?? '';
}

export function resolve(root: Message, rootType: string, path: Path): { msg: Message; type: string } | undefined {
  let msg: Message | undefined = root;
  let type = rootType;
  for (let i = 0; i < path.length; ) {
    const field: Field | undefined = all(msg, path[i] as string)[path[i + 1] as number];
    if (!field || !msg) return undefined;
    if (path[i + 2] === '@') {
      type = embeddedType(type, msg);
      msg = parse(decodeString(rawOf(msg, field)));
      i += 3;
    } else {
      type = fieldDef(type, path[i] as string)?.ref ?? '';
      msg = field.msg;
      i += 2;
    }
  }
  return msg && { msg, type };
}

/** `splitIndent` is set for top-level documents, where Defold breaks strings after every newline. */
export function formatValue(def: FieldDef | undefined, value: Exclude<Value, null>, splitIndent?: string): string {
  const type = def?.type ?? (typeof value === 'string' ? 'string' : typeof value === 'boolean' ? 'bool' : 'float');
  switch (type) {
    case 'string':
    case 'bytes':
      return encodeString(String(value), splitIndent);
    case 'enum': {
      const v = String(value);
      if (!/^\w+$/.test(v)) throw new Error(`Invalid enum value "${v}"`);
      return v;
    }
    case 'bool':
      return value ? 'true' : 'false';
    case 'float':
    case 'double':
      return formatFloat(Number(value));
    default: {
      const n = Math.trunc(Number(value));
      return String(Number.isFinite(n) ? (type.startsWith('u') ? Math.max(0, n) : n) : 0);
    }
  }
}

const splice = (s: string, from: number, to: number, text: string) => s.slice(0, from) + text + s.slice(to);

function lineIndent(src: string, at: number): string {
  const from = src.lastIndexOf('\n', at - 1) + 1;
  return /^[ \t]*/.exec(src.slice(from, at))![0];
}

/** Indentation for fields directly inside `msg`. */
function bodyIndent(msg: Message): string {
  if (msg.fields.length) return lineIndent(msg.src, msg.fields[0].start);
  return msg.bodyStart === 0 ? '' : lineIndent(msg.src, msg.bodyStart) + '  ';
}

/** Inserts an entry where protobuf's writer would put it: ordered by field number. */
function insert(msg: Message, type: string, name: string, entry: string): string {
  const order = fieldDef(type, name)?.num ?? Infinity;
  const same = all(msg, name);
  const higher = msg.fields.findIndex(f => (fieldDef(type, f.name)?.num ?? 0) > order);
  const anchor = same.length ? same[same.length - 1] : msg.fields[(higher < 0 ? msg.fields.length : higher) - 1];
  const indent = bodyIndent(msg);
  const text = entry.replace(/\n(?=.)/g, '\n' + indent);
  const { src } = msg;
  if (anchor) {
    const at = anchor.listEnd ?? anchor.end;
    return splice(src, at, at, `\n${indent}${text}`);
  }
  if (msg.bodyStart === 0) return `${text}\n${src}`;
  const closesOnSameLine = !msg.fields.length && !src.slice(msg.bodyStart, msg.bodyEnd).includes('\n');
  return splice(src, msg.bodyStart, msg.bodyStart, `\n${indent}${text}${closesOnSameLine ? '\n' + indent.slice(2) : ''}`);
}

function removeSpan(src: string, start: number, end: number): string {
  let from = start;
  while (from > 0 && (src[from - 1] === ' ' || src[from - 1] === '\t')) from--;
  let to = end;
  while (src[to] === ' ' || src[to] === '\t') to++;
  if ((from === 0 || src[from - 1] === '\n') && (to >= src.length || src[to] === '\n' || src[to] === '\r')) {
    if (src[to] === '\r') to++;
    return splice(src, from, Math.min(to + 1, src.length), '');
  }
  return splice(src, start, end, '');
}

const wrap = (name: string, body: string) => {
  const inner = body.replace(/\n+$/, '');
  return `${name} {\n${inner ? inner.replace(/^(?=.)/gm, '  ') + '\n' : ''}}`;
};

/** Required fields must be present even when they hold defaults, or Defold rejects the file. */
function requiredFields(type: string): string {
  return fieldsOf(type).filter(f => f.required && !f.repeated).map(f =>
    f.type === 'message' ? wrap(f.name, requiredFields(f.ref ?? '')) : `${f.name}: ${formatValue(f, f.default ?? '')}`).map(l => l + '\n').join('');
}

function setField(msg: Message, type: string, names: string[], value: Value, nested: boolean): string {
  const [name, ...rest] = names;
  const def = fieldDef(type, name);
  const field = get(msg, name);
  if (rest.length) {
    if (field?.msg) {
      const src = setField(field.msg, def?.ref ?? '', rest, value, nested);
      if (def?.required || src === msg.src) return src;
      // Defold leaves out messages that only hold defaults.
      const parent = reparse(src, msg);
      const now = parent && get(parent, name);
      return now?.msg && !now.msg.fields.length ? removeSpan(src, now.start, now.end) : src;
    }
    const leaf = setField(parse(''), def?.ref ?? '', rest, value, nested);
    return leaf.trim() || def?.required ? insert(msg, type, name, wrap(name, leaf)) : msg.src;
  }
  const isDefault = value === null || (def !== undefined && sameValue(def, value));
  if (isDefault && !def?.required) return field ? removeSpan(msg.src, field.start, field.end) : msg.src;
  // New entries are indented as a whole by insert().
  const indent = nested ? undefined : field ? lineIndent(msg.src, field.start) : '';
  const text = formatValue(def, value ?? (def?.default as Exclude<Value, null>) ?? '', indent);
  return field ? splice(msg.src, field.valueStart, field.valueEnd, text) : insert(msg, type, name, `${name}: ${text}`);
}

/** Finds the same message again after its source changed inside it. */
function reparse(src: string, old: Message): Message | undefined {
  const find = (m: Message): Message | undefined => {
    if (m.bodyStart === old.bodyStart) return m;
    for (const f of m.fields) if (f.msg && f.start < old.bodyStart && f.end >= old.bodyStart) return find(f.msg);
    return undefined;
  };
  return find(parse(src));
}

function sameValue(def: FieldDef, value: Exclude<Value, null>): boolean {
  if (def.default === undefined) return false;
  if (def.type === 'float' || def.type === 'double') return Math.fround(Number(value)) === Math.fround(Number(def.default));
  if (/int/.test(def.type)) return Number(value) === Number(def.default);
  return value === def.default;
}

function applyLocal(msg: Message, type: string, op: Op, nested: boolean): string {
  switch (op.op) {
    case 'set':
      return setField(msg, type, op.names, op.value, nested);
    case 'replace': {
      const f = all(msg, op.name)[op.index];
      if (!f) throw new Error(`No ${op.name}[${op.index}]`);
      return splice(msg.src, f.valueStart, f.valueEnd, formatValue(fieldDef(type, op.name), op.value ?? '', nested ? undefined : lineIndent(msg.src, f.start)));
    }
    case 'add':
      return insert(
        msg, type, op.name,
        op.body !== undefined ? wrap(op.name, op.body || requiredFields(fieldDef(type, op.name)?.ref ?? '')) : `${op.name}: ${formatValue(fieldDef(type, op.name), op.value ?? '', nested ? undefined : '')}`,
      );
    case 'remove': {
      const [name, index] = op.path.slice(-2);
      const f = all(msg, name as string)[index as number];
      if (!f) throw new Error(`No ${name}[${index}]`);
      if (f.listEnd) throw new Error('Items of an inline [list] cannot be removed here, edit the file as text');
      return removeSpan(msg.src, f.start, f.end);
    }
  }
}

/** Runs an edit on text with plain newlines, then puts the original line endings back, even mixed ones. */
export function keepLineEndings(text: string, change: (src: string) => string): string {
  if (!text.includes('\r\n')) return change(text);
  const src = text.replace(/\r\n/g, '\n');
  const out = change(src);
  if (out === src) return text;
  const windows = text.split('\r\n').length - 1;
  const total = text.split('\n').length - 1;
  if (windows === total) return out.replace(/\n/g, '\r\n');
  let from = 0;
  while (from < src.length && src[from] === out[from]) from++;
  let tail = 0;
  while (tail < src.length - from && tail < out.length - from && src[src.length - 1 - tail] === out[out.length - 1 - tail]) tail++;
  /** Offset in `text` of an offset in `src`. */
  const original = (at: number) => {
    let i = 0;
    for (let n = 0; n < at; n++) i += text[i] === '\r' && text[i + 1] === '\n' ? 2 : 1;
    return i;
  };
  const middle = out.slice(from, out.length - tail);
  return text.slice(0, original(from)) + (windows * 2 > total ? middle.replace(/\n/g, '\r\n') : middle) + text.slice(original(src.length - tail));
}

export function applyOp(text: string, rootType: string, op: Op): string {
  const path = op.op === 'remove' ? op.path.slice(0, -2) : op.path;
  const run = (src: string, type: string, rest: Path, nested: boolean): string => {
    let msg = parse(src);
    for (let i = 0; i < rest.length; ) {
      const f = all(msg, rest[i] as string)[rest[i + 1] as number];
      if (!f) throw new Error(`Nothing at ${rest.slice(0, i + 2).join('/')}`);
      if (rest[i + 2] === '@') {
        const inner = run(decodeString(rawOf(msg, f)), embeddedType(type, msg), rest.slice(i + 3), true);
        // Only the outermost string is split into lines; Defold keeps nested ones on a single line.
        return splice(src, f.valueStart, f.valueEnd, encodeString(inner, nested ? undefined : lineIndent(src, f.start)));
      }
      if (!f.msg) throw new Error(`${rest[i]} is not a message`);
      type = fieldDef(type, rest[i] as string)?.ref ?? '';
      msg = f.msg;
      i += 2;
    }
    return applyLocal(msg, type, op, nested);
  };
  return keepLineEndings(text, src => run(src, rootType, path, false));
}

export const applyOps = (text: string, rootType: string, ops: Op[]): string =>
  ops.reduce((t, op) => applyOp(t, rootType, op), text);
