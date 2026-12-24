import * as THREE from 'three';

export interface TextLook {
  text: string;
  family: string;
  size: number;
  /** Wrap at this width, if set. */
  width?: number;
  leading: number;
  tracking?: number;
  pivot: string;
  color: number[];
  outline?: { width: number; color: number[] };
}
const css = (a: number[]) => `rgba(${a.slice(0, 3).map(n => Math.round(n * 255)).join()},${a[3]})`;

/** Draws text on a canvas and places it around the origin the way Defold aligns to a pivot. */
export function textMesh(v: TextLook): THREE.Mesh {
  const q = 2;
  const c = document.createElement('canvas');
  const x = c.getContext('2d')!;
  const setup = () => {
    x.font = `${v.size * q}px ${v.family}`;
    if (v.tracking) x.letterSpacing = `${v.tracking * v.size * q}px`;
  };
  setup();
  const lines: string[] = [];
  for (const paragraph of v.text.split('\n')) {
    if (v.width === undefined) {
      lines.push(paragraph);
      continue;
    }
    let line = '';
    for (const word of paragraph.split(' ')) {
      const next = line ? `${line} ${word}` : word;
      if (line && x.measureText(next).width > v.width * q) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
  }
  const m = x.measureText('x');
  const [ascent, descent] = [m.fontBoundingBoxAscent / q, m.fontBoundingBoxDescent / q];
  const line = ascent + descent;
  const step = line * v.leading;
  const pad = 4 + (v.outline?.width ?? 0);
  const w = Math.min(4096, Math.max(1, ...lines.map(l => x.measureText(l).width / q)) + pad * 2);
  const h = Math.min(4096, line + step * (lines.length - 1) + pad * 2);
  c.width = Math.ceil(w * q);
  c.height = Math.ceil(h * q);
  const side = /W$/.test(v.pivot) ? 0 : /E$/.test(v.pivot) ? 1 : 0.5;
  const vert = /_N/.test(v.pivot) ? 1 : /_S/.test(v.pivot) ? 0 : 0.5;
  setup();
  x.textAlign = side === 0 ? 'left' : side === 1 ? 'right' : 'center';
  x.fillStyle = css(v.color);
  lines.forEach((l, i) => {
    const at = [(pad + (w - pad * 2) * side) * q, (pad + ascent + step * i) * q] as const;
    if (v.outline && v.outline.color[3] > 0) {
      x.strokeStyle = css(v.outline.color);
      x.lineWidth = v.outline.width * 2 * q;
      x.lineJoin = 'round';
      x.strokeText(l, ...at);
    }
    x.fillText(l, ...at);
  });
  const map = new THREE.CanvasTexture(c);
  map.premultiplyAlpha = true;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true }));
  mesh.userData.ownMaterial = mesh.userData.ownMap = true;
  mesh.position.set((0.5 - side) * (w - pad * 2), (0.5 - vert) * (h - pad * 2), 0);
  return mesh;
}
