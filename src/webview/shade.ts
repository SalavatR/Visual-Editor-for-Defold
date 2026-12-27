import * as THREE from 'three';
import { isTime } from '../core/look';
import type { MaterialPreview, SceneTexts } from '../core/material';
import { textAttributes } from '../core/material';
import { isLight, sceneShader, SceneShader } from '../core/shading';
import { lightValues, LightValues, setLights } from '../core/lights';

/** What changes from one frame to the next. */
export interface Moment {
  /** Seconds, for shaders that move. */
  time: number;
  /** Screen pixels for one unit of the world. */
  pixels: number;
}
export type Shaded = MaterialPreview & { shader: SceneShader };
export const readShaded = (data: Uint8Array): Shaded => {
  const m = JSON.parse(new TextDecoder().decode(data)) as MaterialPreview;
  return { ...m, shader: sceneShader(m) };
};

let white: THREE.DataTexture | undefined;
export const plain = () => {
  if (!white) (white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1)).needsUpdate = true;
  return white;
};
let whites: THREE.CubeTexture | undefined;
export const plainCube = () => {
  if (!whites) {
    const side = () => Object.assign(document.createElement('canvas'), { width: 1, height: 1 });
    whites = new THREE.CubeTexture(Array.from({ length: 6 }, () => {
      const c = side();
      const x = c.getContext('2d')!;
      x.fillStyle = '#fff';
      x.fillRect(0, 0, 1, 1);
      return c;
    }));
    whites.needsUpdate = true;
  }
  return whites;
};
let standard: LightValues | undefined;
/** For what is drawn outside of a scene. */
const standardLights = () => {
  if (!standard) setLights((standard = lightValues()), []);
  return standard!;
};
/** Attributes the scene has something for. */
const KNOWN = /^(position|texcoord0?|color|page_index|texture_transform_2d)$/;

const PARTICLE = /^(position|texcoord0?|color|page_index)$/;
const MODEL = /^(position|normal|tangent|texcoord[01]|color|bone_weights|bone_indices|animation_data)$/;
const SPRITE = /^(position|texcoord\d?|color|page_index|texture_transform_2d)$/;
const SPINE = /^(position|texcoord0?|color|darkcolor|page_index)$/;
/** What is drawn: sprites, tiles and GUI nodes; sprites with several textures; texts; models; particles; skeletons. */
export type Use = 'node' | 'sprite' | 'text' | 'model' | 'particles' | 'spine';

const INVERSE = /^(mtx_)?inv(erse)?_?view_?proj(ection)?$/i;
/** Numbers that the shaders read and the material does not mention. Only scripts can set them. */
export const unmentioned = (m: Shaded) => m.shader.uniforms.filter(u => !isLight(u) && !m.shader.idle.includes(u.name) && !/^mat/.test(u.type) && !m.constants.some(c => c.name === u.name) && !/^(texture_size_recip|animation_data)$/.test(u.name));

/** Why the shaders cannot be used in a scene. `trying`: the user sets values in place of a script. */
/** `streams`: attributes that the vertices have besides the usual ones. */
export function unfit(m: Shaded, use: Use, trying = false, streams: string[] = []): string | undefined {
  const { shader } = m;
  if (use === 'model' && /\bsampler(?!2D\b|Cube\b)\w+/.test(shader.vertex + shader.fragment)) return 'It reads a texture that is not a plain image';
  if (use !== 'model' && shader.cubes.length) return 'It reads a cubemap';
  if (/^(node|particles|spine)$/.test(use) && shader.samplers.length > 1) return 'It reads several textures';
  const unset = shader.uniforms.find(u => !isLight(u) && !shader.idle.includes(u.name) && !(u.type === 'mat4' && INVERSE.test(u.name)) && !(trying && unmentioned(m).includes(u)) && !m.constants.some(c => c.name === u.name) && !/^(view_proj|texture_size_recip)$/.test(u.name) && !(use === 'model' && u.name === 'animation_data'));
  if (unset) return `The material does not set ${unset.name}`;
  const known = use === 'model' ? MODEL : use === 'particles' ? PARTICLE : use === 'spine' ? SPINE : use === 'sprite' ? SPRITE : KNOWN;
  const missing = use !== 'text' && Object.keys(shader.attributes).find(a => !known.test(a) && !streams.includes(a) && !m.attributes.some(o => o.name === a));
  return missing ? `The material does not set ${missing}` : undefined;
}

