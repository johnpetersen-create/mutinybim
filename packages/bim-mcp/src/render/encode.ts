// SPDX-License-Identifier: Apache-2.0
import { crc32, deflateSync } from "node:zlib";

/**
 * The picture format a render job writes, with no dependencies: 8-bit RGB PNG
 * (each row filtered with Sub, then deflated). A flythrough's frames go into
 * the kernel's stored ZIP, as they are already deflated.
 */

const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

function u32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, false);
  return b;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const body = new Uint8Array(typeBytes.length + data.length);
  body.set(typeBytes, 0);
  body.set(data, typeBytes.length);
  const out = new Uint8Array(12 + data.length);
  out.set(u32(data.length), 0);
  out.set(body, 4);
  out.set(u32(crc32(body)), 8 + data.length);
  return out;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Text the PNG carries in `tEXt` chunks (Latin-1 keys and values). */
export type PngText = Readonly<Record<string, string>>;

/** Encode 8-bit RGB pixels (3 bytes each, rows from the top) as a PNG. */
export function encodePng(rgb: Uint8Array, width: number, height: number, text: PngText = {}): Uint8Array {
  if (rgb.length !== width * height * 3) throw new Error(`encodePng: expected ${width * height * 3} bytes, got ${rgb.length}.`);
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width, false);
  v.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor RGB
  const stride = width * 3;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const o = y * (stride + 1);
    raw[o] = 1; // Sub filter
    const r = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= 3 ? rgb[r + x - 3] ?? NaN : 0;
      raw[o + 1 + x] = ((rgb[r + x] ?? NaN) - left) & 0xff;
    }
  }
  const texts = Object.entries(text).map(([k, val]) => chunk("tEXt", latin1(`${k}\0${val}`)));
  return concat([PNG_SIGNATURE, chunk("IHDR", ihdr), ...texts, chunk("IDAT", deflateSync(raw, { level: 6 })), chunk("IEND", new Uint8Array(0))]);
}

function latin1(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    out[i] = c < 256 ? c : 0x3f;
  }
  return out;
}

/** A PNG's size and color type from its header, or null when the bytes are not a PNG. */
export function readPngHeader(bytes: Uint8Array): { readonly width: number; readonly height: number; readonly bitDepth: number; readonly colorType: number } | null {
  if (bytes.length < 33) return null;
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (String.fromCharCode(...bytes.subarray(12, 16)) !== "IHDR") return null;
  return { width: v.getUint32(16, false), height: v.getUint32(20, false), bitDepth: v.getUint8(24), colorType: v.getUint8(25) };
}
