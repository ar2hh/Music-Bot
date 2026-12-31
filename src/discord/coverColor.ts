// The main colour of a song's cover, for the edge of the player card.
import { inflateSync } from "node:zlib";
import { logger } from "../logger.ts";

const SIZE = 24;
const TIMEOUT_MS = 4000;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_PIXELS = 5000 * 5000;
const MAX_CACHED = 500;
// Covers come from whatever a track names, so only the picture servers of the music sites are asked.
const HOSTS = [/^i\.ytimg\.com$/, /^img\.youtube\.com$/, /^lh3\.googleusercontent\.com$/, /^yt3\.(ggpht|googleusercontent)\.com$/, /\.sndcdn\.com$/, /^i\.scdn\.co$/, /\.bcbits\.com$/, /^static-cdn\.jtvnw\.net$/, /^c\.saavncdn\.com$/];

type Rgb = readonly [number, number, number];

const CHANNELS: Partial<Record<number, number>> = { 0: 1, 2: 3, 4: 2, 6: 4 };

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

// What each PNG row filter adds: from the left, above and above-left byte.
const FILTERS: readonly ((a: number, b: number, c: number) => number)[] = [() => 0, (a) => a, (_a, b) => b, (a, b) => (a + b) >> 1, paeth];

function unfilter(raw: Uint8Array, width: number, height: number, channels: number): Uint8Array {
  const stride = width * channels;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = FILTERS[raw[y * (stride + 1)] ?? 0] ?? paeth;
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x;
      // Left of the first pixel there is nothing; above the first row the index is negative.
      const before = (from: number): number => (x >= channels ? (out[from - channels] ?? 0) : 0);
      out[at] = (raw[at + y + 1] ?? 0) + filter(before(at), out[at - stride] ?? 0, before(at - stride));
    }
  }
  return out;
}

// Reads the small 8-bit PNG Bun makes; Bun has no way to hand out pixels.
export function pngPixels(png: Uint8Array): Rgb[] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const [width, height, channels] = [view.getUint32(16), view.getUint32(20), CHANNELS[png[25] ?? -1]];
  if (!channels || png[24] !== 8) return [];
  const data: Uint8Array[] = [];
  for (let at = 8; at + 8 <= png.length; at += view.getUint32(at) + 12) {
    if (String.fromCharCode(...png.subarray(at + 4, at + 8)) === "IDAT") data.push(png.subarray(at + 8, at + 8 + view.getUint32(at)));
  }
  const bytes = unfilter(inflateSync(Buffer.concat(data)), width, height, channels);
  return Array.from({ length: width * height }, (_, index) => {
    const at = index * channels;
    const red = bytes[at] ?? 0;
    return channels < 3 ? [red, red, red] : [red, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0];
  });
}

function toHsl([red, green, blue]: Rgb): { h: number; s: number; l: number } {
  const [r, g, b] = [red / 255, green / 255, blue / 255];
  const [max, min] = [Math.max(r, g, b), Math.min(r, g, b)];
  const [l, range] = [(max + min) / 2, max - min];
  if (range === 0) return { h: 0, s: 0, l };
  const s = range / (1 - Math.abs(2 * l - 1));
  const sector = max === r ? ((g - b) / range + 6) % 6 : max === g ? (b - r) / range + 2 : (r - g) / range + 4;
  return { h: sector * 60, s, l };
}

function fromHsl(h: number, s: number, l: number): number {
  const channel = (n: number): number => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return (channel(0) << 16) | (channel(8) << 8) | channel(4);
}

const HUE_STEP = 30;

// The strongest hue, brightened or darkened until it shows on a light and a dark background. Undefined without any colour.
export function mainColor(pixels: readonly Rgb[]): number | undefined {
  const buckets = new Map<number, { weight: number; h: number; s: number; l: number }>();
  for (const pixel of pixels) {
    const { h, s, l } = toHsl(pixel);
    if (s < 0.2 || l < 0.12 || l > 0.92) continue;
    const key = Math.floor(h / HUE_STEP);
    const sum = buckets.get(key) ?? { weight: 0, h: 0, s: 0, l: 0 };
    buckets.set(key, { weight: sum.weight + s, h: sum.h + h * s, s: sum.s + s * s, l: sum.l + l * s });
  }
  const best = [...buckets.values()].sort((a, b) => b.weight - a.weight)[0];
  if (!best || best.weight < pixels.length * 0.02) return undefined;
  return fromHsl(best.h / best.weight, Math.max(0.45, best.s / best.weight), Math.min(0.7, Math.max(0.5, best.l / best.weight)));
}

const colors = new Map<string, number | undefined>();

export function isCoverHost(url: string): boolean {
  const parsed = URL.parse(url);
  return parsed?.protocol === "https:" && parsed.port === "" && HOSTS.some((host) => host.test(parsed.hostname));
}

async function readCover(url: string): Promise<number | undefined> {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok || Number(response.headers.get("content-length") ?? 0) > MAX_BYTES) return undefined;
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > MAX_BYTES) return undefined;
  return mainColor(pngPixels(await new Bun.Image(bytes, { maxPixels: MAX_PIXELS }).resize(SIZE, SIZE, { filter: "box" }).png().bytes()));
}

// Known only after loadCoverColor.
export const coverColor = (url: string | null | undefined): number | undefined => (url ? colors.get(url) : undefined);

// True when a colour was found that was not known before. Never rejects.
export async function loadCoverColor(url: string | null | undefined, read = readCover): Promise<boolean> {
  if (!url || colors.has(url) || !isCoverHost(url)) return false;
  if (colors.size >= MAX_CACHED) colors.delete(colors.keys().next().value ?? "");
  // Set first, so a cover that fails is not asked for again and again.
  colors.set(url, undefined);
  try {
    const color = await read(url);
    colors.set(url, color);
    return color !== undefined;
  } catch (error) {
    logger.debug(`Could not read the colour of a cover: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}
