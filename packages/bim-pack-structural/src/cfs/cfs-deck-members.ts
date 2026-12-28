// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "@permitzip/bim-kernel";
import type { CfsShape } from "./cfs-section";

/**
 * The members of a steel floor or roof as the thin steel they are: a C-section
 * is a web, two flanges and two lips, a track has no lips and a strap is flat.
 * Nothing is drawn, cut, clashed or saved as the solid block a joist of wood
 * would be, and bends are drawn square. World mm throughout.
 */

const IN = 25.4;

export type CfsDeckRole =
  | "joist" | "tail_joist" | "rim_track" | "band_track" | "girder"
  | "rafter" | "jack_rafter" | "tail_rafter" | "hip_rafter" | "valley_rafter" | "valley_plate" | "ridge_beam" | "ridge_board" | "rafter_tie"
  | "trimmer" | "header" | "post" | "blocking" | "strap";

/** A flat piece: a plan outline between two planes with one tilt. Heights are at `tilt.at`, or everywhere without one. */
export interface CfsPiece {
  readonly outline: readonly Vec2[];
  readonly z0: number;
  readonly z1: number;
  readonly tilt?: { readonly at: Vec2; readonly rise: Vec2 };
}

/** How one end is carried, and by which of the stated connections. A seat has a length to bear on. */
export interface CfsDeckSupport {
  /** The wall, beam or member that takes it. */
  readonly id: string;
  /** Along the member's plan centreline from `a`, mm. */
  readonly atMm: number;
  readonly bearingMm: number;
  readonly end: "seat" | "hung" | "unstated";
}

export interface CfsDeckMember {
  readonly key: string;
  readonly id: string;
  readonly role: CfsDeckRole;
  readonly designation: string;
  /** The member this is a ply of; its own key where it stands alone. Loads, checks and overrides go by it. */
  readonly beam: string;
  readonly ply: number;
  readonly plies: number;
  readonly pair?: "back_to_back" | "box";
  readonly openingId?: string;
  readonly carrierId?: string;
  readonly facetId?: string;
  /** Plan centreline; a post has a = b. */
  readonly a: Vec2;
  readonly b: Vec2;
  readonly lengthMm: number;
  /** Rise over run from a to b. */
  readonly slope: number;
  readonly outline: readonly Vec2[];
  readonly zMin: number;
  readonly zMax: number;
  readonly pieces: readonly CfsPiece[];
  readonly supports: readonly CfsDeckSupport[];
  /** Between the outer bearings, along the plan. */
  readonly spanMm: number | null;
  /** The plane of its top, for a saved part. */
  readonly top: { readonly at: Vec2; readonly z: number; readonly rise: Vec2 };
  readonly dropMm: number;
  readonly widthMm: number;
  /** Which side of a→b its web is on: 1 left, -1 right. */
  readonly web: 1 | -1;
  /** Where an end is not cut square: how far along a→b the cut moves for each mm left of the middle, at a and at b. */
  readonly skew?: CfsSkew;
  /** Middles of the holes in its web, mm along a→b. */
  readonly punchoutsMm?: readonly number[];
  /** A tie: the two rafters it joins, how far its middle is from theirs at the wall, and their rise from there to the ridge. */
  readonly ties?: { readonly rafters: readonly [string, string]; readonly offMm: number; readonly riseMm: number };
}
export type CfsSkew = readonly [number, number];

export const unit = (a: Vec2, b: Vec2): Vec2 => { const l = Math.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / l, y: (b.y - a.y) / l }; };
export const deckStrip = (a: Vec2, b: Vec2, s0: number, s1: number, skew: CfsSkew = [0, 0]): Vec2[] => {
  const d = unit(a, b);
  const n = { x: -d.y, y: d.x };
  const at = (p: Vec2, s: number, k: number) => ({ x: p.x + n.x * s + d.x * s * k, y: p.y + n.y * s + d.y * s * k });
  return [at(a, s0, skew[0]), at(b, s0, skew[1]), at(b, s1, skew[1]), at(a, s1, skew[0])];
};
const flat = (rise: Vec2) => Math.hypot(rise.x, rise.y) < 1e-9;

/** Holes at mid-depth in a level member's web, by their middles along it. */
export interface CfsWebHoles { readonly atMm: readonly number[]; readonly widthMm: number; readonly lengthMm: number }

