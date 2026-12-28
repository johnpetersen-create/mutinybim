/**
 * The pictures of a character, from the plain files artists keep them in to
 * the small ones an app reads: marks taken off, how strongly a surface shines
 * turned into how rough it is, and no more pixels than can be seen.
 */
import { deflateSync } from "node:zlib";
import { createCanvas } from "@napi-rs/canvas";

/** Red, green, blue and cover for each pixel, the top row first. */
export interface Pixels {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export function blank(width: number, height: number): Pixels {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

/** An uncompressed TGA picture with 24 or 32 bits a pixel. */
export function readTga(bytes: Uint8Array): Pixels {
  const header = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const each = (header[16] ?? 0) / 8;
  if (header.length < 18 || header[1] !== 0 || header[2] !== 2 || (each !== 3 && each !== 4)) throw new Error("This isn't an uncompressed TGA picture with 24 or 32 bits a pixel.");
  const width = header.readUInt16LE(12), height = header.readUInt16LE(14);
  const start = 18 + (header[0] ?? 0);
  if (header.length < start + width * height * each) throw new Error("The TGA picture ends before its last pixel.");
  const topFirst = ((header[17] ?? 0) & 0x20) !== 0;
  const { data } = blank(width, height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const from = start + ((topFirst ? y : height - 1 - y) * width + x) * each, to = (y * width + x) * 4;
    data[to] = header[from + 2] ?? 0;
    data[to + 1] = header[from + 1] ?? 0;
    data[to + 2] = header[from] ?? 0;
    data[to + 3] = each === 4 ? (header[from + 3] ?? 0) : 255;
  }
  return { width, height, data };
}

/** Halved until neither side is over `most`. Colors and cover each on their own, so what lies under a clear part still matches its edge. */
export function shrunk(picture: Pixels, most: number): Pixels {
  if (Math.max(picture.width, picture.height) <= most) return picture;
  const half = blank(Math.floor(picture.width / 2), Math.floor(picture.height / 2));
  const row = picture.width * 4;
  for (let y = 0; y < half.height; y++) for (let x = 0; x < half.width; x++) for (let c = 0; c < 4; c++) {
    const i = y * 2 * row + x * 8 + c;
    half.data[(y * half.width + x) * 4 + c] = ((picture.data[i] ?? 0) + (picture.data[i + 4] ?? 0) + (picture.data[i + row] ?? 0) + (picture.data[i + row + 4] ?? 0)) / 4;
  }
  return shrunk(half, most);
}

/** The strength painted on cheeks in the pictures this was set with, and the roughness usually measured for skin. */
const SKIN_STRENGTH = 26, SKIN_ROUGHNESS = 0.55;

/**
 * How rough a surface is that shines this strongly, from 0 to 255. A shine's
 * brightest point falls with the fourth power of roughness.
 */
export function roughnessOf(strength: number, least = 0.2): number {
  return Math.min(1, Math.max(least, SKIN_ROUGHNESS * (Math.max(1, strength) / SKIN_STRENGTH) ** -0.25));
}

/** A picture of how strongly each spot shines as the one a character file takes: green is roughness, blue is metal. */
export function roughnessPicture(strength: Pixels, least?: number): Pixels {
  const out = blank(strength.width, strength.height);
  for (let i = 0; i < out.data.length; i += 4) {
    const { data } = strength;
    const gray = 0.299 * (data[i] ?? 0) + 0.587 * (data[i + 1] ?? 0) + 0.114 * (data[i + 2] ?? 0);
    out.data.set([255, Math.round(roughnessOf(gray, least) * 255), 0, 255], i);
  }
  return out;
}

/** A place to cover, as shares of the picture's width and height from its upper left corner. `from`: the corner of what is laid over it; left out: the color round it. */
export interface Cover {
  readonly at: readonly [number, number];
  readonly size: readonly [number, number];
  readonly from?: readonly [number, number] | undefined;
}

/** Prints, labels and makers' marks taken off: what is beside them laid over, with a soft edge. */
export function covered(picture: Pixels, covers: readonly Cover[]): Pixels {
  const { width, height } = picture;
  const data = picture.data.slice();
  const pixel = (x: number, y: number) => (Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))) * 4;
  for (const { at, size, from } of covers) {
    const x0 = Math.round(at[0] * width), y0 = Math.round(at[1] * height);
    const w = Math.round(size[0] * width), h = Math.round(size[1] * height);
    const before = data.slice();
    const plain = from ? null : middleOfRim(before, x0, y0, w, h, pixel);
    const soft = from ? Math.max(2, Math.floor(Math.min(w, h) / 14)) : 2;
    const dx = from ? Math.round(from[0] * width) - x0 : 0, dy = from ? Math.round(from[1] * height) - y0 : 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const share = Math.min(1, (Math.min(x, y, w - 1 - x, h - 1 - y) + 1) / soft);
      const to = pixel(x0 + x, y0 + y), over = pixel(x0 + x + dx, y0 + y + dy);
      for (let c = 0; c < 3; c++) data[to + c] = (before[to + c] ?? 0) * (1 - share) + (plain?.[c] ?? before[over + c] ?? 0) * share;
    }
  }
  return { width, height, data };
}

