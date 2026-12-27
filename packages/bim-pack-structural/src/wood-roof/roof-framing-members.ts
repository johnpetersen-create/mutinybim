// SPDX-License-Identifier: Apache-2.0
import { lengthText, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { postSeats } from "../wood-framing/post-seats";
import type { FindingSeverity, FramingFinding } from "../wood-framing/wall-framing-members";
import type { FloorStock } from "../wood-floor/floor-framing-members";

/**
 * Wood roof framing worked out from a roof's planes: a pure function, in
 * world mm (plan x, y; z above project zero). Geometry only: nothing is sized
 * or checked for strength here (see wood-design/roof-member-design).
 *
 * Each facet of the roof is a plane: the underside of the roof deck, which is
 * the top of its rafters. The roof stores only what the engineer chose
 * (stock, spacing, the walls the rafters bear on, the ridge, its posts, hip
 * stock, plies at openings, blocking, overrides). Everything below is derived
 * on every read:
 *
 * - Common rafters run straight up each facet, square to its eave, at the
 *   stated spacing. The layout is counted from one end of the whole roof, so
 *   the rafters of opposite facets pair at the ridge and the jacks either side
 *   of a hip meet it at the same point.
 * - A rafter ends at the ridge (pulled back by half the ridge), at a hip
 *   (a jack rafter, pulled back to the hip's face), or at the facet's high edge
 *   (a shed roof's top wall). Its tail runs out to the roof's edge.
 * - A rafter bears on a listed wall where the wall's top meets its underside:
 *   the birdsmouth seat is cut level on the plate, and its heel (plumb) cut
 *   rises from the plate's outer face. The seat length and heel depth come
 *   from the geometry; a wall whose top misses the rafters, or would cut
 *   through them, bears nothing and says by how much.
 * - Hips run along the shared sloped edges of two facets, from the eave
 *   corner to the ridge. Valleys (a shared edge both facets slope down to) are
 *   refused: this release does not frame them.
 * - A ridge board takes no load: the rafters on it push out at the walls and
 *   need rafter ties or ceiling joists, which are reported and not framed. A
 *   ridge beam is carried by listed walls under it and stated posts, cut at
 *   each interior support, and its rafters hang off it.
 * - A roof opening (a hole in a shed roof) gets trimmers either side, headers
 *   across its ends and tail rafters below and above it.
 * - Blocking only where the engineer asks for it: between rafters over each
 *   wall they bear on.
 *
 * Member keys come from the layout number, the facet and what each end meets
 * (`R7-f0`, `J3-f2`, `H1`, `RB1-2`), never from list order.
 */

export type RoofRole = "rafter" | "jack_rafter" | "tail_rafter" | "trimmer" | "header" | "hip_rafter" | "ridge_board" | "ridge_beam" | "post" | "blocking";
export type RoofStock = FloorStock;

/** A plane: `z` at `at`, rising by `rise` (mm per mm, x and y) across plan. */
export interface RoofPlane {
  readonly at: Vec2;
  readonly z: number;
  readonly rise: Vec2;
}
export const planeZ = (pl: RoofPlane, p: Vec2): number => pl.z + pl.rise.x * (p.x - pl.at.x) + pl.rise.y * (p.y - pl.at.y);

export interface RoofFacetInput {
  readonly id: string;
  /** Its plan outline: convex. */
  readonly outline: readonly Vec2[];
  /** The underside of the roof deck over it: the top of its rafters. */
  readonly plane: RoofPlane;
}

export interface RoofSupportInput {
  readonly id: string;
  /** Its plan footprint: convex (a wall's or beam's rectangle). */
  readonly footprint: readonly Vec2[];
  /** Its top at a plan point, world mm; null where it can't be read. */
  readonly topAt: (p: Vec2) => number | null;
}

export interface RoofRidgeInput {
  readonly kind: "board" | "beam";
  readonly stock: RoofStock;
  /** Beam only: post centres along the ridge, mm from its start (its end nearer the model's origin, by x then y). */
  readonly postsAt: readonly number[];
  readonly post: RoofStock | null;
  /** World z of the posts' base. */
  readonly postBaseZ: number | null;
}

export interface RoofOpeningInput {
  readonly id: string;
  readonly outline: readonly Vec2[];
  readonly headerPlies: number;
  readonly trimmerPlies: number;
}

export interface RoofRafterOverride {
  readonly double?: boolean;
  readonly skip?: boolean;
}

export interface RoofFramingInput {
  /** The model's units, for lengths in findings. Imperial when absent, as the kernel defaults. */
  readonly unitSystem?: UnitSystem;
  readonly facets: readonly RoofFacetInput[];
  readonly rafter: RoofStock;
  readonly hip: RoofStock | null;
  readonly ridge: RoofRidgeInput | null;
  readonly spacingMm: number;
  readonly layoutFrom: "min" | "max";
  readonly supports: readonly RoofSupportInput[];
  readonly openings: readonly RoofOpeningInput[];
  readonly blockingAtSupports: boolean;
  /** Keyed by layout number ("5"): every facet's rafter of that number. */
  readonly overrides: Readonly<Record<string, RoofRafterOverride>>;
  /** Within this, a wall's top meets the rafters. */
  readonly toleranceMm: number;
}

export interface RoofMember {
  readonly key: string;
  readonly role: RoofRole;
  /** The stock of one piece ("2x8"); a ply of a built-up member names its whole in `assembly`. */
  readonly size: string;
  readonly assembly?: string;
  readonly ply?: number;
  readonly facetId?: string;
  readonly openingId?: string;
  /** Plan centreline: `a` is the low end of a sloped member, or the start of a level one. A post has a = b. */
  readonly a: Vec2;
  readonly b: Vec2;
  /** Plan width across the centreline (one piece). For a post, its size along x and y is width by depth. */
  readonly widthMm: number;
  /** Section depth, square to the member. */
  readonly depthMm: number;
  /** The plane of its top. */
  readonly top: RoofPlane;
  /** Plumb drop from its top to its bottom. */
  readonly dropMm: number;
  /** True length along the member: its cut length. */
  readonly lengthMm: number;
  /** Rise over run along a→b. */
  readonly slope: number;
  /** Members that carry load: what each end bears on, and the horizontal distance between bearing centres. */
  readonly bearsOn?: readonly [string, string];
  readonly spanMm?: number;
  /** Horizontal seat length at each end, mm; 0 where it hangs (a hanger or the ridge beam carries it). */
  readonly bearingMm?: readonly [number, number];
  /** The plumb heel cut at its low seat, mm. */
  readonly heelMm?: number;
  /** Horizontal run of the tail past its low seat. */
  readonly overhangMm?: number;
  /** How many supports it bears on (more than two: continuous over interior walls). */
  readonly supportCount?: number;
  /** Continuous members: the supports between its ends, and how far each bearing's centre is from `a` in plan, mm. */
  readonly between?: readonly { readonly on: string; readonly atMm: number }[];
  /** Posts: world z of the base and top. */
  readonly zBottom?: number;
  readonly zTop?: number;
}

export interface RoofFramingResult {
  readonly members: readonly RoofMember[];
  readonly findings: readonly FramingFinding[];
}

/** Common sawn stock stops at 24 ft. */
export const ROOF_SAWN_MAX_MM = 24 * 304.8;
/** A piece shorter than this in plan (3 in.) is not cut. */
const SHORT_MM = 76.2;
/** A seat shorter than this (1/2 in.) only touches the plate. */
const MIN_SEAT_MM = 12.7;
/** How far in from a ridge beam's end a support may start and still be under it. */
const BEARING_REACH = 100;
const NEAR = 2;

const finding = (code: string, severity: FindingSeverity, message: string, extra: { openingId?: string; incomplete?: boolean } = {}): FramingFinding => ({ code, severity, message, ...extra });
const r1 = (v: number) => Math.round(v * 10) / 10;
const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.y * b.y;
const cross = (a: Vec2, b: Vec2) => a.x * b.y - a.y * b.x;
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });
const len = (a: Vec2) => Math.hypot(a.x, a.y);
const unit = (a: Vec2): Vec2 => { const l = len(a) || 1; return { x: a.x / l, y: a.y / l }; };
const near = (a: Vec2, b: Vec2, tol = NEAR) => Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;
const pt = (p: Vec2): Vec2 => ({ x: r1(p.x), y: r1(p.y) });
const lex = (a: Vec2, b: Vec2) => (Math.abs(a.x - b.x) > NEAR ? a.x - b.x : a.y - b.y);

