// SPDX-License-Identifier: Apache-2.0
import { convexStripSpan, lengthText, pointInPolygon, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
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
 *   corner to the ridge.
 * - Valleys (a sloped edge both facets fall to) come from roofs framed together
 *   (joined-roofs.ts), in the way the engineer states. With valley rafters, a
 *   rafter runs along the valley from the inside corner of the walls to the
 *   ridge and carries the jacks of both sides. Overbuilt, the main roof is
 *   framed whole and the other roof's rafters land on a plate laid flat on it
 *   along the valley, which the main rafters it crosses carry.
 * - A ridge board takes no load: the rafters on it push out at the walls and
 *   need rafter ties or ceiling joists at the plates, framed where stated. A
 *   ridge beam is carried by listed walls under it and stated posts, cut at
 *   each interior support, and its rafters hang off it.
 * - A roof opening (a hole in a shed roof) gets trimmers either side, headers
 *   across its ends and tail rafters below and above it.
 * - Rafter ties and collar ties join the rafters of a pair where the engineer
 *   states their height. A purlin runs level under the rafters of one plane, on
 *   walls and upright posts, and cuts their span.
 * - A break is a level line where a steeper plane meets a shallower one that
 *   rises on past it (a gambrel, a mansard, an arched roof in facets). Both
 *   planes' rafters are cut plumb there and sit on a listed wall under the
 *   line, or on a purlin beam laid along it (BK1), on walls and posts. An end
 *   plane that stops under a gablet (a Dutch hip) is carried the same way.
 * - A flat plane has no uphill, so its joists run the way the engineer states.
 * - Blocking only where the engineer asks for it: between rafters over each
 *   wall they bear on.
 *
 * Member keys come from the layout number, the facet and what each end meets
 * (`R7-f0`, `J3-f2`, `H1`, `RB1-2`), never from list order.
 */

export type RoofRole = "rafter" | "jack_rafter" | "tail_rafter" | "trimmer" | "header" | "hip_rafter" | "valley_rafter" | "valley_plate" | "purlin" | "rafter_tie" | "collar_tie" | "ridge_board" | "ridge_beam" | "post" | "blocking";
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
  /** Its plan outline: convex, unless roofs are framed together. */
  readonly outline: readonly Vec2[];
  /** The underside of the roof deck over it: the top of its rafters. */
  readonly plane: RoofPlane;
  /** Plumb thickness of the roof on it, mm: a valley plate lies on top. */
  readonly deckMm?: number;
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
  /** Post centres for a ridge by its key (RB2), where a roof has more than one. */
  readonly postsBy?: Readonly<Record<string, readonly number[]>>;
  /** World z of the posts' base. */
  readonly postBaseZ: number | null;
}

export interface RoofOpeningInput {
  readonly id: string;
  readonly outline: readonly Vec2[];
  readonly headerPlies: number;
  readonly trimmerPlies: number;
  /** The planes it can be in, where roofs overlap in plan. */
  readonly facetIds?: readonly string[];
}

/** How two roofs that meet in a valley are framed: rafters along it, or one roof built over the other on plates. */
export interface RoofValleyInput { readonly kind: "rafters" | "overbuilt"; readonly stock: RoofStock }

/** Ties across a rafter pair, on every nth pair. A rafter tie's underside is above the plate; a collar tie's top is below the ridge. */
export interface RoofTieInput { readonly stock: RoofStock; readonly atMm: number; readonly every: number }

export interface RoofPurlinInput {
  readonly facetId: string;
  /** Plan distance up the slope from the plane's low edge to the purlin's centre. */
  readonly upMm: number;
  readonly stock: RoofStock;
  /** Post centres along it from its start (its end nearer the model's origin, by x then y). */
  readonly postsAt: readonly number[];
  readonly post: RoofStock | null;
  readonly postBaseZ: number | null;
}

/** The purlin beams along the roof's breaks (BK1, BK2, …) and their posts. */
export interface RoofBreakInput {
  readonly stock: RoofStock;
  readonly postsAt: readonly number[];
  readonly postsBy?: Readonly<Record<string, readonly number[]>>;
  readonly post: RoofStock | null;
  readonly postBaseZ: number | null;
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
  /** Headers and trimmers of other stock than the rafters', as deep as they are. Absent: the rafter stock. */
  readonly header?: RoofStock;
  readonly trimmer?: RoofStock;
  /**
   * Cold-formed steel: nothing is notched, so a wall carries a rafter only where its top meets the uncut underside at the
   * wall's low face; headers and blocking stand plumb with level flanges; a hip is lowered until its flanges clear both planes.
   */
  readonly steel?: true;
  /** Roofs framed together: how their valleys are framed. */
  readonly valley?: RoofValleyInput | null;
  readonly rafterTies?: RoofTieInput | null;
  readonly collarTies?: RoofTieInput | null;
  readonly purlins?: readonly RoofPurlinInput[];
  readonly breaks?: RoofBreakInput | null;
  /** The way joists run on a flat plane, degrees counter-clockwise from east. */
  readonly flatDirectionDeg?: number | null;
  /** The planes are the roof's own (slope zones), so one may have an inside corner without a valley in it. */
  readonly ownPlanes?: boolean;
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
  /** Every seat cut or bearing under it, low to high, mm in plan from `a`: where it starts, how long it is, and its plumb heel there. */
  readonly seats?: readonly { readonly on: string; readonly atMm: number; readonly seatMm: number; readonly heelMm: number }[];
  /** The plumb heel cut at its low seat, mm. */
  readonly heelMm?: number;
  /** Horizontal run of the tail past its low seat. */
  readonly overhangMm?: number;
  /** How many supports it bears on (more than two: continuous over interior walls). */
  readonly supportCount?: number;
  /** Steel: every support it meets, low to high, and how far along the plan centreline from `a` its bearing is. */
  readonly bearAt?: readonly { readonly id: string; readonly atMm: number }[];
  /** Continuous members: the supports between its ends, and how far each bearing's centre is from `a` in plan, mm. */
  readonly between?: readonly { readonly on: string; readonly atMm: number }[];
  /** Ties: the two rafters it joins, each one's plan run from its seat's centre to the ridge, and heights above the plates to the ridge (the middle of the rafters' plumb cut) and to the tie's centre. */
  readonly pair?: { readonly ridgeKey: string; readonly rafters: readonly [string, string]; readonly runsMm: readonly [number, number]; readonly ridgeAbovePlateMm: number; readonly tieAbovePlateMm: number };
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
/** Planes this close in height at an edge meet there; further apart, one stands above the other. */
const STEP_MM = 5;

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

interface Chord { readonly u0: number; readonly u1: number; readonly e0: number; readonly e1: number }

/** Where the line {p · c = t} crosses a polygon: each stretch's u = p · d range, low to high, with the edges it enters and leaves by. */
function chords(poly: readonly Vec2[], c: Vec2, d: Vec2, t: number): Chord[] {
  const hits: { u: number; e: number }[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i] as Vec2; const q = poly[(i + 1) % poly.length] as Vec2;
    const fp = dot(p, c) - t; const fq = dot(q, c) - t;
    if (Math.abs(fp) < 1e-6 && Math.abs(fq) < 1e-6) continue;
    if ((fp > 0 && fq > 0) || (fp < 0 && fq < 0)) continue;
    const lam = fp / (fp - fq);
    const u = dot(add(p, mul(sub(q, p), lam)), d);
    if (!hits.some((h) => Math.abs(h.u - u) < 1e-6)) hits.push({ u, e: i });
  }
  hits.sort((x, y) => x.u - y.u);
  const convex = isConvex(poly);
  const out: Chord[] = [];
  for (let i = 0; i + 1 < hits.length; i++) {
    const lo = hits[i] as (typeof hits)[number]; const hi = hits[i + 1] as (typeof hits)[number];
    if (!convex && !pointInPolygon(add(mul(c, t), mul(d, (lo.u + hi.u) / 2)), poly)) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last.u1 - lo.u) < 1e-6) out[out.length - 1] = { ...last, u1: hi.u, e1: hi.e };
    else out.push({ u0: lo.u, u1: hi.u, e0: lo.e, e1: hi.e });
  }
  return out;
}

