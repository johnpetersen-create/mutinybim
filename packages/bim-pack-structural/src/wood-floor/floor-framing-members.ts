// SPDX-License-Identifier: Apache-2.0
import { lengthText, signedPolygonArea, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { postSeats } from "../wood-framing/post-seats";
import type { FindingSeverity, FramingFinding } from "../wood-framing/wall-framing-members";

/**
 * Wood floor framing worked out from a floor outline: a pure function, in mm,
 * in the floor's own frame (u along the joists, v across them).
 *
 * The floor stores only what the engineer chose (stock, spacing, supports,
 * girders, openings, blocking rows, joist overrides). Everything below is
 * derived on every read:
 *
 * - Rim joists across the joist ends (each edge at right angles to the joists)
 *   run through; band joists along the edges parallel to the joists butt
 *   between them. Along an edge at any other angle the rim follows the edge,
 *   mitred at its corners, and the joists are cut to it. An edge too close to
 *   the joists' own direction, or shorter than a joist space (a curve drawn in
 *   facets), is refused.
 * - Common joists at the stated spacing from the layout edge, in every stretch
 *   of the floor the joist line crosses (an L-shaped floor gives two stretches).
 * - Each joist is cut over every interior support it crosses (a wall, a beam
 *   or a girder) and every piece must bear on a support at both ends, or frame
 *   into a header. An end with nothing under it is a missing support, and the
 *   framing is incomplete, unless the engineer states that the joists
 *   cantilever over their last support, and how far back they run: then each is
 *   one uncut piece from its free end to the first support at least that far
 *   back, with blocking over the support it cantilevers from.
 * - A floor opening is framed with trimmers either side (full joist length) and
 *   headers across its ends; the joists cut by it become tail joists hung off
 *   the headers. An opening against an edge, over a girder or overlapping
 *   another is refused in words.
 * - Girders (dropped, under the joists) are built up of plies, cut at every
 *   post, and each end must bear on a post or a support. Posts stand from their
 *   stated base to the girder's underside.
 * - Blocking and bridging only in the rows the engineer states.
 *
 * Member keys come from the joist's layout index and what each end bears on
 * (`J7:rim0>G1`), never from list order, so adding an opening or a girder
 * elsewhere keeps every other member's id. Nothing is sized or checked for
 * strength here; see floor-design.
 */

export type FloorRole = "joist" | "tail_joist" | "rim_joist" | "band_joist" | "trimmer" | "header" | "girder" | "post" | "blocking" | "bridging";

/** The stock a member is cut from: sawn lumber, or an engineered wood product described by its maker (geometry only). */
export interface FloorStock {
  /** "2x10", "3-2x12", or the product's own label ("TJI 210 11-7/8"). */
  readonly label: string;
  readonly widthMm: number;
  readonly depthMm: number;
  readonly plies: number;
  /** sawn: dimension lumber. Otherwise an engineered product: its type, maker and series as stated. No capacity is ever read from it. */
  readonly kind: "sawn" | "cfs" | "i_joist" | "lvl" | "lsl" | "psl" | "rim_board" | "glulam";
  readonly manufacturer?: string;
  readonly series?: string;
}

export interface FloorSupportInput {
  readonly id: string;
  /** Its footprint in the floor's frame (a wall's or beam's plan rectangle). */
  readonly footprint: readonly Vec2[];
  /** False when its top is not at the underside of the joists: then it supports nothing, and `why` says so. */
  readonly bears: boolean;
  /** A flush beam: its top is at the joists' top, so they hang off its side in hangers and sit on nothing. */
  readonly hangs?: boolean;
  /** A flat segment cut from a stepped or sloped wall profile; excluded from the legacy wood girder fallback. */
  readonly stepped?: boolean;
  readonly why?: string;
}

/** Wall and beam seats are read at the girder's two ends; interior girder splits occur only at stated `postsAt`. */
export interface FloorGirderInput {
  readonly id: string;
  /** Where it crosses the joists, along u. */
  readonly atU: number;
  readonly stock: FloorStock;
  /** Post centres along the girder, mm from its start (the low-v end). */
  readonly postsAt: readonly number[];
  readonly post: FloorStock | null;
  /** The posts' base, mm relative to the top of the joists (negative: below). */
  readonly postBaseZ: number;
}

export interface FloorOpeningInput {
  readonly id: string;
  readonly u0: number;
  readonly u1: number;
  readonly v0: number;
  readonly v1: number;
  readonly headerPlies: number;
  readonly trimmerPlies: number;
  /** Its own corners in the floor's frame, when its framing follows them: a header along each edge that isn't square to the joists. */
  readonly ring?: readonly Vec2[];
}

export interface FloorJoistOverride {
  readonly double?: boolean;
  readonly skip?: boolean;
}

export interface FloorFramingInput {
  /** The model's units, for lengths in findings. Imperial when absent, as the kernel defaults. */
  readonly unitSystem?: UnitSystem;
  /** The floor's outline in its frame, counter-clockwise or clockwise. */
  readonly outline: readonly Vec2[];
  readonly joist: FloorStock;
  readonly rim: FloorStock;
  readonly spacingMm: number;
  readonly layoutFrom: "min" | "max";
  readonly supports: readonly FloorSupportInput[];
  readonly girders: readonly FloorGirderInput[];
  readonly openings: readonly FloorOpeningInput[];
  readonly blockingAtSupports: boolean;
  readonly blockingRows: readonly number[];
  readonly bridgingRows: readonly number[];
  readonly overrides: Readonly<Record<string, FloorJoistOverride>>;
  /** Edges shorter than a joist space are the straight pieces of a curved rim, as the engineer states. */
  readonly curvedRim?: boolean;
  /** Supports and girders the joists cantilever over, and how far back from each they run uncut at least, mm. */
  readonly cantilevers?: Readonly<Record<string, number>>;
  /** Headers and trimmers of other stock than the joists', as deep as they are. Absent: the joist stock. */
  readonly header?: FloorStock;
  readonly trimmer?: FloorStock;
  /** For each girder, the listed supports read at its own underside, not the joists'. */
  readonly girderSupports?: Readonly<Record<string, readonly FloorSupportInput[]>>;
  /** Cold-formed steel, where a rim is a track the joists stand in and not a board they butt. Absent: wood. */
  readonly steel?: FloorSteelInput;
}

export interface FloorSteelInput {
  /** The rim track's web: joists run into the track and stop at it. */
  readonly rimWebMm: number;
  /** How far the track's flange stands over the joists' top. */
  readonly rimRiseMm: number;
  /** @deprecated Use the shared FloorFramingInput.girderSupports. */
  readonly girderSupports?: FloorFramingInput["girderSupports"];
  /** Joists run on over their interior supports in one piece. */
  readonly continuous: boolean;
}

/**
 * How one end of a member is carried: on a support for a known length, on a support the framing gives no length for
 * (a wood girder falling back to a joist-level wall or beam), hung off a header or trimmer in a hanger, or by nothing.
 */
export type FloorMemberEnd = "seat" | "unstated" | "hung" | "none";

export interface FloorMember {
  readonly key: string;
  readonly role: FloorRole;
  /** The stock of one piece ("2x10"); a ply of a built-up member names its whole in `assembly`. */
  readonly size: string;
  readonly assembly?: string;
  readonly ply?: number;
  readonly openingId?: string;
  readonly girderId?: string;
  readonly lengthMm: number;
  readonly u0: number;
  readonly u1: number;
  readonly v0: number;
  readonly v1: number;
  /** Relative to the top of the joists (0); below is negative. */
  readonly z0: number;
  readonly z1: number;
  /** Joists, tails, trimmers and girder pieces: what each end bears on, and the bearing centres along the member, for its span. */
  readonly bearsOn?: readonly [string, string];
  readonly spanMm?: number;
  /** The length each end sits on its support, mm; 0 where the framing gives none, and `ends` says why. */
  readonly bearingMm?: readonly [number, number];
  readonly ends?: readonly [FloorMemberEnd, FloorMemberEnd];
  /** Girder pieces: true for each end carried by a post of this framing set (not a model wall or beam, even one named "post"). */
  readonly postEnds?: readonly [boolean, boolean];
  /** How far each end runs past the bearing centre of its last support, for a cantilever. `bearsOn` names the supports at the ends of its span. */
  readonly overhangMm?: readonly [number, number];
  /** Supports an uncut member runs over between those two, mm from its low end. */
  readonly between?: readonly { readonly on: string; readonly atMm: number }[];
  /** Its corners (u, v) where an end is cut at an angle or it follows an angled edge; in the box's order: low end, high end, and back. */
  readonly corners?: readonly [Vec2, Vec2, Vec2, Vec2];
  /** Girder pieces and steel joists: bearing centres measured from the physical start of the piece, mm. */
  readonly bearAtMm?: readonly [number, number];
  readonly over?: readonly { readonly id: string; readonly atMm: number; readonly bearingMm: number }[];
}

/** A member's four corners in the floor's frame, low end first: its box, or its angled cut. */
export const memberCorners = (m: FloorMember): readonly Vec2[] => m.corners ?? [{ x: m.u0, y: m.v0 }, { x: m.u1, y: m.v0 }, { x: m.u1, y: m.v1 }, { x: m.u0, y: m.v1 }];

export interface FloorFramingResult {
  readonly members: readonly FloorMember[];
  readonly findings: readonly FramingFinding[];
}

const EPS = 0.5;
const TOL = 25;
/** How far in from a joist's end a support may start and still be under it. */
const BEARING_REACH = 100;
/** A support crossing a joist for more than this runs along it, and does not cut it. */
const CROSSING_MAX = 1200;
/** Common sawn stock stops at 24 ft. */
const SAWN_MAX_MM = 24 * 304.8;

const finding = (code: string, severity: FindingSeverity, message: string, extra: { openingId?: string; incomplete?: boolean } = {}): FramingFinding => ({ code, severity, message, ...extra });
const r1 = (v: number) => Math.round(v * 10) / 10;

/** The polygon's edges with consecutive duplicate and collinear points removed. */
function cleanOutline(pts: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > EPS) out.push(p);
  }
  const first = out[0];
  const lastP = out[out.length - 1];
  if (first && lastP && out.length > 1 && Math.hypot(first.x - lastP.x, first.y - lastP.y) <= EPS) out.pop();
  // Drop points on a straight run.
  let changed = true;
  while (changed && out.length > 3) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      const a = out[(i + out.length - 1) % out.length];
      const b = out[i];
      const c = out[(i + 1) % out.length];
      if (!a || !b || !c) continue;
      const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (Math.abs(cross) <= EPS * Math.max(1, Math.hypot(c.x - a.x, c.y - a.y))) { out.splice(i, 1); changed = true; break; }
    }
  }
  return out;
}