/** The colors of Defold's shaders are already multiplied by alpha. */
function blend(m: THREE.Material, mode: string) {
  const [src, dst] = /ADD/.test(mode) ? [THREE.OneFactor, THREE.OneFactor] : mode === 'MULT' ? [THREE.DstColorFactor, THREE.OneMinusSrcAlphaFactor] : mode === 'SCREEN' ? [THREE.OneMinusDstColorFactor, THREE.OneFactor] : [THREE.OneFactor, THREE.OneMinusSrcAlphaFactor];
  Object.assign(m, { blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: src, blendDst: dst });
}

/** A three.js material with the shaders of a `.material`. */
export function shade(m: Shaded, o: { textures: (sampler: string, index: number) => THREE.Texture; blend: string; values?: Record<string, number[]>; constants?: Record<string, number[]>; cache?: [number, number]; solid?: boolean; lights?: LightValues }): THREE.RawShaderMaterial {
  const { shader } = m;
  const uniforms: Record<string, THREE.IUniform> = { ds_world: { value: new THREE.Matrix4() }, ds_normal: { value: new THREE.Matrix4() }, ds_scale: { value: 1 } };
  const settable = new Map<string, (v?: number[]) => void>();
  const changing: { type: string; set(v: number[] | THREE.Matrix4): void }[] = [];
  for (const u of shader.uniforms) {
    if (isLight(u)) {
      const lights = o.lights ?? standardLights();
      if (u.blocks) uniforms[u.block!] = { value: lights.slots.slice(0, u.blocks) };
      else if (u.block) (uniforms[u.block] ??= { value: {} }).value[u.name] = lights.info;
      else uniforms[u.name] = { value: lights.info };
      continue;
    }
    const c = m.constants.find(c => c.name === u.name);
    const type = c?.type ?? (u.type !== 'mat4' ? 'USER' : INVERSE.test(u.name) ? 'INVERSE' : 'VIEWPROJ');
    const length = ({ float: 1, vec2: 2, vec3: 3, vec4: 4, mat3: 9, mat4: 16 }[u.type] ?? 4) * Math.max(1, u.size);
    const value = u.name === 'texture_size_recip' && o.cache ? [1 / o.cache[0], 1 / o.cache[1], 0, 0] : Array.from({ length }, (_, i) => (o.constants?.[u.name] ?? c?.value)?.[i] ?? 0);
    const holder = u.block ? ((uniforms[u.block] ??= { value: {} }).value as Record<string, unknown>) : undefined;
    const set = (v: unknown) => {
      if (holder) holder[u.name] = v;
      else (uniforms[u.name] ??= { value: v }).value = v;
    };
    set(u.type === 'mat4' && !u.size ? new THREE.Matrix4() : u.type === 'float' && !u.size ? value[0] : value);
    // Both stages may have a constant of the same name.
    const before = settable.get(u.name);
    if (/^USER/.test(type)) settable.set(u.name, v => {
      before?.(v);
      const now = Array.from({ length }, (_, i) => (v ?? c?.value)?.[i] ?? 0);
      set(u.type === 'mat4' && !u.size ? new THREE.Matrix4().fromArray(now) : u.type === 'float' && !u.size ? now[0] : now);
      material.uniformsNeedUpdate = true;
    });
    if (!/^USER/.test(type)) changing.push({ type, set });
    else if (isTime(u.name)) changing.push({ type: 'TIME', set: v => set(u.type === 'float' ? (v as number[])[0] : (v as number[]).slice(0, length)) });
  }
  shader.samplers.forEach((s, i) => (uniforms[s] = { value: o.textures(s, i) }));
  const material = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: shader.vertex, fragmentShader: shader.fragment, uniforms, transparent: true, depthTest: !!o.solid, depthWrite: !!o.solid, side: THREE.DoubleSide });
  blend(material, o.blend);
  material.defaultAttributeValues = Object.fromEntries(Object.entries(shader.attributes).map(([name, type]) => {
    const n = { float: 1, vec2: 2, vec3: 3, vec4: 4 }[type] ?? 4;
    const value = o.values?.[name] ?? m.attributes.find(a => a.name === name)?.value ?? [];
    return [name, Array.from({ length: n }, (_, i) => value[i] ?? 0)];
  })) as unknown as typeof material.defaultAttributeValues;
  material.userData.constant = (name: string, v?: number[]) => settable.get(name)?.(v);
  const scale = new THREE.Vector3();
  const product = new THREE.Matrix4();
  material.userData.draw = (mesh: THREE.Object3D, camera: THREE.Camera, now: Moment) => {
    const world = mesh.matrixWorld;
    uniforms.ds_world.value = world;
    if (o.solid) (uniforms.ds_normal.value as THREE.Matrix4).copy(world).invert().transpose();
    scale.setFromMatrixScale(world);
    // As in Defold's editor, small text does not get softer and softer.
    uniforms.ds_scale.value = Math.max(0.5, Math.sqrt(Math.abs(scale.x * scale.y)) * now.pixels);
    for (const { type, set } of changing) {
      if (type === 'TIME') {
        set([now.time, 0, 0, 0]);
        continue;
      }
      const local = m.world ? new THREE.Matrix4() : world;
      const view = camera.matrixWorldInverse;
      set(type === 'INVERSE' ? new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, view).invert() : type === 'VIEW' ? view : type === 'PROJECTION' ? camera.projectionMatrix : type === 'WORLD' ? local : type === 'WORLDVIEW' ? new THREE.Matrix4().multiplyMatrices(view, local)
        : type === 'NORMAL' ? new THREE.Matrix4().multiplyMatrices(view, local).invert().transpose() : type === 'TEXTURE' ? new THREE.Matrix4()
          : type === 'WORLDVIEWPROJ' ? new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, view).multiply(local) : product.multiplyMatrices(camera.projectionMatrix, view).clone());
    }
    material.uniformsNeedUpdate = true;
  };
  return material;
}