type EdgeKind = "eave" | "ridge" | "break" | "hip" | "valley" | "rake" | "high" | "angled";
interface FacetEdge { readonly p: Vec2; readonly q: Vec2; readonly kind: EdgeKind; readonly other?: string; /** The plane this valley is laid on, where one roof is built over another. */ readonly host?: string }
interface Facet { readonly id: string; readonly outline: readonly Vec2[]; readonly plane: RoofPlane; readonly deckMm?: number; readonly d: Vec2; readonly c: Vec2; readonly slope: number; readonly edges: readonly FacetEdge[] }

/** Rise per unit run under which a plane is flat. */
const FLAT = 1e-4;

/** What a level edge two planes share is: `f` rises by `rise` across it, the other by `other`, both along `inward` (into `f`). */
export function levelJoint(rise: Vec2, other: Vec2, inward: Vec2): "ridge" | "valley" | "break" {
  const l = len(inward) || 1;
  const [f, g] = [dot(inward, rise) / l, dot(inward, other) / l];
  if (f < -FLAT && g > FLAT) return "ridge";
  return f > FLAT && g < -FLAT ? "valley" : "break";
}

/** The layout axis for a facet: square to its slope, pointing the same way for opposite facets. */
function layoutAxis(d: Vec2): Vec2 {
  const c = { x: -d.y, y: d.x };
  return c.x > 1e-9 || (Math.abs(c.x) <= 1e-9 && c.y > 0) ? c : { x: -c.x, y: -c.y };
}
const axisKey = (c: Vec2) => `${Math.round((Math.atan2(c.y, c.x) * 180) / Math.PI * 10) / 10}`;

