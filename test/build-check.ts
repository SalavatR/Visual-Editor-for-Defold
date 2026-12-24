// Edits the fixture with the same code as the editor, then lets Defold build and run the result.
//   node dist/test/build-check.js <fixture dir>
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ops from '../src/core/sceneOps';
import { EMBEDDABLE, ROOT_TYPES } from '../src/core/schema';
import { applyOp, Path } from '../src/core/edit';
import * as atlas from '../src/core/atlas';
import * as fx from '../src/core/particles';
import * as gui from '../src/core/guiOps';
import { flatten } from '../src/core/gui';
import { Resources } from '../src/core/resources';
import { all, parse } from '../src/core/textproto';
import * as tiles from '../src/core/tiles';
import { ProjectSource } from '../src/host/project';
import { affected } from '../src/host/references';
import { Builder, Game } from '../src/host/build';
import { findDefold } from '../src/host/defold';

const root = process.argv[2];
const file = join(root, 'main/main.collection');
const T = ROOT_TYPES.collection;
let text = readFileSync(file, 'utf8');
text = ops.setScriptProperty(text, T, ['instances', 0], 'script', { id: 'speed', type: 'PROPERTY_TYPE_NUMBER' }, '42.0');
text = applyOp(text, T, { op: 'set', path: ['instances', 0], names: ['position', 'x'], value: 100.5 });
text = ops.add(text, T, ['instances', 0], { what: 'go' }).text;
const target: Path = ['embedded_instances', 0, 'data', 0, '@'];
// These need assets the fixture does not have.
const skip = ['spinemodel', 'factory', 'collectionfactory', 'collectionproxy', 'sound', 'mesh', 'sprite', 'model'];
for (const type of Object.keys(EMBEDDABLE).filter(t => !skip.includes(t))) text = ops.add(text, T, target, { what: 'component', type }).text;
const shapes = text.split('\n').findIndex(l => l.includes('collisionobject')) >= 0;
assert.ok(shapes);
for (const kind of ['box', 'sphere'] as const) text = ops.addShape(text, T, [...target, 'embedded_components', 1], kind);
text = ops.paste(text, T, null, ops.copy(text, T, [['instances', 0]])).text;
// A GUI made with the editor: template with an override, text, a clipping node, a layout.
const hud = join(root, 'main/hud.gui');
let page = readFileSync(hud, 'utf8');
page = gui.add(page, 'template', '/main/button.gui', 'panel').text;
page = gui.add(page, 'text', undefined, 'panel').text;
page = gui.add(page, 'pie', undefined, 'panel').text;
page = gui.addLayout(gui.rename(page, 'text', 'title'), 'Landscape');
const change = async (id: string, names: string[], value: string | number, layout = '') => {
  const res = new Resources(new ProjectSource(root));
  page = gui.edit(page, layout, await flatten(res, parse(page), layout, '/main/hud.gui'), [{ op: 'set', path: ['node', id], names, value }]);
};
const prepare = async () => {
  await change('button/icon', ['position', 'y'], 33);
  await change('title', ['text'], 'from the editor');
  await change('pie', ['clipping_mode'], 'CLIPPING_MODE_STENCIL');
  await change('panel', ['size', 'x'], 300, 'Landscape');
  page = gui.paste(page, gui.copy(page, [['node', 'button']])).text;
  writeFileSync(hud, page);
};
// A particle effect made with the editor, in the scene and in the GUI.
let effect = '';
for (const shape of ['CIRCLE', '2DCONE', 'BOX', 'SPHERE', 'CONE']) effect = fx.addEmitter(effect, 'EMITTER_TYPE_' + shape, [10, 0]).text;
for (const kind of ['ACCELERATION', 'DRAG', 'RADIAL', 'VORTEX']) effect = fx.addModifier(effect, kind === 'DRAG' ? [] : ['emitters', 0], 'MODIFIER_TYPE_' + kind).text;
effect = fx.setCurve(effect, ['emitters', 1], 'properties', 'EMITTER_KEY_PARTICLE_SIZE', [[0, 5, 1, 0], [0.5, 20, 1, 0], [1, 5, 1, 0]], 3);
effect = fx.moveItem(fx.moveModifier(effect, ['emitters', 0, 'modifiers', 0], ['emitters', 2]).text, ['emitters', 0], 1).text;
effect = fx.pasteItems(effect, fx.copyItems(effect, [['emitters', 1]]), undefined).text;
writeFileSync(join(root, 'main/fx.particlefx'), effect);
page = gui.add(page, 'particlefx', '/main/fx.particlefx', 'panel').text;
text = ops.add(text, T, target, { what: 'componentFile', resource: '/main/fx.particlefx' }).text;
text = ops.add(text, T, target, { what: 'componentFile', resource: '/main/hud.gui' }).text;
// Tiles painted with the editor, with collision groups, animations and turned cells.
copyFileSync(join(root, 'main/hero.png'), join(root, 'main/tiles.png'));
let source = 'image: "/main/tiles.png"\ntile_width: 32\ntile_height: 32\ncollision: "/main/tiles.png"\n';
source = tiles.addTileAnimation(tiles.setGroup(source, [0, 2], 'wall'), 1, 3);
writeFileSync(join(root, 'main/tiles.tilesource'), source);
let map = tiles.paint('tile_set: "/main/tiles.tilesource"\nlayers {\n  id: "ground"\n  z: 0.0\n}\n', 0, [0, 0, 1, 0, 1, 0, 2, 5, -2, 3, 3, 2, 5, 5, 0, 0]);
map = tiles.paint(map, 0, [5, 5, -1, 0, 1, 1, 3, 7]);
writeFileSync(join(root, 'main/map.tilemap'), map);
writeFileSync(join(root, 'main/wall.collisionobject'), 'collision_shape: "/main/map.tilemap"\ntype: COLLISION_OBJECT_TYPE_STATIC\nmass: 0.0\nfriction: 0.1\nrestitution: 0.5\ngroup: "wall"\n');
writeFileSync(join(root, 'main/tiles.script'), `function init(self)
  local at = function(x, y) return tilemap.get_tile("#map", "ground", x, y) end
  local x, y, w, h = tilemap.get_bounds("#map")
  print("TILES", at(1, 1), at(2, 1), at(2, 2), at(-1, 4), at(1, 4), x, y, w, h)
end
`);
const tileObject = ops.add(text, T, null, { what: 'go' });
text = tileObject.text;
const holder: Path = ['embedded_instances', all(parse(text), 'embedded_instances').length - 1, 'data', 0, '@'];
for (const resource of ['/main/map.tilemap', '/main/wall.collisionobject', '/main/tiles.script']) text = ops.add(text, T, holder, { what: 'componentFile', resource }).text;
// The same object two collections deep, with a property set from the outermost one.
const nest = (id: string, inner: string) => `name: "${id}"\ncollection_instances {\n  id: "${id}"\n  collection: "${inner}"\n}\n`;
writeFileSync(join(root, 'main/inner.collection'), 'name: "inner"\ninstances {\n  id: "hero"\n  prototype: "/main/hero.go"\n}\ninstances {\n  id: "other"\n  prototype: "/main/hero.go"\n}\n');
writeFileSync(join(root, 'main/middle.collection'), nest('in', '/main/inner.collection'));
text = ops.add(text, T, null, { what: 'collectionFile', resource: '/main/middle.collection' }, [7, 0]).text;
text = ops.setScriptProperty(text, T, ['collection_instances', 0], 'script', { id: 'speed', type: 'PROPERTY_TYPE_NUMBER' }, '77.0', 'in/hero');
writeFileSync(file, text);

