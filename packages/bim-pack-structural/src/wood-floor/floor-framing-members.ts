// SPDX-License-Identifier: Apache-2.0
import { lengthText, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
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
 *   between them. Edges at any other angle are refused: angled joist ends need
 *   bevel cuts and skewed hangers, which are framed by hand.
 * - Common joists at the stated spacing from the layout edge, in every stretch
 *   of the floor the joist line crosses (an L-shaped floor gives two stretches).
 * - Each joist is cut over every interior support it crosses (a wall, a beam
 *   or a girder) and every piece must bear on a support at both ends, or frame
 *   into a header. An end with nothing under it is a missing support, and the
 *   framing is incomplete: cantilevers are not framed here.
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
  readonly why?: string;
}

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
}

/**
 * How one end of a member is carried: on a support for a known length, on a support the framing gives no length for (a
 * girder on a wall or a beam), hung off a header or trimmer in a hanger, or by nothing.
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
}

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
const overlaps = (p: Box, q: Box, by = EPS) => p.u0 < q.u1 - by && q.u0 < p.u1 - by && p.v0 < q.v1 - by && q.v0 < p.v1 - by;

/** The u-ranges inside the polygon along the line v = const (each with the end edges' indices). */
function scanU(edges: readonly Edge[], v: number): { readonly a: number; readonly b: number; readonly ea: number; readonly eb: number }[] {
  const xs: { u: number; e: number }[] = [];
  for (const e of edges) {
    if (Math.abs(e.a.x - e.b.x) > EPS) continue; // only edges at right angles to the joists end them
    const lo = Math.min(e.a.y, e.b.y);
    const hi = Math.max(e.a.y, e.b.y);
    if (v > lo && v < hi) xs.push({ u: e.a.x, e: e.index });
  }
  xs.sort((p, q) => p.u - q.u);
  const out: { a: number; b: number; ea: number; eb: number }[] = [];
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
    if (Math.abs(e.a.y - e.b.y) > EPS) continue;
    const lo = Math.min(e.a.x, e.b.x);
    const hi = Math.max(e.a.x, e.b.x);
    if (u > lo && u < hi) ys.push(e.a.y);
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

interface Crossing { readonly id: string; readonly s0: number; readonly s1: number; readonly hung: boolean }

export function frameFloor(input: FloorFramingInput): FloorFramingResult {
  const say = (mm: number) => lengthText(mm, input.unitSystem);
  const findings: FramingFinding[] = [];
  const members: FloorMember[] = [];
  const outline = cleanOutline(input.outline);
  if (outline.length < 4) return { members, findings: [finding("no-outline", "error", "The floor outline has fewer than four corners: not framed.")] };
  const edges: Edge[] = outline.map((a, index) => ({ index, a, b: outline[(index + 1) % outline.length] ?? a }));
  const angled = edges.filter((e) => Math.abs(e.a.x - e.b.x) > EPS && Math.abs(e.a.y - e.b.y) > EPS);
  if (angled.length > 0) {
    return { members, findings: [finding("angled-edge", "error", `The floor has ${angled.length} edge(s) neither parallel nor at right angles to the joists (edge ${angled.map((e) => e.index).join(", ")}). Angled joist ends need bevel cuts and skewed hangers: frame this floor by hand, or turn the joists.`, { incomplete: true })] };
  }
  const t = input.joist.widthMm;
  const d = input.joist.depthMm;
  const rimT = input.rim.widthMm;
  const rimD = input.rim.depthMm;
  const us = outline.map((p) => p.x);
  const vs = outline.map((p) => p.y);
  const vMin = Math.min(...vs);
  const vMax = Math.max(...vs);
  const isInside = (u: number, v: number) => insidePolygon(outline, { x: u, y: v });
  if (input.joist.kind === "glulam" || input.joist.kind === "lvl" || input.joist.kind === "psl" || input.joist.kind === "lsl") {
    findings.push(finding("joist-product", "info", `Joists are ${input.joist.label} (${input.joist.kind}, ${input.joist.manufacturer ?? "maker not stated"}): drawn to the stated size. Its capacities come from its maker, not from here.`));
  }

  // ---------------------------------------------------------- rims and bands
  const rimBoxes: Box[] = [];
  for (const e of edges) {
    if (Math.abs(e.a.x - e.b.x) > EPS) continue;
    const u = e.a.x;
    let lo = Math.min(e.a.y, e.b.y);
    let hi = Math.max(e.a.y, e.b.y);
    const mid = (lo + hi) / 2;
    const inward = isInside(u + 1, mid) ? 1 : -1;
    const [u0, u1] = inward > 0 ? [u, u + rimT] : [u - rimT, u];
    // At a re-entrant corner the rim runs on across the band of the next edge.
    const uc = (u0 + u1) / 2;
    if (isInside(uc, lo - rimT / 2)) lo -= rimT;
    if (isInside(uc, hi + rimT / 2)) hi += rimT;
    const box = { u0, u1, v0: lo, v1: hi };
    rimBoxes.push(box);
    members.push({ key: `rim${e.index}`, role: "rim_joist", size: input.rim.label, lengthMm: r1(hi - lo), ...box, z0: -rimD, z1: 0 });
  }
  const bandBoxes: Box[] = [];
  for (const e of edges) {
    if (Math.abs(e.a.y - e.b.y) > EPS) continue;
    const v = e.a.y;
    let lo = Math.min(e.a.x, e.b.x);
    let hi = Math.max(e.a.x, e.b.x);
    const mid = (lo + hi) / 2;
    const inward = isInside(mid, v + 1) ? 1 : -1;
    const [v0, v1] = inward > 0 ? [v, v + rimT] : [v - rimT, v];
    for (const r of rimBoxes) {
      if (!(r.v0 < v1 - EPS && v0 < r.v1 - EPS)) continue;
      if (r.u0 <= lo + EPS && r.u1 > lo) lo = r.u1;
      if (r.u1 >= hi - EPS && r.u0 < hi) hi = r.u0;
    }
    if (hi - lo <= EPS) continue;
    const box = { u0: lo, u1: hi, v0, v1 };
    bandBoxes.push(box);
    members.push({ key: `band${e.index}`, role: "band_joist", size: input.rim.label, lengthMm: r1(hi - lo), ...box, z0: -rimD, z1: 0 });
  }

  // ---------------------------------------------------------- girders as supports, and their own members
  const girderBoxes: { id: string; box: Box; g: FloorGirderInput }[] = [];
  for (const g of input.girders) {
    const runs = scanV(edges, g.atU);
    if (runs.length === 0) { findings.push(finding("girder-outside", "error", `Girder ${g.id} at ${say(g.atU)} along the joists is outside the floor.`, { incomplete: true })); continue; }
    if (runs.length > 1) { findings.push(finding("girder-split", "error", `Girder ${g.id} crosses ${runs.length} separate stretches of the floor: a girder through a notch in the outline is not framed here.`, { incomplete: true })); continue; }
    const run = runs[0];
    if (!run) continue;
    const w = g.stock.widthMm * g.stock.plies;
    const box = { u0: g.atU - w / 2, u1: g.atU + w / 2, v0: run.a, v1: run.b };
    girderBoxes.push({ id: g.id, box, g });
  }

  const crossingsAt = (v: number, a: number, b: number): Crossing[] => {
    const out: Crossing[] = [];
    for (const s of input.supports) {
      if (!s.bears) continue;
      const r = footprintRangeU(s.footprint, v);
      if (!r) continue;
      if (r[1] < a - BEARING_REACH || r[0] > b + BEARING_REACH) continue;
      if (r[1] - r[0] > CROSSING_MAX) continue;
      out.push({ id: s.id, s0: r[0], s1: r[1], hung: s.hangs === true });
    }
    for (const g of girderBoxes) if (v > g.box.v0 && v < g.box.v1) out.push({ id: g.id, s0: g.box.u0, s1: g.box.u1, hung: false });
    return out.sort((p, q) => p.s0 - q.s0);
  };

  /** The pieces of a joist line between supports, with what each end bears on; unsupported ends are reported. */
  const missing = new Map<string, { at: number; keys: string[] }>();
  const pieces = (lineKey: string, v: number, a: number, b: number, startTag: string | null, endTag: string | null, edgeA: number, edgeB: number) => {
    const cross = crossingsAt(v, a, b);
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
    if (!atStart) note(edgeA);
    if (!atEnd) note(edgeB);
    const endOf = (on: { len: number; hung: boolean } | null): FloorMemberEnd => (!on ? "none" : on.hung ? "hung" : r1(on.len) > 0 ? "seat" : "unstated");
    const stops: { tag: string; at: number; bear: number; len: number; end: FloorMemberEnd }[] = [
      { tag: atStart?.tag ?? "none", at: a, bear: atStart?.at ?? a, len: atStart?.len ?? 0, end: endOf(atStart) },
      ...cuts.map((c) => ({ ...c, bear: c.at, end: endOf(c) })),
      { tag: atEnd?.tag ?? "none", at: b, bear: atEnd?.at ?? b, len: atEnd?.len ?? 0, end: endOf(atEnd) },
    ];
    const out: { u0: number; u1: number; from: string; to: string; span: number; bearing: [number, number]; ends: [FloorMemberEnd, FloorMemberEnd] }[] = [];
    for (let i = 0; i + 1 < stops.length; i++) {
      const p = stops[i];
      const q = stops[i + 1];
      if (!p || !q || q.at - p.at <= EPS) continue;
      out.push({ u0: p.at, u1: q.at, from: p.tag, to: q.tag, span: Math.abs(q.bear - p.bear), bearing: [r1(p.len), r1(q.len)], ends: [p.end, q.end] });
    }
    return out;
  };

  // ---------------------------------------------------------- openings
  const valid: FloorOpeningInput[] = [];
  for (const o of input.openings) {
    const grown: Box = { u0: o.u0 - o.headerPlies * t, u1: o.u1 + o.headerPlies * t, v0: o.v0 - o.trimmerPlies * t, v1: o.v1 + o.trimmerPlies * t };
    const why = (() => {
      if (!(o.u1 - o.u0 > EPS && o.v1 - o.v0 > EPS)) return "it has no size";
      const corners = [[grown.u0, grown.v0], [grown.u1, grown.v0], [grown.u1, grown.v1], [grown.u0, grown.v1]] as const;
      if (!corners.every(([u, v]) => isInside(u, v)) || scanU(edges, (o.v0 + o.v1) / 2).filter((r) => r.a < grown.u1 && r.b > grown.u0).length !== 1) return "it is not wholly inside the floor";
      if ([...rimBoxes, ...bandBoxes].some((r) => overlaps(r, grown))) return "it reaches the rim or band joists: an opening at the floor's edge is framed by hand";
      const g = girderBoxes.find((x) => overlaps(x.box, grown));
      if (g) return `it crosses girder ${g.id}`;
      const other = valid.find((x) => overlaps({ u0: x.u0 - x.headerPlies * t, u1: x.u1 + x.headerPlies * t, v0: x.v0 - x.trimmerPlies * t, v1: x.v1 + x.trimmerPlies * t }, grown, -EPS));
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
    { o, side: "a" as const, v0: o.v0 - o.trimmerPlies * t, v1: o.v0 },
    { o, side: "b" as const, v0: o.v1, v1: o.v1 + o.trimmerPlies * t },
  ]);
  const used = new Set<string>();
  const addLine = (key: string, role: FloorRole, v0: number, v1: number, extra: Partial<FloorMember>, interval: { a: number; b: number; ea: number; eb: number }, cutBy: FloorOpeningInput[]) => {
    const vc = (v0 + v1) / 2;
    // Each stretch starts and ends inside the rims.
    let segs: { a: number; b: number; startTag: string | null; endTag: string | null; edgeA: number; edgeB: number }[] = [{ a: interval.a + rimT, b: interval.b - rimT, startTag: null, endTag: null, edgeA: interval.a, edgeB: interval.b }];
    for (const o of cutBy) {
      const next: typeof segs = [];
      for (const s of segs) {
        const ha = o.u0 - o.headerPlies * t;
        const hb = o.u1 + o.headerPlies * t;
        if (hb <= s.a || ha >= s.b) { next.push(s); continue; }
        if (ha - s.a > EPS) next.push({ ...s, b: ha, endTag: `H-${o.id}`, edgeB: ha });
        if (s.b - hb > EPS) next.push({ ...s, a: hb, startTag: `H-${o.id}`, edgeA: hb });
      }
      segs = next;
    }
    for (const s of segs) {
      for (const p of pieces(key, vc, s.a, s.b, s.startTag, s.endTag, s.edgeA, s.edgeB)) {
        const tail = p.from.startsWith("H-") || p.to.startsWith("H-");
        let k = `${key}:${p.from}>${p.to}`;
        while (used.has(k)) k += "'";
        used.add(k);
        members.push({ key: k, role: role === "joist" && tail ? "tail_joist" : role, size: input.joist.label, lengthMm: r1(p.u1 - p.u0), u0: p.u0, u1: p.u1, v0, v1, z0: -d, z1: 0, bearsOn: [p.from, p.to], spanMm: r1(p.span), bearingMm: p.bearing, ends: p.ends, ...extra });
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
      if (bandBoxes.some((b) => overlaps(b, lineBox))) { findings.push(finding("joist-on-band", "info", `Joist J${k} falls on a band joist: the band takes its place there.`)); continue; }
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
      const v0 = tb.side === "a" ? tb.v1 - (p + 1) * t : tb.v0 + p * t;
      addLine(`${o.id}-trimmer-${tb.side}${p + 1}`, "trimmer", v0, v0 + t, { openingId: o.id, assembly: `${o.trimmerPlies}-${input.joist.label}`, ply: p + 1 }, interval, []);
    }
  }
  // Headers across each end of the opening, between the trimmers.
  for (const o of valid) {
    for (const [end, ua] of [["a", o.u0 - o.headerPlies * t], ["b", o.u1]] as const) {
      for (let p = 0; p < o.headerPlies; p++) {
        const u0 = end === "a" ? o.u0 - (p + 1) * t : ua + p * t;
        members.push({ key: `${o.id}-header-${end}${p + 1}`, role: "header", size: input.joist.label, assembly: `${o.headerPlies}-${input.joist.label}`, ply: p + 1, openingId: o.id, lengthMm: r1(o.v1 - o.v0), u0, u1: u0 + t, v0: o.v0, v1: o.v1, z0: -d, z1: 0, bearsOn: [`${o.id}-trimmer-a`, `${o.id}-trimmer-b`], spanMm: r1(o.v1 - o.v0 + o.trimmerPlies * t), bearingMm: [0, 0], ends: ["hung", "hung"] });
      }
    }
  }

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
    // A wall or beam can itself have the id "post". Never infer a seat from its name.
    const endSupport = (v: number) => {
      if (positions.some((p) => Math.abs(box.v0 + p - v) <= 150)) return { id: "post", end: "seat" as const, bearing: r1(postD) };
      const s = input.supports.find((x) => x.bears && insidePolygon(x.footprint, { x: g.atU, y: v + (v === box.v0 ? 50 : -50) }));
      return s ? { id: s.id, end: "unstated" as const, bearing: 0 } : null;
    };
    const startOn = endSupport(box.v0);
    const endOn = endSupport(box.v1);
    if (!startOn || !endOn) findings.push(finding("girder-unsupported", "error", `Girder ${id}: its ${!startOn && !endOn ? "two ends have" : !startOn ? "start has" : "end has"} no post or support under ${!startOn && !endOn ? "them" : "it"}. Add a post there, or list the wall or beam it bears on.`, { incomplete: true }));
    const cuts = positions.filter((p) => p > 150 && p < len - 150).map((p) => box.v0 + p);
    const stops = [box.v0, ...cuts, box.v1];
    const splice = { id: "post", end: "seat" as const, bearing: r1(postD / 2) };
    for (let ply = 0; ply < g.stock.plies; ply++) {
      const u0 = box.u0 + ply * g.stock.widthMm;
      for (let i = 0; i + 1 < stops.length; i++) {
        const a = stops[i] ?? 0;
        const b = stops[i + 1] ?? 0;
        const start = i === 0 ? startOn : splice;
        const end = i + 1 === stops.length - 1 ? endOn : splice;
        members.push({
          key: `${id}-p${ply + 1}-${i + 1}`, role: "girder", size: g.stock.plies > 1 && g.stock.kind === "sawn" ? g.stock.label.replace(/^\d+-/, "") : g.stock.label, ...(g.stock.plies > 1 ? { assembly: g.stock.label, ply: ply + 1 } : {}),
          girderId: id, lengthMm: r1(b - a), u0, u1: u0 + g.stock.widthMm, v0: a, v1: b, z0: -d - gd, z1: -d,
          bearsOn: [start?.id ?? "none", end?.id ?? "none"], spanMm: r1(b - a),
          bearingMm: [start?.bearing ?? 0, end?.bearing ?? 0],
          ends: [start?.end ?? "none", end?.end ?? "none"],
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
    findings.push(finding("missing-support", "error", `No support under the joist ends at ${say(m.at)} along the joists (${lines2.slice(0, 6).join(", ")}${lines2.length > 6 ? `, ${lines2.length - 6} more` : ""}). Every end must bear on a listed wall, beam or girder, or frame into a header: cantilevers are not framed here.`, { incomplete: true }));
  }

  // ---------------------------------------------------------- blocking and bridging, only where stated
  const carriers = members.filter((m) => m.role === "joist" || m.role === "tail_joist" || m.role === "trimmer" || m.role === "band_joist");
  const row = (u: number, role: "blocking" | "bridging", tag: string) => {
    // Every carrier that reaches the row, one per line: joists cut over a girder meet there from both sides.
    const byLine = new Map<number, FloorMember>();
    for (const m of carriers) if (m.u0 <= u + t && m.u1 >= u - t) byLine.set(Math.round(m.v0), m);
    const at = [...byLine.values()].sort((p, q) => p.v0 - q.v0);
    for (let i = 0; i + 1 < at.length; i++) {
      const p = at[i];
      const q = at[i + 1];
      if (!p || !q) continue;
      const gap = q.v0 - p.v1;
      if (gap <= EPS || gap > spacing + t) continue;
      if (valid.some((o) => u > o.u0 - o.headerPlies * t && u < o.u1 + o.headerPlies * t && p.v1 >= o.v0 - EPS && q.v0 <= o.v1 + EPS)) continue;
      members.push({ key: `${role === "blocking" ? "B" : "X"}${tag}-${i + 1}`, role, size: input.joist.label, lengthMm: r1(gap), u0: u - t / 2, u1: u + t / 2, v0: p.v1, v1: q.v0, z0: -d, z1: 0 });
    }
  };
  if (input.blockingAtSupports) {
    const at = new Map<string, number>();
    for (const s of input.supports) {
      if (!s.bears) continue;
      const r = footprintRangeU(s.footprint, (vMin + vMax) / 2);
      if (r && r[1] - r[0] <= CROSSING_MAX) at.set(s.id, (r[0] + r[1]) / 2);
    }
    for (const g of girderBoxes) at.set(g.id, g.g.atU);
    const lo = Math.min(...us) + rimT + t;
    const hi = Math.max(...us) - rimT - t;
    for (const [id, u] of at) if (u > lo && u < hi) row(u, "blocking", id);
  }
  input.blockingRows.forEach((u, i) => row(Math.min(...us) + u, "blocking", `row${i + 1}`));
  input.bridgingRows.forEach((u, i) => row(Math.min(...us) + u, "bridging", `row${i + 1}`));
  if (input.bridgingRows.length) findings.push(finding("bridging-drawn-solid", "info", "Bridging is drawn and counted as one piece per bay at its row; cross bridging and its nailing are not modelled."));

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
