/**
 * Decodes textures in ASTC, as far as Defold writes them: flat pictures with eight bits a channel.
 * The library of Defold only encodes them. Follows chapter 23 of the Khronos Data Format Specification.
 */
final class Astc {
    // How numbers up to a limit are stored: bits, and whether one base-3 or base-5 digit comes on top.
    private static final int[] LEVELS = {2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128, 160, 192, 256};
    private static final int[] BITS = {1, 0, 2, 0, 1, 3, 1, 2, 4, 2, 3, 5, 3, 4, 6, 4, 5, 7, 5, 6, 8};
    private static final int[] BASE = {1, 3, 1, 5, 3, 1, 5, 3, 1, 5, 3, 1, 5, 3, 1, 5, 3, 1, 5, 3, 1};

    private final int bw, bh;
    private final byte[] data;
    private int block;
    private final int[] weights = new int[64], colors = new int[32], grid = new int[2 * 144];
    private final int[][][] ends = new int[4][2][4];

    private Astc(byte[] data, int bw, int bh) {
        this.data = data;
        this.bw = bw;
        this.bh = bh;
    }

    /** Pixels as R, G, B, A. */
    static byte[] decode(byte[] data, int bw, int bh, int width, int height) {
        int across = (width + bw - 1) / bw, down = (height + bh - 1) / bh;
        if (data.length < across * down * 16) throw new IllegalArgumentException("The ASTC data is too short");
        byte[] out = new byte[width * height * 4];
        Astc a = new Astc(data, bw, bh);
        int[] texels = new int[bw * bh * 4];
        for (int by = 0; by < down; by++) for (int bx = 0; bx < across; bx++) {
            a.block = (by * across + bx) * 16;
            if (!a.read(texels)) for (int i = 0; i < texels.length; i++) texels[i] = i % 4 == 1 ? 0 : 255;
            for (int y = 0; y < bh && by * bh + y < height; y++) for (int x = 0; x < bw && bx * bw + x < width; x++)
                for (int c = 0; c < 4; c++) out[((by * bh + y) * width + bx * bw + x) * 4 + c] = (byte) texels[(y * bw + x) * 4 + c];
        }
        return out;
    }

    private int bits(int at, int count) {
        int v = 0;
        for (int i = 0; i < count; i++) v |= (data[block + (at + i >> 3)] >> (at + i & 7) & 1) << i;
        return v;
    }
    private static int length(int count, int level) {
        return count * BITS[level] + (BASE[level] == 3 ? (8 * count + 4) / 5 : BASE[level] == 5 ? (7 * count + 2) / 3 : 0);
    }

    /** Reads numbers of a level. Weights are stored from the end of the block, in reverse. */
    private void numbers(int[] out, int count, int level, int start, boolean reverse) {
        int n = BITS[level], base = BASE[level], end = length(count, level), at = 0;
        int[] low = new int[5], digits = new int[5];
        int group = base == 3 ? 5 : base == 5 ? 3 : 1;
        int[] parts = base == 3 ? new int[]{2, 2, 1, 2, 1} : base == 5 ? new int[]{3, 2, 2} : new int[]{0};
        for (int i = 0; i < count; i += group) {
            int packed = 0, have = 0;
            for (int k = 0; k < group; k++) {
                low[k] = take(start, at, n, end, reverse);
                at += n;
                packed |= take(start, at, parts[k], end, reverse) << have;
                at += parts[k];
                have += parts[k];
            }
            if (base == 3) trits(packed, digits);
            else if (base == 5) quints(packed, digits);
            for (int k = 0; k < group && i + k < count; k++) out[i + k] = base == 1 ? low[k] : digits[k] << n | low[k];
        }
    }
    /** What lies behind the end counts as zero. */
    private int take(int start, int at, int count, int end, boolean reverse) {
        int v = 0;
        for (int i = 0; i < count && at + i < end; i++) v |= bits(reverse ? 127 - at - i : start + at + i, 1) << i;
        return v;
    }
    private static void trits(int t, int[] d) {
        int c;
        if ((t >> 2 & 7) == 7) {
            c = (t >> 5 & 7) << 2 | t & 3;
            d[4] = d[3] = 2;
        } else {
            c = t & 31;
            if ((t >> 5 & 3) == 3) {
                d[4] = 2;
                d[3] = t >> 7 & 1;
            } else {
                d[4] = t >> 7 & 1;
                d[3] = t >> 5 & 3;
            }
        }
        if ((c & 3) == 3) {
            d[2] = 2;
            d[1] = c >> 4 & 1;
            d[0] = (c >> 3 & 1) << 1 | c >> 2 & 1 & ~(c >> 3);
        } else if ((c >> 2 & 3) == 3) {
            d[2] = d[1] = 2;
            d[0] = c & 3;
        } else {
            d[2] = c >> 4 & 1;
            d[1] = c >> 2 & 3;
            d[0] = (c >> 1 & 1) << 1 | c & 1 & ~(c >> 1);
        }
    }
    private static void quints(int q, int[] d) {
        if ((q >> 1 & 3) == 3 && (q >> 5 & 3) == 0) {
            int not = ~q & 1;
            d[2] = (q & 1) << 2 | (q >> 4 & 1 & not) << 1 | q >> 3 & 1 & not;
            d[1] = d[0] = 4;
            return;
        }
        int c;
        if ((q >> 1 & 3) == 3) {
            d[2] = 4;
            c = (q >> 3 & 3) << 3 | (~(q >> 5) & 3) << 1 | q & 1;
        } else {
            d[2] = q >> 5 & 3;
            c = q & 31;
        }
        if ((c & 7) == 5) {
            d[1] = 4;
            d[0] = c >> 3 & 3;
        } else {
            d[1] = c >> 3 & 3;
            d[0] = c & 7;
        }
    }