/** Even-odd test, points on an edge count as inside. */
export function insidePolygon(poly: readonly Vec2[], p: Vec2): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (!a || !b) continue;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

interface Edge { readonly index: number; readonly a: Vec2; readonly b: Vec2 }
interface Box { readonly u0: number; readonly u1: number; readonly v0: number; readonly v1: number }
const ringOf = (b: Box): Vec2[] => [{ x: b.u0, y: b.v0 }, { x: b.u1, y: b.v0 }, { x: b.u1, y: b.v1 }, { x: b.u0, y: b.v1 }];
const overlaps = (p: Box, q: Box, by = EPS) => p.u0 < q.u1 - by && q.u0 < p.u1 - by && p.v0 < q.v1 - by && q.v0 < p.v1 - by;

const across = (e: Edge) => Math.abs(e.a.y - e.b.y) > EPS;
const lengthwise = (e: Edge) => Math.abs(e.a.x - e.b.x) > EPS;
/** Neither parallel nor at right angles to the joists. */
const angledEdge = (e: Edge) => across(e) && lengthwise(e);
/** Where an edge (not parallel to the joists) is along them at v. */
const uOn = (e: Edge, v: number): number => (lengthwise(e) ? e.a.x + ((v - e.a.y) * (e.b.x - e.a.x)) / (e.b.y - e.a.y) : e.a.x);

interface Interval { readonly a: number; readonly b: number; readonly ea: number; readonly eb: number }
/** The u-ranges inside the polygon along the line v = const (each with the end edges' indices). */
function scanU(edges: readonly Edge[], v: number): Interval[] {
  const xs: { u: number; e: number }[] = [];
  // Exactly through a bend, where one angled edge turns into the next: read just past it, so the line crosses one of the two.
  const bend = edges.some((e, i) => { const f = edges[(i + 1) % edges.length] as Edge; return e.b.y === v && across(e) && across(f) && (e.a.y - v) * (f.b.y - v) < 0; });
  const past = bend ? 1e-6 : 0;
  for (const e of edges) {
    if (!across(e)) continue; // an edge along the joists ends none
    const lo = Math.min(e.a.y, e.b.y);
    const hi = Math.max(e.a.y, e.b.y);
    if (v + past > lo && v + past < hi) xs.push({ u: uOn(e, v), e: e.index });
  }
  xs.sort((p, q) => p.u - q.u);
  const out: Interval[] = [];
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const p = xs[i];
    const q = xs[i + 1];
    if (p && q && q.u - p.u > EPS) out.push({ a: p.u, b: q.u, ea: p.e, eb: q.e });
  }
  return out;
}

/** The v-ranges inside the polygon along u = const. */
function scanV(edges: readonly Edge[], u: number): { readonly a: number; readonly b: number }[] {
  const ys: number[] = [];
  for (const e of edges) {
    if (!lengthwise(e)) continue;
    const lo = Math.min(e.a.x, e.b.x);
    const hi = Math.max(e.a.x, e.b.x);
    if (u > lo && u < hi) ys.push(across(e) ? e.a.y + ((u - e.a.x) * (e.b.y - e.a.y)) / (e.b.x - e.a.x) : e.a.y);
  }
  ys.sort((p, q) => p - q);
  const out: { a: number; b: number }[] = [];
  for (let i = 0; i + 1 < ys.length; i += 2) {
    const p = ys[i];
    const q = ys[i + 1];
    if (p !== undefined && q !== undefined && q - p > EPS) out.push({ a: p, b: q });
  }
  return out;
}

/** Whether two convex outlines share more than a touch. */
function convexOverlap(p: readonly Vec2[], q: readonly Vec2[]): boolean {
  for (const ring of [p, q]) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i] as Vec2;
      const b = ring[(i + 1) % ring.length] as Vec2;
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      if (l < EPS) continue;
      const on = (r: readonly Vec2[]) => r.map((c) => ((c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x)) / l);
      const [x, y] = [on(p), on(q)];
      if (Math.min(...x) >= Math.max(...y) - EPS || Math.min(...y) >= Math.max(...x) - EPS) return false;
    }
  }
  return true;
}

/** Where two lines, each a point and a direction, cross. */
function lineCross(p: Vec2, d: Vec2, q: Vec2, e: Vec2): Vec2 {
  const den = d.x * e.y - d.y * e.x;
  const t = ((q.x - p.x) * e.y - (q.y - p.y) * e.x) / den;
  return { x: p.x + d.x * t, y: p.y + d.y * t };
}

/** Where a support's footprint meets the line v = const, as a u-range, or null. */
function footprintRangeU(fp: readonly Vec2[], v: number): readonly [number, number] | null {
  const us: number[] = [];
  for (let i = 0; i < fp.length; i++) {
    const a = fp[i];
    const b = fp[(i + 1) % fp.length];
    if (!a || !b) continue;
    if ((a.y - v) * (b.y - v) > 0) continue;
    if (Math.abs(a.y - b.y) < 1e-9) { us.push(a.x, b.x); continue; }
    const t = (v - a.y) / (b.y - a.y);
    us.push(a.x + t * (b.x - a.x));
  }
  if (us.length < 2) return null;
  return [Math.min(...us), Math.max(...us)];
}

/** A bearing wall or beam is convex. Only the overlap common to both member edges seats its full width. */
function fullWidthSeat(footprint: readonly Vec2[], v0: number, v1: number): readonly [number, number] | null {
  // Allow only roundoff at coincident faces after rotating into the floor frame.
  const left = footprintRangeU(footprint, v0 + 1e-7);
  const right = footprintRangeU(footprint, v1 - 1e-7);
  if (!left || !right) return null;
  const lo = Math.max(left[0], right[0]);
  const hi = Math.min(left[1], right[1]);
  return hi > lo ? [lo, hi] : null;
}

function girderSeat(box: Box, support: FloorSupportInput): readonly [number, number] | null {
  const across = support.footprint.map(({ x, y }) => ({ x: y, y: x }));
  const seat = fullWidthSeat(across, box.u0, box.u1);
  if (!seat) return null;
  const lo = Math.max(box.v0, seat[0]);
  const hi = Math.min(box.v1, seat[1]);
  return r1(hi - lo) > 0 ? [lo, hi] : null;
}

interface Crossing { readonly id: string; readonly s0: number; readonly s1: number; readonly hung: boolean }

interface LinePiece { u0: number; u1: number; from: string; to: string; span: number; bearing: [number, number]; ends: [FloorMemberEnd, FloorMemberEnd]; over: [number, number]; between: { on: string; atMm: number }[]; steel?: Pick<FloorMember, "bearAtMm" | "over"> }

