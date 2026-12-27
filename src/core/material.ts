// What the previews of .material and .font need from the project.
import { projectValue, Resources } from './resources';
import { all, get, Message, num, rawOf, str } from './textproto';

export interface ShaderJob {
  path: string;
  text: string;
  /** Number of pages when the shader reads from an atlas with several. */
  pages: number;
}
export interface TextJob {
  /** Of the font file. */
  path: string;
  /** Text of the `.font`. */
  description: string;
  font: Uint8Array;
  /** Only `.fnt` files have an image. */
  imagePath: string;
  image?: Uint8Array;
  text: string;
  /** 0 to break lines only where the text does. */
  width: number;
  /** Screen pixels for one unit. */
  scale: number;
  /** Face, outline, shadow. */
  colors: number[][];
  /** Named style of the font that the text starts with. */
  style: string;
  /** Whether tags such as `<color=#ff0000>` are followed. */
  markup: boolean;
  /** Whether the shaders of the font draw gradients. */
  effects: boolean;
}
/** A text of a scene, in the box of its node. */
export interface SceneText {
  text: string;
  size: [number, number];
  lineBreak: boolean;
  leading: number;
  tracking: number;
  /** Vector fonts can have any size; 0 for the one of the font. */
  fontSize: number;
  /** Radius and angle of an arc that the text follows, from Defold 1.14.3 on. */
  arc?: [number, number];
  pivot: string;
  /** Face, outline, shadow. */
  colors: number[][];
}
export type FontJob = Pick<TextJob, 'path' | 'description' | 'font' | 'imagePath' | 'image'>;
export type TextRequest = Pick<TextJob, 'text' | 'width' | 'scale' | 'colors' | 'style' | 'markup' | 'effects'>;

export interface Stage {
  path: string;
  code?: string;
  error?: string;
}
export interface MaterialPreview {
  vertex: Stage;
  fragment: Stage;
  constants: { name: string; type: string; value: number[] }[];
  samplers: { name: string; wrapU: string; wrapV: string; min: string; mag: string }[];
  attributes: { name: string; value: number[] }[];
  pages: number;
  /** The shader gets positions in the world, as sprites and GUIs have them. */
  world: boolean;
}

/** A shader with its includes put in. `from` tells for every line where it was. */
export async function shaderSource(res: Resources, path: string, above: string[] = []): Promise<{ text: string; from: { path: string; line: number }[] }> {
  const text = path && (await res.source.readText(path));
  if (!text) throw new Error(path ? (text === '' ? `${path} is empty` : `File not found: ${path}`) : 'No file is set');
  if (above.includes(path)) throw new Error(`${path} includes itself`);
  const out: string[] = [];
  const from: { path: string; line: number }[] = [];
  let line = 0;
  for (const l of text.split(/\r?\n/)) {
    line++;
    const include = /^\s*#include\s+(?:<([^"<>]+)>|"([^"<>]+)")\s*(?:\/\/.*)?$/.exec(l);
    if (!include) {
      out.push(l);
      from.push({ path, line });
      continue;
    }
    const part = await shaderSource(res, resolvePath(path, include[1] ?? include[2]), [...above, path]).catch(e => {
      throw new Error(`${path}:${line}: ${(e as Error).message}`);
    });
    out.push(part.text);
    from.push(...part.from);
  }
  return { text: out.join('\n'), from };
}
export function resolvePath(base: string, path: string): string {
  const parts = path.startsWith('/') ? [] : base.split('/').slice(1, -1);
  for (const p of path.split('/')) {
    if (p === '..') parts.pop();
    else if (p && p !== '.') parts.push(p);
  }
  return '/' + parts.join('/');
}
/**
 * Points a compiler message at the file a line came from. Shaders without a #version are rewritten
 * before they are compiled, so the line in the message is not one of theirs.
 */
export function placeError(message: string, from: { path: string; line: number }[], path = '', legacy = false): string {
  const out = message.split('\n').map(l => {
    const m = /^(?:ERROR:\s*)?.*\.glsl:(\d+):\s*(.*)$/.exec(l.trim());
    if (!m) return l.trim();
    const at = legacy ? undefined : from[Number(m[1]) - 1];
    return `${at ? `${at.path}:${at.line}` : path}: ${m[2].replace(/^''\s*:\s*/, '').replace(/^'([^']*)'\s*:\s*/, "'$1': ").trim()}`;
  }).filter(l => l && !/compilation errors?\.\s+No code generated|: compilation terminated$|^SPIR-V is not generated/i.test(l));
  return [...new Set(out)].join('\n') || message;
}

const vector = (m: Message | undefined) => ['x', 'y', 'z', 'w'].map(k => (m ? num(m, k) : 0));

