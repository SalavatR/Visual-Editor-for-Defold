import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as atlas from '../src/core/atlas';
import { compare } from '../src/core/compare';
import { applyOps } from '../src/core/edit';
import { describe } from '../src/core/properties';
import { Resources } from '../src/core/resources';
import { ROOT_TYPES } from '../src/core/schema';
import { parse } from '../src/core/textproto';
import * as tp from '../src/core/tpatlas';
import { buildTpAtlas } from '../src/core/tpatlas';

const png = (w: number, h: number) => {
  const b = Buffer.alloc(24);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return new Uint8Array(b);
};
const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc0, 0, 11, 8, 0, 20, 0, 30, 1, 1, 1, 1, 0]);
const files: Record<string, Uint8Array> = { '/a/walk_1.png': png(10, 20), '/a/walk_2.png': png(10, 20), '/a/walk_10.png': png(12, 20), '/a/hero.png': png(64, 32), '/a/photo.jpg': jpg };
const res = () => new Resources({ readBytes: async p => files[p], readText: async () => undefined });
const read = (text: string) => atlas.buildAtlas(res(), parse(text));

const TEXT = `images {
  image: "/a/hero.png"
}
images {
  image: "/a/photo.jpg"
  pivot_y: 0.0
}
animations {
  id: "walk"
  images {
    image: "/a/walk_1.png"
  }
  images {
    image: "/a/walk_2.png"
    pivot_x: 0.25
  }
  images {
    image: "/a/walk_10.png"
  }
  playback: PLAYBACK_LOOP_FORWARD
  fps: 12
}
margin: 0
extrude_borders: 2
`;

test('an atlas is read with sizes, names and problems', async () => {
  const { atlas: a } = await read(TEXT);
  assert.deepEqual(a.images.map(i => [i.key, i.name, i.size, i.error]), [['i:/a/hero.png', 'hero', [64, 32], undefined], ['i:/a/photo.jpg', 'photo', [30, 20], undefined]]);
  assert.deepEqual(a.animations.map(i => [i.id, i.fps, i.playback, i.frames.map(f => f.key)]), [['walk', 12, 'PLAYBACK_LOOP_FORWARD', ['a:walk/0', 'a:walk/1', 'a:walk/2']]]);
  assert.deepEqual([a.files, a.page, a.pages], [5, [128, 64], 1]);
  const bad = (await read('images {\n  image: "/a/hero.png"\n}\nimages {\n  image: "/b/lost.png"\n}\nanimations {\n  id: "hero"\n}\nrename_patterns: "lost=found"\n')).atlas;
  assert.match(bad.images[0].error!, /more than once/);
  assert.match(bad.images[1].error!, /not found/i);
  assert.equal(bad.images[1].name, 'found');
  assert.match(bad.animations[0].error!, /more than once/);
});

test('the pivot of an atlas is measured from the top', async () => {
  const r = new Resources({ readBytes: async () => undefined, readText: async () => TEXT });
  assert.deepEqual((await r.frames('/x.atlas')).get('photo')!.pivot, [0.5, 1]);
});

test('images are added sorted, without doubles', () => {
  const r = atlas.addImages(TEXT, ['/a/walk_10.png', '/a/walk_2.png', '/other/hero.png']);
  assert.deepEqual([r.keys, r.skipped], [['i:/a/walk_2.png', 'i:/a/walk_10.png'], ['/other/hero.png']]);
  assert.match(r.text, /pivot_y: 0\.0\n}\nimages \{\n  image: "\/a\/walk_2.png"\n}\nimages \{\n  image: "\/a\/walk_10.png"\n}\nanimations/);
  assert.equal(atlas.removeItems(r.text, [['images', 2], ['images', 3]]), TEXT);
  assert.equal(atlas.addImages('', ['/a/hero.png']).text, 'images {\n  image: "/a/hero.png"\n}\n');
});

test('an animation is made from images and named after them', () => {
  const start = atlas.addImages('', ['/a/walk_1.png', '/a/walk_2.png', '/a/walk_10.png']).text;
  const r = atlas.addAnimation(start, [['images', 2], ['images', 0], ['images', 1]]);
  assert.equal(r.key, 'a:walk');
  assert.ok(r.text.endsWith('animations {\n  id: "walk"\n  images {\n    image: "/a/walk_1.png"\n  }\n  images {\n    image: "/a/walk_2.png"\n  }\n  images {\n    image: "/a/walk_10.png"\n  }\n}\n'), r.text);
  assert.equal(atlas.addAnimation(r.text, [['images', 0], ['images', 1]]).key, 'a:walk_3');
  assert.equal(atlas.addAnimation(TEXT, []).key, 'a:animation');
});