/** Geometry for the shaders of sprites, tile maps and GUI nodes. V runs top-down in `uvs` and bottom-up in Defold. */
export function shadedGeometry(positions: number[], uvs: number[], index: number[], shader: SceneShader, more: number[][] = []): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const flipped = uvs.map((v, i) => (i % 2 ? 1 - v : v));
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  // The first is for the shader, the second for clicks.
  for (const name of ['texcoord0', 'texcoord']) if (shader.attributes[name]) g.setAttribute(name, new THREE.Float32BufferAttribute(flipped, 2));
  more.forEach((list, i) => shader.attributes[`texcoord${i + 1}`] && g.setAttribute(`texcoord${i + 1}`, new THREE.Float32BufferAttribute(list.map((v, k) => (k % 2 ? 1 - v : v)), 2)));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  if (shader.attributes.texture_transform_2d) {
    const u = flipped.filter((_, i) => !(i % 2));
    const v = flipped.filter((_, i) => i % 2);
    const [x, y] = [Math.min(...u), Math.min(...v)];
    const one = [Math.max(...u) - x, 0, 0, 0, Math.max(...v) - y, 0, x, y, 1];
    g.setAttribute('texture_transform_2d', new THREE.Float32BufferAttribute(u.flatMap(() => one), 9));
  }
  g.setIndex(index);
  return g;
}

/** A part of a glTF model as Defold's shaders read it, in the pose the file has. */
/** `still`: leave the vertices where they are in the file, for bones to move them. */
export function modelGeometry(mesh: THREE.Mesh, still = false): THREE.BufferGeometry {
  const from = mesh.geometry;
  // The vertices of a `.mesh` already have the names that its shaders use.
  if (from.userData.streams) return from.clone();
  const g = new THREE.BufferGeometry();
  const copy = (name: string, attribute: string, n: number, change?: (v: number[]) => number[]) => {
    const a = from.getAttribute(name);
    if (!a) return;
    const out = new Float32Array(a.count * n);
    for (let i = 0; i < a.count; i++) {
      const v = Array.from({ length: n }, (_, c) => (c < a.itemSize ? a.getComponent(i, c) : 1));
      out.set(change ? change(v) : v, i * n);
    }
    g.setAttribute(attribute, new THREE.BufferAttribute(out, n));
  };
  const up = ([u, v]: number[]) => [u, 1 - v];
  copy('position', 'position', 3);
  copy('normal', 'normal', 3);
  copy('tangent', 'tangent', 4);
  copy('color', 'color', 4);
  copy('uv', 'texcoord0', 2, up);
  copy('uv1', 'texcoord1', 2, up);
  const skinned = mesh as THREE.SkinnedMesh;
  if (skinned.isSkinnedMesh && !still) {
    skinned.skeleton.update();
    const [index, weight, position] = [from.getAttribute('skinIndex'), from.getAttribute('skinWeight'), g.getAttribute('position')];
    const bones = skinned.skeleton.boneMatrices!;
    const [sum, one, point] = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Vector3()];
    for (let i = 0; i < position.count; i++) {
      sum.elements.fill(0);
      for (let k = 0; k < 4; k++) {
        const w = weight.getComponent(i, k);
        if (!w) continue;
        one.fromArray(bones, index.getComponent(i, k) * 16);
        for (let e = 0; e < 16; e++) sum.elements[e] += one.elements[e] * w;
      }
      sum.premultiply(skinned.bindMatrixInverse).multiply(skinned.bindMatrix);
      point.fromBufferAttribute(position, i).applyMatrix4(sum);
      position.setXYZ(i, point.x, point.y, point.z);
      for (const name of ['normal', 'tangent']) {
        const a = g.getAttribute(name);
        if (!a) continue;
        point.fromBufferAttribute(a, i).transformDirection(sum);
        a.setXYZ(i, point.x, point.y, point.z);
      }
    }
  }
  g.setIndex(from.index);
  return g;
}