// An atlas made with the editor; the sprite plays its new animation.
copyFileSync(join(root, 'main/hero.png'), join(root, 'main/hero_blink.png'));
let sheet = atlas.addImages(readFileSync(join(root, 'main/main.atlas'), 'utf8'), ['/main/hero_blink.png']).text;
const animation = atlas.addAnimation(sheet, [['images', 0], ['images', 1]]);
sheet = atlas.moveFrames(animation.text, ['animations', 0], [0], 2).text;
for (const [path, name, value] of [[['animations', 0], 'flip_horizontal', true], [['animations', 0], 'playback', 'PLAYBACK_LOOP_PINGPONG'], [['animations', 0, 'images', 0], 'pivot_y', 0]] as const) sheet = applyOp(sheet, ROOT_TYPES.atlas, { op: 'set', path: [...path], names: [name], value });
writeFileSync(join(root, 'main/main.atlas'), sheet);
const hero = join(root, 'main/hero.go');
writeFileSync(hero, readFileSync(hero, 'utf8').replace('default_animation: \\"hero\\"', `default_animation: \\"${animation.key.slice(2)}\\"`));
assert.ok(readFileSync(hero, 'utf8').includes(animation.key.slice(2)) && animation.key !== 'a:hero');

/** Changes files while the game runs and waits for what the game prints. */
async function reloads(running: Game) {
  const source = new ProjectSource(root);
  const wait = async (what: RegExp) => {
    for (let i = 0; i < 60 && !what.test(log); i++) await new Promise(r => setTimeout(r, 100));
    assert.match(log, what);
  };
  const change = async (path: string, edit: ((s: string) => string) | undefined, expected: string[]) => {
    const f = join(root, path);
    if (edit) writeFileSync(f, edit(readFileSync(f, 'utf8')));
    const start = Date.now();
    const inputs = await affected(source, [path]);
    const result = await builder.rebuild(root, inputs);
    assert.deepEqual(result.errors, []);
    for (const e of expected) assert.ok(result.changed.includes(e), `${e} in ${result.changed}`);
    await running.reload(result.changed.filter(p => /\.\w+c$/.test(p) && p !== '/game.projectc'));
    console.log(`${path} -> ${inputs}: ${result.changed.length} outputs, ${Date.now() - start} ms`);
  };
  await change('/main/hero.script', s => s + 'function on_reload(self) print("RELOADED script", self.speed) end\n', ['/main/hero.scriptc']);
  await wait(/RELOADED script\s42/);
  await wait(/INFO:RESOURCE: \/main\/hero\.scriptc was successfully reloaded/);
  // An image goes into its atlas, a template into the GUI that uses it.
  copyFileSync(join(root, 'spare/other.png'), join(root, 'main/hero.png'));
  await change('/main/hero.png', undefined, ['/main/main.a.texturesetc']);
  await wait(/main\.a\.texturesetc was successfully reloaded/);
  await change('/main/button.gui', s => s.replace('  id: "icon"', '  alpha: 0.5\n  id: "icon"'), ['/main/hud.guic']);
  await wait(/hud\.guic was successfully reloaded/);
  await change('/main/hero.script', s => s, []);
  // A mistake names its line, and the next attempt works.
  const script = join(root, 'main/hero.script');
  const good = readFileSync(script, 'utf8');
  writeFileSync(script, good + 'function broken(\n');
  const failed = await builder.rebuild(root, ['/main/hero.script']);
  assert.equal(failed.errors[0]?.path, '/main/hero.script');
  assert.ok(failed.errors[0].line >= good.split('\n').length, JSON.stringify(failed.errors));
  await change('/main/hero.script', () => good.replace('RELOADED script', 'RELOADED again'), ['/main/hero.scriptc']);
  await wait(/RELOADED again/);
  assert.doesNotMatch(log, /ERROR:RESOURCE/);
  const at = log.length;
  await change('/main/main.collection', s => s.replace('100.5', '55.5'), ['/main/main.collectionc']);
  await new Promise(r => setTimeout(r, 700));
  console.log('collection:', log.slice(at).trim());
  console.log('Changes reached the running game');
}

