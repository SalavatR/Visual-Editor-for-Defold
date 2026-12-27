import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Resources } from '../src/core/resources';
import { formatsFor, listProfiles, matchesPath, readCompressed, readProfiles } from '../src/core/textures';

const FILE = `path_settings {
  path: "/**/*preloader.atlas"
  profile: "sharp"
}
path_settings {
  path: "**"
  profile: "small"
}
profiles {
  name: "small"
  platforms {
    os: OS_ID_GENERIC
    formats {
      format: TEXTURE_FORMAT_RGBA
      compressor: "BasisU"
      compressor_preset: "BASISU_HIGH"
    }
    formats {
      format: TEXTURE_FORMAT_RGBA_16BPP
      compressor: "Uncompressed"
      compressor_preset: "UNCOMPRESSED"
    }
    mipmaps: false
  }
  platforms {
    os: OS_ID_IOS
    formats {
      format: TEXTURE_FORMAT_RGBA_ASTC_6X6
      compressor: "ASTC"
      compressor_preset: "ASTC_QUALITY_60"
    }
    mipmaps: false
    max_texture_size: 2048
  }
}
profiles {
  name: "sharp"
  platforms {
    os: OS_ID_GENERIC
    formats {
      format: TEXTURE_FORMAT_RGBA
      compression_level: BEST
    }
    mipmaps: false
  }
}
`;

test('wildcards of texture profiles', () => {
  assert.ok(matchesPath('/a/b/c.atlas', '**'));
  assert.ok(matchesPath('/a/b/c.atlas', '/**/*.atlas'));
  assert.ok(matchesPath('/c.atlas', '/**/*.atlas'));
  assert.ok(matchesPath('/a/c.atlas', '/a/?.atlas'));
  assert.ok(!matchesPath('/a/b/c.atlas', '/a/*.atlas'));
  assert.ok(!matchesPath('/a/cxatlas', '/a/c.atlas'));
});

test('profiles of a file, and the one for an atlas', () => {
  const a = readProfiles('/x.texture_profiles', FILE, '/ui/preloader.atlas');
  assert.equal(a.match, 'sharp');
  assert.deepEqual(a.profiles[1].formats.map(f => f.label), ['RGBA · BEST']);
  const b = readProfiles('/x.texture_profiles', FILE, '/ui/other.atlas');
  assert.equal(b.match, 'small');
  const [small] = b.profiles;
  assert.deepEqual(formatsFor(small, 'ANDROID').map(f => [f.platform, f.format, f.label]), [[0, 0, 'RGBA · BasisU · BASISU_HIGH'], [0, 1, 'RGBA_16BPP · Uncompressed']]);
  assert.deepEqual(formatsFor(small, 'IOS').map(f => f.label).slice(2), ['RGBA_ASTC_6X6 · ASTC · ASTC_QUALITY_60']);
  assert.equal(small.formats[2].max, 2048);
});

test('the file of the project comes first, and a broken one is told', async () => {
  const files: Record<string, string> = { '/game.project': '[graphics]\ntexture_profiles = /b.texture_profiles\n', '/a.texture_profiles': 'profiles {', '/b.texture_profiles': FILE };
  const source = { readText: async (p: string) => files[p], readBytes: async () => undefined, list: async () => ['/a.texture_profiles', '/b.texture_profiles'] };
  const res = { source, derived: (_: string, make: () => unknown) => make() } as unknown as Resources;
  const list = await listProfiles(res, '/main/x.atlas');
  assert.deepEqual(list.map(f => [f.file, f.match, !!f.problem]), [['/b.texture_profiles', 'small', false], ['/a.texture_profiles', undefined, true]]);
});

test('the compressed pages', () => {
  const b = Buffer.alloc(4 * 5 + 3);
  [1, 64, 32, 4096, 3].forEach((n, i) => b.writeInt32BE(n, i * 4));
  b.set([7, 8, 9], 20);
  assert.deepEqual(readCompressed(b).map(p => ({ ...p, png: [...p.png] })), [{ w: 64, h: 32, size: 4096, png: [7, 8, 9] }]);
});