export async function buildMaterial(res: Resources, root: Message, compile: (job: ShaderJob) => Promise<string>): Promise<MaterialPreview> {
  const pages = num(root, 'max_page_count');
  const stage = async (field: string): Promise<Stage> => {
    const path = str(root, field);
    let from: { path: string; line: number }[] = [];
    let legacy = false;
    try {
      const source = await shaderSource(res, path);
      from = source.from;
      legacy = !/^\s*#version/m.test(source.text);
      return { path, code: await compile({ path, text: source.text, pages }) };
    } catch (e) {
      return { path, error: placeError((e as Error).message, from, path, legacy) };
    }
  };
  const [vertex, fragment] = await Promise.all([stage('vertex_program'), stage('fragment_program')]);
  return {
    vertex, fragment, pages, world: str(root, 'vertex_space') !== 'VERTEX_SPACE_LOCAL',
    constants: ['vertex_constants', 'fragment_constants'].flatMap(f => all(root, f)).map(({ msg }) => ({ name: str(msg!, 'name'), type: str(msg!, 'type', 'CONSTANT_TYPE_USER').slice(14), value: all(msg!, 'value').flatMap(v => vector(v.msg)) })),
    samplers: all(root, 'samplers').map(({ msg: m }) => ({
      name: str(m!, 'name'), wrapU: str(m!, 'wrap_u', 'WRAP_MODE_REPEAT').slice(10), wrapV: str(m!, 'wrap_v', 'WRAP_MODE_REPEAT').slice(10),
      min: str(m!, 'filter_min', 'FILTER_MODE_MIN_NEAREST').slice(16), mag: str(m!, 'filter_mag', 'FILTER_MODE_MAG_NEAREST').slice(16),
    })),
    attributes: all(root, 'attributes').map(({ msg: m }) => ({ name: str(m!, 'name'), value: (['double_values', 'long_values'] as const).flatMap(k => { const v = get(m!, k)?.msg; return v ? all(v, 'v').map(f => Number(rawOf(v, f))) : []; }) })),
  };
}

/** Whether the engine follows markup in texts. It does unless the app manifest leaves that out. */
export async function richText(res: Resources): Promise<boolean> {
  const manifest = await projectValue(res, 'native_extension', 'app_manifest');
  return !/\bfont_richtext_null\b/.test((manifest && (await res.source.readText(manifest))) || '');
}
export async function textJob(res: Resources, root: Message, r: TextRequest): Promise<TextJob> {
  return { ...r, ...(await fontJob(res, root)) };
}
export async function fontJob(res: Resources, root: Message): Promise<FontJob> {
  const path = str(root, 'font');
  if (!path) throw new Error('No font file is set');
  const font = await res.source.readBytes(path);
  if (!font) throw new Error(`File not found: ${path}`);
  let imagePath = '';
  let image: Uint8Array | undefined;
  if (/\.fnt$/i.test(path)) {
    const name = /\bfile="?([^"\r\n]+?)"?\s*$/m.exec(new TextDecoder().decode(font))?.[1];
    if (!name) throw new Error(`${path} names no image`);
    imagePath = resolvePath(path, name.replace(/^.*[\\/]/, ''));
    image = await res.source.readBytes(imagePath);
    if (!image) throw new Error(`File not found: ${imagePath}`);
  }
  return { path, description: root.src, font, imagePath, ...(image && { image }) };
}

interface FontTexture {
  x: number;
  y: number;
  w: number;
  h: number;
  channels: number;
  pixels: Uint8Array;
}
function reader(data: Uint8Array) {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let at = 0;
  const f = () => v.getFloat32((at += 4) - 4);
  const i = () => v.getInt32((at += 4) - 4);
  const block = (n: number) => data.slice(at, (at += n));
  const texture = (): FontTexture => {
    const [x, y, w, h, channels, n] = [i(), i(), i(), i(), i(), i()];
    return { x, y, w, h, channels, pixels: block(n) };
  };
  const textures = () => Array.from({ length: i() }, texture);
  return { f, i, block, texture, textures, text: () => new TextDecoder().decode(block(i())) };
}

/** Reads the answer of the preview helper. */
export function readText(data: Uint8Array) {
  const { f, i, block, texture, textures, text } = reader(data);
  const [width, height, ascent, descent, size] = [f(), f(), f(), f(), f()];
  const [lines, glyphs, isVector, cacheWidth, cacheHeight, count, bytes] = [i(), i(), i(), i(), i(), i(), i()];
  const missing = text();
  const vertices = block(bytes);
  const images = textures();
  return {
    width, height, ascent, descent, size, lines, glyphs, vector: isVector === 1, cacheWidth, cacheHeight, count, stride: count ? bytes / count : 0, missing, vertices, textures: images,
    /** Gradients, for the shaders. */
    effects: texture(),
    /** A mistake in the markup. */
    problem: text(),
    styles: Array.from({ length: i() }, text),
  };
}
export type TextLayout = ReturnType<typeof readText>;

/** All texts of a scene in one font, and the glyphs they share. */
export function readTexts(data: Uint8Array) {
  const { f, i, block, textures, text } = reader(data);
  const [isVector, cacheWidth, cacheHeight, length] = [i(), i(), i(), i()];
  const missing = text();
  const items = Array.from({ length }, () => {
    const count = i();
    const vertices = block(i());
    return { count, stride: count ? vertices.length / count : 0, vertices, ...(i() && { arc: [f(), f(), f(), f()] as [number, number, number, number] }) };
  });
  return { vector: isVector === 1, cacheWidth, cacheHeight, missing, items, textures: textures() };
}
export type SceneTexts = ReturnType<typeof readTexts>;

/** The vertices of the engine's text: name, numbers, their type, bytes. */
export function textAttributes(vector: boolean): [string, number, 'float' | 'byte' | 'short', number][] {
  return vector
    ? [['position', 4, 'float', 16], ['texcoord', 4, 'float', 16], ['effect_params', 4, 'float', 16], ['color', 4, 'byte', 4], ['effect', 4, 'float', 16]]
    : [['position', 3, 'float', 12], ['texcoord0', 2, 'short', 4], ['face_color', 4, 'byte', 4], ['outline_color', 4, 'byte', 4], ['shadow_color', 4, 'byte', 4],
      ['sdf_params', 4, 'float', 16], ['layer_mask', 3, 'float', 12], ['effect', 4, 'float', 16]];
}