/** Signed area: positive counter-clockwise. */
function area(poly: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) { const p = poly[i] as Vec2; const q = poly[(i + 1) % poly.length] as Vec2; s += p.x * q.y - q.x * p.y; }
  return s / 2;
}

/** Whether a plan polygon is convex (straight-through corners allowed). */
export function isConvex(poly: readonly Vec2[]): boolean {
  if (poly.length < 3) return false;
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i] as Vec2; const q = poly[(i + 1) % poly.length] as Vec2; const r = poly[(i + 2) % poly.length] as Vec2;
    const c = cross(sub(q, p), sub(r, q));
    if (Math.abs(c) < 1e-3 * Math.max(1, len(sub(q, p)) * len(sub(r, q)))) continue;
    if (sign === 0) sign = Math.sign(c);
    else if (Math.sign(c) !== sign) return false;
  }
  return sign !== 0;
}

/** The stretch of the line a + s·dir (s from 0 to L) inside a convex polygon, or null. */
function segmentIn(poly: readonly Vec2[], a: Vec2, dir: Vec2, L: number): readonly [number, number] | null {
  const ccw = area(poly) > 0;
  let s0 = 0;
  let s1 = L;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i] as Vec2; const q = poly[(i + 1) % poly.length] as Vec2;
    const e = sub(q, p);
    // Inside is to the left of a counter-clockwise edge.
    const n = ccw ? { x: -e.y, y: e.x } : { x: e.y, y: -e.x };
    const f0 = dot(n, sub(a, p));
    const df = dot(n, dir);
    if (Math.abs(df) < 1e-12) { if (f0 < 0) return null; continue; }
    const s = -f0 / df;
    if (df > 0) s0 = Math.max(s0, s); else s1 = Math.min(s1, s);
    if (s0 > s1) return null;
  }
  return s1 - s0 > 1e-6 ? [s0, s1] : null;
}

/** Where the line {p · c = t} crosses a convex polygon: its u = p · d range, with the edges it enters and leaves by. */
function chord(poly: readonly Vec2[], c: Vec2, d: Vec2, t: number): { readonly u0: number; readonly u1: number; readonly e0: number; readonly e1: number } | null {
  let lo: { u: number; e: number } | null = null;
  let hi: { u: number; e: number } | null = null;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i] as Vec2; const q = poly[(i + 1) % poly.length] as Vec2;
    const fp = dot(p, c) - t; const fq = dot(q, c) - t;
    if (Math.abs(fp) < 1e-6 && Math.abs(fq) < 1e-6) continue;
    if ((fp > 0 && fq > 0) || (fp < 0 && fq < 0)) continue;
    const lam = fp / (fp - fq);
    const u = dot(add(p, mul(sub(q, p), lam)), d);
    if (!lo || u < lo.u - 1e-6) lo = { u, e: i };
    if (!hi || u > hi.u + 1e-6) hi = { u, e: i };
  }
  if (!lo || !hi || hi.u - lo.u < 1e-6) return null;
  return { u0: lo.u, u1: hi.u, e0: lo.e, e1: hi.e };
}

type EdgeKind = "eave" | "ridge" | "hip" | "valley" | "rake" | "high" | "angled";
interface FacetEdge { readonly p: Vec2; readonly q: Vec2; readonly kind: EdgeKind; readonly other?: string }
interface Facet { readonly id: string; readonly outline: readonly Vec2[]; readonly plane: RoofPlane; readonly d: Vec2; readonly c: Vec2; readonly slope: number; readonly edges: readonly FacetEdge[] }