export function frameFloor(input: FloorFramingInput): FloorFramingResult {
  const say = (mm: number) => lengthText(mm, input.unitSystem);
  const findings: FramingFinding[] = [];
  const members: FloorMember[] = [];
  const outline = cleanOutline(input.outline);
  if (outline.length < 4) return { members, findings: [finding("no-outline", "error", "The floor outline has fewer than four corners: not framed.")] };
  const edges: Edge[] = outline.map((a, index) => ({ index, a, b: outline[(index + 1) % outline.length] ?? a }));
  const t = input.joist.widthMm;
  const d = input.joist.depthMm;
  const rimT = input.rim.widthMm;
  const rimD = input.rim.depthMm;
  const steel = input.steel;
  const headerStock = input.header ?? input.joist;
  const trimmerStock = input.trimmer ?? input.joist;
  const ht = headerStock.widthMm;
  const tt = trimmerStock.widthMm;
  /** What a joist's end gives up to the rim: a board's thickness, or a track's web. */
  const rimClear = steel?.rimWebMm ?? rimT;
  const rimTop = steel?.rimRiseMm ?? 0;
  const us = outline.map((p) => p.x);
  const vs = outline.map((p) => p.y);
  const vMin = Math.min(...vs);
  const vMax = Math.max(...vs);
  const isInside = (u: number, v: number) => insidePolygon(outline, { x: u, y: v });
  const angled = edges.filter(angledEdge);
  const tooShort = angled.filter((e) => Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y) < input.spacingMm - EPS);
  if (tooShort.length && !input.curvedRim) return { members, findings: [finding("angled-edge", "error", `The floor has ${tooShort.length} angled edge(s) shorter than a joist space (edge ${tooShort.slice(0, 6).map((e) => e.index).join(", ")}${tooShort.length > 6 ? ", …" : ""}): a curved edge or a small chamfer. No joist bears on each stretch, so its rim can't be laid out here: state that its rim is cut in these straight pieces (struct.floor_curved_rim), draw the edge in stretches of a joist space or more, or frame it by hand.`, { incomplete: true })] };
  // The cut across a joist's end runs this far along it: past the bearing reach, one side bears and the other doesn't.
  const grazing = (e: Edge) => angledEdge(e) && (t * Math.abs(e.b.x - e.a.x)) / Math.abs(e.b.y - e.a.y) > BEARING_REACH;
  const sliver = angled.filter((e) => grazing(e) && !(input.curvedRim && tooShort.includes(e)));
  if (sliver.length) return { members, findings: [finding("angled-edge", "error", `Edge ${sliver.map((e) => e.index).join(", ")} of the floor is so close to the joists' direction that a joist's end cut would run over ${say(BEARING_REACH)} along it. Those ends can't be read as bearing on one place: turn the joists, or frame this edge by hand.`, { incomplete: true })] };
  if (input.curvedRim && tooShort.length) findings.push(finding("curved-rim", "info", `The curved edge's rim is ${tooShort.length} straight pieces, mitred to each other. How the pieces are spliced, or whether the rim is bent from thin plies instead, isn't modelled.`));
  if (input.joist.kind === "glulam" || input.joist.kind === "lvl" || input.joist.kind === "psl" || input.joist.kind === "lsl") {
    findings.push(finding("joist-product", "info", `Joists are ${input.joist.label} (${input.joist.kind}, ${input.joist.manufacturer ?? "maker not stated"}): drawn to the stated size. Its capacities come from its maker, not from here.`));
  }

  // ---------------------------------------------------------- rims and bands
  const inwardOf = (e: Edge): Vec2 => {
    const l = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y) || 1;
    const n = { x: -(e.b.y - e.a.y) / l, y: (e.b.x - e.a.x) / l };
    return isInside((e.a.x + e.b.x) / 2 + n.x, (e.a.y + e.b.y) / 2 + n.y) ? n : { x: -n.x, y: -n.y };
  };
  /** The corner where an angled edge is met: the rims' inside faces cross there, and both are mitred to it. */
  const mitreAt = (e: Edge, end: "a" | "b"): Vec2 | null => {
    const o = edges[(e.index + (end === "a" ? edges.length - 1 : 1)) % edges.length] as Edge;
    if (!angledEdge(e) && !angledEdge(o)) return null;
    const inside = (x: Edge): Vec2 => { const n = inwardOf(x); return { x: x.a.x + n.x * rimT, y: x.a.y + n.y * rimT }; };
    return lineCross(inside(e), { x: e.b.x - e.a.x, y: e.b.y - e.a.y }, inside(o), { x: o.b.x - o.a.x, y: o.b.y - o.a.y });
  };
  const boxOf = (ring: readonly Vec2[]): Box => ({ u0: Math.min(...ring.map((p) => p.x)), u1: Math.max(...ring.map((p) => p.x)), v0: Math.min(...ring.map((p) => p.y)), v1: Math.max(...ring.map((p) => p.y)) });
  const edgeRings: (readonly Vec2[])[] = [];
  const rimBoxes: Box[] = [];
  for (const e of edges) {
    if (lengthwise(e)) continue;
    const u = e.a.x;
    const [lowEnd, highEnd] = e.a.y < e.b.y ? (["a", "b"] as const) : (["b", "a"] as const);
    let lo = e[lowEnd].y;
    let hi = e[highEnd].y;
    const inward = inwardOf(e).x > 0 ? 1 : -1;
    const [u0, u1] = inward > 0 ? [u, u + rimT] : [u - rimT, u];
    // At a re-entrant corner the rim runs on across the band of the next edge.
    const uc = (u0 + u1) / 2;
    const [ml, mh] = [mitreAt(e, lowEnd), mitreAt(e, highEnd)];
    if (!ml && isInside(uc, lo - rimT / 2)) lo -= rimT;
    if (!mh && isInside(uc, hi + rimT / 2)) hi += rimT;
    const inLo = ml?.y ?? lo;
    const inHi = mh?.y ?? hi;
    const corners = ml || mh ? ([{ x: u0, y: inward > 0 ? lo : inLo }, { x: u1, y: inward > 0 ? inLo : lo }, { x: u1, y: inward > 0 ? inHi : hi }, { x: u0, y: inward > 0 ? hi : inHi }] as const) : null;
    const box = corners ? boxOf(corners) : { u0, u1, v0: lo, v1: hi };
    if (steel) {
      const mid = (lo + hi) / 2;
      // A flush beam on the edge stands where the track would, and the joists hang off it.
      const flush = input.supports.find((s) => { const at = s.bears && s.hangs ? footprintRangeU(s.footprint, mid) : null; return !!at && at[0] < u1 - EPS && at[1] > u0 + EPS; });
      if (flush) {
        const vs1 = flush.footprint.map((p) => p.y);
        const at = footprintRangeU(flush.footprint, mid) ?? [u0, u1];
        const slack = rimT + TOL;
        if (Math.min(...vs1) > lo + slack || Math.max(...vs1) < hi - slack || (inward > 0 ? at[0] > u0 + TOL : at[1] < u1 - TOL)) {
          findings.push(finding("flush-beam-edge", "error", `Flush beam ${flush.id} stands in the rim of edge ${e.index} for only part of it: frame that edge by hand, or run the beam along all of it.`, { incomplete: true }));
        }
        rimBoxes.push({ u0: Math.min(u0, at[0]), u1: Math.max(u1, at[1]), v0: lo, v1: hi });
        continue;
      }
    }
    rimBoxes.push(box);
    edgeRings.push(corners ?? ringOf(box));
    members.push({ key: `rim${e.index}`, role: "rim_joist", size: input.rim.label, lengthMm: r1(box.v1 - box.v0), ...box, z0: rimTop - rimD, z1: rimTop, ...(corners ? { corners } : {}) });
  }
  const bandBoxes: Box[] = [];
  for (const e of edges) {
    if (across(e)) continue;
    const v = e.a.y;
    const [lowEnd, highEnd] = e.a.x < e.b.x ? (["a", "b"] as const) : (["b", "a"] as const);
    let lo = e[lowEnd].x;
    let hi = e[highEnd].x;
    const inward = inwardOf(e).y > 0 ? 1 : -1;
    const [v0, v1] = inward > 0 ? [v, v + rimT] : [v - rimT, v];
    const [ml, mh] = [mitreAt(e, lowEnd), mitreAt(e, highEnd)];
    for (const r of rimBoxes) {
      if (!(r.v0 < v1 - EPS && v0 < r.v1 - EPS)) continue;
      if (!ml && r.u0 <= lo + EPS && r.u1 > lo) lo = r.u1;
      if (!mh && r.u1 >= hi - EPS && r.u0 < hi) hi = r.u0;
    }
    if (hi - lo <= EPS) continue;
    const inLo = ml?.x ?? lo;
    const inHi = mh?.x ?? hi;
    const corners = ml || mh ? ([{ x: inward > 0 ? lo : inLo, y: v0 }, { x: inward > 0 ? hi : inHi, y: v0 }, { x: inward > 0 ? inHi : hi, y: v1 }, { x: inward > 0 ? inLo : lo, y: v1 }] as const) : null;
    const box = corners ? boxOf(corners) : { u0: lo, u1: hi, v0, v1 };
    bandBoxes.push(box);
    edgeRings.push(corners ?? ringOf(box));
    members.push({ key: `band${e.index}`, role: "band_joist", size: input.rim.label, lengthMm: r1(box.u1 - box.u0), ...box, z0: rimTop - rimD, z1: rimTop, ...(corners ? { corners } : {}) });
  }
  // Along an angled edge the rim follows the edge, its inside corners where the next rims' inside faces cross.
  for (const e of angled) {
    const corners = [e.a, e.b, mitreAt(e, "b") as Vec2, mitreAt(e, "a") as Vec2] as const;
    edgeRings.push(corners);
    const run = (p: Vec2, q: Vec2) => Math.hypot(q.x - p.x, q.y - p.y);
    members.push({ key: `rim${e.index}`, role: "rim_joist", size: input.rim.label, lengthMm: r1(Math.max(run(corners[0], corners[1]), run(corners[3], corners[2]))), ...boxOf(corners), z0: -rimD, z1: 0, corners });
  }
  /** Where the rim's inside face is along the joists at v, on the edge that ends them. */
  const rimFace = (index: number, v: number): number => {
    const e = edges[index] as Edge;
    const n = inwardOf(e);
    return uOn(e, v) + rimClear / n.x;
  };

  // ---------------------------------------------------------- girders as supports, and their own members
  const girderBoxes: { id: string; box: Box; g: FloorGirderInput }[] = [];
  for (const g of input.girders) {
    const runs = scanV(edges, g.atU);
    if (runs.length === 0) { findings.push(finding("girder-outside", "error", `Girder ${g.id} at ${say(g.atU)} along the joists is outside the floor.`, { incomplete: true })); continue; }
    if (runs.length > 1) { findings.push(finding("girder-split", "error", `Girder ${g.id} crosses ${runs.length} separate stretches of the floor: a girder through a notch in the outline is not framed here.`, { incomplete: true })); continue; }
    const run = runs[0];
    if (!run) continue;
    const w = g.stock.widthMm * g.stock.plies;
    // Its ends are square: at an angled edge it stops where its shorter side meets the edge.
    const sides = angled.length ? [g.atU - w / 2, g.atU + w / 2].flatMap((u) => scanV(edges, u).filter((r) => r.a < run.b && r.b > run.a)) : [];
    const box = { u0: g.atU - w / 2, u1: g.atU + w / 2, v0: Math.max(run.a, ...sides.map((r) => r.a)), v1: Math.min(run.b, ...sides.map((r) => r.b)) };
    girderBoxes.push({ id: g.id, box, g });
  }

  // A short shelf on a wall parallel to the joists can carry a girder. Its length
  // falling below CROSSING_MAX does not make it a crossing for joists or blocking.
  const joistSupports = input.supports.filter((s) => {
    const [a, b] = s.footprint;
    return s.bears && !(s.stepped && a && b && Math.abs(a.y - b.y) < 1e-6);
  });
  const crossingsAt = (v0: number, v1: number, a: number, b: number): Crossing[] => {
    const out: Crossing[] = [];
    for (const s of joistSupports) {
      // A hanger uses the beam face and has no bearing area.
      const r = s.hangs ? footprintRangeU(s.footprint, (v0 + v1) / 2) : fullWidthSeat(s.footprint, v0, v1);
      if (!r) continue;
      if (r[1] < a - BEARING_REACH || r[0] > b + BEARING_REACH) continue;
      if (r[1] - r[0] > CROSSING_MAX) continue;
      out.push({ id: s.id, s0: r[0], s1: r[1], hung: s.hangs === true });
    }
    for (const g of girderBoxes) if (v0 >= g.box.v0 - 1e-7 && v1 <= g.box.v1 + 1e-7) out.push({ id: g.id, s0: g.box.u0, s1: g.box.u1, hung: false });
    return out.sort((p, q) => p.s0 - q.s0);
  };

  /** The pieces of a joist line between supports, with what each end bears on; unsupported ends are reported. */
  const missing = new Map<string, { at: number; keys: string[] }>();
  const cantilevers = input.cantilevers ?? {};
  const cantileversUsed = new Set<string>();
  const shortBack = new Map<string, { back: number; keys: string[] }>();
  const pieces = (lineKey: string, v0: number, v1: number, a: number, b: number, startTag: string | null, endTag: string | null, edgeA: number, edgeB: number): readonly LinePiece[] => {
    const cross = crossingsAt(v0, v1, a, b);
    const seat = (c: Crossing, len: number) => (c.hung ? 0 : Math.max(0, len));
    // Proximity to the slab can identify a hanger, but a dropped support
    // must actually sit under the joist between the inside faces of the rims.
    const overlap = (c: Crossing) => Math.min(c.s1, b) - Math.max(c.s0, a);
    const carries = (c: Crossing) => c.hung || r1(overlap(c)) > 0;
    const atStart = startTag !== null ? { tag: startTag, at: a, len: 0, hung: true } : (() => {
      const s = cross.find((c) => c.s1 >= edgeA - TOL && c.s0 <= edgeA + BEARING_REACH && carries(c));
      return s ? { tag: s.id, at: Math.max(a, (Math.max(s.s0, edgeA) + s.s1) / 2), len: seat(s, overlap(s)), hung: s.hung } : null;
    })();
    const atEnd = endTag !== null ? { tag: endTag, at: b, len: 0, hung: true } : (() => {
      const s = [...cross].reverse().find((c) => c.s0 <= edgeB + TOL && c.s1 >= edgeB - BEARING_REACH && carries(c));
      return s ? { tag: s.id, at: Math.min(b, (s.s0 + Math.min(s.s1, edgeB)) / 2), len: seat(s, overlap(s)), hung: s.hung } : null;
    })();
    const interior = cross.filter((c) => (c.s0 + c.s1) / 2 > a + BEARING_REACH && (c.s0 + c.s1) / 2 < b - BEARING_REACH);
    const cuts: { tag: string; at: number; len: number; hung: boolean }[] = interior.map((c) => ({ tag: c.id, at: (c.s0 + c.s1) / 2, len: seat(c, (c.s1 - c.s0) / 2), hung: c.hung }));
    const note = (end: number) => {
      const k = `${Math.round(end)}`;
      const m = missing.get(k) ?? { at: end, keys: [] };
      m.keys.push(lineKey);
      missing.set(k, m);
    };
    // A free end past a support the joists are stated to cantilever over: uncut from there back to the first support at
    // least the stated backspan behind it.
    const runOver = new Set<string>();
    const cantilever = (from: "a" | "b"): (typeof cuts)[number] | null => {
      const c = from === "a" ? cuts[0] : cuts[cuts.length - 1];
      const back = c ? cantilevers[c.tag] : undefined;
      if (!c || c.hung || back === undefined) return null;
      const dir = from === "a" ? 1 : -1;
      const far = from === "a" ? atEnd : atStart;
      const behind = [...cuts].sort((p, q) => dir * (p.at - q.at)).filter((x) => dir * (x.at - c.at) > EPS);
      const stop = behind.find((x) => dir * (x.at - c.at) >= back - TOL);
      const reached = stop ? stop.at : far ? far.at : null;
      cantileversUsed.add(c.tag);
      const run = [c, ...behind.filter((x) => (stop ? dir * (stop.at - x.at) > EPS : true))];
      const flush = run.find((x) => x.hung);
      if (reached === null || dir * (reached - c.at) < back - TOL || flush) {
        const m = shortBack.get(c.tag) ?? { back: reached === null ? 0 : dir * (reached - c.at), keys: [] };
        m.keys.push(lineKey);
        shortBack.set(c.tag, m);
      }
      for (const x of run) runOver.add(x.tag);
      return c;
    };
    const freeA = atStart ? null : cantilever("a");
    const freeB = atEnd ? null : cantilever("b");
    if (!atStart && !freeA) note(edgeA);
    if (!atEnd && !freeB) note(edgeB);
    const endOf = (on: { len: number; hung: boolean } | null): FloorMemberEnd => (!on ? "none" : on.hung ? "hung" : r1(on.len) > 0 ? "seat" : "unstated");
    const whole = (c: (typeof cuts)[number]) => ({ tag: c.tag, bear: c.at, len: c.len * 2, end: endOf(c) });
    const stops: { tag: string; at: number; bear: number; len: number; end: FloorMemberEnd }[] = [
      freeA ? { ...whole(freeA), at: a } : { tag: atStart?.tag ?? "none", at: a, bear: atStart?.at ?? a, len: atStart?.len ?? 0, end: endOf(atStart) },
      ...cuts.filter((c) => !runOver.has(c.tag)).map((c) => ({ ...c, bear: c.at, end: endOf(c) })),
      freeB ? { ...whole(freeB), at: b } : { tag: atEnd?.tag ?? "none", at: b, bear: atEnd?.at ?? b, len: atEnd?.len ?? 0, end: endOf(atEnd) },
    ];
    if (steel) {
      // Steel is cut to the face of a flush beam, not to its middle.
      const faces = [atStart?.hung && startTag === null ? cross.find((c) => c.id === atStart.tag) : undefined, atEnd?.hung && endTag === null ? cross.find((c) => c.id === atEnd.tag) : undefined];
      if (faces[0]) a = Math.max(a, faces[0].s1);
      if (faces[1]) b = Math.min(b, faces[1].s0);
      const [first, last] = [stops[0], stops[stops.length - 1]];
      if (first && faces[0]) Object.assign(first, { at: a, bear: a });
      if (last && faces[1]) Object.assign(last, { at: b, bear: b });
    }
    const half = new Map(interior.filter((c) => c.hung).map((c) => [(c.s0 + c.s1) / 2, (c.s1 - c.s0) / 2] as const));
    const out: LinePiece[] = [];
    // A run over dropped supports in one piece. A flush beam in the way cuts it all the same: a joist can't pass through it.
    if (steel?.continuous && interior.length && interior.every((c) => !c.hung)) {
      const [p, q] = [stops[0], stops[stops.length - 1]];
      if (p && q) return [{ u0: a, u1: b, from: p.tag, to: q.tag, span: q.bear - p.bear, bearing: [r1(p.len), r1(q.len)], ends: [p.end, q.end], over: [0, 0], between: [], steel: { bearAtMm: [r1(p.bear - a), r1(q.bear - a)], over: interior.map((c) => ({ id: c.id, atMm: r1((c.s0 + c.s1) / 2 - a), bearingMm: r1(c.s1 - c.s0) })) } }];
    }
    for (let i = 0; i + 1 < stops.length; i++) {
      const p = stops[i];
      const q = stops[i + 1];
      if (!p || !q || q.at - p.at <= EPS) continue;
      if (steel) {
        const [u0, u1] = [p.at + (i > 0 ? (half.get(p.at) ?? 0) : 0), q.at - (i + 2 < stops.length ? (half.get(q.at) ?? 0) : 0)];
        // A cut piece over a dropped support bears on half of it, and its reaction acts at the middle of that half.
        const [from, to] = [i > 0 ? (p.end === "hung" ? u0 : u0 + p.len / 2) : p.bear, i + 2 < stops.length ? (q.end === "hung" ? u1 : u1 - q.len / 2) : q.bear];
// Supports a cantilever's joist runs on over.
        const passed = interior.filter((c) => runOver.has(c.id) && (c.s0 + c.s1) / 2 > from + EPS && (c.s0 + c.s1) / 2 < to - EPS).map((c) => ({ id: c.id, atMm: r1((c.s0 + c.s1) / 2 - u0), bearingMm: r1(c.s1 - c.s0) }));
                out.push({ u0, u1, from: p.tag, to: q.tag, span: to - from, bearing: [r1(p.len), r1(q.len)], ends: [p.end, q.end], over: [0, 0], between: [], steel: { bearAtMm: [r1(from - u0), r1(to - u0)], ...(passed.length ? { over: passed } : {}) } });
        continue;
      }
      const over: [number, number] = [i === 0 && freeA ? p.bear - p.at : 0, i + 2 === stops.length && freeB ? q.at - q.bear : 0];
      const between = cuts.filter((c) => runOver.has(c.tag) && c.at > p.bear + EPS && c.at < q.bear - EPS).map((c) => ({ on: c.tag, atMm: r1(c.at - p.at) }));
      out.push({ u0: p.at, u1: q.at, from: p.tag, to: q.tag, span: Math.abs(q.bear - p.bear), bearing: [r1(p.len), r1(q.len)], ends: [p.end, q.end], over, between });
    }
    return out;
  };

  // ---------------------------------------------------------- openings
  const valid: FloorOpeningInput[] = [];
  for (const o of input.openings) {
    const grown: Box = { u0: o.u0 - o.headerPlies * ht, u1: o.u1 + o.headerPlies * ht, v0: o.v0 - o.trimmerPlies * tt, v1: o.v1 + o.trimmerPlies * tt };
    const why = (() => {
      if (!(o.u1 - o.u0 > EPS && o.v1 - o.v0 > EPS)) return "it has no size";
      const corners = [[grown.u0, grown.v0], [grown.u1, grown.v0], [grown.u1, grown.v1], [grown.u0, grown.v1]] as const;
      if (!corners.every(([u, v]) => isInside(u, v)) || scanU(edges, (o.v0 + o.v1) / 2).filter((r) => r.a < grown.u1 && r.b > grown.u0).length !== 1) return "it is not wholly inside the floor";
      if (edgeRings.some((r) => convexOverlap(r, ringOf(grown)))) return "it reaches the rim or band joists: an opening at the floor's edge is framed by hand";
      const g = girderBoxes.find((x) => overlaps(x.box, grown));
      if (g) return `it crosses girder ${g.id}`;
      const other = valid.find((x) => overlaps({ u0: x.u0 - x.headerPlies * ht, u1: x.u1 + x.headerPlies * ht, v0: x.v0 - x.trimmerPlies * tt, v1: x.v1 + x.trimmerPlies * tt }, grown, -EPS));
      if (other) return `it overlaps opening ${other.id} with their trimmers and headers`;
      return null;
    })();
    if (why) findings.push(finding("invalid-opening", "error", `Floor opening ${o.id} is not framed: ${why}.`, { openingId: o.id, incomplete: true }));
    else valid.push(o);
  }

  // ---------------------------------------------------------- joists
  const spacing = input.spacingMm;
  const lines: { k: number; v: number }[] = [];
  for (let k = 1; k < 10_000; k++) {
    const v = input.layoutFrom === "min" ? vMin + k * spacing : vMax - k * spacing;
    if (v <= vMin + EPS || v >= vMax - EPS) break;
    lines.push({ k, v });
  }
  const trimmerBands = valid.flatMap((o) => [
    { o, side: "a" as const, v0: o.v0 - o.trimmerPlies * tt, v1: o.v0 },
    { o, side: "b" as const, v0: o.v1, v1: o.v1 + o.trimmerPlies * tt },
  ]);
  /** Where a joist's side at v meets the rims' inside faces, for the stretch it is in: a curve can turn within a joist's thickness. */
  const sideRange = (v: number, interval: Interval): readonly [number, number] | null => {
    const own = scanU(edges, v).find((x) => x.a < interval.b && x.b > interval.a);
    return own ? [rimFace(own.ea, v), rimFace(own.eb, v)] : null;
  };
  const onGrazing: string[] = [];
  const used = new Set<string>();
  const longCantilever: { key: string; past: number; back: number }[] = [];
  const addLine = (key: string, role: FloorRole, v0: number, v1: number, extra: Partial<FloorMember>, interval: Interval, cutBy: FloorOpeningInput[]) => {
    const vc = (v0 + v1) / 2;
    // Each stretch starts and ends inside the rims.
    const from = rimFace(interval.ea, vc);
    const to = rimFace(interval.eb, vc);
    if (angled.length && to - from < BEARING_REACH) { findings.push(finding("joist-too-short", "info", `${key} is left out where the floor is under ${say(BEARING_REACH)} between its rims: they carry the deck there.`)); return; }
    const [low, high] = input.curvedRim ? [sideRange(v0, interval), sideRange(v1, interval)] : [null, null];
    if (input.curvedRim && (!low || !high || low[1] - low[0] < BEARING_REACH || high[1] - high[0] < BEARING_REACH)) { findings.push(finding("joist-too-short", "info", `${key} is left out where the curved edge leaves it under ${say(BEARING_REACH)}: the rim carries the deck there.`)); return; }
    let segs: { a: number; b: number; startTag: string | null; endTag: string | null; edgeA: number; edgeB: number }[] = [{ a: from, b: to, startTag: null, endTag: null, edgeA: interval.a, edgeB: interval.b }];
    for (const o of cutBy) {
      const next: typeof segs = [];
      for (const s of segs) {
        const ha = o.u0 - o.headerPlies * ht;
        const hb = o.u1 + o.headerPlies * ht;
        if (hb <= s.a || ha >= s.b) { next.push(s); continue; }
        if (ha - s.a > EPS) next.push({ ...s, b: ha, endTag: `H-${o.id}`, edgeB: ha });
        if (s.b - hb > EPS) next.push({ ...s, a: hb, startTag: `H-${o.id}`, edgeA: hb });
      }
      segs = next;
    }
    for (const s of segs) {
      for (const p of pieces(key, v0, v1, s.a, s.b, s.startTag, s.endTag, s.edgeA, s.edgeB)) {
        const tail = p.from.startsWith("H-") || p.to.startsWith("H-");
        const [free0, free1] = p.over;
        let k = `${key}:${free0 ? "free>" : ""}${p.from}>${p.to}${free1 ? ">free" : ""}`;
        while (used.has(k)) k += "'";
        used.add(k);
        // An end on an angled edge is cut to the rim behind it, each side of the joist by where that rim is.
        const cut = (at: number, end: number, edge: number, v: number) => (low && high && Math.abs(at - end) <= EPS ? (v === v0 ? low : high)[end === from ? 0 : 1] : Math.abs(at - end) <= EPS && angledEdge(edges[edge] as Edge) ? rimFace(edge, v) : at);
        // Steel hung on a flush beam at an angle is cut to that beam's face.
        const face = (at: number, end: 0 | 1, v: number): number | null => {
          const on = steel && p.ends[end] === "hung" ? input.supports.find((s) => s.hangs && s.id === (end ? p.to : p.from)) : undefined;
          const [mid, own] = on ? [footprintRangeU(on.footprint, vc), footprintRangeU(on.footprint, v)] : [null, null];
          return mid && own && Math.abs(mid[end ? 0 : 1] - at) <= EPS ? own[end ? 0 : 1] : null;
        };
        const [c0, c1] = [(v: number) => face(p.u0, 0, v) ?? cut(p.u0, from, interval.ea, v), (v: number) => face(p.u1, 1, v) ?? cut(p.u1, to, interval.eb, v)];
        const ring = [{ x: c0(v0), y: v0 }, { x: c1(v0), y: v0 }, { x: c1(v1), y: v1 }, { x: c0(v1), y: v1 }] as const;
        const box = boxOf(ring);
        const square = ring[0].x === ring[3].x && ring[1].x === ring[2].x;
        members.push({ key: k, role: role === "joist" && tail ? "tail_joist" : role, size: input.joist.label, lengthMm: r1(box.u1 - box.u0), u0: box.u0, u1: box.u1, v0, v1, ...(square ? {} : { corners: ring }), ...(free0 || free1 ? { overhangMm: [r1(free0), r1(free1)] as const } : {}), ...(p.between.length ? { between: p.between } : {}), z0: -d, z1: 0, bearsOn: [p.from, p.to], spanMm: r1(p.span), bearingMm: p.bearing, ends: p.ends, ...p.steel, ...extra });
        if ((Math.abs(p.u0 - from) <= EPS && !free0 && grazing(edges[interval.ea] as Edge)) || (Math.abs(p.u1 - to) <= EPS && !free1 && grazing(edges[interval.eb] as Edge))) onGrazing.push(k);
        const past = Math.max(free0, free1);
        if (past > p.span + EPS) longCantilever.push({ key: k, past, back: p.span });
        if (input.joist.kind === "sawn" && p.u1 - p.u0 > SAWN_MAX_MM) findings.push(finding("long-piece", "warning", `${k} is ${say(p.u1 - p.u0)} long, past common 24 ft sawn stock: splice it over a support or use an engineered joist.`));
      }
    }
  };
  for (const { k, v } of lines) {
    const ov = input.overrides[String(k)];
    if (ov?.skip) { findings.push(finding("joist-skipped", "info", `Joist J${k} is left out by an engineer override.`)); continue; }
    const box = { v0: v - t / 2, v1: v + t / 2 };
    for (const interval of scanU(edges, v)) {
      const lineBox = { u0: interval.a, u1: interval.b, ...box };
      if (steel ? bandBoxes.some((b) => overlaps(b, { ...lineBox, v1: ov?.double ? box.v1 + t : box.v1 })) : bandBoxes.some((b) => overlaps(b, lineBox))) { findings.push(finding("joist-on-band", "info", `Joist J${k} falls on a band joist: the band takes its place there.`)); continue; }
      if (trimmerBands.some((b) => b.v0 < box.v1 - EPS && box.v0 < b.v1 - EPS && b.o.u0 < interval.b && b.o.u1 > interval.a)) continue;
      const cutBy = valid.filter((o) => v > o.v0 && v < o.v1 && o.u0 < interval.b && o.u1 > interval.a);
      // Both plies of a doubled joist name the whole and their place in it, so designing either designs the pair.
      const pair = `2-${input.joist.label}`;
      addLine(`J${k}`, "joist", box.v0, box.v1, ov?.double ? { assembly: pair, ply: 1 } : {}, interval, cutBy);
      if (ov?.double) addLine(`J${k}b`, "joist", box.v1, box.v1 + t, { assembly: pair, ply: 2 }, interval, cutBy);
    }
  }
  // Trimmers run the full stretch either side of each opening, ply by ply.
  for (const tb of trimmerBands) {
    const o = tb.o;
    const vc = (tb.v0 + tb.v1) / 2;
    const interval = scanU(edges, vc).find((r) => r.a < o.u1 && r.b > o.u0);
    if (!interval) continue;
    for (let p = 0; p < o.trimmerPlies; p++) {
      const v0 = tb.side === "a" ? tb.v1 - (p + 1) * tt : tb.v0 + p * tt;
      addLine(`${o.id}-trimmer-${tb.side}${p + 1}`, "trimmer", v0, v0 + tt, { size: trimmerStock.label, openingId: o.id, assembly: `${o.trimmerPlies}-${trimmerStock.label}`, ply: p + 1 }, interval, []);
    }
  }
  // Headers across each end of the opening, between the trimmers.
  for (const o of valid) {
    for (const [end, ua] of [["a", o.u0 - o.headerPlies * ht], ["b", o.u1]] as const) {
      for (let p = 0; p < o.headerPlies; p++) {
        const u0 = end === "a" ? o.u0 - (p + 1) * ht : ua + p * ht;
        members.push({ key: `${o.id}-header-${end}${p + 1}`, role: "header", size: headerStock.label, assembly: `${o.headerPlies}-${headerStock.label}`, ply: p + 1, openingId: o.id, lengthMm: r1(o.v1 - o.v0), u0, u1: u0 + ht, v0: o.v0, v1: o.v1, z0: -d, z1: 0, bearsOn: [`${o.id}-trimmer-a`, `${o.id}-trimmer-b`], spanMm: r1(o.v1 - o.v0 + o.trimmerPlies * tt), bearingMm: [0, 0], ends: ["hung", "hung"] });
      }
    }
  }

  // An opening that isn't square to the joists, framed to its own edges: a header along each angled edge, from one side
  // of the frame round it to another, and short joists from that frame to it.
  for (const o of valid) {
    if (!o.ring) continue;
    const ring = signedPolygonArea(o.ring) < 0 ? [...o.ring].reverse() : [...o.ring];
    const sides = [
      { name: `H-${o.id}`, on: (p: Vec2) => Math.abs(p.x - o.u0) <= EPS, at: { x: o.u0, y: o.v0 }, d: { x: 0, y: 1 } },
      { name: `H-${o.id}`, on: (p: Vec2) => Math.abs(p.x - o.u1) <= EPS, at: { x: o.u1, y: o.v0 }, d: { x: 0, y: 1 } },
      { name: `${o.id}-trimmer-a`, on: (p: Vec2) => Math.abs(p.y - o.v0) <= EPS, at: { x: o.u0, y: o.v0 }, d: { x: 1, y: 0 } },
      { name: `${o.id}-trimmer-b`, on: (p: Vec2) => Math.abs(p.y - o.v1) <= EPS, at: { x: o.u0, y: o.v1 }, d: { x: 1, y: 0 } },
    ];
    const inBox = (p: Vec2) => p.x >= o.u0 - EPS && p.x <= o.u1 + EPS && p.y >= o.v0 - EPS && p.y <= o.v1 + EPS;
    const skew: { readonly key: string; readonly edge: Edge; readonly shift: number }[] = [];
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length] as Vec2;
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      if (l <= EPS || sides.some((x) => x.on(a) && x.on(b))) return;
      const dir = { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
      const out = { x: dir.y, y: -dir.x };
      const line = { x: a.x + out.x * t, y: a.y + out.y * t };
      /** Where the header's far face meets the frame, at the corner's own side. */
      const meet = (p: Vec2) => sides.filter((x) => x.on(p) && Math.abs(dir.x * x.d.y - dir.y * x.d.x) > 1e-6).map((x) => ({ name: x.name, p: lineCross(line, dir, x.at, x.d) })).filter((x) => inBox(x.p)).sort((x, y) => Math.hypot(x.p.x - p.x, x.p.y - p.y) - Math.hypot(y.p.x - p.x, y.p.y - p.y))[0];
      const [ma, mb] = [meet(a), meet(b)];
      if (!ma || !mb) return; // a sliver in the frame's corner: nothing to frame
      const lengthwiseU = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
      const low = lengthwiseU ? a.x <= b.x : a.y <= b.y;
      const [p0, q0, p1, q1] = low ? [a, ma.p, b, mb.p] : [b, mb.p, a, ma.p];
      const corners = (lengthwiseU ? [p0, p1, q1, q0] : [p0, q0, q1, p1]) as [Vec2, Vec2, Vec2, Vec2];
      const names: [string, string] = low ? [ma.name, mb.name] : [mb.name, ma.name];
      const key = `${o.id}-edge-${i + 1}`;
      const cl = Math.hypot((p1.x + q1.x - p0.x - q0.x) / 2, (p1.y + q1.y - p0.y - q0.y) / 2);
      members.push({ key, role: "header", size: input.joist.label, openingId: o.id, lengthMm: r1(Math.max(l, Math.hypot(mb.p.x - ma.p.x, mb.p.y - ma.p.y))), ...boxOf(corners), z0: -d, z1: 0, corners, bearsOn: names, spanMm: r1(cl), bearingMm: [0, 0], ends: ["hung", "hung"] });
      skew.push({ key, edge: { index: i, a, b }, shift: t / Math.abs(out.x || 1e-9) });
    });
    // Short joists on the layout, from the frame to the angled header.
    for (const { k, v } of lines) {
      if (v <= o.v0 + t || v >= o.v1 - t || input.overrides[String(k)]?.skip) continue;
      for (const x of skew) {
        const [lo, hi] = [Math.min(x.edge.a.y, x.edge.b.y), Math.max(x.edge.a.y, x.edge.b.y)];
        if (!across(x.edge) || v <= lo || v >= hi) continue;
        const high = x.edge.b.y < x.edge.a.y ? false : true; // the hole is to the left of a→b, so an edge going up v has the deck past it
        const faceAt = (w: number) => uOn(x.edge, w) + (high ? x.shift : -x.shift);
        const [f0, f1] = [faceAt(v - t / 2), faceAt(v + t / 2)];
        const pts: [Vec2, Vec2, Vec2, Vec2] = high
          ? [{ x: f0, y: v - t / 2 }, { x: o.u1, y: v - t / 2 }, { x: o.u1, y: v + t / 2 }, { x: f1, y: v + t / 2 }]
          : [{ x: o.u0, y: v - t / 2 }, { x: f0, y: v - t / 2 }, { x: f1, y: v + t / 2 }, { x: o.u0, y: v + t / 2 }];
        const [run0, run1] = [pts[1].x - pts[0].x, pts[2].x - pts[3].x];
        if (Math.min(run0, run1) < BEARING_REACH) continue; // the angled header is all but against the frame
        const on: [string, string] = high ? [x.key, `H-${o.id}`] : [`H-${o.id}`, x.key];
        members.push({ key: `J${k}:${on[0]}>${on[1]}`, role: "tail_joist", size: input.joist.label, openingId: o.id, lengthMm: r1(Math.max(run0, run1)), ...boxOf(pts), z0: -d, z1: 0, corners: pts, bearsOn: on, spanMm: r1((run0 + run1) / 2), bearingMm: [0, 0], ends: ["hung", "hung"] });
      }
    }
  }
  if (onGrazing.length) findings.push(finding("angled-edge", "error", `${onGrazing.slice(0, 6).join(", ")}${onGrazing.length > 6 ? `, ${onGrazing.length - 6} more` : ""}: the curved edge runs so close to the joists' direction there that the end cut is over ${say(BEARING_REACH)} long, and the end bears on a support. It can't be read as bearing on one place: turn the joists, or cantilever them to the curve.`, { incomplete: true }));

  // ---------------------------------------------------------- girders and posts
  for (const { id, box, g } of girderBoxes) {
    const gd = g.stock.depthMm;
    const len = box.v1 - box.v0;
    const posts = [...g.postsAt].sort((p, q) => p - q);
    const bad = posts.filter((p) => p < 0 || p > len + EPS);
    if (bad.length) findings.push(finding("post-off-girder", "error", `Girder ${id}: post(s) at ${bad.map(say).join(", ")} are past its ${say(len)} length.`, { incomplete: true }));
    const inside = posts.filter((p) => p >= 0 && p <= len + EPS);
    // Only a post we can actually place may carry the girder or split it into shorter spans.
    const top = -d - gd;
    const post = g.post && g.postBaseZ < top - EPS ? g.post : null;
    if (!g.post && inside.length) findings.push(finding("post-size", "error", `Girder ${id}: state the post size (post_size).`, { incomplete: true }));
    if (g.post && !post) findings.push(finding("post-base", "error", `Girder ${id}: the posts' base is not below the girder.`, { incomplete: true }));
    const postD = post?.depthMm ?? 0;
    const place = postSeats(len, postD);
    const positions: number[] = [];
    if (post) for (const at of inside) {
      const centre = place(at);
      if (centre === null) findings.push(finding("post-overlap", "error", `Girder ${id}: the post at ${say(at)} overlaps another post or does not fit under the girder.`, { incomplete: true }));
      else positions.push(centre);
    }
    const supports = input.girderSupports ?? steel?.girderSupports;
    const listed = supports && Object.hasOwn(supports, id) ? supports[id] : undefined;
    // Continuous bearing and seats extending through a post are not independent end supports.
    const endSeat = (x: FloorSupportInput, v: number) => {
      const seat = girderSeat(box, x);
      if (!seat || seat[0] > v + BEARING_REACH || seat[1] < v - BEARING_REACH) return null;
      if (seat[0] <= box.v0 + BEARING_REACH && seat[1] >= box.v1 - BEARING_REACH) return null;
      if (positions.some((p) => seat[0] < box.v0 + p + postD / 2 - 1e-6 && seat[1] > box.v0 + p - postD / 2 + 1e-6)) return null;
      return seat;
    };
    // A wall or beam can itself have the id "post". Never infer a seat from its name.
    const endSupport = (v: number): { id: string; end: FloorMemberEnd; bearing: number; post: boolean; centre: number } | null => {
      const at = positions.find((p) => Math.abs(box.v0 + p - v) <= 150);
      if (at !== undefined) return { id: "post", end: "seat", bearing: r1(postD), post: true, centre: box.v0 + at };
      for (const x of listed ?? []) {
        if (!x.bears || x.hangs) continue;
        const seat = endSeat(x, v);
        if (!seat) continue;
        return { id: x.id, end: "seat", bearing: r1(seat[1] - seat[0]), post: false, centre: (seat[0] + seat[1]) / 2 };
      }
      if (steel) return null;
      // Legacy wood layouts can name a joist-level support, but give no bearing length there.
      const probe = v + (v === box.v0 ? 50 : -50);
      for (const x of input.supports) {
        if (!x.bears || x.stepped) continue;
        const seat = endSeat(x, v);
        if (seat && seat[0] <= probe && seat[1] >= probe) return { id: x.id, end: "unstated", bearing: 0, post: false, centre: (seat[0] + seat[1]) / 2 };
      }
      return null;
    };
    const startOn = endSupport(box.v0);
    const endOn = endSupport(box.v1);
    if (!startOn || !endOn) findings.push(finding("girder-unsupported", "error", `Girder ${id}: its ${!startOn && !endOn ? "two ends have" : !startOn ? "start has" : "end has"} no post or support under ${!startOn && !endOn ? "them" : "it"}. Add a post there, or list the wall or beam it bears on.`, { incomplete: true }));
    const cuts = positions.filter((p) => p > 150 && p < len - 150).map((p) => box.v0 + p);
    const stops = [box.v0, ...cuts, box.v1];
    // Each half of a shared post carries one piece, at the centre of that half.
    const splice = (centre: number) => ({ id: "post", end: "seat" as const, bearing: r1(postD / 2), post: true, centre });
    for (let ply = 0; ply < g.stock.plies; ply++) {
      const u0 = box.u0 + ply * g.stock.widthMm;
      for (let i = 0; i + 1 < stops.length; i++) {
        const a = stops[i] ?? 0;
        const b = stops[i + 1] ?? 0;
        const start = i === 0 ? startOn : splice(a + postD / 4);
        const end = i + 1 === stops.length - 1 ? endOn : splice(b - postD / 4);
        const from = r1((start?.centre ?? a) - a);
        const to = r1((end?.centre ?? b) - a);
        members.push({
          key: `${id}-p${ply + 1}-${i + 1}`, role: "girder", size: g.stock.plies > 1 && g.stock.kind === "sawn" ? g.stock.label.replace(/^\d+-/, "") : g.stock.label, ...(g.stock.plies > 1 ? { assembly: g.stock.label, ply: ply + 1 } : {}),
          girderId: id, lengthMm: r1(b - a), u0, u1: u0 + g.stock.widthMm, v0: a, v1: b, z0: -d - gd, z1: -d,
          bearsOn: [start?.id ?? "none", end?.id ?? "none"], spanMm: r1(to - from), bearAtMm: [from, to],
          bearingMm: [start?.bearing ?? 0, end?.bearing ?? 0],
          ends: [start?.end ?? "none", end?.end ?? "none"],
          postEnds: [start?.post ?? false, end?.post ?? false],
        });
      }
    }
    if (post) {
      const pw = post.widthMm;
      positions.forEach((p, n) => {
        const v = box.v0 + p;
        members.push({ key: `${id}-post-${n + 1}`, role: "post", size: post.label, girderId: id, lengthMm: r1(top - g.postBaseZ), u0: g.atU - pw / 2, u1: g.atU + pw / 2, v0: v - postD / 2, v1: v + postD / 2, z0: g.postBaseZ, z1: top });
      });
    }
  }

  // ---------------------------------------------------------- missing supports
  for (const m of [...missing.values()].sort((p, q) => p.at - q.at)) {
    const lines2 = [...new Set(m.keys)];
    findings.push(finding("missing-support", "error", `No support under the joist ends at ${say(m.at)} along the joists (${lines2.slice(0, 6).join(", ")}${lines2.length > 6 ? `, ${lines2.length - 6} more` : ""}). Every end must bear on a listed wall, beam or girder, or frame into a header. Where the joists are meant to cantilever, state the support they run over and their backspan.`, { incomplete: true }));
  }
  const list = (keys: readonly string[]) => { const u = [...new Set(keys)]; return `${u.slice(0, 6).join(", ")}${u.length > 6 ? `, ${u.length - 6} more` : ""}`; };
  for (const [id, m] of shortBack) findings.push(finding("cantilever-backspan", "error", `The joists cantilevering over ${id} can't run back the ${say(cantilevers[id] ?? 0)} stated: ${m.back > 0 ? `their last support behind it is ${say(m.back)} back` : "nothing carries them behind it, or they would run through a flush beam"} (${list(m.keys)}). State a backspan the framing has, or move a support.`, { incomplete: true }));
  for (const id of Object.keys(cantilevers)) if (!cantileversUsed.has(id)) findings.push(finding("cantilever-unused", "warning", `No joist cantilevers over ${id}: its stated backspan does nothing.`));
  if (longCantilever.length) {
    const worst = longCantilever.reduce((x, y) => (y.past - y.back > x.past - x.back ? y : x));
    findings.push(finding("cantilever-long", "warning", `${longCantilever.length} joist(s) reach further past their support than they run behind it (${worst.key}: ${say(worst.past)} past, ${say(worst.back)} back). The back support then has to hold them down: carry them in the gravity path, which reports the uplift.`));
  }

  // ---------------------------------------------------------- blocking and bridging, only where stated
  const carriers = members.filter((m) => m.role === "joist" || m.role === "tail_joist" || m.role === "trimmer" || m.role === "band_joist");
  const row = (uAt: (v: number) => number | null, role: "blocking" | "bridging", tag: string) => {
    // Every carrier that reaches the row, one per line: joists cut over a girder meet there from both sides.
    const byLine = new Map<number, FloorMember>();
    for (const m of carriers) {
      const u = uAt((m.v0 + m.v1) / 2);
      if (u !== null && m.u0 <= u + t && m.u1 >= u - t) byLine.set(Math.round(m.v0), m);
    }
    const at = [...byLine.values()].sort((p, q) => p.v0 - q.v0);
    for (let i = 0; i + 1 < at.length; i++) {
      const p = at[i];
      const q = at[i + 1];
      if (!p || !q) continue;
      const gap = q.v0 - p.v1;
      if (gap <= EPS || gap > spacing + t) continue;
      const u = uAt((p.v1 + q.v0) / 2);
      if (u === null) continue;
      // Beside an angled edge the row stops where a block would reach the rim.
      if (angled.length && edgeRings.some((r) => convexOverlap(r, ringOf({ u0: u - t / 2, u1: u + t / 2, v0: p.v1, v1: q.v0 })))) continue;
      if (valid.some((o) => u > o.u0 - o.headerPlies * ht && u < o.u1 + o.headerPlies * ht && p.v1 >= o.v0 - EPS && q.v0 <= o.v1 + EPS)) continue;
      members.push({ key: `${role === "blocking" ? "B" : "X"}${tag}-${i + 1}`, role, size: input.joist.label, lengthMm: r1(gap), u0: u - t / 2, u1: u + t / 2, v0: p.v1, v1: q.v0, z0: -d, z1: 0 });
    }
  };
  // Over every interior support where stated, and always over one the joists cantilever from.
  const blocked = (id: string) => input.blockingAtSupports || cantileversUsed.has(id);
  const lo = Math.min(...us) + rimT + t;
  const hi = Math.max(...us) - rimT - t;
  const within = (u: number) => (u > lo && u < hi ? u : null);
  const blockedSupports = new Map<string, FloorSupportInput[]>();
  for (const s of joistSupports) {
    if (!blocked(s.id)) continue;
    const list = blockedSupports.get(s.id) ?? [];
    list.push(s);
    blockedSupports.set(s.id, list);
  }
  for (const [id, segs] of blockedSupports) {
    row((v) => {
      for (const s of segs) {
        const r = footprintRangeU(s.footprint, v);
        if (r) return r[1] - r[0] <= CROSSING_MAX ? within((r[0] + r[1]) / 2) : null;
      }
      return null;
    }, "blocking", id);
  }
  for (const g of girderBoxes) if (blocked(g.id)) row(() => within(g.g.atU), "blocking", g.id);
  input.blockingRows.forEach((u, i) => row(() => Math.min(...us) + u, "blocking", `row${i + 1}`));
  input.bridgingRows.forEach((u, i) => row(() => Math.min(...us) + u, "bridging", `row${i + 1}`));
  if (input.bridgingRows.length && !steel) findings.push(finding("bridging-drawn-solid", "info", "Bridging is drawn and counted as one piece per bay at its row; cross bridging and its nailing are not modelled."));

  return { members, findings };
}