    private static int repeat(int v, int bits, int to) {
        int r = 0;
        for (int at = to - bits; at > -bits; at -= bits) r |= at >= 0 ? v << at : v >> -at;
        return r;
    }
    /** To 0..64. */
    private static int weight(int v, int level) {
        int n = BITS[level], base = BASE[level], r;
        if (base == 1) r = repeat(v, n, 6);
        else if (n == 0) r = base == 3 ? new int[]{0, 32, 63}[v] : new int[]{0, 16, 32, 47, 63}[v];
        else {
            int d = v >> n, a = (v & 1) != 0 ? 0x7f : 0, x = (v & (1 << n) - 1) >> 1;
            int b = base == 3 ? (n == 1 ? 0 : n == 2 ? x * 0x45 : x << 5 | x) : n == 1 ? 0 : x * 0x42;
            int c = base == 3 ? new int[]{50, 23, 11}[n - 1] : new int[]{28, 13}[n - 1];
            int t = d * c + b ^ a;
            r = a & 0x20 | t >> 2;
        }
        return r > 32 ? r + 1 : r;
    }
    /** To 0..255. */
    private static int color(int v, int level) {
        int n = BITS[level], base = BASE[level];
        if (base == 1) return repeat(v, n, 8);
        int d = v >> n, a = (v & 1) != 0 ? 0x1ff : 0, x = (v & (1 << n) - 1) >> 1, b, c;
        if (base == 3) {
            c = new int[]{204, 93, 44, 22, 11, 5}[n - 1];
            b = switch (n) {
                case 1 -> 0;
                case 2 -> x * 0x116;
                case 3 -> x << 7 | x << 2 | x;
                case 4 -> x << 6 | x;
                case 5 -> x << 5 | x >> 2;
                default -> x << 4 | x >> 4;
            };
        } else {
            c = new int[]{113, 54, 26, 13, 6}[n - 1];
            b = switch (n) {
                case 1 -> 0;
                case 2 -> x * 0x10c;
                case 3 -> x << 7 | x << 1 | x >> 1;
                case 4 -> x << 6 | x >> 1;
                default -> x << 5 | x >> 3;
            };
        }
        int t = d * c + b ^ a;
        return a & 0x80 | t >> 2;
    }