/** A C-section or track along a→b: `drop` is plumb, and so are its thicknesses once the top slopes. */
export function cfsPieces(shape: CfsShape, a: Vec2, b: Vec2, top: { readonly at: Vec2; readonly z: number; readonly rise: Vec2 }, dropMm: number, web: 1 | -1, skew: CfsSkew = [0, 0], holes?: CfsWebHoles): CfsPiece[] {
  const k = Math.hypot(1, top.rise.x, top.rise.y);
  const [w, t, tz, lip] = [shape.flangeIn * IN, shape.thicknessIn * IN, shape.thicknessIn * IN * k, shape.lipIn * IN * k];
  const tilt = flat(top.rise) ? {} : { tilt: { at: top.at, rise: top.rise } };
  const [z1, z0] = [top.z, top.z - dropMm];
  const make = (s0: number, s1: number, lo: number, hi: number): CfsPiece => ({ outline: deckStrip(a, b, Math.min(s0 * web, s1 * web), Math.max(s0 * web, s1 * web), skew), z0: lo, z1: hi, ...tilt });
  const h = w / 2;
  // Above and below the holes the web runs the whole length; between them it is cut into lengths.
  const web_ = (): CfsPiece[] => {
    if (!holes?.atMm.length) return [make(h - t, h, z0, z1)];
    const [mid, long, d] = [(z0 + z1) / 2, Math.hypot(b.x - a.x, b.y - a.y), unit(a, b)];
    const at = (mm: number): Vec2 => ({ x: a.x + d.x * mm, y: a.y + d.y * mm });
    const [lo, hi] = [mid - holes.widthMm / 2, mid + holes.widthMm / 2];
    const cuts = [0, ...holes.atMm.flatMap((x) => [x - holes.lengthMm / 2, x + holes.lengthMm / 2]), long];
    const between = Array.from({ length: cuts.length / 2 }, (_, i) => {
      const [from, to] = [cuts[2 * i] ?? 0, cuts[2 * i + 1] ?? long];
      return { outline: deckStrip(at(from), at(to), Math.min((h - t) * web, h * web), Math.max((h - t) * web, h * web), [i === 0 ? skew[0] : 0, to === long ? skew[1] : 0]), z0: lo, z1: hi };
    });
    return [make(h - t, h, hi, z1), make(h - t, h, z0, lo), ...between];
  };
  return [
    ...web_(),
    make(-h, h - t, z1 - tz, z1), make(-h, h - t, z0, z0 + tz),
    ...(lip > tz ? [make(-h, -h + t, z1 - lip, z1 - tz), make(-h, -h + t, z0 + tz, z0 + lip)] : []),
  ];
}

/** A track laid flat along a→b, web up and flanges down, on a plane that may tilt both ways. */
export function cfsPlatePieces(shape: CfsShape, a: Vec2, b: Vec2, top: { readonly at: Vec2; readonly z: number; readonly rise: Vec2 }, dropMm: number): CfsPiece[] {
  const [h, t, tz] = [(shape.webIn * IN) / 2, shape.thicknessIn * IN, shape.thicknessIn * IN * Math.hypot(1, top.rise.x, top.rise.y)];
  const tilt = flat(top.rise) ? {} : { tilt: { at: top.at, rise: top.rise } };
  const make = (s0: number, s1: number, z0: number, z1: number): CfsPiece => ({ outline: deckStrip(a, b, s0, s1), z0, z1, ...tilt });
  return [make(-h, h, top.z - tz, top.z), make(-h, -h + t, top.z - dropMm, top.z - tz), make(h - t, h, top.z - dropMm, top.z - tz)];
}

/** An upright C in plan, its web along the y axis of (x, y). */
export function cfsPostPieces(shape: CfsShape, at: (x: number, y: number) => Vec2, centre: number, z0: number, z1: number, web: 1 | -1): CfsPiece[] {
  const [w, d, t, lip] = [shape.flangeIn * IN, shape.depthIn * IN, shape.thicknessIn * IN, shape.lipIn * IN];
  const box = (x0: number, x1: number, y0: number, y1: number): CfsPiece => ({ outline: [at(centre + x0 * web, y0), at(centre + x1 * web, y0), at(centre + x1 * web, y1), at(centre + x0 * web, y1)], z0, z1 });
  const [h, v] = [w / 2, d / 2];
  return [box(h - t, h, -v, v), box(-h, h - t, v - t, v), box(-h, h - t, -v, -v + t), ...(lip > t ? [box(-h, -h + t, v - lip, v - t), box(-h, -h + t, -v + t, -v + lip)] : [])];
}

/** Which side each ply's web is on, by its place across the member: 0 is furthest right of a→b. */
export function webSide(place: number, plies: number, pair: "back_to_back" | "box"): 1 | -1 {
  if (plies < 2) return -1;
  return (place === 0) === (pair === "back_to_back") ? 1 : -1;
}

export const pieceZ = (p: CfsPiece, z: number, at: Vec2): number => (p.tilt ? z + p.tilt.rise.x * (at.x - p.tilt.at.x) + p.tilt.rise.y * (at.y - p.tilt.at.y) : z);

const skewDeg = (k: CfsSkew): [number, number] => { const [p, q] = k.map((v) => Math.round((Math.atan(Math.abs(v)) * 1800) / Math.PI) / 10).sort((x, y) => x - y); return [p ?? 0, q ?? 0]; };
export interface CfsDeckCutRow { readonly designation: string; readonly role: CfsDeckRole; readonly lengthMm: number; readonly slope: number; /** Degrees each end is off square in plan, where one is. */ readonly skewDeg?: readonly [number, number]; readonly count: number }
/** What to cut: section, use, length and the slope of the end cuts, longest first. */
export function cfsDeckCutList(members: readonly CfsDeckMember[]): CfsDeckCutRow[] {
  const rows = new Map<string, CfsDeckCutRow>();
  for (const m of members) {
    // Only a turned roof's noise comes off the slope: rounded further, a metric list could give a pitch its roof doesn't have.
    const row = { designation: m.designation, role: m.role, lengthMm: Math.round(m.lengthMm), slope: Math.round(Math.abs(m.slope) * 1e9) / 1e9, ...(m.skew ? { skewDeg: skewDeg(m.skew) } : {}) };
    const key = JSON.stringify(row);
    rows.set(key, { ...row, count: (rows.get(key)?.count ?? 0) + 1 });
  }
  return [...rows.values()].sort((x, y) => x.designation.localeCompare(y.designation) || x.role.localeCompare(y.role) || y.lengthMm - x.lengthMm || x.slope - y.slope);
}
