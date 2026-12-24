/** What the packer needs: the atlas, and the files it uses. */
export interface PackJob {
  text: string;
  images: string[];
}
export interface PackedImage {
  /** File in the project. */
  image: string;
  page: number;
  rotated: boolean;
  /** Outline in pixels of the page, y down: x, y, x, y... */
  points: number[];
}
export interface PackedAtlas {
  pages: { w: number; h: number; png: Uint8Array; used: number }[];
  images: PackedImage[];
}

const area = (p: number[]) => {
  let sum = 0;
  for (let i = 0; i < p.length; i += 2) sum += p[i] * p[(i + 3) % p.length] - p[(i + 2) % p.length] * p[i + 1];
  return Math.abs(sum) / 2;
};
/** Reads what `AtlasBridge.java` writes. */
export function readPacked(bytes: Uint8Array): PackedAtlas {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const int = () => view.getInt32((at += 4) - 4);
  const block = () => {
    const n = int();
    return bytes.subarray(at, (at += n));
  };
  const pages = Array.from({ length: int() }, () => ({ w: int(), h: int(), png: block(), used: 0 }));
  const images = Array.from({ length: int() }, (): PackedImage => {
    const image = new TextDecoder().decode(block());
    const page = int();
    const rotated = int() !== 0;
    const { w, h } = pages[page] ?? { w: 1, h: 1 };
    // Defold counts v from the bottom.
    const points = Array.from({ length: int() }, (_, i) => {
      const v = view.getFloat32((at += 4) - 4);
      return Number((i % 2 ? (1 - v) * h : v * w).toFixed(2)) + 0;
    });
    return { image, page, rotated, points };
  });
  const seen = new Set<string>();
  for (const i of images) {
    const page = pages[i.page];
    // The same file with other settings shares its place.
    if (!page || seen.has(i.image)) continue;
    seen.add(i.image);
    page.used += area(i.points) / (page.w * page.h);
  }
  return { pages, images };
}