/** The layout axis for a facet: square to its slope, pointing the same way for opposite facets. */
function layoutAxis(d: Vec2): Vec2 {
  const c = { x: -d.y, y: d.x };
  return c.x > 1e-9 || (Math.abs(c.x) <= 1e-9 && c.y > 0) ? c : { x: -c.x, y: -c.y };
}
const axisKey = (c: Vec2) => `${Math.round((Math.atan2(c.y, c.x) * 180) / Math.PI * 10) / 10}`;

function classify(facets: readonly { id: string; outline: readonly Vec2[]; plane: RoofPlane; d: Vec2 }[]): Facet[] {
  return facets.map((f) => {
    const zs = f.outline.map((p) => planeZ(f.plane, p));
    const zmin = Math.min(...zs);
    const zmax = Math.max(...zs);
    const ccw = area(f.outline) > 0;
    const edges = f.outline.map((p, i): FacetEdge => {
      const q = f.outline[(i + 1) % f.outline.length] as Vec2;
      const zp = planeZ(f.plane, p);
      const zq = planeZ(f.plane, q);
      const other = facets.find((g) => g.id !== f.id && g.outline.some((a, j) => {
        const b = g.outline[(j + 1) % g.outline.length] as Vec2;
        return (near(a, p) && near(b, q)) || (near(a, q) && near(b, p));
      }));
      const level = Math.abs(zp - zq) < NEAR;
      // The facet falls away from a ridge or hip (its inward normal runs downhill); it rises from a valley.
      const e = sub(q, p);
      const inward = ccw ? { x: -e.y, y: e.x } : { x: e.y, y: -e.x };
      const away = dot(inward, f.plane.rise) < 0;
      if (other) return { p, q, kind: level ? (away ? "ridge" : "valley") : away ? "hip" : "valley", other: other.id };
      if (level) return { p, q, kind: Math.abs(zp - zmin) < NEAR ? "eave" : Math.abs(zp - zmax) < NEAR ? "high" : "angled" };
      return { p, q, kind: Math.abs(cross(unit(sub(q, p)), f.d)) < 0.01 ? "rake" : "angled" };
    });
    return { ...f, c: layoutAxis(f.d), slope: len(f.plane.rise), edges };
  });
}

interface Bearing { readonly support: string; readonly s0: number; readonly seat: number; readonly heel: number; readonly centre: number }