test('frames are moved, inserted and removed', async () => {
  const order = async (t: string) => (await read(t)).atlas.animations[0].frames.map(f => f.name);
  const walk = ['animations', 0];
  const moved = atlas.moveFrames(TEXT, walk, [0], 3);
  assert.deepEqual([await order(moved.text), moved.keys], [['walk_2', 'walk_10', 'walk_1'], ['a:walk/2']]);
  assert.equal(atlas.moveFrames(moved.text, walk, [2], 0).text, TEXT);
  assert.equal(atlas.moveFrames(TEXT, walk, [1], 1).text, TEXT);
  assert.deepEqual(await order(atlas.moveFrames(TEXT, walk, [2, 0], 1).text), ['walk_1', 'walk_10', 'walk_2']);
  // A frame brings its settings along.
  const added = atlas.addFrames(TEXT, walk, [['images', 1], '/a/hero.png'], 1);
  assert.deepEqual([await order(added.text), added.keys], [['walk_1', 'photo', 'hero', 'walk_2', 'walk_10'], ['a:walk/1', 'a:walk/2']]);
  assert.match(added.text, /    image: "\/a\/photo.jpg"\n    pivot_y: 0.0\n/);
  assert.equal(atlas.removeItems(added.text, [[...walk, 'images', 1], [...walk, 'images', 2]]), TEXT);
  assert.deepEqual((await read(atlas.removeItems(TEXT, [walk, [...walk, 'images', 0], ['images', 0]]))).atlas.files, 1);
  // Windows line endings survive.
  const crlf = TEXT.replace(/\n/g, '\r\n');
  assert.equal(atlas.moveFrames(crlf, walk, [0], 3).text, moved.text.replace(/\n/g, '\r\n'));
});

test('playback modes', () => {
  const run = (mode: string, n = 3, steps = 6) => Array.from({ length: steps }, (_, i) => atlas.frameAt('PLAYBACK_' + mode, n, i) ?? '-').join('');
  assert.deepEqual(['ONCE_FORWARD', 'ONCE_BACKWARD', 'ONCE_PINGPONG', 'LOOP_FORWARD', 'LOOP_BACKWARD', 'LOOP_PINGPONG', 'NONE'].map(m => run(m)), ['012---', '210---', '0121--', '012012', '210210', '012101', '000000']);
  assert.deepEqual([run('LOOP_PINGPONG', 1), run('LOOP_PINGPONG', 2)], ['000000', '010101']);
});

test('atlas properties: flips are switches, frames are not listed', async () => {
  const [s] = await describe(res(), parse(TEXT), ROOT_TYPES.atlas, ['animations', 0]);
  assert.deepEqual(s.fields.map(f => [f.name, f.kind]), [['id', 'string'], ['playback', 'enum'], ['fps', 'int'], ['flip_horizontal', 'bool'], ['flip_vertical', 'bool']]);
  const set = (value: boolean, t: string) => applyOps(t, ROOT_TYPES.atlas, [{ op: 'set', path: ['animations', 0], names: ['flip_horizontal'], value }]);
  assert.match(set(true, TEXT), /  fps: 12\n  flip_horizontal: 1\n}/);
  assert.equal(set(false, set(true, TEXT)), TEXT);
});

test('versions of an atlas are compared by file and animation', async () => {
  const next = atlas.addImages(atlas.removeItems(TEXT, [['images', 0], ['animations', 0, 'images', 1]]), ['/a/walk_1.png']).text;
  const { before, after } = compare((await read(TEXT)).nodes, (await read(next)).nodes);
  assert.deepEqual(before, { 'i:/a/hero.png': 'removed', 'a:walk': 'changed' });
  assert.deepEqual(after, { 'i:/a/walk_1.png': 'added', 'a:walk': 'changed' });
});

