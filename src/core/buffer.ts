// The vertices of a `.mesh`, as its `.buffer` stores them.

export interface Stream {
  name: string;
  type: string;
  /** Numbers for one vertex. */
  size: number;
  data: number[];
}
export interface MeshBuffer {
  vertices: number;
  streams: Stream[];
}
/** Which streams of a buffer mean what, and how its vertices are joined. */
export interface BufferUse {
  primitive: 'lines' | 'triangles' | 'strip';
  position: string;
  normal: string;
}

export function readBuffer(text: string): MeshBuffer {
  const list = JSON.parse(text) as { name?: unknown; type?: unknown; count?: unknown; data?: unknown }[];
  if (!Array.isArray(list)) throw new Error('It is not a list of streams');
  const streams = list.map((s): Stream => {
    const size = Number(s?.count);
    if (typeof s?.name !== 'string' || !Number.isInteger(size) || size < 1 || !Array.isArray(s.data)) throw new Error('A stream needs a name, a count and data');
    return { name: s.name, type: String(s.type ?? 'float32'), size, data: s.data.map(Number) };
  });
  const vertices = streams.length ? Math.min(...streams.map(s => Math.floor(s.data.length / s.size))) : 0;
  return { vertices, streams };
}

/** The corners of the triangles of a strip. Every second one is turned around. */
export function stripIndex(vertices: number): number[] {
  return Array.from({ length: Math.max(0, vertices - 2) }, (_, i) => (i % 2 ? [i + 1, i, i + 2] : [i, i + 1, i + 2])).flat();
}
