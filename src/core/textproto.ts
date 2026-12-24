// Lossless protobuf text-format reader. Every field keeps its source span, so
// edits can replace just the affected characters and leave the rest untouched.

export interface Field {
  name: string;
  /** Span of the whole entry, e.g. `x: 1.0` or `position { ... }`. */
  start: number;
  end: number;
  valueStart: number;
  valueEnd: number;
  /** Set for message values. */
  msg?: Message;
  /** Element of a `[a, b]` list: it can be replaced, but not removed. Holds the end of the list. */
  listEnd?: number;
}

export interface Message {
  fields: Field[];
  /** Span between the braces; the whole text for the root message. */
  bodyStart: number;
  bodyEnd: number;
  /** The text that all spans refer to. */
  src: string;
}

export class ParseError extends Error {
  constructor(message: string, readonly offset: number, src: string) {
    const line = src.slice(0, offset).split('\n').length;
    super(`${message} (line ${line})`);
  }
}

const isSpace = (c: number) => c === 32 || (c >= 9 && c <= 13);
const isWord = (c: number) =>
  (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 46 || c === 43 || c === 45;

export function parse(src: string): Message {
  let pos = src.charCodeAt(0) === 0xfeff ? 1 : 0;

  const fail = (m: string): never => {
    throw new ParseError(m, pos, src);
  };
  const skip = () => {
    for (;;) {
      const c = src.charCodeAt(pos);
      if (isSpace(c)) pos++;
      else if (c === 35 /* # */) {
        while (pos < src.length && src[pos] !== '\n') pos++;
      } else return;
    }
  };
  const string = () => {
    const quote = src[pos++];
    for (;;) {
      if (pos >= src.length || src[pos] === '\n') fail('Unterminated string');
      if (src[pos] === '\\') pos += 2;
      else if (src[pos++] === quote) return;
    }
  };
  /** Reads a scalar and returns the end offset. Adjacent strings are one value. */
  const scalar = (): number => {
    if (src[pos] === '"' || src[pos] === "'") {
      let end = pos;
      while (src[pos] === '"' || src[pos] === "'") {
        string();
        end = pos;
        skip();
      }
      return end;
    }
    const from = pos;
    while (isWord(src.charCodeAt(pos))) pos++;
    if (pos === from) fail(pos < src.length ? `Unexpected "${src[pos]}"` : 'Unexpected end of file');
    return pos;
  };
  const body = (close: string | null): Message => {
    const msg: Message = { fields: [], bodyStart: pos, bodyEnd: pos, src };
    for (;;) {
      skip();
      if (pos >= src.length) {
        if (close) fail(`Missing "${close}"`);
        msg.bodyEnd = src.length;
        return msg;
      }
      if (src[pos] === close) {
        msg.bodyEnd = pos++;
        return msg;
      }
      if (src[pos] === ',' || src[pos] === ';') {
        pos++;
        continue;
      }
      const start = pos;
      if (src[pos] === '[') {
        // Extension name: [package.field]
        while (pos < src.length && src[pos] !== ']') pos++;
        pos++;
      }
      while (isWord(src.charCodeAt(pos))) pos++;
      const name = src.slice(start, pos);
      if (!name) fail(`Unexpected "${src[pos]}"`);
      skip();
      const colon = src[pos] === ':';
      if (colon) {
        pos++;
        skip();
      }
      const value = (entryStart: number) => {
        const valueStart = pos;
        const c = src[pos];
        if (c === '{' || c === '<') {
          pos++;
          const m = body(c === '{' ? '}' : '>');
          msg.fields.push({ name, start: entryStart, end: pos, valueStart, valueEnd: pos, msg: m });
        } else {
          if (!colon) fail(`Expected ":" after "${name}"`);
          const end = scalar();
          msg.fields.push({ name, start: entryStart, end, valueStart, valueEnd: end });
        }
      };
      if (src[pos] === '[') {
        pos++;
        skip();
        const first = msg.fields.length;
        while (src[pos] !== ']') {
          value(pos);
          skip();
          if (src[pos] === ',') {
            pos++;
            skip();
          } else if (src[pos] !== ']') fail('Expected "," or "]"');
        }
        pos++;
        for (const f of msg.fields.slice(first)) f.listEnd = pos;
      } else value(start);
    }
  };
  return body(null);
}

// ---- strings -------------------------------------------------------------

const ESCAPES: Record<string, number> = { n: 10, r: 13, t: 9, a: 7, b: 8, f: 12, v: 11, '"': 34, "'": 39, '\\': 92, '?': 63 };
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Decodes one or more adjacent quoted strings. */
export function decodeString(raw: string): string {
  let out = '';
  let bytes: number[] = [];
  const flush = () => {
    if (bytes.length) out += decoder.decode(new Uint8Array(bytes));
    bytes = [];
  };
  let i = 0;
  while (i < raw.length) {
    const quote = raw[i];
    if (quote !== '"' && quote !== "'") {
      // Whitespace or a comment between adjacent strings.
      if (quote === '#') while (i < raw.length && raw[i] !== '\n') i++;
      else i++;
      continue;
    }
    i++;
    let run = i;
    while (raw[i] !== quote) {
      if (raw[i] !== '\\') {
        i++;
        continue;
      }
      if (i > run) {
        flush();
        out += raw.slice(run, i);
      }
      const c = raw[++i];
      if (c >= '0' && c <= '7') {
        const m = /^[0-7]{1,3}/.exec(raw.slice(i, i + 3))![0];
        bytes.push(parseInt(m, 8) & 255);
        i += m.length;
      } else if (c === 'x' || c === 'X') {
        const m = /^[0-9a-fA-F]{1,2}/.exec(raw.slice(i + 1, i + 3))?.[0] ?? '';
        bytes.push(parseInt(m || '0', 16));
        i += 1 + m.length;
      } else {
        const code = ESCAPES[c];
        if (code === undefined) {
          flush();
          out += c;
        } else bytes.push(code);
        i++;
      }
      run = i;
    }
    if (i > run) {
      flush();
      out += raw.slice(run, i);
    }
    i++;
  }
  flush();
  return out;
}

/** Escapes the way protobuf's Java TextFormat does, which is what Defold writes. */
export function escapeString(value: string): string {
  let out = '';
  for (const b of encoder.encode(value)) {
    if (b === 10) out += '\\n';
    else if (b === 13) out += '\\r';
    else if (b === 9) out += '\\t';
    else if (b === 34) out += '\\"';
    else if (b === 39) out += "\\'";
    else if (b === 92) out += '\\\\';
    else if (b === 7) out += '\\a';
    else if (b === 8) out += '\\b';
    else if (b === 12) out += '\\f';
    else if (b === 11) out += '\\v';
    else if (b < 32 || b > 126) out += '\\' + b.toString(8).padStart(3, '0');
    else out += String.fromCharCode(b);
  }
  return out;
}

/**
 * Quotes a string. With `splitIndent` it is laid out like Defold lays out
 * embedded data: a new quoted chunk after every escaped newline.
 */
export function encodeString(value: string, splitIndent?: string): string {
  const escaped = escapeString(value);
  return `"${splitIndent === undefined ? escaped : escaped.replace(/\\n/g, () => `\\n"\n${splitIndent}"`)}"`;
}

/** Formats a 32-bit float like Java's Float.toString. */
export function formatFloat(n: number): string {
  let v = Math.fround(n);
  if (!Number.isFinite(v)) v = 0;
  if (v === 0) return '0.0';
  let s = '';
  for (let p = 1; p <= 9; p++) {
    s = v.toExponential(p - 1);
    if (Math.fround(Number(s)) === v) break;
  }
  const [mantissa, exp] = s.split('e');
  const e = Number(exp);
  if (e >= -3 && e < 7) {
    const fixed = Number(s).toFixed(Math.max(0, (mantissa.split('.')[1]?.length ?? 0) - e));
    return fixed.includes('.') ? fixed : fixed + '.0';
  }
  return `${mantissa.includes('.') ? mantissa : mantissa + '.0'}E${e}`;
}

// ---- reading helpers -----------------------------------------------------

export const all = (m: Message | undefined, name: string): Field[] => m?.fields.filter(f => f.name === name) ?? [];

/** Protobuf semantics: the last occurrence of a singular field wins. */
export function get(m: Message | undefined, name: string): Field | undefined {
  if (m) for (let i = m.fields.length - 1; i >= 0; i--) if (m.fields[i].name === name) return m.fields[i];
  return undefined;
}
export const rawOf = (m: Message, f: Field): string => m.src.slice(f.valueStart, f.valueEnd);
export function scalarOf(m: Message, f: Field): string {
  const raw = rawOf(m, f);
  return raw[0] === '"' || raw[0] === "'" ? decodeString(raw) : raw;
}
export function str(m: Message | undefined, name: string, fallback = ''): string {
  const f = get(m, name);
  return m && f && !f.msg ? scalarOf(m, f) : fallback;
}
export function num(m: Message | undefined, name: string, fallback = 0): number {
  const f = get(m, name);
  if (!m || !f || f.msg) return fallback;
  const v = parseFloat(rawOf(m, f));
  return Number.isFinite(v) ? v : fallback;
}
export function bool(m: Message | undefined, name: string, fallback = false): boolean {
  const f = get(m, name);
  return m && f ? /^(true|t|1)$/i.test(rawOf(m, f)) : fallback;
}
export const sub = (m: Message | undefined, name: string): Message | undefined => get(m, name)?.msg;