/** Settings files on top of game.project, in their order, also when only they change. */
async function layers() {
  writeFileSync(join(root, 'game.project.one'), '[project]\ntitle = one\n[fixture]\nfrom = one\n');
  writeFileSync(join(root, 'game.project.two'), '[project]\ntitle = two\n');
  const built = async (list: string[]) => {
    const start = Date.now();
    assert.deepEqual((await builder.build(root, list)).errors, []);
    const out = readFileSync(join(root, 'build/defold-studio/game.projectc'), 'utf8');
    const value = (k: string) => new RegExp(`^${k}\\s*=\\s*(.*)$`, 'm').exec(out)?.[1];
    console.log(`settings ${list.join(' ') || 'alone'}: title ${value('title')}, ${Date.now() - start} ms`);
    return [value('title'), value('from')];
  };
  const [title] = await built([]);
  assert.deepEqual(await built(['/game.project.one', '/game.project.two']), ['two', 'one']);
  assert.deepEqual(await built(['/game.project.two', '/game.project.one']), ['one', 'one']);
  // A small build for the running game keeps them.
  assert.deepEqual((await builder.rebuild(root, ['/main/hero.script'], ['/game.project.two', '/game.project.one'])).errors, []);
  assert.match(readFileSync(join(root, 'build/defold-studio/game.projectc'), 'utf8'), /^title\s*=\s*one$/m);
  writeFileSync(join(root, 'game.project.one'), '[project]\ntitle = changed\n');
  assert.deepEqual(await built(['/game.project.one']), ['changed', undefined]);
  assert.deepEqual(await built([]), [title, undefined]);
  // Settings that change other files: textures no wider than 8 pixels.
  writeFileSync(join(root, 'small.texture_profiles'), 'path_settings {\n  path: "**"\n  profile: "Small"\n}\nprofiles {\n  name: "Small"\n  platforms {\n    os: OS_ID_GENERIC\n    formats {\n      format: TEXTURE_FORMAT_RGBA\n      compression_level: BEST\n      compression_type: COMPRESSION_TYPE_DEFAULT\n    }\n    mipmaps: false\n    max_texture_size: 8\n  }\n}\n');
  writeFileSync(join(root, 'game.project.small'), '[graphics]\ntexture_profiles = /small.texture_profiles\n');
  const texture = () => readFileSync(join(root, 'build/defold-studio/main/main.a.texturesetc')).length + ' ' + readFileSync(join(root, 'build/defold-studio/main/main.texturec')).length;
  const normal = texture();
  await built(['/game.project.small']);
  const small = texture();
  await built([]);
  console.log(`textures: ${normal} | ${small} | ${texture()}`);
  assert.notEqual(small, normal);
  assert.equal(texture(), normal);
  // Settings written in a set lie in the output folder.
  mkdirSync(join(root, 'build/defold-studio-settings'), { recursive: true });
  writeFileSync(join(root, 'build/defold-studio-settings/web-1.project'), '[project]\ntitle = written\n');
  assert.deepEqual(await built(['/game.project.two', '/build/defold-studio-settings/web-1.project']), ['written', undefined]);
  await assert.rejects(builder.build(root, ['/none.project']), /none\.project does not exist/);
}