export function frameRoof(input: RoofFramingInput): RoofFramingResult {
  const say = (mm: number) => lengthText(mm, input.unitSystem);
  const findings: FramingFinding[] = [];
  const members: RoofMember[] = [];
  const tol = input.toleranceMm;

  if (input.facets.length === 0) return { members, findings: [finding("no-facets", "error", "The roof has no planes to frame.", { incomplete: true })] };
  for (const f of input.facets) {
    if (!isConvex(f.outline)) return { members, findings: [finding("unsupported-geometry", "error", `Roof plane ${f.id} is not convex: a roof with an inside corner needs valleys, which this release does not frame. Frame it by hand.`, { incomplete: true })] };
    if (len(f.plane.rise) < 1e-4) return { members, findings: [finding("flat-roof", "error", `Roof plane ${f.id} is flat: frame a flat roof as joists by hand, or give the roof a slope. Rafters need a slope to run up.`, { incomplete: true })] };
  }
  const facets = classify(input.facets.map((f) => ({ ...f, d: unit(f.plane.rise) })));
  for (const f of facets) {
    if (f.edges.some((e) => e.kind === "valley")) {
      findings.push(finding("valley", "error", `Roof plane ${f.id} meets another in a valley: this release does not frame valleys. Frame them by hand.`, { incomplete: true }));
    }
    if (f.edges.some((e) => e.kind === "angled")) {
      findings.push(finding("angled-edge", "error", `Roof plane ${f.id} has an edge that is neither level nor square to its slope: its rafters would need bevel cuts, which are framed by hand.`, { incomplete: true }));
    }
    if (!f.edges.some((e) => e.kind === "eave")) findings.push(finding("no-eave", "error", `Roof plane ${f.id} has no eave: its rafters have no low end to bear on.`, { incomplete: true }));
  }
  if (findings.some((x) => x.severity === "error")) return { members, findings };

  const w = input.rafter.widthMm;
  const label = input.rafter.label;
  const hipEdges = dedupe(facets.flatMap((f) => f.edges.filter((e) => e.kind === "hip")));
  const ridgeEdges = mergeRidges(dedupe(facets.flatMap((f) => f.edges.filter((e) => e.kind === "ridge"))));
  if (hipEdges.length && !input.hip) findings.push(finding("no-hip", "error", "State the hip rafter size (struct.roof_hip_size): the roof has hips.", { incomplete: true }));
  if (ridgeEdges.length && !input.ridge) findings.push(finding("no-ridge", "error", "State the ridge (struct.roof_ridge): a board or a beam, and its size.", { incomplete: true }));
  if (findings.some((x) => x.severity === "error")) return { members, findings };

  const ridgeHalf = input.ridge ? (input.ridge.stock.widthMm * input.ridge.stock.plies) / 2 : 0;
  const hipHalf = input.hip ? (input.hip.widthMm * input.hip.plies) / 2 : 0;

  // Hips: from the eave corner (low) to the ridge (high), sorted by their low corner.
  const hips = hipEdges
    .map((e) => (planeZOn(facets, e.p) <= planeZOn(facets, e.q) ? { a: e.p, b: e.q } : { a: e.q, b: e.p }))
    .sort((x, y) => lex(x.a, y.a) || lex(x.b, y.b))
    .map((h, i) => ({ ...h, id: `H${i + 1}` }));

  // Ridges, start nearer the origin.
  const ridges = ridgeEdges.map((e, i) => ({ ...(lex(e.p, e.q) <= 0 ? { a: e.p, b: e.q } : { a: e.q, b: e.p }), id: `ridge${i + 1}` }));
  const ridgeMemberId = (i: number) => (input.ridge?.kind === "beam" ? `RB${i + 1}` : `RG${i + 1}`);

  // The layout, counted along each axis from one end of the whole roof.
  const all = facets.flatMap((f) => f.outline);
  const layouts = new Map<string, readonly { n: number; t: number }[]>();
  const positionsFor = (c: Vec2) => {
    const k = axisKey(c);
    const hit = layouts.get(k);
    if (hit) return hit;
    const ts = all.map((p) => dot(p, c));
    const tmin = Math.min(...ts);
    const tmax = Math.max(...ts);
    const out: { n: number; t: number }[] = [];
    const from = input.layoutFrom === "max" ? tmax - w / 2 : tmin + w / 2;
    const step = input.layoutFrom === "max" ? -input.spacingMm : input.spacingMm;
    const last = input.layoutFrom === "max" ? tmin + w / 2 : tmax - w / 2;
    for (let n = 1, t = from; (step > 0 ? t <= last + 1e-6 : t >= last - 1e-6); n++, t += step) out.push({ n, t });
    const prev = out[out.length - 1];
    if (prev && Math.abs(prev.t - last) > w) out.push({ n: out.length + 1, t: last });
    layouts.set(k, out);
    return out;
  };

  /** A sloped piece in a facet from u0 to u1 at t: its member, with bearings found later. */
  const along = (f: Facet, t: number, u0: number, u1: number): { a: Vec2; b: Vec2 } => ({ a: pt(add(mul(f.c, t), mul(f.d, u0))), b: pt(add(mul(f.c, t), mul(f.d, u1))) });

  const memberOf = (base: { key: string; role: RoofRole; stock: RoofStock; a: Vec2; b: Vec2; top: RoofPlane; widthMm?: number; extra?: Partial<RoofMember> }): RoofMember => {
    const plan = len(sub(base.b, base.a));
    const dir = plan > 0 ? unit(sub(base.b, base.a)) : { x: 1, y: 0 };
    const slope = dot(base.top.rise, dir);
    const tilt = len(base.top.rise);
    return {
      key: base.key, role: base.role, size: base.stock.kind === "sawn" ? base.stock.label.replace(/^\d+-/, "") : base.stock.label,
      a: base.a, b: base.b, widthMm: base.widthMm ?? base.stock.widthMm, depthMm: base.stock.depthMm, top: base.top,
      dropMm: r1(base.stock.depthMm * Math.sqrt(1 + tilt * tilt)), lengthMm: r1(plan * Math.sqrt(1 + slope * slope)), slope: Math.round(slope * 10000) / 10000,
      ...base.extra,
    };
  };

  /** The walls a sloped member bears on, low to high, and why the others it crosses carry nothing. */
  const why = new Map<string, Set<string>>();
  const bearingsOf = (a: Vec2, b: Vec2, top: RoofPlane, drop: number, key: string): Bearing[] => {
    const L = len(sub(b, a));
    if (L <= 0) return [];
    const dir = unit(sub(b, a));
    const slope = dot(top.rise, dir);
    const out: Bearing[] = [];
    for (const s of input.supports) {
      const span = segmentIn(s.footprint, a, dir, L);
      if (!span) continue;
      const [s0, s1] = span;
      const zb = (x: number) => planeZ(top, add(a, mul(dir, x))) - drop;
      const zw = s.topAt(add(a, mul(dir, (s0 + s1) / 2)));
      const note = (text: string) => { const set = why.get(s.id) ?? new Set<string>(); set.add(text); why.set(s.id, set); };
      if (zw === null) { note(`${s.id} has no top that can be read`); continue; }
      if (zw < zb(s0) - tol) { note(`the top of ${s.id} is ${say(zb(s0) - zw)} below the underside of the rafters (${key})`); continue; }
      const heel = Math.max(0, zw - zb(s0));
      const seat = slope > 1e-9 ? Math.min(s1 - s0, heel / slope) : s1 - s0;
      if (heel >= drop - MIN_SEAT_MM) { note(`the top of ${s.id} is above the top of the rafters (${key}): a seat cut would cut through them`); continue; }
      if (seat < MIN_SEAT_MM) { note(`${s.id} only touches the rafters at its edge (${key}): lower the rafters onto it with a seat cut, or raise its top`); continue; }
      out.push({ support: s.id, s0, seat, heel, centre: s0 + seat / 2 });
    }
    return out.sort((x, y) => x.s0 - y.s0);
  };

  const missing: string[] = [];
  /** Bearings for a sloped member: the low seat, the upper end (hung, or a seat), span and overhang. */
  const supported = (m: RoofMember, upper: { kind: "hung"; on: string; atS: number } | { kind: "seat" }, lower: { kind: "hung"; on: string; atS: number } | { kind: "seat" } = { kind: "seat" }): RoofMember => {
    const bs = bearingsOf(m.a, m.b, m.top, m.dropMm, m.key);
    const low = lower.kind === "hung" ? null : bs[0];
    const high = upper.kind === "hung" ? null : bs.length > (lower.kind === "hung" ? 0 : 1) ? bs[bs.length - 1] : undefined;
    if ((lower.kind === "seat" && !low) || (upper.kind === "seat" && !high)) { missing.push(m.key); return m; }
    const lowAt = lower.kind === "hung" ? lower.atS : (low as Bearing).centre;
    const highAt = upper.kind === "hung" ? upper.atS : (high as Bearing).centre;
    return {
      ...m,
      bearsOn: [lower.kind === "hung" ? lower.on : (low as Bearing).support, upper.kind === "hung" ? upper.on : (high as Bearing).support],
      spanMm: r1(highAt - lowAt),
      bearingMm: [lower.kind === "hung" ? 0 : r1((low as Bearing).seat), upper.kind === "hung" ? 0 : r1((high as Bearing).seat)],
      ...(low ? { heelMm: r1(low.heel), overhangMm: r1(Math.max(0, low.s0)) } : {}),
      ...((): Pick<RoofMember, "between"> => {
        const mids = bs.filter((b) => b !== low && b !== high && b.centre > lowAt + 1 && b.centre < highAt - 1);
        return mids.length ? { between: mids.map((b) => ({ on: b.support, atMm: r1(b.centre) })) } : {};
      })(),
      supportCount: bs.length + (lower.kind === "hung" ? 1 : 0) + (upper.kind === "hung" ? 1 : 0),
    };
  };

  const openingsByFacet = new Map<string, { o: RoofOpeningInput; t0: number; t1: number; ua: number; ub: number }[]>();
  for (const o of input.openings) {
    const f = facets.find((x) => o.outline.every((p) => insideConvex(x.outline, p)));
    if (!f) { findings.push(finding("invalid-opening", "error", `Roof opening ${o.id} is not framed: it is not inside one plane of the roof. Frame it by hand.`, { openingId: o.id, incomplete: true })); continue; }
    const ts = o.outline.map((p) => dot(p, f.c));
    const us = o.outline.map((p) => dot(p, f.d));
    const [t0, t1, ua, ub] = [Math.min(...ts), Math.max(...ts), Math.min(...us), Math.max(...us)];
    const square = o.outline.length === 4 && o.outline.every((p) => (Math.abs(dot(p, f.c) - t0) < 1 || Math.abs(dot(p, f.c) - t1) < 1) && (Math.abs(dot(p, f.d) - ua) < 1 || Math.abs(dot(p, f.d) - ub) < 1));
    if (!square) { findings.push(finding("invalid-opening", "error", `Roof opening ${o.id} is not framed: it is not a rectangle square to the rafters. Frame it by hand, or redraw it.`, { openingId: o.id, incomplete: true })); continue; }
    const tw = o.trimmerPlies * w;
    const hw = o.headerPlies * w;
    const box = [{ x: t0 - tw, y: ua - hw }, { x: t1 + tw, y: ua - hw }, { x: t1 + tw, y: ub + hw }, { x: t0 - tw, y: ub + hw }].map((q) => add(mul(f.c, q.x), mul(f.d, q.y)));
    if (!box.every((p) => insideConvex(f.outline, p, SHORT_MM))) { findings.push(finding("opening-reaches-edge", "error", `Roof opening ${o.id} with its trimmers and headers reaches the edge of the roof: frame it by hand.`, { openingId: o.id, incomplete: true })); continue; }
    const list = openingsByFacet.get(f.id) ?? [];
    if (list.some((x) => x.t0 - x.o.trimmerPlies * w < t1 + tw && t0 - tw < x.t1 + x.o.trimmerPlies * w)) { findings.push(finding("invalid-opening", "error", `Roof opening ${o.id} overlaps the framing of another opening: frame them by hand.`, { openingId: o.id, incomplete: true })); continue; }
    list.push({ o, t0, t1, ua, ub });
    openingsByFacet.set(f.id, list);
  }

  for (const f of facets) {
    const opens = openingsByFacet.get(f.id) ?? [];
    for (const { n, t } of positionsFor(f.c)) {
      const ov = input.overrides[String(n)];
      if (ov?.skip) continue;
      const plies = ov?.double ? [0, 1] : [0];
      for (const ply of plies) {
        const tt = t + ply * w * (input.layoutFrom === "max" ? -1 : 1);
        const at = opens.find((x) => tt + w / 2 > x.t0 - x.o.trimmerPlies * w && tt - w / 2 < x.t1 + x.o.trimmerPlies * w);
        const inHole = at && tt - w / 2 >= at.t0 - 1e-6 && tt + w / 2 <= at.t1 + 1e-6;
        if (at && !inHole) continue; // a trimmer stands there
        const ch = chord(f.outline, f.c, f.d, tt);
        if (!ch) continue;
        const lowEdge = f.edges[ch.e0];
        const highEdge = f.edges[ch.e1];
        if (!lowEdge || !highEdge || lowEdge.kind !== "eave") continue;
        const top = f.plane;
        const suffix = ply ? `.${ply + 1}` : "";
        const ends = upperEnd(highEdge, f);
        if (!ends) continue;
        const u1 = ch.u1 - ends.pull;
        if (u1 - ch.u0 < SHORT_MM) continue;
        const role: RoofRole = ends.kind === "hip" ? "jack_rafter" : "rafter";
        const prefix = role === "jack_rafter" ? "J" : "R";
        // A hung upper end bears at the ridge's or hip's centreline, measured along the piece from its low end.
        const hungAt = (from: number) => (ends.on ? { kind: "hung" as const, on: ends.on, atS: ch.u1 - from } : { kind: "seat" as const });
        if (inHole && at) {
          const lowTop = at.ua - at.o.headerPlies * w;
          const highBottom = at.ub + at.o.headerPlies * w;
          const header = `${at.o.id}-header`;
          if (lowTop - ch.u0 >= SHORT_MM) {
            const p = along(f, tt, ch.u0, lowTop);
            members.push(supported(memberOf({ key: `T${n}${suffix}-${f.id}-lo`, role: "tail_rafter", stock: input.rafter, ...p, top, extra: { facetId: f.id, openingId: at.o.id } }), { kind: "hung", on: `${header}-lo`, atS: lowTop - ch.u0 }));
          }
          if (u1 - highBottom >= SHORT_MM) {
            const p = along(f, tt, highBottom, u1);
            members.push(supported(memberOf({ key: `T${n}${suffix}-${f.id}-hi`, role: "tail_rafter", stock: input.rafter, ...p, top, extra: { facetId: f.id, openingId: at.o.id } }), hungAt(highBottom), { kind: "hung", on: `${header}-hi`, atS: 0 }));
          }
          continue;
        }
        const p = along(f, tt, ch.u0, u1);
        members.push(supported(memberOf({ key: `${prefix}${n}${suffix}-${f.id}`, role, stock: input.rafter, ...p, top, extra: { facetId: f.id } }), hungAt(ch.u0)));
      }
    }
    // Each opening: trimmers either side (full length), headers across its ends.
    for (const x of opens) {
      const one = { ...input.rafter, plies: 1 };
      for (const side of ["a", "b"] as const) {
        for (let i = 0; i < x.o.trimmerPlies; i++) {
          const tt = side === "a" ? x.t0 - w / 2 - i * w : x.t1 + w / 2 + i * w;
          const ch = chord(f.outline, f.c, f.d, tt);
          const highEdge = ch ? f.edges[ch.e1] : undefined;
          const ends = ch && highEdge ? upperEnd(highEdge, f) : null;
          if (!ch || !ends) { findings.push(finding("invalid-opening", "error", `Roof opening ${x.o.id}: its trimmer ${side}${i + 1} does not run from the eave to the top of the roof.`, { openingId: x.o.id, incomplete: true })); continue; }
          const p = along(f, tt, ch.u0, ch.u1 - ends.pull);
          const upper = ends.on ? { kind: "hung" as const, on: ends.on, atS: ch.u1 - ch.u0 } : { kind: "seat" as const };
          members.push(supported(memberOf({ key: `${x.o.id}-trimmer-${side}${i + 1}`, role: "trimmer", stock: one, ...p, top: f.plane, extra: { facetId: f.id, openingId: x.o.id, assembly: `${x.o.trimmerPlies}-${label}`, ply: i + 1 } }), upper));
        }
      }
      for (const end of ["lo", "hi"] as const) {
        for (let i = 0; i < x.o.headerPlies; i++) {
          const uu = end === "lo" ? x.ua - w / 2 - i * w : x.ub + w / 2 + i * w;
          const a = pt(add(mul(f.c, x.t0), mul(f.d, uu)));
          const b = pt(add(mul(f.c, x.t1), mul(f.d, uu)));
          members.push(memberOf({ key: `${x.o.id}-header-${end}${i + 1}`, role: "header", stock: one, a, b, top: f.plane, extra: { facetId: f.id, openingId: x.o.id, assembly: `${x.o.headerPlies}-${label}`, ply: i + 1, bearsOn: [`${x.o.id}-trimmer-a`, `${x.o.id}-trimmer-b`], spanMm: r1(x.t1 - x.t0), bearingMm: [0, 0] } }));
        }
      }
    }
  }

  // Hips: eave corner to ridge, level across, carried at the eave and at the ridge.
  for (const h of hips) {
    const stock = input.hip as RoofStock;
    const dir = unit(sub(h.b, h.a));
    const ridge = ridges.findIndex((r) => near(r.a, h.b) || near(r.b, h.b));
    const r = ridges[ridge];
    const sin = r ? Math.abs(cross(dir, unit(sub(r.b, r.a)))) : 1;
    const pull = r ? ridgeHalf / Math.max(sin, 0.2) : 0;
    const za = planeZOn(facets, h.a);
    const zb = planeZOn(facets, h.b);
    const L = len(sub(h.b, h.a));
    const b = pt(sub(h.b, mul(dir, pull)));
    const top: RoofPlane = { at: h.a, z: za, rise: mul(dir, (zb - za) / L) };
    const m = memberOf({ key: h.id, role: "hip_rafter", stock: { ...stock, plies: 1 }, a: pt(h.a), b, top, widthMm: stock.widthMm * stock.plies, extra: stock.plies > 1 ? { assembly: stock.label } : {} });
    // Without a ridge the hips meet at a point (a pyramid): they bear on each other there, which is not checked.
    members.push(supported(m, { kind: "hung", on: r ? ridgeMemberId(ridge) : "apex", atS: L }));
    if (!r && h === hips[0]) findings.push(finding("hip-apex", "warning", "The hips meet at a point with no ridge: they lean on each other there. Their thrust needs ties at the plates, which are not framed or checked here."));
  }

  // Ridges.
  ridges.forEach((r, i) => {
    const ridge = input.ridge as RoofRidgeInput;
    const stock = ridge.stock;
    const z = planeZOn(facets, r.a);
    const top: RoofPlane = { at: r.a, z, rise: { x: 0, y: 0 } };
    const dir = unit(sub(r.b, r.a));
    const L = len(sub(r.b, r.a));
    const id = ridgeMemberId(i);
    const width = stock.widthMm * stock.plies;
    const one = { ...stock, plies: 1 };
    if (ridge.kind === "board") {
      findings.push(finding("ridge-board-thrust", "warning", `The rafters meet ridge board ${id}: a ridge board carries nothing, so they push out at the walls. They need rafter ties or ceiling joists at the plates, which are not framed or checked here.`));
      members.push(memberOf({ key: id, role: "ridge_board", stock: one, a: pt(r.a), b: pt(r.b), top, widthMm: width, ...(stock.plies > 1 ? { extra: { assembly: stock.label } } : {}) }));
      return;
    }
    const bottom = z - stock.depthMm;
    const sups: { id: string; s0: number; s1: number }[] = [];
    for (const s of input.supports) {
      const span = segmentIn(s.footprint, r.a, dir, L);
      if (!span) continue;
      const zw = s.topAt(add(r.a, mul(dir, (span[0] + span[1]) / 2)));
      if (zw === null) continue;
      if (Math.abs(zw - bottom) > tol) {
        findings.push(finding("support-not-bearing", "warning", `Ridge beam ${id} carries nothing to ${s.id}: its top is ${say(Math.abs(zw - bottom))} ${zw > bottom ? "above" : "below"} the underside of the beam.`));
        continue;
      }
      sups.push({ id: s.id, s0: span[0], s1: span[1] });
    }
    const post = ridge.post;
    const place = postSeats(L, post ? post.widthMm * post.plies : 0);
    ridge.postsAt.forEach((at, n) => {
      if (at < -1 || at > L + 1) { findings.push(finding("post-off-ridge", "error", `Ridge beam ${id}: the post at ${say(at)} is past its ${say(L)} length.`, { incomplete: true })); return; }
      if (!post || ridge.postBaseZ === null) { findings.push(finding("bad-ridge", "error", `Ridge beam ${id}: state the post size and where the posts stand (post_base_z_mm).`, { incomplete: true })); return; }
      const height = r1(bottom - ridge.postBaseZ);
      if (!(height > 0)) {
        findings.push(finding("bad-ridge", "error", `Ridge beam ${id}: set the base of the post at ${say(at)} below the underside of the beam.`, { incomplete: true }));
        return;
      }
      const centre = place(at);
      if (centre === null) {
        findings.push(finding("post-overlap", "error", `Ridge beam ${id}: the post at ${say(at)} overlaps another post or does not fit under the beam.`, { incomplete: true }));
        return;
      }
      const c = pt(add(r.a, mul(dir, centre)));
      const postId = `${id}-post-${n + 1}`;
      members.push({
        key: postId, role: "post", size: post.label, a: c, b: c, widthMm: post.widthMm * post.plies, depthMm: post.depthMm,
        top: { at: c, z: bottom, rise: { x: 0, y: 0 } }, dropMm: height, lengthMm: height, slope: 0, zBottom: ridge.postBaseZ, zTop: bottom,
      });
      const pc = dot(sub(c, r.a), dir);
      sups.push({ id: postId, s0: pc - (post.widthMm * post.plies) / 2, s1: pc + (post.widthMm * post.plies) / 2 });
    });
    sups.sort((x, y) => x.s0 - y.s0);
    const first = sups[0];
    const last = sups[sups.length - 1];
    if (!first || !last || sups.length < 2) {
      findings.push(finding("ridge-unsupported", "error", `Ridge beam ${id} needs a listed wall or a post under each end: state its posts, or list the walls under its ends as supports.`, { incomplete: true }));
    } else {
      const over = Math.max(first.s0, L - last.s1);
      if (over > BEARING_REACH) findings.push(finding("ridge-overhang", "warning", `Ridge beam ${id} runs ${say(over)} past its end support: the overhang is not checked here.`));
    }
    // Cut at each interior support: simple spans between support centres.
    const centres = sups.map((s) => (s.s0 + s.s1) / 2);
    const cuts = [0, ...centres.filter((_c, k) => k > 0 && k < sups.length - 1), L];
    for (let k = 0; k + 1 < cuts.length; k++) {
      const s0 = cuts[k] as number;
      const s1 = cuts[k + 1] as number;
      const left = k === 0 ? first : sups[k];
      const right = k + 2 === cuts.length ? last : sups[k + 1];
      const leftBear = left ? (k === 0 ? Math.max(0, Math.min(left.s1, s1) - Math.max(left.s0, s0)) : (left.s1 - left.s0) / 2) : 0;
      const rightBear = right ? (k + 2 === cuts.length ? Math.max(0, Math.min(right.s1, s1) - Math.max(right.s0, s0)) : (right.s1 - right.s0) / 2) : 0;
      const lc = k === 0 && left ? (Math.max(left.s0, 0) + Math.min(left.s1, s1)) / 2 : s0;
      const rc = k + 2 === cuts.length && right ? (Math.max(right.s0, s0) + Math.min(right.s1, L)) / 2 : s1;
      for (let p = 0; p < stock.plies; p++) {
        const off = mul({ x: -dir.y, y: dir.x }, -width / 2 + stock.widthMm * (p + 0.5));
        members.push(memberOf({
          key: `${id}-${k + 1}${stock.plies > 1 ? `p${p + 1}` : ""}`, role: "ridge_beam", stock: one, a: pt(add(add(r.a, mul(dir, s0)), off)), b: pt(add(add(r.a, mul(dir, s1)), off)), top,
          extra: { ...(stock.plies > 1 ? { assembly: stock.label, ply: p + 1 } : {}), bearsOn: [left?.id ?? "nothing", right?.id ?? "nothing"], spanMm: r1(rc - lc), bearingMm: [r1(leftBear), r1(rightBear)] },
        }));
      }
    }
  });

  // IRC R802.3: a ridge, and a hip, is no shallower than the plumb cut of the rafters that frame into it.
  const cut = Math.max(0, ...members.filter((m) => m.role === "rafter" || m.role === "jack_rafter" || m.role === "tail_rafter" || m.role === "trimmer").map((m) => m.dropMm));
  if (input.ridge && ridges.length && input.ridge.stock.depthMm + 0.5 < cut) findings.push(finding("ridge-shallow", "warning", `The ridge (${input.ridge.stock.label}) is shallower than the ${say(cut)} plumb cut of the rafters framing into it: use a deeper ridge.`));
  if (input.hip && hips.length && input.hip.depthMm + 0.5 < cut) findings.push(finding("hip-shallow", "warning", `The hips (${input.hip.label}) are shallower than the ${say(cut)} plumb cut of the jacks framing into them: use deeper hips.`));
  if (missing.length) {
    findings.push(finding("missing-support", "error", `No listed wall under ${missing.slice(0, 6).join(", ")}${missing.length > 6 ? `, ${missing.length - 6} more` : ""}: every rafter must bear on a wall at its low end (and its high end, on a shed roof). Cantilevers are not framed here.`, { incomplete: true }));
  }
  for (const [id, texts] of why) {
    const used = members.some((m) => m.bearsOn?.includes(id));
    if (used) continue;
    findings.push(finding("support-not-bearing", "warning", `${id} carries no rafter: ${[...texts][0]}${texts.size > 1 ? ` (${texts.size - 1} more)` : ""}.`));
  }

  // Blocking over the walls the rafters bear on, between neighbours of one facet.
  if (input.blockingAtSupports) {
    for (const f of facets) {
      const bySupport = new Map<string, { t: number; m: RoofMember; u: number }[]>();
      for (const m of members) {
        if (m.facetId !== f.id || !m.bearsOn || !["rafter", "jack_rafter", "tail_rafter", "trimmer"].includes(m.role)) continue;
        const low = m.bearsOn[0];
        if (!input.supports.some((s) => s.id === low)) continue;
        const bs = bearingsOf(m.a, m.b, m.top, m.dropMm, m.key).find((b) => b.support === low);
        if (!bs) continue;
        const u = dot(m.a, f.d) + bs.centre;
        const list = bySupport.get(low) ?? [];
        list.push({ t: dot(m.a, f.c), m, u });
        bySupport.set(low, list);
      }
      for (const [sup, list] of [...bySupport].sort(([a], [b]) => (a < b ? -1 : 1))) {
        list.sort((x, y) => x.t - y.t);
        for (let i = 0; i + 1 < list.length; i++) {
          const l = list[i] as { t: number; m: RoofMember; u: number };
          const rr = list[i + 1] as { t: number; m: RoofMember; u: number };
          const t0 = l.t + l.m.widthMm / 2;
          const t1 = rr.t - rr.m.widthMm / 2;
          if (t1 - t0 < SHORT_MM) continue;
          const u = (l.u + rr.u) / 2;
          members.push(memberOf({ key: `B${f.id}-${sup}-${i + 1}`, role: "blocking", stock: { ...input.rafter, plies: 1 }, a: pt(add(mul(f.c, t0), mul(f.d, u))), b: pt(add(mul(f.c, t1), mul(f.d, u))), top: f.plane, extra: { facetId: f.id } }));
        }
      }
    }
  }

  for (const m of members) {
    if (input.rafter.kind === "sawn" && m.role !== "post" && m.lengthMm > ROOF_SAWN_MAX_MM) findings.push(finding("long-piece", "warning", `${m.key} is ${say(m.lengthMm)} long, past common 24 ft sawn stock: splice it over a support or use an engineered member.`));
  }
  members.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  return { members, findings };

  /** Where a rafter's high end stops and what carries it: the ridge (hung on a beam, against a board), a hip, or a seat on the top wall. */
  function upperEnd(e: FacetEdge, f: Facet): { kind: "ridge" | "hip" | "high"; pull: number; on: string | null } | null {
    if (e.kind === "ridge") {
      const i = ridges.findIndex((r) => onSegment(r.a, r.b, e.p) && onSegment(r.a, r.b, e.q));
      return { kind: "ridge", pull: ridgeHalf, on: i >= 0 ? ridgeMemberId(i) : null };
    }
    if (e.kind === "hip") {
      const hip = hips.find((h) => (near(h.a, e.p) && near(h.b, e.q)) || (near(h.a, e.q) && near(h.b, e.p)));
      const hd = unit(sub(e.q, e.p));
      const sin = Math.max(Math.abs(cross(f.d, hd)), 0.2);
      const cos = Math.abs(dot(f.d, hd));
      return { kind: "hip", pull: hipHalf / sin + (w / 2) * (cos / sin), on: hip?.id ?? null };
    }
    if (e.kind === "high") return { kind: "high", pull: 0, on: null };
    return null;
  }
}