/** The glyphs of a font, shared by the texts of a scene. */
export function glyphTextures(t: SceneTexts): THREE.Texture[] {
  const make = (data: ArrayBufferView, w: number, h: number, format: THREE.PixelFormat, type: THREE.TextureDataType, inside: string, smooth: boolean) => {
    const map = new THREE.DataTexture(data as Uint8Array<ArrayBuffer>, w, h, format, type);
    Object.assign(map, { internalFormat: inside, unpackAlignment: 1, minFilter: smooth ? THREE.LinearFilter : THREE.NearestFilter, magFilter: smooth ? THREE.LinearFilter : THREE.NearestFilter, needsUpdate: true });
    return map;
  };
  return t.textures.map((image, i) => {
    if (!image.pixels.length) return plain();
    const bytes = image.pixels.slice().buffer;
    if (i === 1) return make(new Uint16Array(bytes), image.w, image.h, THREE.RGBAFormat, THREE.HalfFloatType, 'RGBA16F', false);
    if (i === 2) return make(new Uint32Array(bytes), image.w, image.h, THREE.RedIntegerFormat, THREE.UnsignedIntType, 'R32UI', false);
    const [w, h] = i === 0 ? [t.cacheWidth, t.cacheHeight] : [image.w, image.h];
    // Three channels are not a format of three.js.
    const channels = image.channels === 1 ? 1 : 4;
    const data = new Uint8Array(w * h * channels);
    for (let y = 0; y < image.h; y++) {
      const [from, to] = [y * image.w, (y + image.y) * w + image.x];
      if (channels === image.channels) data.set(image.pixels.subarray(from * channels, (from + image.w) * channels), to * channels);
      else for (let x = 0; x < image.w; x++) data.set([image.pixels[(from + x) * 3], image.pixels[(from + x) * 3 + 1], image.pixels[(from + x) * 3 + 2], 255], (to + x) * 4);
    }
    return make(data, w, h, channels === 1 ? THREE.RedFormat : THREE.RGBAFormat, THREE.UnsignedByteType, channels === 1 ? 'R8' : 'RGBA8', true);
  });
}
/** Which of the textures of a font a shader asks for. */
export const glyphTexture = (textures: THREE.Texture[], sampler: string) => textures[sampler === 'curve_texture' ? 1 : sampler === 'band_texture' ? 2 : sampler === 'font_effects' ? 3 : 0] ?? plain();

export function glyphGeometry(t: SceneTexts, index: number): THREE.BufferGeometry | undefined {
  const { count, stride, vertices } = t.items[index];
  if (!count) return;
  const g = new THREE.BufferGeometry();
  let offset = 0;
  for (const [name, n, type, bytes] of textAttributes(t.vector)) {
    if (offset + bytes > stride) break;
    const part = new Uint8Array(count * bytes);
    for (let i = 0; i < count; i++) part.set(vertices.subarray(i * stride + offset, i * stride + offset + bytes), i * bytes);
    const list = type === 'float' ? new Float32Array(part.buffer) : type === 'short' ? new Uint16Array(part.buffer) : part;
    g.setAttribute(name, new THREE.BufferAttribute(list, n, type !== 'float'));
    if (name === 'texcoord') g.setAttribute('texcoord0', g.getAttribute(name));
    offset += bytes;
  }
  return g;
}