function classify(facets: readonly { id: string; outline: readonly Vec2[]; plane: RoofPlane; d: Vec2 }[], overbuilt: boolean): Facet[] {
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
        return ((near(a, p) && near(b, q)) || (near(a, q) && near(b, p))) && Math.abs(planeZ(g.plane, p) - zp) < STEP_MM && Math.abs(planeZ(g.plane, q) - zq) < STEP_MM;
      }));
      const level = Math.abs(zp - zq) < NEAR;
      // The facet falls away from a ridge or hip (its inward normal runs downhill); it rises from a valley.
      const e = sub(q, p);
      const inward = ccw ? { x: -e.y, y: e.x } : { x: e.y, y: -e.x };
      const away = dot(inward, f.plane.rise) < 0;
      if (other) return { p, q, kind: level ? levelJoint(f.plane.rise, other.plane.rise, inward) : away ? "hip" : "valley", other: other.id };
      // An end plane that stops part way up the planes beside it, its corners on them: under a gablet.
      const flat = len(f.plane.rise) < FLAT;
      if (level && away && !flat && [p, q].every((v) => facets.some((g) => g.id !== f.id && within(g.outline, v, -NEAR) && Math.abs(planeZ(g.plane, v) - zp) < STEP_MM))) return { p, q, kind: "break" };
      if (flat) { const k = dot(unit(inward), f.d); return { p, q, kind: k > 0.01 && k > 0.999 ? "eave" : k < -0.999 ? "high" : Math.abs(k) < 0.01 ? "rake" : "angled" }; }
      const host = overbuilt && !away ? facets.find((g) => g.id !== f.id && [p, q].every((v) => insideConvex(g.outline, v, -NEAR) && Math.abs(planeZ(g.plane, v) - planeZ(f.plane, v)) < STEP_MM)) : undefined;
      if (host) return { p, q, kind: "valley", other: host.id, host: host.id };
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
    if (!input.valley && !input.ownPlanes && !isConvex(f.outline)) return { members, findings: [finding("unsupported-geometry", "error", `Roof plane ${f.id} is not convex: a roof with an inside corner needs valleys, drawn as two roofs framed together. Frame it by hand.`, { incomplete: true })] };
    if (len(f.plane.rise) < FLAT && typeof input.flatDirectionDeg !== "number") return { members, findings: [finding("flat-roof", "error", `Roof plane ${f.id} is flat: state which way its joists run (struct.roof_flat_direction_deg), or give the roof a slope.`, { incomplete: true })] };
  }
  const flatRad = ((input.flatDirectionDeg ?? 0) * Math.PI) / 180;
  const flatDir = { x: Math.round(Math.cos(flatRad) * 1e9) / 1e9, y: Math.round(Math.sin(flatRad) * 1e9) / 1e9 };
  const facets = classify(input.facets.map((f) => ({ ...f, d: len(f.plane.rise) < FLAT ? flatDir : unit(f.plane.rise) })), input.valley?.kind === "overbuilt");
  for (const f of facets) {
    if (!input.valley && f.edges.some((e) => e.kind === "valley")) {
      findings.push(finding("valley", "error", `Roof plane ${f.id} meets another in a valley: state how it is framed (struct.roof_valley and struct.roof_valley_size).`, { incomplete: true }));
    }
    if (f.edges.some((e) => e.kind === "angled")) {
      findings.push(finding("angled-edge", "error", `Roof plane ${f.id} has an edge that is neither level nor square to its slope: its rafters would need bevel cuts, or it stops against the side of another roof. Frame it by hand${input.valley?.kind === "rafters" ? ", or build the smaller roof over the other (valley overbuilt)" : ""}.`, { incomplete: true }));
    }
    if (!f.edges.some((e) => e.kind === "eave" || e.kind === "valley" || (e.kind === "break" && risesAt(f, e)))) findings.push(finding("no-eave", "error", `Roof plane ${f.id} has no eave: its rafters have no low end to bear on.`, { incomplete: true }));
  }
  if (findings.some((x) => x.severity === "error")) return { members, findings };

  const w = input.rafter.widthMm;
  const steel = input.steel === true;
  const headerStock = input.header ?? input.rafter;
  const trimmerStock = input.trimmer ?? input.rafter;
  const hw1 = headerStock.widthMm;
  const tw1 = trimmerStock.widthMm;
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
  // Valleys, low to high. Pieces of one line are one valley.
  const valleyHalf = input.valley?.kind === "rafters" ? (input.valley.stock.widthMm * input.valley.stock.plies) / 2 : 0;
  const plate: RoofStock | null = input.valley?.kind === "overbuilt" ? { ...input.valley.stock, plies: 1, widthMm: input.valley.stock.depthMm, depthMm: input.valley.stock.widthMm } : null;
  const zOn = (from: string, p: Vec2) => { const f = facets.find((x) => x.id === from); return f ? planeZ(f.plane, p) : planeZOn(facets, p); };
  const valleys = facets.flatMap((f) => f.edges.filter((e) => e.kind === "valley").map((e) => ({ e, f })))
    .reduce<{ readonly host: string | null; readonly from: string; readonly edges: FacetEdge[] }[]>((groups, { e, f }) => {
      const from = e.host ? f.id : "";
      const g = groups.find((x) => x.host === (e.host ?? null) && x.from === from);
      if (g) g.edges.push(e); else groups.push({ host: e.host ?? null, from, edges: [e] });
      return groups;
    }, [])
    .flatMap((g) => mergeRidges(dedupe(g.edges)).map((e) => ({ host: g.host, from: g.from, ...(zOn(g.from, e.p) <= zOn(g.from, e.q) ? { a: e.p, b: e.q } : { a: e.q, b: e.p }) })))
    .sort((x, y) => lex(x.a, y.a) || lex(x.b, y.b))
    .map((v, i) => ({ ...v, id: v.host ? `VP${i + 1}` : `V${i + 1}` }));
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

  const lab = (n: number) => (n < 0 ? `E${-n}` : `${n}`);
  /** A plane that widens part way up (beside a gablet) also needs a rafter at that edge. */
  const edgeRafters = (f: Facet): { n: number; t: number }[] => (isConvex(f.outline) ? [] : f.edges.filter((e) => e.kind === "rake").map((e) => {
    const t = dot(e.p, f.c);
    return t + Math.sign(dot(centreOf(f.outline), f.c) - t) * (w / 2);
  }).filter((t) => !positionsFor(f.c).some((x) => Math.abs(x.t - t) < w)).sort((x, y) => x - y).map((t, i) => ({ n: -(i + 1), t })));

  /** The rafters that reach a ridge, for the ties across each pair. */
  const atRidge: { readonly n: number; readonly t: number; readonly f: Facet; readonly ridge: string; readonly m: RoofMember }[] = [];
  // Purlins: level under one plane's rafters. A rafter is cut level onto one, so it bears across its width.
  const purlins = (input.purlins ?? []).flatMap((pu, i) => {
    const id = `PU${i + 1}`;
    const f = facets.find((x) => x.id === pu.facetId);
    if (!f) { findings.push(finding("bad-purlin", "error", `Purlin ${id} names ${pu.facetId}, which is not a plane of this roof (${facets.map((x) => x.id).join(", ")}).`, { incomplete: true })); return []; }
    const u = Math.min(...f.outline.map((p) => dot(p, f.d))) + pu.upMm;
    const [ch, ...more] = chords(f.outline, f.d, f.c, u);
    if (!ch || more.length) { findings.push(finding("bad-purlin", "error", `Purlin ${id}: a level line ${say(pu.upMm)} up plane ${f.id} ${ch ? "is cut by another roof" : "misses it"}.`, { incomplete: true })); return []; }
    const half = (pu.stock.widthMm * pu.stock.plies) / 2;
    const ends = [ch.u0, ch.u1].map((v) => pt(add(mul(f.c, v), mul(f.d, u)))).sort(lex) as [Vec2, Vec2];
    const drop = input.rafter.depthMm * Math.sqrt(1 + f.slope * f.slope);
    const z = planeZ(f.plane, add(ends[0], mul(f.d, half))) - drop;
    const n = mul(f.d, half);
    return [{ id, on: [f.id], isBreak: false, name: "Purlin", pu, a: ends[0], b: ends[1], z, footprint: [sub(ends[0], n), sub(ends[1], n), add(ends[1], n), add(ends[0], n)] }];
  });
  // Purlin beams along the breaks: level under the shallower plane's rafters, which sit on their full half; the steeper ones are cut down onto it.
  const breakEdges = mergeRidges(dedupe(facets.flatMap((f) => f.edges.filter((e) => e.kind === "break"))));
  if (input.breaks) {
    const { stock, postsAt, postsBy, post, postBaseZ } = input.breaks;
    breakEdges.map((e) => (lex(e.p, e.q) <= 0 ? { a: e.p, b: e.q } : { a: e.q, b: e.p })).sort((x, y) => lex(x.a, y.a) || lex(x.b, y.b)).forEach((e, i) => {
      const id = `BK${i + 1}`;
      const on = facets.filter((f) => f.edges.some((k) => k.kind === "break" && onSegment(e.a, e.b, k.p) && onSegment(e.a, e.b, k.q)));
      const half = (stock.widthMm * stock.plies) / 2;
      const n = mul(unit({ x: -(e.b.y - e.a.y), y: e.b.x - e.a.x }), half);
      const mid = mul(add(e.a, e.b), 0.5);
      const under = (f: Facet, p: Vec2) => planeZ(f.plane, p) - input.rafter.depthMm * Math.sqrt(1 + f.slope * f.slope);
      const z = Math.max(...on.map((f) => { const into = dot(sub(centreOf(f.outline), mid), n) >= 0 ? n : mul(n, -1); return Math.max(under(f, mid), under(f, add(mid, into))); }));
      const [a, b] = [pt(e.a), pt(e.b)];
      purlins.push({ id, on: on.map((f) => f.id), isBreak: true, name: "Purlin beam", pu: { facetId: "", upMm: 0, stock, postsAt: postsBy?.[id] ?? postsAt, post, postBaseZ }, a, b, z, footprint: [sub(a, n), sub(b, n), add(b, n), add(a, n)] });
    });
  }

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
      dropMm: r1(base.stock.depthMm * Math.sqrt(1 + tilt * tilt)), lengthMm: r1(plan * Math.sqrt(1 + slope * slope)),
      // Only the projection's noise comes off (on a turned roof about 1e-10), so identical members share a cut row and a saved type. Adding 0 turns -0 into 0.
      slope: Math.round(slope * 1e9) / 1e9 + 0,
      ...base.extra,
    };
  };

  // The drawn centerline is rounded to 0.1 mm by pt(). Its projected displacement
  // across the strip is at most 0.05 mm in each plan coordinate.
  const drawnWidth = (width: number) => Math.max(0, width - 0.1 * Math.SQRT2);

  /** The walls a sloped member bears on, low to high, and why the others it crosses carry nothing. */
  const why = new Map<string, Set<string>>();
  const bearingsOf = (a: Vec2, b: Vec2, top: RoofPlane, drop: number, key: string, facetId?: string, width = w): Bearing[] => {
    const L = len(sub(b, a));
    if (L <= 0) return [];
    const dir = unit(sub(b, a));
    const slope = dot(top.rise, dir);
    const out: Bearing[] = [];
    for (const s of input.supports) {
      const span = convexStripSpan(s.footprint, a, dir, L, drawnWidth(width));
      if (!span) continue;
      // A wood notch needs continuous support across its width. Uncut steel
      // still needs that full footprint, but its axis meets the low face of
      // a skew wall before it reaches the inset edge of the full-width strip.
      const contact = steel ? convexStripSpan(s.footprint, a, dir, L) : span;
      if (!contact) continue;
      const [s0, s1] = contact;
      const zb = (x: number) => planeZ(top, add(a, mul(dir, x))) - drop;
      const zw = s.topAt(add(a, mul(dir, (s0 + s1) / 2)));
      const note = (text: string) => { const set = why.get(s.id) ?? new Set<string>(); set.add(text); why.set(s.id, set); };
      if (zw === null) { note(`${s.id} has no top that can be read`); continue; }
      if (zw < zb(s0) - tol) { note(`the top of ${s.id} is ${say(zb(s0) - zw)} below the underside of the rafters (${key})`); continue; }
      if (steel) {
        // The sloped underside meets a level top along the wall's low face, and nothing is cut to seat it.
        if (zw > zb(s0) + tol) { note(`the top of ${s.id} is ${say(zw - zb(s0))} above the underside of the rafters (${key}), and steel is not notched to fit`); continue; }
        out.push({ support: s.id, s0, seat: 0, heel: 0, centre: (s0 + s1) / 2 });
        continue;
      }
      const heel = Math.max(0, zw - zb(s0));
      const seat = slope > 1e-9 ? Math.min(s1 - s0, heel / slope) : s1 - s0;
      if (heel >= drop - MIN_SEAT_MM) { note(`the top of ${s.id} is above the top of the rafters (${key}): a seat cut would cut through them`); continue; }
      if (seat < MIN_SEAT_MM) { note(`${s.id} only touches the rafters at its edge (${key}): lower the rafters onto it with a seat cut, or raise its top`); continue; }
      out.push({ support: s.id, s0, seat, heel, centre: s0 + seat / 2 });
    }
    for (const pu of purlins) {
      if (facetId ? !pu.on.includes(facetId) : !(pu.isBreak && [pu.a, pu.b].some((p) => len(cross2(a, dir, p)) < 2 * NEAR))) continue;
      // Two break beams meet at a corner with the hip over the joint: for a hip each runs half its width past it.
      const past = facetId ? null : mul(unit(sub(pu.b, pu.a)), (pu.pu.stock.widthMm * pu.pu.stock.plies) / 2);
      const [c0, c1, c2, c3] = pu.footprint as [Vec2, Vec2, Vec2, Vec2];
      const span = convexStripSpan(past ? [sub(c0, past), add(c1, past), add(c2, past), sub(c3, past)] : pu.footprint, a, dir, L);
      if (span && !facetId) {
        // A hip at a corner of two breaks sits on either beam.
        const gap = planeZ(top, add(a, mul(dir, span[0]))) - drop - pu.z;
        if (gap > tol) { const set = why.get(pu.id) ?? new Set<string>(); set.add(`it is ${say(gap)} below hip ${key}`); why.set(pu.id, set); continue; }
        if (out.some((b) => b.support.startsWith("BK") && Math.abs(b.s0 - span[0]) < pu.pu.stock.widthMm * pu.pu.stock.plies)) continue;
      }
      if (span && span[1] - span[0] >= MIN_SEAT_MM) out.push({ support: pu.id, s0: span[0], seat: span[1] - span[0], heel: Math.max(0, pu.z - (planeZ(top, add(a, mul(dir, span[0]))) - drop)), centre: (span[0] + span[1]) / 2 });
    }
    // At a corner, two full-width seats can start at the same station.
    // The member endpoints are drawn to 0.1 mm. Smaller differences from
    // their projection must not move a whole reaction to the other wall.
    // Keep the listed order at a tie, without rounding any bearing checks.
    return out.sort((x, y) => r1(x.s0) - r1(y.s0));
  };

  /** The top of a member across the slope: the roof's own plane, or in steel a level top under that plane's low side. */
  const plumbTop = (f: Facet, a: Vec2, width: number): RoofPlane =>
    steel ? { at: a, z: planeZ(f.plane, sub(a, mul(f.d, width / 2))), rise: { x: 0, y: 0 } } : f.plane;

  const missing: string[] = [];
  /** Bearings for a sloped member: the low seat, the upper end (hung, or a seat), span and overhang. */
  const supported = (m: RoofMember, upper: { kind: "hung"; on: string; atS: number } | { kind: "seat" }, lower: { kind: "hung"; on: string; atS: number; seat?: number } | { kind: "seat" } = { kind: "seat" }): RoofMember => {
    const bs = bearingsOf(m.a, m.b, m.top, m.dropMm, m.key, m.facetId, m.widthMm);
    const low = lower.kind === "hung" ? null : bs[0];
    const last = upper.kind === "hung" || bs.length <= (lower.kind === "hung" ? 0 : 1) ? undefined : bs[bs.length - 1];
    // The two walls of a corner under a hip's foot are one place to bear, not two ends.
    const high = upper.kind === "hung" ? null : last && low && last.s0 <= low.s0 + Math.min(low.seat, len(sub(m.b, m.a)) / 2) ? undefined : last;
    if ((lower.kind === "seat" && !low) || (upper.kind === "seat" && !high)) { missing.push(m.key); return m; }
    const lowAt = lower.kind === "hung" ? lower.atS : (low as Bearing).centre;
    const highAt = upper.kind === "hung" ? upper.atS : (high as Bearing).centre;
    return {
      ...m,
      bearsOn: [lower.kind === "hung" ? lower.on : (low as Bearing).support, upper.kind === "hung" ? upper.on : (high as Bearing).support],
      spanMm: r1(highAt - lowAt),
      bearingMm: [lower.kind === "hung" ? r1(lower.seat ?? 0) : r1((low as Bearing).seat), upper.kind === "hung" ? 0 : r1((high as Bearing).seat)],
      ...(low ? { ...(steel ? {} : { heelMm: r1(low.heel) }), overhangMm: r1(Math.max(0, low.s0)) } : {}),
      ...(steel ? { bearAt: [...(lower.kind === "hung" ? [{ id: lower.on, atMm: lower.atS }] : []), ...bs.map((b) => ({ id: b.support, atMm: r1(b.centre) })), ...(upper.kind === "hung" ? [{ id: upper.on, atMm: r1(upper.atS) }] : [])] } : {}),
      ...(!steel && bs.length ? { seats: bs.map((b) => ({ on: b.support, atMm: r1(b.s0), seatMm: r1(b.seat), heelMm: r1(b.heel) })) } : {}),
      ...((): Pick<RoofMember, "between"> => {
        const mids = bs.filter((b) => b !== low && b !== high && b.centre > lowAt + 1 && b.centre < highAt - 1);
        return mids.length ? { between: mids.map((b) => ({ on: b.support, atMm: r1(b.centre) })) } : {};
      })(),
      supportCount: bs.length + (lower.kind === "hung" ? 1 : 0) + (upper.kind === "hung" ? 1 : 0),
    };
  };

  const openingsByFacet = new Map<string, { o: RoofOpeningInput; t0: number; t1: number; ua: number; ub: number }[]>();
  for (const o of input.openings) {
    const f = facets.find((x) => (!o.facetIds || o.facetIds.includes(x.id)) && o.outline.every((p) => within(x.outline, p)));
    if (!f) { findings.push(finding("invalid-opening", "error", `Roof opening ${o.id} is not framed: it is not inside one plane of the roof. Frame it by hand.`, { openingId: o.id, incomplete: true })); continue; }
    const ts = o.outline.map((p) => dot(p, f.c));
    const us = o.outline.map((p) => dot(p, f.d));
    const [t0, t1, ua, ub] = [Math.min(...ts), Math.max(...ts), Math.min(...us), Math.max(...us)];
    const square = o.outline.length === 4 && o.outline.every((p) => (Math.abs(dot(p, f.c) - t0) < 1 || Math.abs(dot(p, f.c) - t1) < 1) && (Math.abs(dot(p, f.d) - ua) < 1 || Math.abs(dot(p, f.d) - ub) < 1));
    if (!square) { findings.push(finding("invalid-opening", "error", `Roof opening ${o.id} is not framed: it is not a rectangle square to the rafters. Frame it by hand, or redraw it.`, { openingId: o.id, incomplete: true })); continue; }
    const tw = o.trimmerPlies * tw1;
    const hw = o.headerPlies * hw1;
    const box = [{ x: t0 - tw, y: ua - hw }, { x: t1 + tw, y: ua - hw }, { x: t1 + tw, y: ub + hw }, { x: t0 - tw, y: ub + hw }].map((q) => add(mul(f.c, q.x), mul(f.d, q.y)));
    if (!box.every((p) => within(f.outline, p, SHORT_MM)) || f.outline.some((p) => insideConvex(box, p, 1))) { findings.push(finding("opening-reaches-edge", "error", `Roof opening ${o.id} with its trimmers and headers reaches the edge of the roof: frame it by hand.`, { openingId: o.id, incomplete: true })); continue; }
    const list = openingsByFacet.get(f.id) ?? [];
    if (list.some((x) => x.t0 - x.o.trimmerPlies * tw1 < t1 + tw && t0 - tw < x.t1 + x.o.trimmerPlies * tw1)) { findings.push(finding("invalid-opening", "error", `Roof opening ${o.id} overlaps the framing of another opening: frame them by hand.`, { openingId: o.id, incomplete: true })); continue; }
    list.push({ o, t0, t1, ua, ub });
    openingsByFacet.set(f.id, list);
  }

  for (const f of facets) {
    const opens = openingsByFacet.get(f.id) ?? [];
    for (const { n, t } of [...positionsFor(f.c), ...edgeRafters(f)]) {
      const ov = input.overrides[String(n)];
      if (ov?.skip) continue;
      const plies = ov?.double ? [0, 1] : [0];
      for (const ply of plies) {
        const tt = t + ply * w * (input.layoutFrom === "max" ? -1 : 1);
        const at = opens.find((x) => tt + w / 2 > x.t0 - x.o.trimmerPlies * tw1 && tt - w / 2 < x.t1 + x.o.trimmerPlies * tw1);
        const inHole = at && tt - w / 2 >= at.t0 - 1e-6 && tt + w / 2 <= at.t1 + 1e-6;
        if (at && !inHole) continue; // a trimmer stands there
        for (const [part, ch] of chords(f.outline, f.c, f.d, tt).entries()) {
        const lowEdge = f.edges[ch.e0];
        const highEdge = f.edges[ch.e1];
        if (!lowEdge || !highEdge || (lowEdge.kind !== "eave" && lowEdge.kind !== "valley" && lowEdge.kind !== "break")) continue;
        const top = f.plane;
        const suffix = `${ply ? `.${ply + 1}` : ""}${part ? `${String.fromCharCode(97 + part)}` : ""}`;
        const ends = upperEnd(highEdge, f);
        if (!ends) continue;
        const foot = lowEdge.kind === "valley" ? valleyFoot(lowEdge, f) : null;
        const u0 = ch.u0 + (foot?.pull ?? 0);
        const u1 = ch.u1 - ends.pull;
        if (u1 - u0 < SHORT_MM) continue;
        const role: RoofRole = ends.kind === "hip" || foot ? "jack_rafter" : "rafter";
        // Past the wall a valley is only a tail: a jack that starts there bears on the wall it crosses and overhangs it.
        const start = along(f, tt, u0, u1).a;
        const lower = foot && !(onValleyTail(foot.on, start) && bearingsOf(start, along(f, tt, u0, u1).b, top, input.rafter.depthMm * Math.sqrt(1 + dot(top.rise, top.rise)), f.id, f.id).length) ? { kind: "hung" as const, on: foot.on, atS: foot.seat / 2, ...(foot.seat ? { seat: foot.seat } : {}) } : { kind: "seat" as const };
        const prefix = role === "jack_rafter" ? "J" : "R";
        // A hung upper end bears at the ridge's or hip's centreline, measured along the piece from its low end.
        const hungAt = (from: number) => (ends.on ? { kind: "hung" as const, on: ends.on, atS: ch.u1 - from } : { kind: "seat" as const });
        if (inHole && at) {
          const lowTop = at.ua - at.o.headerPlies * hw1;
          const highBottom = at.ub + at.o.headerPlies * hw1;
          const header = `${at.o.id}-header`;
          if (lowTop - u0 >= SHORT_MM) {
            const p = along(f, tt, u0, lowTop);
            members.push(supported(memberOf({ key: `T${lab(n)}${suffix}-${f.id}-lo`, role: "tail_rafter", stock: input.rafter, ...p, top, extra: { facetId: f.id, openingId: at.o.id } }), { kind: "hung", on: `${header}-lo`, atS: lowTop - u0 }, lower));
          }
          if (u1 - highBottom >= SHORT_MM) {
            const p = along(f, tt, highBottom, u1);
            members.push(supported(memberOf({ key: `T${lab(n)}${suffix}-${f.id}-hi`, role: "tail_rafter", stock: input.rafter, ...p, top, extra: { facetId: f.id, openingId: at.o.id } }), hungAt(highBottom), { kind: "hung", on: `${header}-hi`, atS: 0 }));
          }
          continue;
        }
        const p = along(f, tt, u0, u1);
        const m = supported(memberOf({ key: `${prefix}${lab(n)}${suffix}-${f.id}`, role, stock: input.rafter, ...p, top, extra: { facetId: f.id } }), hungAt(u0), lower);
        members.push(m);
        if (ends.kind === "ridge" && ends.on && !foot && !ply) atRidge.push({ n, t: tt, f, ridge: ends.on, m });
        }
      }
    }
    // Each opening: trimmers either side (full length), headers across its ends.
    for (const x of opens) {
      const one = { ...trimmerStock, plies: 1 };
      const across = { ...headerStock, plies: 1 };
      for (const side of ["a", "b"] as const) {
        for (let i = 0; i < x.o.trimmerPlies; i++) {
          const tt = side === "a" ? x.t0 - tw1 / 2 - i * tw1 : x.t1 + tw1 / 2 + i * tw1;
          const ch = chords(f.outline, f.c, f.d, tt).find((k) => k.u0 <= x.ua && k.u1 >= x.ub);
          const highEdge = ch ? f.edges[ch.e1] : undefined;
          const ends = ch && highEdge ? upperEnd(highEdge, f) : null;
          if (!ch || !ends || (ch && !["eave", "break"].includes(f.edges[ch.e0]?.kind ?? ""))) { findings.push(finding("invalid-opening", "error", `Roof opening ${x.o.id}: its trimmer ${side}${i + 1} does not run from the eave to the top of the roof.`, { openingId: x.o.id, incomplete: true })); continue; }
          const p = along(f, tt, ch.u0, ch.u1 - ends.pull);
          const upper = ends.on ? { kind: "hung" as const, on: ends.on, atS: ch.u1 - ch.u0 } : { kind: "seat" as const };
          members.push(supported(memberOf({ key: `${x.o.id}-trimmer-${side}${i + 1}`, role: "trimmer", stock: one, ...p, top: f.plane, extra: { facetId: f.id, openingId: x.o.id, assembly: `${x.o.trimmerPlies}-${trimmerStock.label}`, ply: i + 1 } }), upper));
        }
      }
      for (const end of ["lo", "hi"] as const) {
        for (let i = 0; i < x.o.headerPlies; i++) {
          const uu = end === "lo" ? x.ua - hw1 / 2 - i * hw1 : x.ub + hw1 / 2 + i * hw1;
          const a = pt(add(mul(f.c, x.t0), mul(f.d, uu)));
          const b = pt(add(mul(f.c, x.t1), mul(f.d, uu)));
          members.push(memberOf({ key: `${x.o.id}-header-${end}${i + 1}`, role: "header", stock: across, a, b, top: plumbTop(f, a, hw1), extra: { facetId: f.id, openingId: x.o.id, assembly: `${x.o.headerPlies}-${headerStock.label}`, ply: i + 1, bearsOn: [`${x.o.id}-trimmer-a`, `${x.o.id}-trimmer-b`], spanMm: r1(x.t1 - x.t0), bearingMm: [0, 0] } }));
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
    // Its flanges are square to its web, so at their edges they would stand over both planes unless the hip sits lower.
    const n = { x: -dir.y, y: dir.x };
    const fall = steel ? hipHalf * Math.max(0, ...facets.filter((f) => f.edges.some((e) => e.kind === "hip" && ((near(e.p, h.a) && near(e.q, h.b)) || (near(e.q, h.a) && near(e.p, h.b))))).map((f) => Math.abs(dot(f.plane.rise, n)))) : 0;
    const top: RoofPlane = { at: h.a, z: za - fall, rise: mul(dir, (zb - za) / L) };
    const m = memberOf({ key: h.id, role: "hip_rafter", stock: { ...stock, plies: 1 }, a: pt(h.a), b, top, widthMm: stock.widthMm * stock.plies, extra: stock.plies > 1 ? { assembly: stock.label } : {} });
    // Without a ridge the hips meet at a point (a pyramid): they bear on each other there, which is not checked.
    const atBreak = !r && breakEdges.some((e) => near(e.p, h.b) || near(e.q, h.b));
    members.push(supported(m, atBreak ? { kind: "seat" } : { kind: "hung", on: r ? ridgeMemberId(ridge) : "apex", atS: L }));
    if (!r && !atBreak && steel && h === hips[0]) findings.push(finding("hip-apex", "error", "The hips meet at a point with no ridge. How steel hips are joined and tied there is not worked out: frame it by hand.", { incomplete: true }));
    else if (!r && !atBreak && h === hips[0]) findings.push(finding("hip-apex", "warning", "The hips meet at a point with no ridge: they lean on each other there. Their thrust needs ties at the plates, which are not framed or checked here."));
  }

  // Valley rafters: from the inside corner of the walls up to the ridge.
  if (input.valley?.kind === "rafters") {
    const { stock } = input.valley;
    for (const v of valleys) {
      const dir = unit(sub(v.b, v.a));
      const there = ridges.flatMap((o, k) => (onSegment(o.a, o.b, v.b) ? [k] : []));
      // The top of a valley needs a ridge running through it, or another ridge or a hip meeting there: the end of the smaller roof's own ridge holds nothing up.
      const at = there.find((k) => { const o = ridges[k]; return o && !near(o.a, v.b) && !near(o.b, v.b); }) ?? (there.length > 1 || hips.some((h) => near(h.b, v.b)) ? there[0] : undefined);
      const r = at === undefined ? undefined : ridges[at];
      if (!r || at === undefined) {
        findings.push(finding("valley-top", "error", `Valley ${v.id}'s top meets no ridge: the two roofs' ridges are at different heights. Build the smaller roof over the other (valley overbuilt), or frame it by hand.`, { incomplete: true }));
        continue;
      }
      const pull = ridgeHalf / Math.max(Math.abs(cross(dir, unit(sub(r.b, r.a)))), 0.2);
      const L = len(sub(v.b, v.a));
      const za = planeZOn(facets, v.a);
      const top: RoofPlane = { at: v.a, z: za, rise: mul(dir, (planeZOn(facets, v.b) - za) / L) };
      const m = memberOf({ key: v.id, role: "valley_rafter", stock: { ...stock, plies: 1 }, a: pt(v.a), b: pt(sub(v.b, mul(dir, pull))), top, widthMm: stock.widthMm * stock.plies, extra: stock.plies > 1 ? { assembly: stock.label } : {} });
      members.push(supported(m, { kind: "hung", on: ridgeMemberId(at), atS: L }));
    }
  }
  // Valley plates: laid flat on the main roof, carried by each of its rafters they cross.
  if (plate && input.valley) for (const v of valleys) {
    const f = facets.find((x) => x.id === v.from);
    const host = facets.find((x) => x.id === v.host);
    if (!f || !host) continue;
    const dir = unit(sub(v.b, v.a));
    const inward = Math.sign(cross(dir, f.d)) || 1;
    const off = mul({ x: -dir.y, y: dir.x }, inward * (plateFoot(f, host) * Math.abs(cross(dir, f.d)) + plate.widthMm / 2));
    const along0 = add(v.a, off);
    // Moved onto the smaller roof's side, it runs from that roof's low edge to its ridge.
    const c = { x: -dir.y, y: dir.x };
    const run = chords(f.outline, c, dir, dot(along0, c))[0];
    if (!run || run.u1 - run.u0 < SHORT_MM) { findings.push(finding("valley-plate", "error", `Valley plate ${v.id} is too short to lay: frame it by hand.`, { incomplete: true })); continue; }
    const at0 = dot(along0, dir);
    const [a, b] = [add(along0, mul(dir, run.u0 - at0)), add(along0, mul(dir, run.u1 - at0))];
    const lift = (host.deckMm ?? 0) + plate.depthMm * Math.sqrt(1 + host.slope * host.slope);
    const m = memberOf({ key: v.id, role: "valley_plate", stock: plate, a: pt(a), b: pt(b), top: { ...host.plane, z: host.plane.z + lift }, extra: { facetId: f.id } });
    const L = len(sub(b, a));
    const on = members.filter((x) => x.facetId === host.id && x.bearsOn && ["rafter", "jack_rafter", "tail_rafter", "trimmer"].includes(x.role)).flatMap((x) => {
      const e = sub(x.b, x.a);
      const k = cross(dir, e);
      if (Math.abs(k) < 1e-6 * len(e)) return [];
      const s = cross(sub(x.a, a), e) / k;
      const u = cross(sub(x.a, a), dir) / k;
      return s >= 0 && s <= L && u >= 0 && u <= 1 ? [{ on: x.key, s, seat: x.widthMm / Math.max(Math.abs(cross(dir, unit(e))), 0.2) }] : [];
    }).sort((x, y) => x.s - y.s).filter((x, i, all) => i === 0 || x.s - (all[i - 1] as { s: number }).s > 1.5 * x.seat);
    const [first, last] = [on[0], on[on.length - 1]];
    if (!first || !last || first === last) {
      findings.push(finding("valley-plate", "error", `Valley plate ${v.id} crosses ${on.length ? "one rafter" : "no rafter"} of the roof it lies on: it needs two. Frame it by hand.`, { incomplete: true }));
      members.push(m);
      continue;
    }
    members.push({ ...m, bearsOn: [first.on, last.on], spanMm: r1(last.s - first.s), bearingMm: [r1(first.seat), r1(last.seat)], supportCount: on.length, ...(on.length > 2 ? { between: on.slice(1, -1).map((x) => ({ on: x.on, atMm: r1(x.s) })) } : {}) });
  }

  // Ridges.
  ridges.forEach((r, i) => {
    const ridge = input.ridge as RoofRidgeInput;
    const stock = ridge.stock;
    // Its top is level across, so in steel it sits low enough for its edges to clear both planes.
    const z = planeZOn(facets, r.a) - (steel ? ridgeHalf * Math.max(0, ...facets.filter((f) => f.edges.some((e) => e.kind === "ridge" && onSegment(r.a, r.b, e.p) && onSegment(r.a, r.b, e.q))).map((f) => f.slope)) : 0);
    const top: RoofPlane = { at: r.a, z, rise: { x: 0, y: 0 } };
    const L = len(sub(r.b, r.a));
    const id = ridgeMemberId(i);
    const width = stock.widthMm * stock.plies;
    const one = { ...stock, plies: 1 };
    if (ridge.kind === "board") {
      findings.push(finding("ridge-board-thrust", "warning", `The rafters meet ridge board ${id}: a ridge board carries nothing, so they push out at their supports. ${input.rafterTies ? "The rafter ties framed here must hold that push: structural.designRafterTies gives their force." : "They need rafter ties or ceiling joists at the plates, which are not framed or checked here."}${input.collarTies && !input.rafterTies ? " Collar ties don't hold it: they are too near the ridge." : ""}`));
      members.push(memberOf({ key: id, role: "ridge_board", stock: one, a: pt(r.a), b: pt(r.b), top, widthMm: width, ...(stock.plies > 1 ? { extra: { assembly: stock.label } } : {}) }));
      return;
    }
    // Where it ends against another roof it hangs on that roof's ridge, or sits on the plates laid there.
    const meets = ([[r.a, 0], [r.b, L]] as const).flatMap(([p, s]) => {
      const j = ridges.findIndex((o, k) => k !== i && onSegment(o.a, o.b, p));
      if (j >= 0) return [{ id: ridgeMemberId(j), s0: s, s1: s }];
      const v = plate ? valleys.find((x) => near(x.b, p)) : undefined;
      return v && plate ? [{ id: v.id, s0: s === 0 ? 0 : s - plate.widthMm, s1: s === 0 ? plate.widthMm : s }] : [];
    });
    levelBeam({ id, name: "Ridge beam", role: "ridge_beam", a: r.a, b: r.b, top, stock, postsAt: ridge.postsBy?.[id] ?? ridge.postsAt, post: ridge.post, postBaseZ: ridge.postBaseZ, meets });
  });

  for (const pu of purlins) {
    const { stock, postsAt, post, postBaseZ } = pu.pu;
    levelBeam({ id: pu.id, name: pu.name, role: "purlin", a: pu.a, b: pu.b, top: { at: pu.a, z: pu.z, rise: { x: 0, y: 0 } }, stock, postsAt, post, postBaseZ, meets: [] });
    if (!pu.isBreak && stock.depthMm + 0.5 < input.rafter.depthMm) findings.push(finding("purlin-shallow", "warning", `Purlin ${pu.id} (${stock.label}) is shallower than the ${input.rafter.label} rafters it carries: use one at least as deep.`));
  }

  // Ties across each rafter pair that meets at a ridge.
  for (const [ties, role, prefix] of [[input.rafterTies, "rafter_tie", "RT"], [input.collarTies, "collar_tie", "CT"]] as const) {
    if (!ties) continue;
    if (!ridges.length) { findings.push(finding("no-pairs", "error", "Ties are stated, but no two rafters meet at a ridge here.", { incomplete: true })); continue; }
    const pairs = atRidge.flatMap((x, i) => atRidge.slice(i + 1).filter((y) => y.ridge === x.ridge && y.f !== x.f && dot(x.f.d, y.f.d) < -0.999 && Math.abs(y.t - x.t) < w).map((y) => ({ x, y })))
      .sort((p, q) => p.x.ridge.localeCompare(q.x.ridge) || p.x.t - q.x.t);
    const nth = new Map<string, number>();
    let low = 0;
    for (const { x, y } of pairs) {
      const k = nth.get(x.ridge) ?? 0;
      nth.set(x.ridge, k + 1);
      if (k % ties.every !== 0) continue;
      const depth = ties.stock.depthMm;
      const seats = [x, y].map((r) => { const seat = bearingsOf(r.m.a, r.m.b, r.m.top, r.m.dropMm, r.m.key)[0]; return seat ? { s: seat.s0, mid: seat.centre, z: planeZ(r.m.top, add(r.m.a, mul(r.f.d, seat.s0))) - r.m.dropMm + seat.heel } : null; });
      const [sx, sy] = seats;
      const peak = planeZ(x.f.plane, x.m.b);
      const zTop = role === "collar_tie" ? peak - ties.atMm : sx && sy ? Math.max(sx.z, sy.z) + ties.atMm + depth : null;
      if (zTop === null) continue;
      // It runs to where its top corner meets the top of each rafter, and no further than the outside of the wall.
      const end = (r: typeof x, seat: typeof sx) => add(r.m.a, mul(r.f.d, Math.max(seat?.s ?? 0, (zTop - planeZ(r.m.top, r.m.a)) / r.f.slope)));
      const side = mul(x.f.c, (w + ties.stock.widthMm) / 2);
      const [a, b] = [add(end(x, sx), side), add(end(y, sy), side)].sort(lex) as [Vec2, Vec2];
      const floor = Math.max(sx?.z ?? -Infinity, sy?.z ?? -Infinity);
      if (zTop - depth < floor - 1 || zTop > peak || len(sub(b, a)) < SHORT_MM || dot(sub(b, a), sub(end(y, sy), end(x, sx))) * (lex(end(x, sx), end(y, sy)) <= 0 ? 1 : -1) <= 0) { low++; continue; }
      // To the ridge's own line: a rafter stops at the face of its board.
      const line = ridges.find((_, i) => ridgeMemberId(i) === x.ridge);
      const run = (r: typeof x, seat: typeof sx) => dot(sub(line?.a ?? r.m.b, r.m.a), r.f.d) - (seat?.mid ?? 0);
      const plate = Math.max(sx?.z ?? 0, sy?.z ?? 0);
      members.push({
        ...memberOf({ key: `${prefix}${lab(x.n)}-${x.ridge}`, role, stock: { ...ties.stock, plies: 1 }, a: pt(a), b: pt(b), top: { at: pt(a), z: zTop, rise: { x: 0, y: 0 } } }),
        ...(sx && sy ? { pair: { ridgeKey: x.ridge, rafters: [x.m.key, y.m.key] as const, runsMm: [run(x, sx), run(y, sy)] as const, ridgeAbovePlateMm: peak - x.m.dropMm / 2 - plate, tieAbovePlateMm: zTop - depth / 2 - plate } } : {}),
      });
    }
    if (low) findings.push(finding("tie-height", "error", `${low} ${role.replace("_", " ")}${low === 1 ? "" : "s"} would be below the plates or above the ridge: change the height.`, { incomplete: true }));
    if (!pairs.length) findings.push(finding("no-pairs", "error", `The ${role.replace("_", " ")}s have no rafter pairs to join: ties need a rafter from each side at the same place along the ridge.`, { incomplete: true }));
  }

  /** A level beam on the listed walls and posts under it, cut at each one. */
  function levelBeam(x: { readonly id: string; readonly name: string; readonly role: "ridge_beam" | "purlin"; readonly a: Vec2; readonly b: Vec2; readonly top: RoofPlane; readonly stock: RoofStock; readonly postsAt: readonly number[]; readonly post: RoofStock | null; readonly postBaseZ: number | null; readonly meets: readonly { id: string; s0: number; s1: number }[] }): void {
    const { id, top, stock } = x;
    const r = x;
    const ridge = x;
    const dir = unit(sub(r.b, r.a));
    const L = len(sub(r.b, r.a));
    const width = stock.widthMm * stock.plies;
    const one = { ...stock, plies: 1 };
    const code = x.role === "purlin" ? "purlin" : "ridge";
    const bottom = top.z - stock.depthMm;
    const sups: { id: string; s0: number; s1: number }[] = [...x.meets];
    for (const s of input.supports) {
      const span = convexStripSpan(s.footprint, r.a, dir, L, drawnWidth(width));
      if (!span) continue;
      const zw = s.topAt(add(r.a, mul(dir, (span[0] + span[1]) / 2)));
      if (zw === null) continue;
      if (Math.abs(zw - bottom) > tol) {
        findings.push(finding("support-not-bearing", "warning", `${x.name} ${id} carries nothing to ${s.id}: its top is ${say(Math.abs(zw - bottom))} ${zw > bottom ? "above" : "below"} the underside of the beam.`));
        continue;
      }
      sups.push({ id: s.id, s0: span[0], s1: span[1] });
    }
    const post = ridge.post;
    const place = postSeats(L, post ? post.widthMm * post.plies : 0);
    ridge.postsAt.forEach((at, n) => {
      if (at < -1 || at > L + 1) { findings.push(finding(`post-off-${code}`, "error", `${x.name} ${id}: the post at ${say(at)} is past its ${say(L)} length.`, { incomplete: true })); return; }
      if (!post || ridge.postBaseZ === null) { findings.push(finding(`bad-${code}`, "error", `${x.name} ${id}: state the post size and where the posts stand (post_base_z_mm).`, { incomplete: true })); return; }
      const height = r1(bottom - ridge.postBaseZ);
      if (!(height > 0)) {
        findings.push(finding(`bad-${code}`, "error", `${x.name} ${id}: set the base of the post at ${say(at)} below the underside of the beam.`, { incomplete: true }));
        return;
      }
      const centre = place(at);
      if (centre === null) {
        findings.push(finding("post-overlap", "error", `${x.name} ${id}: the post at ${say(at)} overlaps another post or does not fit under the beam.`, { incomplete: true }));
        return;
      }
      const c = pt(add(r.a, mul(dir, centre)));
      const shared = members.find((m) => m.role === "post" && m.key.startsWith("BK") && id.startsWith("BK") && len(sub(m.a, c)) < 1.5 * post.widthMm * post.plies && Math.abs((m.zTop ?? 0) - bottom) < tol);
      if (shared) {
        // One post stands under the corner of two beams.
        const pc = Math.min(L, Math.max(0, dot(sub(shared.a, r.a), dir)));
        sups.push({ id: shared.key, s0: Math.max(0, pc - shared.widthMm / 2), s1: Math.min(L, pc + shared.widthMm / 2) });
        return;
      }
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
      findings.push(finding(`${code}-unsupported`, "error", `${x.name} ${id} needs a listed wall or a post under each end unless it rests on a beam. State the posts or list the supporting walls or beams.`, { incomplete: true }));
    } else {
      const over = Math.max(first.s0, L - last.s1);
      if (over > BEARING_REACH) findings.push(finding(`${code}-overhang`, "warning", `${x.name} ${id} runs ${say(over)} past its end support: the overhang is not checked here.`));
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
          key: `${id}-${k + 1}${stock.plies > 1 ? `p${p + 1}` : ""}`, role: x.role, stock: one, a: pt(add(add(r.a, mul(dir, s0)), off)), b: pt(add(add(r.a, mul(dir, s1)), off)), top,
          extra: { ...(stock.plies > 1 ? { assembly: stock.label, ply: p + 1 } : {}), bearsOn: [left?.id ?? "nothing", right?.id ?? "nothing"], spanMm: r1(rc - lc), bearingMm: [r1(leftBear), r1(rightBear)] },
        }));
      }
    }
  }

  // IRC R802.3: a ridge, and a hip, is no shallower than the plumb cut of the rafters that frame into it. The ones under a break stop at its beam.
  const cut = Math.max(0, ...members.filter((m) => m.role === "rafter" || m.role === "jack_rafter" || m.role === "tail_rafter" || m.role === "trimmer").filter((m) => !m.bearsOn?.[1].startsWith("BK")).map((m) => m.dropMm));
  if (input.ridge && ridges.length && input.ridge.stock.depthMm + 0.5 < cut) findings.push(finding("ridge-shallow", "warning", `The ridge (${input.ridge.stock.label}) is shallower than the ${say(cut)} plumb cut of the rafters framing into it: use a deeper ridge.`));
  if (input.hip && hips.length && input.hip.depthMm + 0.5 < cut) findings.push(finding("hip-shallow", "warning", `The hips (${input.hip.label}) are shallower than the ${say(cut)} plumb cut of the jacks framing into them: use deeper hips.`));
  if (missing.length) {
    findings.push(finding("missing-support", "error", `No listed wall under ${missing.slice(0, 6).join(", ")}${missing.length > 6 ? `, ${missing.length - 6} more` : ""} and no listed beam provides a seat. Every rafter must bear on a wall or beam at its low end (and its high end, on a shed roof). Cantilevers are not framed here.`, { incomplete: true }));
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
          members.push(memberOf({ key: `B${f.id}-${sup}-${i + 1}`, role: "blocking", stock: { ...input.rafter, plies: 1 }, a: pt(add(mul(f.c, t0), mul(f.d, u))), b: pt(add(mul(f.c, t1), mul(f.d, u))), top: plumbTop(f, add(mul(f.c, t0), mul(f.d, u)), w), extra: { facetId: f.id } }));
        }
      }
    }
  }

  for (const m of members) {
    if (input.rafter.kind === "sawn" && m.role !== "post" && m.lengthMm > ROOF_SAWN_MAX_MM) findings.push(finding("long-piece", "warning", `${m.key} is ${say(m.lengthMm)} long, past common 24 ft sawn stock: splice it over a support or use an engineered member.`));
  }
  members.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  return { members, findings };

  /** Along the slope of `f`, how far up from the valley a rafter starts so its low end lands on the plate laid on `host`. */
  function plateFoot(f: Facet, host: Facet): number {
    const lift = (host.deckMm ?? 0) + (plate?.depthMm ?? 0) * Math.sqrt(1 + host.slope * host.slope);
    return lift / Math.max(0.05, f.slope - dot(host.plane.rise, f.d));
  }

  /** Is this point on a valley rafter's tail, out past the first wall it bears on? */
  function onValleyTail(id: string, p: Vec2): boolean {
    const v = valleys.find((x) => x.id === id && x.host === null);
    if (!v) return false;
    const dir = unit(sub(v.b, v.a));
    const walls = input.supports.flatMap((s) => { const span = convexStripSpan(s.footprint, v.a, dir, len(sub(v.b, v.a))); return span ? [span[0]] : []; });
    return walls.length > 0 && dot(sub(p, v.a), dir) < Math.min(...walls);
  }

  /** Where a rafter's low end starts at a valley, and what carries it: the valley rafter's face, or the plate. */
  function valleyFoot(e: FacetEdge, f: Facet): { pull: number; on: string; seat: number } {
    const v = valleys.find((x) => x.host === (e.host ?? null) && (!e.host || x.from === f.id) && onSegment(x.a, x.b, e.p) && onSegment(x.a, x.b, e.q));
    const vd = unit(sub(e.q, e.p));
    const sin = Math.max(Math.abs(cross(f.d, vd)), 0.2);
    const cos = Math.abs(dot(f.d, vd));
    const host = e.host ? facets.find((g) => g.id === e.host) : undefined;
    if (host && plate) return { pull: plateFoot(f, host), on: v?.id ?? "nothing", seat: plate.widthMm / sin };
    return { pull: valleyHalf / sin + (w / 2) * (cos / sin), on: v?.id ?? "nothing", seat: 0 };
  }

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
    if (e.kind === "high" || e.kind === "break") return { kind: "high", pull: 0, on: null };
    return null;
  }
}

