// Dependencies in game.project are addresses of archives. The usual hosts put the version into the address.
export interface Library {
  /** The repository, without anything secret. */
  repository: string;
  /** Where people read what is new. */
  page: string;
  /** The tag, branch or commit in the address. */
  ref: string;
  /** The same address for another tag; undefined when it cannot be known, as for files of a release. */
  withTag?: (tag: string) => string;
}
export interface LibraryVersion {
  /** Set when the address names a version. */
  current?: string;
  /** What the address names instead of a version. */
  fixed?: 'commit' | 'branch';
  latest?: string;
  /** The address of the latest version, when it is newer. */
  next?: string;
  /** The first number went up: something may work differently. */
  major?: boolean;
  /** Newer, but the address has to be changed by hand. */
  newer?: boolean;
  page?: string;
  error?: string;
}

export function parseLibrary(address: string): Library | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (!/^https?:$/.test(url.protocol)) return undefined;
  const { origin, pathname } = url;
  // Only the path changes, what follows stays as it was written.
  const at = address.indexOf(pathname, address.indexOf('//') + 2);
  const swap = (path: string) => address.slice(0, at) + path + address.slice(at + pathname.length);
  const tagged = (tag: string) => tag.split('/').map(encodeURIComponent).join('/');
  const read = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

  let m = /^(\/.+?)\/-\/archive\/(.+)\/([^/]+)\.zip$/.exec(pathname);
  if (m) {
    const name = m[1].replace(/^.*\//, '');
    const base = m[1];
    return { repository: `${origin}${base}`, page: `${origin}${base}/-/tags`, ref: read(m[2]), withTag: tag => swap(`${base}/-/archive/${tagged(tag)}/${name}-${encodeURIComponent(tag.replace(/\//g, '-'))}.zip`) };
  }
  m = /^(\/[^/]+\/[^/]+)\/archive\/(refs\/tags\/|refs\/heads\/)?(.+)\.zip$/.exec(pathname);
  if (m) {
    const [, base, kind] = m;
    return { repository: origin + base, page: `${origin}${base}/releases`, ref: read(m[3]), withTag: tag => swap(`${base}/archive/${kind ? 'refs/tags/' : ''}${tagged(tag)}.zip`) };
  }
  m = /^(\/[^/]+\/[^/]+)\/releases\/download\/([^/]+)\/[^/]+$/.exec(pathname);
  if (m) return { repository: origin + m[1], page: `${origin}${m[1]}/releases`, ref: read(m[2]) };
  m = /^(\/[^/]+\/[^/]+)\/get\/(.+)\.zip$/.exec(pathname);
  if (m) {
    const base = m[1];
    return { repository: origin + base, page: `${origin}${base}/downloads/?tab=tags`, ref: read(m[2]), withTag: tag => swap(`${base}/get/${tagged(tag)}.zip`) };
  }
  return undefined;
}

interface Version {
  prefix: string;
  numbers: number[];
  suffix: string;
}
function version(tag: string): Version | undefined {
  const m = /^(.*?)(\d+(?:\.\d+)*)(.*)$/.exec(tag);
  return m ? { prefix: m[1].replace(/v$/i, ''), numbers: m[2].split('.').map(Number), suffix: m[3] } : undefined;
}
function order(a: Version, b: Version): number {
  for (let i = 0; i < Math.max(a.numbers.length, b.numbers.length); i++) {
    const d = (a.numbers[i] ?? 0) - (b.numbers[i] ?? 0);
    if (d) return d;
  }
  // 2.0 comes after 2.0-beta.
  if (!a.suffix !== !b.suffix) return a.suffix ? -1 : 1;
  return a.suffix.localeCompare(b.suffix, undefined, { numeric: true });
}
/** The highest version among tags that are named the same way as `like`. Unfinished versions count only for those who use one. */
export function newest(tags: string[], like?: string): string | undefined {
  const own = like === undefined ? undefined : version(like);
  let best: { tag: string; v: Version } | undefined;
  for (const tag of tags) {
    const v = version(tag);
    if (!v || (v.suffix && !own?.suffix) || v.prefix !== (own?.prefix ?? '')) continue;
    // Dates are not versions, unless this one is a date too.
    if (v.numbers[0] >= 1000 && !(own && own.numbers[0] >= 1000)) continue;
    if (!best || order(v, best.v) > 0) best = { tag, v };
  }
  return best?.tag;
}

/** Compares an address with the tags of its repository: names and the commits they stand for. */
export function compareVersion(library: Library, tags: Map<string, string>): LibraryVersion {
  const { ref, page, withTag } = library;
  const commit = /^[0-9a-f]{7,40}$/i.test(ref) && !tags.has(ref);
  const current = tags.has(ref) ? ref : commit ? [...tags].find(([, id]) => id.startsWith(ref.toLowerCase()))?.[0] : undefined;
  const latest = newest([...tags.keys()], current);
  if (current === undefined) return { fixed: commit ? 'commit' : 'branch', latest, page };
  const [now, then] = [version(current), latest === undefined ? undefined : version(latest)];
  if (!now || !then || order(then, now) <= 0) return { current, latest: current, page };
  return { current, latest, page, ...(withTag ? { next: withTag(latest!) } : { newer: true }), ...(then.numbers[0] !== now.numbers[0] && { major: true }) };
}