function insideConvex(poly: readonly Vec2[], p: Vec2, margin = -1): boolean {
  const ccw = area(poly) > 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i] as Vec2; const b = poly[(i + 1) % poly.length] as Vec2;
    const e = sub(b, a);
    const c = cross(e, sub(p, a)) / (len(e) || 1);
    if ((ccw ? c : -c) < margin) return false;
  }
  return true;
}

function onSegment(a: Vec2, b: Vec2, p: Vec2): boolean {
  const ab = sub(b, a);
  const l = len(ab);
  if (l < 1e-6) return near(a, p);
  const s = dot(sub(p, a), ab) / l;
  return Math.abs(cross(ab, sub(p, a)) / l) <= NEAR && s >= -NEAR && s <= l + NEAR;
}

function dedupe(edges: readonly FacetEdge[]): FacetEdge[] {
  const out: FacetEdge[] = [];
  for (const e of edges) if (!out.some((o) => (near(o.p, e.p) && near(o.q, e.q)) || (near(o.p, e.q) && near(o.q, e.p)))) out.push(e);
  return out;
}

/** Collinear ridge edges that touch become one ridge line. */
function mergeRidges(edges: readonly FacetEdge[]): FacetEdge[] {
  const out = [...edges];
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 0; i < out.length && !changed; i++) {
      for (let j = i + 1; j < out.length && !changed; j++) {
        const a = out[i] as FacetEdge; const b = out[j] as FacetEdge;
        if (!(onSegment(a.p, a.q, b.p) || onSegment(a.p, a.q, b.q) || onSegment(b.p, b.q, a.p))) continue;
        const d = unit(sub(a.q, a.p));
        if (Math.abs(cross(d, sub(b.q, b.p))) > NEAR * len(sub(b.q, b.p))) continue;
        const pts = [a.p, a.q, b.p, b.q].sort((x, y) => dot(sub(x, a.p), d) - dot(sub(y, a.p), d));
        out.splice(j, 1);
        out[i] = { p: pts[0] as Vec2, q: pts[3] as Vec2, kind: "ridge" };
        changed = true;
      }
    }
  }
  return out;
}

