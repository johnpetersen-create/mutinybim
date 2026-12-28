// SPDX-License-Identifier: Apache-2.0
/**
 * Eyes get used to the color of the lamps round them. A room lit by warm lamps
 * looks warm, and not orange. Only what passes for white is got used to: a red
 * emergency lamp stays as red as it is.
 */
import * as THREE from "three";
import { luminance } from "./adaptive-ink";
import { kelvinToHex } from "./atmosphere-controller";

/** How much of a lamp's tint goes in the end. All of it, and lamps of 2700 and 4000 K would look alike. */
const USED_TO = 0.75;
/** Daylight lies by the windows and lamps shine all over a room, so eyes in it go by the lamps this many times more. */
const BY_LAMPS = 3;
/** Lamps for rooms are made from about 2500 to 8000 K. Past these, such as a candle's orange, a color is meant as a color. */
const WHITES_K = { none: 2000, all: 2500, allTo: 8000, noneTo: 12_000 } as const;
/** How far off the line of lamp whites a color may lie, in CIE 1976 u'v': up to the first it is white, past the second it is a color. */
const OFF_WHITE = { white: 0.01, color: 0.025 } as const;

interface Chroma {
  readonly u: number;
  readonly v: number;
}

function chromaOf({ r, g, b }: THREE.Color): Chroma {
  const x = 0.4124 * r + 0.3576 * g + 0.1805 * b, y = 0.2126 * r + 0.7152 * g + 0.0722 * b, z = 0.0193 * r + 0.1192 * g + 0.9505 * b;
  const d = x + 15 * y + 3 * z || 1;
  return { u: (4 * x) / d, v: (9 * y) / d };
}

let line: readonly (Chroma & { readonly kelvin: number })[] | null = null;

/** The whites a glowing thing has, from candle to blue sky, at even steps to the eye. */
function whites(): NonNullable<typeof line> {
  line ??= Array.from({ length: 25 }, (_, i) => {
    const kelvin = 1e6 / (640 - 24 * i);
    return { kelvin, ...chromaOf(new THREE.Color(kelvinToHex(kelvin))) };
  });
  return line;
}

/** How far a lamp's color passes for white: 1 for any ordinary lamp, 0 for a color somebody chose as one. */
export function lampWhiteness(colorHex: number): number {
  const color = new THREE.Color(colorHex);
  if (luminance(color) === 0) return 0;
  const { u, v } = chromaOf(color);
  let off = Infinity, kelvin = 0;
  const points = whites();
  for (const [i, from] of points.entries()) {
    const to = points[i + 1];
    if (!to) break;
    const du = to.u - from.u, dv = to.v - from.v;
    const along = THREE.MathUtils.clamp(((u - from.u) * du + (v - from.v) * dv) / (du * du + dv * dv), 0, 1);
    const away = Math.hypot(from.u + along * du - u, from.v + along * dv - v);
    if (away >= off) continue;
    off = away;
    kelvin = THREE.MathUtils.lerp(from.kelvin, to.kelvin, along);
  }
  const { smoothstep } = THREE.MathUtils;
  return (1 - smoothstep(off, OFF_WHITE.white, OFF_WHITE.color)) * smoothstep(kelvin, WHITES_K.none, WHITES_K.all) * (1 - smoothstep(kelvin, WHITES_K.allTo, WHITES_K.noneTo));
}

/**
 * What lamps look like to someone used to them, as a share of each of red,
 * green and blue, written to `out`. `lamps` is the light the white ones throw
 * where they stand, `day` how much daylight there is in the same units, and
 * `how` 0 for not used to them at all, 1 for as far as eyes go. As bright as
 * before, only less tinted.
 */
export function usedToLamps(lamps: THREE.Color, day: number, how: number, out: THREE.Color): THREE.Color {
  const light = luminance(lamps);
  if (light <= 0 || how <= 0) return out.setRGB(1, 1, 1);
  const share = USED_TO * how * (light / (light + day / BY_LAMPS));
  const less = (channel: number) => Math.max(channel / light, 1e-3) ** -share;
  const { r, g, b } = lamps;
  out.setRGB(less(r) * r, less(g) * g, less(b) * b);
  const bright = light / luminance(out);
  return out.setRGB(less(r), less(g), less(b)).multiplyScalar(bright);
}