const centreOf = (poly: readonly Vec2[]): Vec2 => mul(poly.reduce(add, { x: 0, y: 0 }), 1 / poly.length);
/** From the line through `a` along `dir`, square to it, to `p`. */
const cross2 = (a: Vec2, dir: Vec2, p: Vec2): Vec2 => { const v = sub(p, a); return sub(v, mul(dir, dot(v, dir))); };
/** Whether the plane goes up from this edge into itself (a flat plane: runs from it). */
function risesAt(f: Pick<Facet, "outline" | "d">, e: FacetEdge): boolean {
  return dot(sub(centreOf(f.outline), mul(add(e.p, e.q), 0.5)), f.d) > 0;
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

/** Inside a polygon that may have inside corners, at least `margin` from its edges. */
function within(poly: readonly Vec2[], p: Vec2, margin = -1): boolean {
  if (isConvex(poly)) return insideConvex(poly, p, margin);
  const off = Math.min(...poly.map((a, i) => { const b = poly[(i + 1) % poly.length] as Vec2; const e = sub(b, a); const k = Math.min(1, Math.max(0, dot(sub(p, a), e) / (dot(e, e) || 1))); return len(sub(p, add(a, mul(e, k)))); }));
  return pointInPolygon(p, poly) ? off >= margin : off <= -margin;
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
        if (Math.abs(cross(d, sub(b.q, b.p))) > 0.01 * len(sub(b.q, b.p))) continue;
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
  // Roofs framed together overlap in plan: the one on top is meant.
  const at = facets.filter((x) => x.outline.some((q) => near(q, p)));
  if (at.length) return Math.max(...at.map((x) => planeZ(x.plane, p)));
  const f = facets.find((x) => within(x.outline, p, -NEAR)) ?? facets[0];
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
  const order: RoofRole[] = ["rafter", "jack_rafter", "tail_rafter", "trimmer", "header", "hip_rafter", "valley_rafter", "valley_plate", "ridge_board", "ridge_beam", "purlin", "rafter_tie", "collar_tie", "post", "blocking"];
  return [...map.values()].sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role) || (a.size < b.size ? -1 : 1));
}