    private boolean read(int[] out) {
        int mode = bits(0, 11);
        if ((mode & 0x1ff) == 0x1fc) {
            // One color for the whole block. Bit 9 would mean floats.
            if ((mode & 0x200) != 0) return false;
            for (int i = 0; i < out.length; i++) out[i] = bits(64 + i % 4 * 16 + 8, 8);
            return true;
        }
        int range, w, h, a = mode >> 5 & 3, b = mode >> 7 & 3;
        boolean dual = (mode >> 10 & 1) != 0, high = (mode >> 9 & 1) != 0;
        if ((mode & 3) != 0) {
            range = (mode & 3) << 1 | mode >> 4 & 1;
            switch (mode >> 2 & 3) {
                case 0 -> { w = b + 4; h = a + 2; }
                case 1 -> { w = b + 8; h = a + 2; }
                case 2 -> { w = a + 2; h = b + 8; }
                default -> {
                    if ((b & 2) == 0) { w = a + 2; h = (b & 1) + 6; }
                    else { w = (b & 1) + 2; h = a + 2; }
                }
            }
        } else {
            range = (mode >> 2 & 3) << 1 | mode >> 4 & 1;
            switch (b) {
                case 0 -> { w = 12; h = a + 2; }
                case 1 -> { w = a + 2; h = 12; }
                case 2 -> { w = a + 6; h = (mode >> 9 & 3) + 6; dual = high = false; }
                default -> {
                    if (a > 1) return false;
                    w = a == 0 ? 6 : 10;
                    h = 16 - w;
                }
            }
        }
        if (range < 2 || w > bw || h > bh) return false;
        int level = range - 2 + (high ? 6 : 0), planes = dual ? 2 : 1, count = w * h * planes;
        if (count > 64) return false;
        int size = length(count, level);
        if (size < 24 || size > 96) return false;

        int parts = bits(11, 2) + 1, seed = 0, start, end = 128 - size;
        if (parts == 4 && dual) return false;
        int[] modes = new int[4];
        if (parts == 1) {
            modes[0] = bits(13, 4);
            start = 17;
        } else {
            seed = bits(13, 10);
            start = 29;
            int m = bits(23, 6);
            if ((m & 3) == 0) java.util.Arrays.fill(modes, m >> 2);
            else {
                int more = 3 * parts - 4;
                end -= more;
                m |= bits(end, more) << 6;
                for (int i = 0; i < parts; i++) modes[i] = ((m & 3) - 1 + (m >> 2 + i & 1)) * 4 + (m >> 2 + parts + 2 * i & 3);
            }
        }
        int second = -1;
        if (dual) second = bits(end -= 2, 2);
        int values = 0;
        for (int i = 0; i < parts; i++) values += ((modes[i] >> 2) + 1) * 2;
        if (values > 18) return false;
        int fit = 20;
        while (fit >= 4 && length(values, fit) > end - start) fit--;
        if (fit < 4) return false;
        numbers(colors, values, fit, start, false);
        for (int i = 0; i < values; i++) colors[i] = color(colors[i], fit);
        for (int i = 0, at = 0; i < parts; at += ((modes[i++] >> 2) + 1) * 2) if (!ends(modes[i], at, ends[i])) return false;
        numbers(weights, count, level, 0, true);
        for (int i = 0; i < count; i++) weights[i] = weight(weights[i], level);

        int ds = (1024 + bw / 2) / (bw - 1), dt = (1024 + bh / 2) / (bh - 1);
        for (int y = 0; y < bh; y++) for (int x = 0; x < bw; x++) {
            int gs = ds * x * (w - 1) + 32 >> 6, gt = dt * y * (h - 1) + 32 >> 6;
            int fs = gs & 15, ft = gt & 15, at = (gs >> 4) + (gt >> 4) * w;
            int w11 = fs * ft + 8 >> 4, w10 = ft - w11, w01 = fs - w11, w00 = 16 - fs - ft + w11;
            for (int p = 0; p < planes; p++)
                grid[p] = at(at, p, planes, count) * w00 + at(at + 1, p, planes, count) * w01 + at(at + w, p, planes, count) * w10 + at(at + w + 1, p, planes, count) * w11 + 8 >> 4;
            int[][] e = ends[parts == 1 ? 0 : part(seed, x, y, parts, bw * bh < 31)];
            for (int c = 0; c < 4; c++) {
                int f = grid[c == second ? 1 : 0];
                out[(y * bw + x) * 4 + c] = (e[0][c] * 257 * (64 - f) + e[1][c] * 257 * f + 32 >> 6) >> 8;
            }
        }
        return true;
    }
    /** Points outside the grid have no part in the result. */
    private int at(int i, int plane, int planes, int count) {
        int k = i * planes + plane;
        return k < count ? weights[k] : 0;
    }

