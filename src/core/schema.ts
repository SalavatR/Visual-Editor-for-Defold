import data from '../../resources/schema.json';

export interface FieldDef {
  name: string;
  num: number;
  type: string;
  ref?: string;
  repeated?: boolean;
  required?: boolean;
  default?: string | number | boolean;
  /** The value is a project path such as `/main/hero.atlas`. */
  resource?: boolean;
  /** Written by the build, never by an editor. */
  runtime?: boolean;
}

export interface Schema {
  messages: Record<string, FieldDef[]>;
  enums: Record<string, [string, string][]>;
}
/** All types that protobuf has. A field of any other type would be written as a number. */
const TYPES = new Set(['double', 'float', 'int32', 'int64', 'uint32', 'uint64', 'sint32', 'sint64', 'fixed32', 'fixed64', 'sfixed32', 'sfixed64', 'bool', 'string', 'bytes', 'enum', 'message', 'group']);
export function isSchema(data: unknown): data is Schema {
  const s = data as Schema | undefined;
  return !!s?.messages?.['dmGuiDDF.NodeDesc']?.length && !!s.messages['dmGameObjectDDF.CollectionDesc']?.length && !!s.enums
    && Object.values(s.messages).every(fields => fields.every(f => TYPES.has(f.type)));
}
const bundled = data as unknown as Schema;
const messages: Schema['messages'] = {};
const enums: Schema['enums'] = {};
/** The version whose fields are in use, when it is not the list that comes with the extension. */
let version = '';

/** Goes on with the fields of an installed Defold, or with the ones that come with the extension. */
export function useSchema(installed?: Schema, of = '') {
  for (const all of [messages, enums]) for (const k of Object.keys(all)) delete all[k];
  Object.assign(messages, bundled.messages, installed?.messages);
  Object.assign(enums, bundled.enums, installed?.enums);
  version = installed ? of : '';
  addExtensions();
}
export const schemaVersion = () => version;

/** Extensions ship their own formats, separate from the engine. */
function addExtensions() {
  // The Spine extension.
  enums['Spine.BlendMode'] = enums['dmGameSystemDDF.SpriteDesc.BlendMode'];
  messages['Spine.SpineSceneDesc'] = [
    { name: 'spine_json', num: 1, type: 'string', default: '', required: true, resource: true },
    { name: 'atlas', num: 2, type: 'string', default: '', required: true, resource: true },
  ];
  messages['Spine.SpineModelDesc'] = [
    { name: 'spine_scene', num: 1, type: 'string', default: '', required: true, resource: true },
    { name: 'default_animation', num: 2, type: 'string', default: '', required: true },
    { name: 'skin', num: 3, type: 'string', default: '', required: true },
    { name: 'blend_mode', num: 4, type: 'enum', ref: 'Spine.BlendMode', default: 'BLEND_MODE_ALPHA' },
    { name: 'material', num: 5, type: 'string', default: '', resource: true },
    { name: 'create_go_bones', num: 6, type: 'bool', default: false },
    { name: 'playback_rate', num: 7, type: 'float', default: 1 },
    { name: 'offset', num: 8, type: 'float', default: 0 },
  ];

  // The TexturePacker extension.
  messages['TexturePacker.AtlasDesc'] = [
    { name: 'file', num: 1, type: 'string', default: '', required: true, resource: true },
    { name: 'rename_patterns', num: 2, type: 'string', default: '' },
    { name: 'animations', num: 3, type: 'message', repeated: true, ref: 'TexturePacker.AtlasAnimation' },
    { name: 'is_paged_atlas', num: 4, type: 'bool', default: false },
  ];
  messages['TexturePacker.AtlasAnimation'] = messages['dmGameSystemDDF.AtlasAnimation'].map(f => (f.name === 'images' ? { name: 'images', num: 2, type: 'string', repeated: true } : f));
}
useSchema();

/** Resource extension -> root message. */
export const ROOT_TYPES: Record<string, string> = {
  collection: 'dmGameObjectDDF.CollectionDesc',
  go: 'dmGameObjectDDF.PrototypeDesc',
  atlas: 'dmGameSystemDDF.Atlas',
  tpatlas: 'TexturePacker.AtlasDesc',
  tilesource: 'dmGameSystemDDF.TileSet',
  tilemap: 'dmGameSystemDDF.TileGrid',
  tilegrid: 'dmGameSystemDDF.TileGrid',
  sprite: 'dmGameSystemDDF.SpriteDesc',
  label: 'dmGameSystemDDF.LabelDesc',
  factory: 'dmGameSystemDDF.FactoryDesc',
  collectionfactory: 'dmGameSystemDDF.CollectionFactoryDesc',
  collectionproxy: 'dmCollectionProxyDDF.CollectionProxyDesc',
  collisionobject: 'dmPhysicsDDF.CollisionObjectDesc',
  sound: 'dmSoundDDF.SoundDesc',
  camera: 'dmGamesysDDF.CameraDesc',
  model: 'dmModelDDF.ModelDesc',
  mesh: 'dmMeshDDF.MeshDesc',
  cubemap: 'dmGraphics.Cubemap',
  material: 'dmRenderDDF.MaterialDesc',
  font: 'dmRenderDDF.FontDesc',
  particlefx: 'dmParticleDDF.ParticleFX',
  input_binding: 'dmInputDDF.InputBinding',
  render: 'dmRenderDDF.RenderPrototypeDesc',
  render_target: 'dmRenderDDF.RenderTargetDesc',
  display_profiles: 'dmRenderDDF.DisplayProfiles',
  texture_profiles: 'dmGraphics.TextureProfiles',
  gui: 'dmGuiDDF.SceneDesc',
  spinemodel: 'Spine.SpineModelDesc',
  spinescene: 'Spine.SpineSceneDesc',
};

