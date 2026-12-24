import { mkdir, open, rename, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { inflateRaw } from 'node:zlib';
import { promisify } from 'node:util';

const inflate = promisify(inflateRaw) as (b: Uint8Array) => Promise<Buffer>;

interface Entry {
  method: number;
  size: number;
  offset: number;
}

/** Random access to a zip or jar without unpacking it. */
export class Zip {
  private constructor(private file: string, readonly entries: Map<string, Entry>) {}

  static async open(file: string): Promise<Zip> {
    const fh = await open(file, 'r');
    try {
      const { size } = await fh.stat();
      const tail = Buffer.alloc(Math.min(size, 65557));
      await fh.read(tail, 0, tail.length, size - tail.length);
      const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
      if (eocd < 0) throw new Error(`${file} is not a zip archive`);
      let [count, length, start] = [tail.readUInt16LE(eocd + 10), tail.readUInt32LE(eocd + 12), tail.readUInt32LE(eocd + 16)];
      // Archives with more than 65535 entries (the editor jar) keep the real numbers in a zip64 record.
      if (count === 0xffff || start === 0xffffffff) {
        const at = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 6, 6]), eocd);
        if (at >= 0) {
          count = Number(tail.readBigUInt64LE(at + 32));
          length = Number(tail.readBigUInt64LE(at + 40));
          start = Number(tail.readBigUInt64LE(at + 48));
        }
      }
      const dir = Buffer.alloc(length);
      await fh.read(dir, 0, length, start);
      const entries = new Map<string, Entry>();
      for (let p = 0, n = 0; n < count && p + 46 <= dir.length; n++) {
        const nameLen = dir.readUInt16LE(p + 28);
        entries.set(dir.toString('utf8', p + 46, p + 46 + nameLen), {
          method: dir.readUInt16LE(p + 10), size: dir.readUInt32LE(p + 20), offset: dir.readUInt32LE(p + 42),
        });
        p += 46 + nameLen + dir.readUInt16LE(p + 30) + dir.readUInt16LE(p + 32);
      }
      return new Zip(file, entries);
    } finally {
      await fh.close();
    }
  }

  async read(name: string): Promise<Uint8Array | undefined> {
    const e = this.entries.get(name);
    if (!e) return undefined;
    const fh = await open(this.file, 'r');
    try {
      const head = Buffer.alloc(30);
      await fh.read(head, 0, 30, e.offset);
      const data = Buffer.alloc(e.size);
      await fh.read(data, 0, e.size, e.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28));
      return e.method === 0 ? data : await inflate(data);
    } finally {
      await fh.close();
    }
  }
}

/** Writes a file unless it is there already. A half-written one never gets the final name. */
export async function unpack(file: string, read: () => Promise<Uint8Array>) {
  if (await stat(file).then(s => s.size > 0, () => false)) return;
  const data = await read();
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}`;
  await writeFile(temporary, data);
  await rename(temporary, file);
}