/** Pieces by size and cut length (to the nearest 1/8 in. by default), with the plumb-cut slope of sloped pieces. */
export interface RoofCutRow { readonly size: string; readonly role: RoofRole; readonly lengthMm: number; readonly count: number; readonly slope: number }
export function roofCutList(members: readonly RoofMember[], stepMm = 25.4 / 8): RoofCutRow[] {
  if (!Number.isFinite(stepMm) || stepMm <= 0) throw new RangeError("Cut length step must be positive.");
  const map = new Map<string, RoofCutRow>();
  for (const m of members) {
    const l = Math.round(m.lengthMm / stepMm) * stepMm;
    // Group only numerical noise from the direction projection. A rounded pitch
    // can cross the drawing's percent/degree boundary or merge distinct cuts.
    const s = Math.abs(m.slope);
    const k = `${m.size}|${m.role}|${l.toFixed(3)}|${s.toFixed(12)}`;
    const row = map.get(k);
    map.set(k, { size: m.size, role: m.role, lengthMm: l, count: (row?.count ?? 0) + 1, slope: s });
  }
  return [...map.values()].sort((a, b) => (a.size < b.size ? -1 : a.size > b.size ? 1 : a.role < b.role ? -1 : a.role > b.role ? 1 : b.lengthMm - a.lengthMm));
}