/** A point's height on whichever facet has it on its outline. */
function planeZOn(facets: readonly Facet[], p: Vec2): number {
  const f = facets.find((x) => x.outline.some((q) => near(q, p))) ?? facets.find((x) => insideConvex(x.outline, p, -NEAR)) ?? facets[0];
  return f ? planeZ(f.plane, p) : 0;
}

/** Members by role and size: count and total cut length. */
export interface RoofScheduleRow { readonly role: RoofRole; readonly size: string; readonly count: number; readonly totalLengthMm: number }
export function roofSchedule(members: readonly RoofMember[]): RoofScheduleRow[] {
  const map = new Map<string, RoofScheduleRow>();
  for (const m of members) {
    const k = `${m.role}|${m.size}`;
    const row = map.get(k);
    map.set(k, { role: m.role, size: m.size, count: (row?.count ?? 0) + 1, totalLengthMm: r1((row?.totalLengthMm ?? 0) + m.lengthMm) });
  }
  const order: RoofRole[] = ["rafter", "jack_rafter", "tail_rafter", "trimmer", "header", "hip_rafter", "ridge_board", "ridge_beam", "post", "blocking"];
  return [...map.values()].sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role) || (a.size < b.size ? -1 : 1));
}

/** Pieces by size and cut length (to the nearest 1/8 in.), with the plumb-cut slope of sloped pieces. */
export interface RoofCutRow { readonly size: string; readonly role: RoofRole; readonly lengthMm: number; readonly count: number; readonly slope: number }
export function roofCutList(members: readonly RoofMember[]): RoofCutRow[] {
  const eighth = 25.4 / 8;
  const map = new Map<string, RoofCutRow>();
  for (const m of members) {
    const l = Math.round(m.lengthMm / eighth) * eighth;
    const s = Math.round(Math.abs(m.slope) * 1000) / 1000;
    const k = `${m.size}|${m.role}|${l.toFixed(3)}|${s}`;
    const row = map.get(k);
    map.set(k, { size: m.size, role: m.role, lengthMm: l, count: (row?.count ?? 0) + 1, slope: s });
  }
  return [...map.values()].sort((a, b) => (a.size < b.size ? -1 : a.size > b.size ? 1 : a.role < b.role ? -1 : a.role > b.role ? 1 : b.lengthMm - a.lengthMm));
}
