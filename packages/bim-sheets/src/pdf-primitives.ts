import { rgb, type RGB } from "pdf-lib";

/** Deterministic 6-letter uppercase ISO 32000-1 §9.6.4 subset tag from `seed`. */
export function pdfSubsetTag(seed: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < seed.length; i++) {
    const c = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  let out = "";
  let v1 = h1;
  let v2 = h2;
  for (let i = 0; i < 6; i++) {
    const v = i < 3 ? v1 : v2;
    out += String.fromCharCode(65 + (v % 26));
    if (i < 3) v1 = Math.floor(v1 / 26);
    else v2 = Math.floor(v2 / 26);
  }
  return out;
}

/**
 * Parse a CSS hex (`#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`) or `rgb(...)`/`rgba(...)` color into a finite PDF RGB.
 * Falls back to black ink (`0, 0, 0`) for `currentColor`, CSS custom properties (`var(--...)`), or unparseable strings
 * so PDF content streams never receive NaN or corrupted channel values.
 */
export function parsePdfColor(raw: string | null | undefined): RGB {
  if (!raw) return rgb(0, 0, 0);
  const s = raw.trim();
  if (!s) return rgb(0, 0, 0);
  if (s[0] === "#") {
    const hex = s.slice(1);
    if (/^[0-9a-fA-F]{6}$/.test(hex) || /^[0-9a-fA-F]{8}$/.test(hex)) {
      const v = Number.parseInt(hex.slice(0, 6), 16);
      return rgb(((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255);
    }
    if (/^[0-9a-fA-F]{3}$/.test(hex) || /^[0-9a-fA-F]{4}$/.test(hex)) {
      const channel = (at: number) => (Number.parseInt(hex.charAt(at), 16) * 17) / 255;
      return rgb(channel(0), channel(1), channel(2));
    }
    return rgb(0, 0, 0);
  }
  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(s);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]), g = Number(rgbMatch[2]), b = Number(rgbMatch[3]);
    // The pattern lets "1.2.3" through, which is not a number.
    // The PDF paints opacity separately, but an invalid alpha still makes the color invalid.
    const alpha = Number(rgbMatch[4] ?? 1);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(alpha)) return rgb(0, 0, 0);
    const clamp = (n: number) => Math.min(255, n) / 255;
    return rgb(clamp(r), clamp(g), clamp(b));
  }
  if (s.toLowerCase() === "white") return rgb(1, 1, 1);
  return rgb(0, 0, 0);
}