let log = '';
const defold = findDefold(process.env.DEFOLD);
if (!defold) throw new Error('Defold is not installed');
const builder = new Builder(defold, join(root, '.cache'), join(__dirname, '../java'), s => (log += s));
let game: Game | undefined;
void (async () => {
  try {
    await prepare();
    const built = await builder.build(root);
    assert.deepEqual(built.errors, []);
    game = new Game(await builder.engine(root), root, s => (log += s));
    for (let i = 0; i < 100 && (log.match(/FIXTURE/g)?.length ?? 0) < 4; i++) await new Promise(r => setTimeout(r, 100));
    assert.match(log, /FIXTURE speed 42 at vmath\.vector3\(100\.5, 240, 0\)/);
    assert.equal(log.match(/FIXTURE/g)!.length, 4);
    assert.equal(log.match(/FIXTURE speed 77 /g)?.length, 1);
    assert.equal(log.match(/FIXTURE speed 10 /g)?.length, 1);
    assert.match(log, /GUI vmath\.vector3\(5, 33, 0\) from the editor/);
    assert.match(log, /TILES\s+2\s+3\s+4\s+4\s+0\s+-1\s+1\s+4\s+4/);
    assert.doesNotMatch(log, /ERROR:GAMESYS/);
    console.log('Defold built and ran the edited scene');
    await reloads(game);
    game.stop();
    await layers();
  } catch (e) {
    console.log(text, page, '\n----\n', log.slice(-3000));
    throw e;
  } finally {
    game?.stop();
    builder.dispose();
  }
})();