    private static void set(int[] e, int r, int g, int b, int a) {
        e[0] = clamp(r);
        e[1] = clamp(g);
        e[2] = clamp(b);
        e[3] = clamp(a);
    }
    private static int clamp(int v) {
        return Math.max(0, Math.min(255, v));
    }
    private static void contract(int[] e, int r, int g, int b, int a) {
        set(e, r + b >> 1, g + b >> 1, b, a);
    }
    /** Values come as a base and an offset, whose top bits belong to the base. */
    private void offset(int base, int off) {
        colors[base] = colors[base] >> 1 | colors[off] & 0x80;
        int v = colors[off] >> 1 & 0x3f;
        colors[off] = (v & 0x20) != 0 ? v - 0x40 : v;
    }
    /** The two colors that a part of the block goes between. False for those with a high range. */
    private boolean ends(int mode, int at, int[][] e) {
        int[] v = colors;
        int a = at;
        switch (mode) {
            case 0 -> {
                set(e[0], v[a], v[a], v[a], 255);
                set(e[1], v[a + 1], v[a + 1], v[a + 1], 255);
            }
            case 1 -> {
                int l = v[a] >> 2 | v[a + 1] & 0xc0, m = l + (v[a + 1] & 0x3f);
                set(e[0], l, l, l, 255);
                set(e[1], m, m, m, 255);
            }
            case 4 -> {
                set(e[0], v[a], v[a], v[a], v[a + 2]);
                set(e[1], v[a + 1], v[a + 1], v[a + 1], v[a + 3]);
            }
            case 5 -> {
                offset(a, a + 1);
                offset(a + 2, a + 3);
                int m = v[a] + v[a + 1];
                set(e[0], v[a], v[a], v[a], v[a + 2]);
                set(e[1], m, m, m, v[a + 2] + v[a + 3]);
            }
            case 6, 10 -> {
                int s = v[a + 3];
                set(e[0], v[a] * s >> 8, v[a + 1] * s >> 8, v[a + 2] * s >> 8, mode == 6 ? 255 : v[a + 4]);
                set(e[1], v[a], v[a + 1], v[a + 2], mode == 6 ? 255 : v[a + 5]);
            }
            case 8, 12 -> {
                int a0 = mode == 8 ? 255 : v[a + 6], a1 = mode == 8 ? 255 : v[a + 7];
                if (v[a + 1] + v[a + 3] + v[a + 5] >= v[a] + v[a + 2] + v[a + 4]) {
                    set(e[0], v[a], v[a + 2], v[a + 4], a0);
                    set(e[1], v[a + 1], v[a + 3], v[a + 5], a1);
                } else {
                    contract(e[0], v[a + 1], v[a + 3], v[a + 5], a1);
                    contract(e[1], v[a], v[a + 2], v[a + 4], a0);
                }
            }
            case 9, 13 -> {
                offset(a, a + 1);
                offset(a + 2, a + 3);
                offset(a + 4, a + 5);
                if (mode == 13) offset(a + 6, a + 7);
                int a0 = mode == 9 ? 255 : v[a + 6], a1 = mode == 9 ? 255 : a0 + v[a + 7];
                int r = v[a] + v[a + 1], g = v[a + 2] + v[a + 3], b = v[a + 4] + v[a + 5];
                if (v[a + 1] + v[a + 3] + v[a + 5] >= 0) {
                    set(e[0], v[a], v[a + 2], v[a + 4], a0);
                    set(e[1], r, g, b, a1);
                } else {
                    contract(e[0], r, g, b, a1);
                    contract(e[1], v[a], v[a + 2], v[a + 4], a0);
                }
            }
            default -> {
                return false;
            }
        }
        return true;
    }

    /** Which part a pixel belongs to: a fixed noise function. */
    private static int part(int seed, int x, int y, int parts, boolean small) {
        if (small) {
            x <<= 1;
            y <<= 1;
        }
        seed += (parts - 1) * 1024;
        int r = seed;
        r ^= r >>> 15;
        r -= r << 17;
        r += r << 7;
        r += r << 4;
        r ^= r >>> 5;
        r += r << 16;
        r ^= r >>> 7;
        r ^= r >>> 3;
        r ^= r << 6;
        r ^= r >>> 17;
        int s1 = (seed & 1) != 0 ? ((seed & 2) != 0 ? 4 : 5) : parts == 3 ? 6 : 5;
        int s2 = (seed & 1) != 0 ? (parts == 3 ? 6 : 5) : (seed & 2) != 0 ? 4 : 5;
        int[] k = new int[8];
        for (int i = 0; i < 8; i++) {
            int n = r >>> 4 * i & 15;
            k[i] = n * n >> (i % 2 == 0 ? s1 : s2);
        }
        int best = 0, most = -1;
        int[] turn = {14, 10, 6, 2};
        for (int i = 0; i < parts; i++) {
            int v = k[2 * i] * x + k[2 * i + 1] * y + (r >>> turn[i]) & 0x3f;
            if (v > most) {
                most = v;
                best = i;
            }
        }
        return best;
    }
}