test('atlases of TexturePacker', async () => {
  const sprite = (name: string, x: number, rotated = false, more = '') => `  sprites {\n    name: "${name}"\n    trimmed: true\n    rotated: ${rotated}\n    is_solid: false\n    corner_offset {\n      x: 2\n      y: 1\n    }\n    source_rect {\n      x: 2\n      y: 1\n      width: 6\n      height: 18\n    }\n${more}    frame_rect {\n      x: ${x}\n      y: 0\n      width: ${rotated ? 18 : 6}\n      height: ${rotated ? 6 : 18}\n    }\n    untrimmed_size {\n      width: 10\n      height: 20\n    }\n  }\n`;
  const info = (x: number) => `pages {\n  name: "page.png"\n  size {\n    width: 64\n    height: 32\n  }\n${sprite('walk_1', x)}${sprite('walk_2', x + 10, true, '    pivot {\n      x: 5\n      y: 20\n    }\n')}${sprite('walk_10', x + 30)}}\n`;
  const text = 'file: "/a/page.tpinfo"\nrename_patterns: "walk=go"\nanimations {\n  id: "run"\n  images: "walk_2"\n  images: "walk_1"\n  images: "gone"\n  fps: 12\n}\n';
  const load = (tpinfo: string | undefined, source = text, page = png(64, 32)) =>
    buildTpAtlas(new Resources({ readBytes: async p => (p === '/a/page.png' ? page : undefined), readText: async p => (p === '/a/page.tpinfo' ? tpinfo : undefined) }), parse(source));
  const { atlas: a, nodes } = await load(info(0));
  assert.deepEqual(a.images.map(i => [i.key, i.name, i.size]), [['i:walk_1', 'go_1', [10, 20]], ['i:walk_2', 'go_2', [10, 20]], ['i:walk_10', 'go_10', [10, 20]]]);
  assert.deepEqual(a.images[1].pivot, [0.5, 1]);
  assert.deepEqual([a.images[1].sprite!.rect, a.images[1].sprite!.rotated, a.images[1].sprite!.trim], [[10, 0, 18, 6], true, [2, 1]]);
  assert.deepEqual([a.page, a.pages, a.problem], [[64, 32], 1, undefined]);
  assert.deepEqual(a.animations[0].frames.map(f => [f.name, !!f.error]), [['go_2', false], ['go_1', false], ['gone', true]]);
  assert.match(a.animations[0].error!, /1 of 3 frames/);
  // Packed anew, nothing but the places is different.
  assert.deepEqual(compare(nodes, (await load(info(1))).nodes).after, {});
  assert.equal((await load(info(0).replace('page.png', '/a/page.png'))).atlas.images[0].image, '/a/page.png');
  assert.match((await load(undefined)).atlas.problem!, /page\.tpinfo/);
  assert.match((await load(info(0), text, png(32, 32))).atlas.problem!, /32 × 32.*64 × 32/);

  // Edits touch only the lines they are about, and can be taken back.
  const run = ['animations', 0];
  assert.deepEqual(tp.frameNames(tp.moveFrames(text, run, [2], 0).text, run), ['gone', 'walk_2', 'walk_1']);
  assert.deepEqual(tp.moveFrames(text, run, [0], 3).keys, ['a:run/2']);
  const more = tp.addFrames(text, run, ['walk_10'], 1);
  assert.deepEqual(tp.frameNames(more.text, run), ['walk_2', 'walk_10', 'walk_1', 'gone']);
  assert.equal(tp.removeItems(more.text, [[...run, 'images', 1]]), text);
  assert.equal(tp.addFrames(text, run, ['walk_10']).text, text.replace('  images: "gone"\n', '  images: "gone"\n  images: "walk_10"\n'));
  const added = tp.addAnimation(text, ['walk_10', 'walk_2'], ['walk']);
  assert.equal(added.key, 'a:walk_1');
  assert.equal(added.text, text + 'animations {\n  id: "walk_1"\n  images: "walk_2"\n  images: "walk_10"\n}\n');
  assert.equal(tp.removeItems(added.text, [['animations', 1]]), text);
  assert.throws(() => tp.removeItems(text, [['sprites', 0]]), /TexturePacker/);
  assert.equal(applyOps(text, ROOT_TYPES.tpatlas, [{ op: 'set', path: run, names: ['fps'], value: 30 }]), text.replace('  fps: 12\n', ''));
});
