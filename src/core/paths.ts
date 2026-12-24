/** One spelling for all paths to a file. Upper and lower case are the same file on most systems. */
export function plainPath(path: string): string {
  const out: string[] = [];
  for (const part of path.toLowerCase().split('/')) {
    if (part === '..') out.pop();
    else if (part && part !== '.') out.push(part);
  }
  return '/' + out.join('/');
}

/** Files that changed on disk; without a list, any file may have. */
export class Changed {
  private paths?: Set<string>;
  constructor(paths?: string[]) {
    this.paths = paths && new Set(paths.map(plainPath));
  }
  /** Whether something kept under this key is out of date. A key is a path, maybe with more after a `#` or `|`. */
  has(key: string): boolean {
    if (!this.paths) return true;
    const k = plainPath(key);
    for (let i = 1; i < k.length; i++) if ('#|/'.includes(k[i]) && this.paths.has(k.slice(0, i))) return true;
    return this.paths.has(k);
  }
  /** Whether a file of one of these types changed. */
  any(...exts: string[]): boolean {
    return !this.paths || [...this.paths].some(p => exts.includes(p.slice(p.lastIndexOf('.') + 1)));
  }
}
