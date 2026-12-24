/** What a picture file is, read from its bytes: never from its name or from what a sender says it is. */

export interface PictureSize {
  readonly w: number;
  readonly h: number;
}

const viewOf = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);

export function pngSize(b: Uint8Array): PictureSize | null {
  // Signature, then the IHDR chunk: length (4), "IHDR" (4), width (4), height (4).
  if (b.length < 24) return null;
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!sig.every((v, i) => b[i] === v)) return null;
  if (b[12] !== 0x49 || b[13] !== 0x48 || b[14] !== 0x44 || b[15] !== 0x52) return null;
  const view = viewOf(b);
  const w = view.getUint32(16);
  const h = view.getUint32(20);
  return w > 0 && h > 0 ? { w, h } : null;
}

export function jpegSize(b: Uint8Array): PictureSize | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  const view = viewOf(b);
  let i = 2;
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = view.getUint8(i + 1);
    // Fill bytes and markers that carry no length.
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    const len = view.getUint16(i + 2);
    if (len < 2) return null;
    // Start of frame (baseline, progressive, …), not DHT (C4), JPG (C8) or DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 8 >= b.length) return null;
      const h = view.getUint16(i + 5);
      const w = view.getUint16(i + 7);
      return w > 0 && h > 0 ? { w, h } : null;
    }
    i += 2 + len;
  }
  return null;
}

function webpSize(b: Uint8Array): PictureSize | null {
  const word = (at: number) => String.fromCharCode(b[at] ?? 0, b[at + 1] ?? 0, b[at + 2] ?? 0, b[at + 3] ?? 0);
  if (b.length < 30 || word(0) !== "RIFF" || word(8) !== "WEBP") return null;
  const view = viewOf(b);
  const u16 = (at: number) => view.getUint16(at, true);
  switch (word(12)) {
    case "VP8X":
      return { w: 1 + (u16(24) | (view.getUint8(26) << 16)), h: 1 + (u16(27) | (view.getUint8(29) << 16)) };
    case "VP8 ": {
      const w = u16(26) & 0x3fff;
      const h = u16(28) & 0x3fff;
      return b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a && w > 0 && h > 0 ? { w, h } : null;
    }
    case "VP8L":
      return b[20] === 0x2f ? { w: 1 + (u16(21) & 0x3fff), h: 1 + ((u16(22) >> 6) | ((view.getUint8(24) & 0x0f) << 10)) } : null;
    default:
      return null;
  }
}

/** The most a picture file on a surface may be. Checked before anything decodes it, so a small file can't unpack into a huge one. */
export const PICTURE_LIMITS = { bytes: 8 * 1024 * 1024, sidePx: 4096 } as const;

export type PictureMime = "image/png" | "image/jpeg" | "image/webp";

export interface PictureFile {
  readonly mime: PictureMime;
  readonly widthPx: number;
  readonly heightPx: number;
}

/** A PNG, JPEG or WebP file's type and size, or why it can't be used. */
export function readPictureFile(bytes: Uint8Array): PictureFile | { readonly problem: string } {
  if (bytes.length > PICTURE_LIMITS.bytes) return { problem: `The picture is ${(bytes.length / 1024 / 1024).toFixed(1)} MB; the most is ${PICTURE_LIMITS.bytes / 1024 / 1024} MB.` };
  const png = pngSize(bytes);
  const jpeg = png ? null : jpegSize(bytes);
  const size = png ?? jpeg ?? webpSize(bytes);
  if (!size) return { problem: "This isn't a PNG, JPEG or WebP picture." };
  if (size.w > PICTURE_LIMITS.sidePx || size.h > PICTURE_LIMITS.sidePx) return { problem: `The picture is ${size.w} by ${size.h} pixels; the most is ${PICTURE_LIMITS.sidePx} on a side.` };
  return { mime: png ? "image/png" : jpeg ? "image/jpeg" : "image/webp", widthPx: size.w, heightPx: size.h };
}
