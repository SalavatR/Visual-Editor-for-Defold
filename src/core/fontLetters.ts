// Which letters a font can draw.
import { bool, parse, str } from './textproto';

/** Letters of a TrueType or OpenType file. Those that are listed but have no picture do not count. */
export function lettersOfTtf(data: Uint8Array): Set<number> | undefined {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const out = new Set<number>();
  try {
    // A collection holds several fonts; Defold takes the first.
    const base = v.getUint32(0) === 0x74746366 ? v.getUint32(12) : 0;
    const tables = new Map<string, number>();
    for (let i = 0; i < v.getUint16(base + 4); i++) {
      const at = base + 12 + i * 16;
      tables.set(String.fromCharCode(...data.subarray(at, at + 4)), v.getUint32(at + 8));
    }
    const cmap = tables.get('cmap');
    if (cmap === undefined) return undefined;

    const [head, loca, maxp] = ['head', 'loca', 'maxp'].map(t => tables.get(t));
    const glyphs = maxp === undefined ? 0 : v.getUint16(maxp + 4);
    const empty = (g: number): boolean => {
      if (g >= glyphs) return true;
      if (head === undefined || loca === undefined || !tables.has('glyf')) return false;
      return v.getInt16(head + 50) ? v.getUint32(loca + g * 4) === v.getUint32(loca + g * 4 + 4) : v.getUint16(loca + g * 2) === v.getUint16(loca + g * 2 + 2);
    };
    const add = (c: number, g: number) => {
      if (g && (!empty(g) || /[\s\p{Default_Ignorable_Code_Point}]/u.test(String.fromCodePoint(c)))) out.add(c);
    };

    let best = -1;
    let rank = -1;
    for (let i = 0; i < v.getUint16(cmap + 2); i++) {
      const at = cmap + 4 + i * 8;
      const [platform, encoding] = [v.getUint16(at), v.getUint16(at + 2)];
      const r = platform === 3 && encoding === 10 ? 4 : platform === 0 && encoding >= 4 && encoding < 5 ? 3 : platform === 3 && encoding === 1 ? 2 : platform === 0 && encoding < 4 ? 1 : -1;
      if (r > rank) [rank, best] = [r, cmap + v.getUint32(at + 4)];
    }
    if (best < 0) return undefined;
    const format = v.getUint16(best);
    if (format === 4) {
      const n = v.getUint16(best + 6) / 2;
      const [ends, starts] = [best + 14, best + 16 + n * 2];
      const [deltas, offsets] = [starts + n * 2, starts + n * 4];
      for (let i = 0; i < n; i++) {
        const [start, end] = [v.getUint16(starts + i * 2), v.getUint16(ends + i * 2)];
        const [delta, offset] = [v.getUint16(deltas + i * 2), v.getUint16(offsets + i * 2)];
        for (let c = start; c <= end && c < 0xffff; c++) {
          const g = offset ? v.getUint16(offsets + i * 2 + offset + (c - start) * 2) : c;
          add(c, offset && !g ? 0 : (g + delta) & 0xffff);
        }
      }
    } else if (format === 12) {
      for (let i = 0; i < v.getUint32(best + 12); i++) {
        const at = best + 16 + i * 12;
        const [start, end, g] = [v.getUint32(at), Math.min(v.getUint32(at + 4), 0x10ffff), v.getUint32(at + 8)];
        for (let c = start; c <= end; c++) add(c, g + c - start);
      }
    } else if (format === 6) {
      const first = v.getUint16(best + 6);
      for (let i = 0; i < v.getUint16(best + 8); i++) add(first + i, v.getUint16(best + 10 + i * 2));
    } else return undefined;
    return out;
  } catch {
    return undefined;
  }
}

/** Letters of a bitmap font in the text format of BMFont. */
export function lettersOfFnt(text: string): Set<number> {
  return new Set([...text.matchAll(/^\s*char\s+id=(\d+)/gm)].map(m => Number(m[1])));
}

/** The font file behind a `.font`, and the letters that are built into the game; undefined for all of the file. */
export function readFontFile(text: string): { file: string; only?: Set<number> } {
  const m = parse(text);
  const file = str(m, 'font');
  if (bool(m, 'all_chars') || bool(m, 'runtime')) return { file };
  const ascii = String.fromCharCode(...Array.from({ length: 95 }, (_, i) => i + 32));
  const only = new Set<number>();
  for (const c of (str(m, 'characters') || ascii) + str(m, 'extra_characters')) only.add(c.codePointAt(0)!);
  return { file, only };
}

/** Letters of a text that the game draws, without marks such as <color=…> and signs that are never seen. */
export function lettersIn(text: string): string[] {
  return [...new Set(text.replace(/<\/?[a-zA-Z][^<>]*>/g, ''))].filter(c => !/[\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(c));
}
