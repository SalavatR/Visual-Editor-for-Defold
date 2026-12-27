export interface Token {
  kind: 'name' | 'string' | 'number' | 'op';
  /** The decoded text of a string, otherwise the token as written. */
  text: string;
  start: number;
  end: number;
}

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v' };
const isWord = (c: string) => /[\w\u0080-\uffff]/.test(c);

function unescape(raw: string): string {
  if (!raw.includes('\\')) return raw;
  // Numbers name bytes, and several of them can make one letter.
  const bytes: number[] = [];
  let out = '';
  const flush = () => {
    if (bytes.length) out += new TextDecoder().decode(new Uint8Array(bytes.splice(0)));
  };
  const parts = /\\(?:(\d{1,3})|x([\da-fA-F]{2})|u\{([\da-fA-F]+)\}|z\s*|(\r\n|[\s\S]))|[^\\]+/g;
  for (const m of raw.matchAll(parts)) {
    if (m[1] || m[2]) {
      bytes.push(m[1] ? Number(m[1]) & 255 : parseInt(m[2], 16));
      continue;
    }
    flush();
    if (m[3]) out += String.fromCodePoint(Math.min(parseInt(m[3], 16), 0x10ffff));
    else if (m[4]) out += ESCAPES[m[4]] ?? (m[4] === '\r\n' ? '\n' : m[4]);
    else if (m[0][0] !== '\\') out += m[0];
  }
  flush();
  return out;
}

/** The tokens of Lua code, without comments. Never fails: what is not finished ends with the text. */
export function tokens(text: string): Token[] {
  const out: Token[] = [];
  const long = /\[(=*)\[/y;
  const longEnd = (at: number): { from: number; to: number; end: number } | undefined => {
    long.lastIndex = at;
    const m = long.exec(text);
    if (!m) return undefined;
    const from = at + m[0].length;
    const close = text.indexOf(`]${m[1]}]`, from);
    return close < 0 ? { from, to: text.length, end: text.length } : { from, to: close, end: close + m[0].length };
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const start = i;
    if (c <= ' ' || c === '\uFEFF') i++;
    else if (c === '-' && text[i + 1] === '-') {
      const block = longEnd(i + 2);
      const line = text.indexOf('\n', i);
      i = block ? block.end : line < 0 ? text.length : line;
    } else if (c === '"' || c === "'") {
      for (i++; i < text.length && text[i] !== c && text[i] !== '\n'; i++) if (text[i] === '\\') i += text.startsWith('\r\n', i + 1) ? 2 : 1;
      out.push({ kind: 'string', text: unescape(text.slice(start + 1, i)), start, end: Math.min(++i, text.length) });
    } else if (c === '[' && longEnd(i)) {
      const block = longEnd(i)!;
      i = block.end;
      out.push({ kind: 'string', text: text.slice(block.from, block.to).replace(/^\r?\n/, ''), start, end: i });
    } else if (isWord(c)) {
      const number = /\d/.test(c);
      while (i < text.length && (isWord(text[i]) || (number && text[i] === '.' && text[i + 1] !== '.'))) i++;
      out.push({ kind: number ? 'number' : 'name', text: text.slice(start, i), start, end: i });
    } else {
      const op = ['...', '..', '==', '~=', '<=', '>=', '::'].find(o => text.startsWith(o, i)) ?? c;
      i += op.length;
      out.push({ kind: 'op', text: op, start, end: i });
    }
  }
  return out;
}
