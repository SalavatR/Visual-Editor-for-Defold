// What the game and the builder print: finds the places in files that it names.

export interface Place {
  /** Where it is in the text. */
  start: number;
  end: number;
  path: string;
  /** From 1. */
  line: number;
}

/** Such as `main/hero.script:12`. */
export function places(text: string): Place[] {
  const out: Place[] = [];
  // An address like http://phone.local:8001 is no file.
  for (const m of text.matchAll(/[a-z]+:\/\/\S+|((?:[\p{L}\p{N}_@.-]*\/)*[\p{L}\p{N}_@.-]+\.[a-z_]+):(\d+)(?!\w)/giu)) {
    if (m[1] && Number(m[2]) > 0) out.push({ start: m.index!, end: m.index! + m[0].length, path: m[1], line: Number(m[2]) });
  }
  return out;
}

/** Lua cuts the start of long paths off: `...els/forest/enemies/boss.script`. Undefined when several files could be meant. */
export function uncut(path: string, files: string[]): string | undefined {
  const tail = path.replace(/^\.{3}/, '');
  if (tail === path) return undefined;
  const found = files.filter(f => f.endsWith(tail));
  return found.length === 1 ? found[0] : undefined;
}