/** Members by size, role and length: what to cut. */
export interface FloorCutRow { readonly size: string; readonly role: FloorRole; readonly lengthMm: number; readonly count: number }
export function floorCutList(members: readonly FloorMember[]): FloorCutRow[] {
  const rows = new Map<string, { size: string; role: FloorRole; lengthMm: number; count: number }>();
  for (const m of members) {
    const len = Math.round(m.lengthMm);
    const key = `${m.size}|${m.role}|${len}`;
    const row = rows.get(key);
    if (row) row.count += 1;
    else rows.set(key, { size: m.size, role: m.role, lengthMm: len, count: 1 });
  }
  return [...rows.values()].sort((a, b) => a.size.localeCompare(b.size) || a.role.localeCompare(b.role) || b.lengthMm - a.lengthMm);
}

/** Members by role and size, with their count and total length: the framing schedule. */
export interface FloorScheduleRow { readonly role: FloorRole; readonly size: string; readonly count: number; readonly totalLengthMm: number }
export function floorSchedule(members: readonly FloorMember[]): FloorScheduleRow[] {
  const rows = new Map<string, { role: FloorRole; size: string; count: number; totalLengthMm: number }>();
  for (const m of members) {
    const key = `${m.role}|${m.size}`;
    const row = rows.get(key) ?? { role: m.role, size: m.size, count: 0, totalLengthMm: 0 };
    row.count += 1;
    row.totalLengthMm += m.lengthMm;
    rows.set(key, row);
  }
  const order: FloorRole[] = ["joist", "tail_joist", "trimmer", "header", "rim_joist", "band_joist", "girder", "post", "blocking", "bridging"];
  return [...rows.values()].map((r) => ({ ...r, totalLengthMm: r1(r.totalLengthMm) })).sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role) || a.size.localeCompare(b.size));
}
