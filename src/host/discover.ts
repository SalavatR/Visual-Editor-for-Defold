// Finds games in the network. The engine of a debug build says where it listens through multicast DNS (seen in Defold 1.14).
import { createSocket, Socket } from 'node:dgram';
import { networkInterfaces } from 'node:os';

const GROUP = '224.0.0.251';
const PORT = 5353;
const SERVICE = '_defold._tcp.local';
const [PTR, TXT, SRV] = [12, 16, 33];

export interface Found {
  host: string;
  port: number;
  name: string;
  version: string;
  platform: string;
  /** On this computer. */
  here: boolean;
}

/** The question "who offers this service?". */
export function question(): Buffer {
  const name = SERVICE.split('.').flatMap(l => [Buffer.from([l.length]), Buffer.from(l)]);
  return Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...name, Buffer.from([0, 0, PTR, 0, 1])]);
}

/** What a packet says about games. Anybody in the network can send one, so nothing in it is taken for granted. */
export function readAnswer(b: Buffer): Omit<Found, 'host' | 'here'>[] {
  const name = (at: number): { text: string; end: number } => {
    const labels: string[] = [];
    let end = -1;
    // A name may point to another place; the number of steps ends a circle.
    for (let steps = 0; steps < 64; steps++) {
      const n = b.readUInt8(at);
      if (n >= 192) {
        if (end < 0) end = at + 2;
        at = b.readUInt16BE(at) & 0x3fff;
      } else if (n === 0) return { text: labels.join('.'), end: end < 0 ? at + 1 : end };
      else {
        if (at + 1 + n > b.length) break;
        labels.push(b.toString('utf8', at + 1, at + 1 + n));
        at += n + 1;
      }
    }
    throw new RangeError('A name without an end');
  };
  const games = new Map<string, { port?: number; about: Record<string, string> }>();
  const game = (id: string) => games.get(id) ?? games.set(id, { about: {} }).get(id)!;
  try {
    if (!(b.readUInt8(2) & 0x80)) return [];
    let at = 12;
    for (let i = b.readUInt16BE(4); i > 0; i--) at = name(at).end + 4;
    for (let i = b.readUInt16BE(6) + b.readUInt16BE(8) + b.readUInt16BE(10); i > 0; i--) {
      const { text, end } = name(at);
      const type = b.readUInt16BE(end);
      const alive = b.readUInt32BE(end + 4) > 0;
      const from = end + 10;
      at = from + b.readUInt16BE(end + 8);
      if (at > b.length) break;
      if (!alive || !text.endsWith('.' + SERVICE)) continue;
      if (type === SRV) game(text).port = b.readUInt16BE(from + 4);
      if (type === TXT) for (let p = from; p < at; p += b[p] + 1) {
        const [, key, value] = /^([^=]+)=(.*)$/s.exec(b.toString('utf8', p + 1, Math.min(at, p + 1 + b[p]))) ?? [];
        if (key) game(text).about[key] = value;
      }
    }
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    // Cut off: what came before is still good.
  }
  const plain = (s = '') => s.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 120);
  return [...games.values()].filter(g => g.port).map(g => ({ port: g.port!, name: plain(g.about.name), version: plain(g.about.version), platform: plain(g.about.platform) }));
}

/** Asks until it is stopped, and tells about every game once. */
export function discover(found: (game: Found) => void, every = 3000): { stop(): void } {
  const known = new Set<string>();
  const own = Object.values(networkInterfaces()).flatMap(l => l ?? []).filter(l => l.family === 'IPv4');
  const sockets: Socket[] = [];
  const ask = () => sockets.forEach(s => s.send(question(), PORT, GROUP, () => {}));
  // One for each network, or only the first one is asked.
  for (const l of own.filter(l => !l.internal)) {
    const s = createSocket({ type: 'udp4', reuseAddr: true });
    s.on('error', () => {
      const at = sockets.indexOf(s);
      if (at >= 0) sockets.splice(at, 1);
      try {
        s.close();
      } catch {
        // It never opened.
      }
    });
    s.on('message', (data, from) => {
      for (const g of readAnswer(data)) {
        const key = `${from.address}:${g.port}`;
        if (known.has(key)) continue;
        known.add(key);
        found({ ...g, host: from.address, here: own.some(o => o.address === from.address) });
      }
    });
    // The engine answers to everybody at this port and not to the one who asks.
    s.bind(PORT, () => {
      try {
        s.addMembership(GROUP, l.address);
        s.setMulticastInterface(l.address);
        s.setMulticastTTL(255);
      } catch {
        // A network that cannot do this, such as some VPNs.
        return void s.close();
      }
      sockets.push(s);
      s.send(question(), PORT, GROUP, () => {});
    });
  }
  const timer = setInterval(ask, every);
  return {
    stop() {
      clearInterval(timer);
      for (const s of sockets.splice(0)) s.close();
      known.clear();
    },
  };
}