/** Component types that can be stored inline in a game object, with initial data. */
export const EMBEDDABLE: Record<string, string> = {
  sprite: 'default_animation: ""\nmaterial: "/builtins/materials/sprite.material"\n',
  label:
    'size {\n  x: 128.0\n  y: 32.0\n}\ntext: "Label"\nfont: "/builtins/fonts/default.font"\nmaterial: "/builtins/fonts/label-df.material"\n',
  collisionobject:
    'type: COLLISION_OBJECT_TYPE_DYNAMIC\nmass: 1.0\nfriction: 0.1\nrestitution: 0.5\ngroup: "default"\nmask: "default"\n',
  factory: 'prototype: ""\n',
  collectionfactory: 'prototype: ""\n',
  collectionproxy: 'collection: ""\n',
  sound: 'sound: ""\n',
  camera: 'aspect_ratio: 1.0\nfov: 0.7854\nnear_z: 0.1\nfar_z: 1000.0\n',
  model: 'mesh: "/builtins/assets/gltf/cube.gltf"\nname: "{{NAME}}"\n',
  mesh: 'material: ""\nvertices: ""\n',
  spinemodel: 'spine_scene: ""\ndefault_animation: ""\nskin: ""\n',
};

/** Component file extensions that can be referenced from a game object. */
export const COMPONENT_EXTS = [
  'script', 'gui', 'sprite', 'label', 'collisionobject', 'factory', 'collectionfactory', 'collectionproxy', 'sound', 'camera',
  'model', 'mesh', 'tilemap', 'tilegrid', 'particlefx', 'spinemodel', 'rivemodel',
  'ambient_light', 'directional_light', 'point_light', 'spot_light',
];

const IMAGES = ['png', 'jpg', 'jpeg', 'webp'];
const TEXTURES = ['atlas', 'tilesource', 'tpatlas', 'render_target', 'cubemap', ...IMAGES];
const MODELS = ['gltf', 'glb'];
/** Which file types make sense for a resource field. Keyed by `Message.field`, then by field name. */
const RESOURCE_EXTS: Record<string, string[]> = {
  'dmGameObjectDDF.ComponentDesc.component': COMPONENT_EXTS,
  'dmGameSystemDDF.CollectionFactoryDesc.prototype': ['collection'],
  'dmGameSystemDDF.TileGrid.tile_set': ['tilesource'],
  'dmRenderDDF.FontDesc.font': ['ttf', 'otf', 'fnt'],
  'dmRenderDDF.RenderPrototypeDesc.script': ['render_script'],
  'dmGuiDDF.SceneDesc.script': ['gui_script'],
  'dmGameSystemDDF.TileSet.image': IMAGES,
  'Spine.SpineSceneDesc.atlas': ['atlas'],
  'TexturePacker.AtlasDesc.file': ['tpinfo'],
  prototype: ['go'],
  collection: ['collection'],
  material: ['material'],
  texture: TEXTURES,
  textures: TEXTURES,
  tile_set: TEXTURES,
  tile_source: TEXTURES,
  image: IMAGES,
  font: ['font'],
  mesh: MODELS,
  skeleton: MODELS,
  animations: [...MODELS, 'animationset'],
  ...Object.fromEntries(['right', 'left', 'top', 'bottom', 'front', 'back'].map(side => [`dmGraphics.Cubemap.${side}`, IMAGES])),
  collision: IMAGES,
  collision_shape: ['convexshape', 'tilemap', 'tilegrid'],
  sound: ['wav', 'ogg', 'opus'],
  vertex_program: ['vp'],
  fragment_program: ['fp'],
  compute_program: ['cp'],
  vertices: ['buffer'],
  spine_scene: ['spinescene'],
  spine_json: ['spinejson', 'skel'],
  particlefx: ['particlefx'],
};

export const fieldsOf = (type: string): FieldDef[] => messages[type] ?? [];
export const fieldDef = (type: string, name: string): FieldDef | undefined => messages[type]?.find(f => f.name === name);
export const enumOf = (type: string): [string, string][] => enums[type] ?? [];
export const extsFor = (type: string, field: string): string[] => RESOURCE_EXTS[`${type}.${field}`] ?? RESOURCE_EXTS[field] ?? [];
export const extOf = (path: string): string => /\.([^./]+)$/.exec(path)?.[1].toLowerCase() ?? '';
