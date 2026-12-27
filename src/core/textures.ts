import type { Resources } from './resources';
import { projectValue } from './resources';
import { all, num, parse, str } from './textproto';

/** One way to compress textures: a format of a platform in a profile. */
export interface TextureFormat {
  /** Places in the file. */
  platform: number;
  format: number;
  /** Without `OS_ID_`. Builds for any platform use GENERIC, too. */
  os: string;
  label: string;
  /** Larger textures are made smaller. */
  max: number;
}
export interface TextureProfile {
  name: string;
  formats: TextureFormat[];
}
export interface TextureProfiles {
  file: string;
  profiles: TextureProfile[];
  /** The profile that a build takes for the atlas in question. */
  match?: string;
  problem?: string;
}
export interface CompressChoice {
  file: string;
  profile: string;
  platform: number;
  format: number;
}
/** `pages`: pictures. `text`: the file with the profiles. */
export interface CompressJob extends Omit<CompressChoice, 'file'> {
  text: string;
  pages: Uint8Array[];
}
export interface CompressedPage {
  w: number;
  h: number;
  /** With all mipmaps. */
  size: number;
  png: Uint8Array;
}

/** Defold's wildcards: `**` is anything, `*` anything within a folder, and `?` one character. */
export function matchesPath(path: string, pattern: string): boolean {
  const source = pattern.replace(/\*\*\/?|[\s\S]/g, c => (c.startsWith('**') ? '.*' : c === '*' ? '[^/]*' : c === '?' ? '[^/]' : c.replace(/[\\^$.|+()[\]{}]/, '\\$&')));
  return new RegExp(`^${source}$`).test(path);
}

export function readProfiles(file: string, text: string, resource: string): TextureProfiles {
  const root = parse(text);
  const profiles = all(root, 'profiles').map(p => ({
    name: str(p.msg, 'name'),
    formats: all(p.msg, 'platforms').flatMap((t, platform) => all(t.msg, 'formats').map((f, format): TextureFormat => {
      const compressor = str(f.msg, 'compressor');
      // Files from before there were compressors.
      const old = [str(f.msg, 'compression_type').replace('COMPRESSION_TYPE_', ''), str(f.msg, 'compression_level')];
      const how = compressor ? [compressor, str(f.msg, 'compressor_preset')] : old;
      return {
        platform, format, os: str(t.msg, 'os', 'OS_ID_GENERIC').replace('OS_ID_', ''),
        label: [str(f.msg, 'format').replace('TEXTURE_FORMAT_', ''), ...how.filter((s, i) => s && s !== 'DEFAULT' && s.toUpperCase() !== how[i - 1]?.toUpperCase())].join(' · '),
        max: num(t.msg, 'max_texture_size'),
      };
    })),
  }));
  const names = new Set(profiles.map(p => p.name));
  const match = all(root, 'path_settings').find(s => matchesPath(resource, str(s.msg, 'path')) && names.has(str(s.msg, 'profile')));
  return { file, profiles, ...(match && { match: str(match.msg, 'profile') }) };
}

/** All profiles of a project. First comes the file that builds use. */
export async function listProfiles(res: Resources, resource: string): Promise<TextureProfiles[]> {
  const used = (await projectValue(res, 'graphics', 'texture_profiles')) || '/builtins/graphics/default.texture_profiles';
  const files = (await res.source.list?.(['texture_profiles'])) ?? [];
  return Promise.all([used, ...files.filter(f => f !== used)].map(async file => {
    try {
      const text = await res.source.readText(file);
      if (text === undefined) throw new Error('File not found');
      return readProfiles(file, text, resource);
    } catch (e) {
      return { file, profiles: [], problem: `${file}: ${(e as Error).message}` };
    }
  }));
}

/** What a build for a platform writes: its own formats, and those for all. */
export const formatsFor = (p: TextureProfile, os: string) => p.formats.filter(f => f.os === 'GENERIC' || f.os === os);

/** Reads what `AtlasBridge.java` writes. */
export function readCompressed(bytes: Uint8Array): CompressedPage[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const int = () => view.getInt32((at += 4) - 4);
  return Array.from({ length: int() }, () => {
    const [w, h, size, length] = [int(), int(), int(), int()];
    return { w, h, size, png: bytes.subarray(at, (at += length)) };
  });
}