function middleOfRim(data: Uint8ClampedArray, x0: number, y0: number, w: number, h: number, pixel: (x: number, y: number) => number): number[] {
  const rim: number[] = [];
  for (let x = 0; x < w; x++) rim.push(pixel(x0 + x, y0), pixel(x0 + x, y0 + h - 1));
  for (let y = 0; y < h; y++) rim.push(pixel(x0, y0 + y), pixel(x0 + w - 1, y0 + y));
  return [0, 1, 2].map((c) => rim.map((i) => data[i + c] ?? 0).sort((a, b) => a - b)[Math.floor(rim.length / 2)] ?? 0);
}

/**
 * Which way up the green of a picture of slopes is. The slopes of one surface
 * agree with each other only when it is read the right way: how a slope to the
 * side changes going up is how the slope up changes going sideways. From -1 to
 * 1; below 0 the green must be turned.
 */
export function slopesAgree(picture: Pixels): number {
  const { width, height, data } = shrunk(picture, Math.max(1, Math.floor(Math.max(picture.width, picture.height) / 2)));
  const slope = (x: number, y: number, c: number) => ((data[(y * width + x) * 4 + c] ?? 0) / 127.5 - 1) / Math.max(0.3, (data[(y * width + x) * 4 + 2] ?? 0) / 127.5 - 1);
  let n = 0, su = 0, sv = 0, suu = 0, svv = 0, suv = 0;
  for (let y = 1; y < height; y++) for (let x = 1; x < width; x++) {
    const u = slope(x, y - 1, 0) - slope(x, y, 0), v = slope(x, y, 1) - slope(x - 1, y, 1);
    if (Math.abs(u) + Math.abs(v) <= 0.01) continue;
    n++; su += u; sv += v; suu += u * u; svv += v * v; suv += u * v;
  }
  const spread = Math.sqrt((n * suu - su * su) * (n * svv - sv * sv));
  return spread > 0 ? (n * suv - su * sv) / spread : 0;
}

/** Its green the other way up. */
export function greenTurned({ width, height, data }: Pixels): Pixels {
  return { width, height, data: data.map((v, i) => (i % 4 === 1 ? 255 - v : v)) };
}

export function writeJpeg({ width, height, data }: Pixels, quality: number): Uint8Array {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(width, height);
  image.data.set(data);
  ctx.putImageData(image, 0, 0);
  return new Uint8Array(canvas.encodeSync("jpeg", quality));
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });

/**
 * A PNG that keeps the color under clear pixels, which a canvas throws away
 * and hair needs at its edges. `steps`: how many shades of each color are
 * kept; fewer make a smaller file.
 */
export function writePng({ width, height, data }: Pixels, steps = 256): Uint8Array {
  const wide = width * 4;
  const raw = Buffer.alloc((wide + 1) * height);
  const kept = data.map((v) => Math.round((Math.round((v / 255) * (steps - 1)) / (steps - 1)) * 255));
  for (let y = 0; y < height; y++) {
    // Each row as what differs from the pixel before it or the one above, whichever is less.
    const rows = [1, 2].map((filter) => {
      const row = Buffer.alloc(wide + 1);
      row[0] = filter;
      let sum = 0;
      for (let i = 0; i < wide; i++) {
        const near = filter === 1 ? (i >= 4 ? kept[y * wide + i - 4] ?? 0 : 0) : (y > 0 ? kept[(y - 1) * wide + i] ?? 0 : 0);
        const by = ((kept[y * wide + i] ?? 0) - near) & 255;
        row[i + 1] = by;
        sum += Math.min(by, 256 - by);
      }
      return { row, sum };
    });
    const best = rows.reduce((a, b) => (b.sum < a.sum ? b : a));
    best.row.copy(raw, y * (wide + 1));
  }
  const chunk = (type: string, body: Buffer) => {
    const out = Buffer.alloc(body.length + 12);
    out.writeUInt32BE(body.length, 0);
    out.write(type, 4, "latin1");
    body.copy(out, 8);
    let crc = 0xffffffff;
    for (const b of out.subarray(4, body.length + 8)) crc = (CRC[(crc ^ b) & 255] ?? 0) ^ (crc >>> 8);
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 8);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 6, 0, 0, 0], 8);
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]));
}
