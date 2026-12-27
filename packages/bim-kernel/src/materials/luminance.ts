// SPDX-License-Identifier: Apache-2.0

/** Convert a normalized sRGB component to linear light. */
export function linearLight(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Linear relative luminance of a packed 24-bit sRGB colour, before material reflectance limits. */
export function relativeLuminance(rgb: number): number {
  const r = linearLight(((rgb >> 16) & 0xff) / 255);
  const g = linearLight(((rgb >> 8) & 0xff) / 255);
  const b = linearLight((rgb & 0xff) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The gray a color prints as in black and white: 0 black, 1 white. Fills on plans, cuts by material and shaded surfaces all use it. */
export function greyOfColor(rgb: number): number {
  return (0.299 * ((rgb >> 16) & 0xff) + 0.587 * ((rgb >> 8) & 0xff) + 0.114 * (rgb & 0xff)) / 255;
}

/** Parse a #rrggbb string to a 24-bit integer color (0xRRGGBB). */
export function parseHexColor(hex: string): number | null {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return null;
  return parseInt(hex.slice(1), 16);
}
