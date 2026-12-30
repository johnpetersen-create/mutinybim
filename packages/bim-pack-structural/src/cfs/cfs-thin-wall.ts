// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { SECTION_OUTLINE_MAX_POINTS } from "@permitzip/bim-kernel";
import { parseCfsDesignation, STEEL_LB_PER_IN3, type CfsShape } from "./cfs-section";

/**
 * Gross properties of any section bent from one sheet: C, Z, hat, angle, flat
 * strip, or a path of your own, open or closed, and two equal C-sections
 * joined. The sheet is a line at mid-thickness with its bends as arcs. Inches.
 *
 * This is geometry. It checks no strength, and the member checks don't read
 * it: they keep `cfsGross`, whose warping constant and shear center take square
 * corners as the trade's tables do.
 */

const inches = z.number().finite().positive().max(60);
const sheet = {
  /** Base steel used in design, without its coating. */
  thicknessIn: z.number().finite().positive().max(1),
  /** Inside bend radius. */
  radiusIn: z.number().finite().nonnegative().max(6),
  source: z.string().trim().min(2).max(200),
};
const c = z.strictObject({ kind: z.literal("c"), webIn: inches, flangeIn: inches, topFlangeIn: inches.optional(), lipIn: inches.optional(), ...sheet });
const named = z.strictObject({
  kind: z.literal("designation"), designation: z.string().trim().min(6).max(20),
  dimensions: z.strictObject({ webIn: inches.optional(), flangeIn: inches.optional(), lipIn: inches.optional(), radiusIn: inches.optional(), thicknessIn: inches.optional(), source: sheet.source }).optional(),
});
const angleOf = (least: number, most: number) => z.number().finite().min(least).max(most);

/** Sizes are out to out, as a shop drawing gives them. A lip's angle is how far it turns from its flange. */
export const cfsSectionSchema = z.discriminatedUnion("kind", [
  named,
  c,
  z.strictObject({ kind: z.literal("z"), webIn: inches, flangeIn: inches, topFlangeIn: inches.optional(), lipIn: inches.optional(), lipAngleDeg: angleOf(30, 90).optional(), ...sheet }),
  /** brimIn is each brim from the outside of its bend; webAngleDeg is 90 for upright webs. */
  z.strictObject({ kind: z.literal("hat"), depthIn: inches, topIn: inches, brimIn: inches, webAngleDeg: angleOf(30, 90).optional(), ...sheet }),
  z.strictObject({ kind: z.literal("angle"), legsIn: z.tuple([inches, inches]), lipIn: inches.optional(), ...sheet }),
  z.strictObject({ kind: z.literal("strip"), widthIn: inches, ...sheet }),
  /** Where the middles of the flats would meet if the bends were square, in order. */
  z.strictObject({ kind: z.literal("path"), points: z.array(z.strictObject({ x: z.number().finite().min(-60).max(60), y: z.number().finite().min(-60).max(60) })).min(2).max(24), closed: z.boolean().default(false), ...sheet }),
  z.strictObject({ kind: z.literal("pair"), of: z.discriminatedUnion("kind", [named, c]), arrangement: z.enum(["back_to_back", "toe_to_toe"]) }),
])
  // Every shape is an object, and a calculation's input schema has to say so at its top.
  .meta({ type: "object" });
export type CfsSectionInput = z.input<typeof cfsSectionSchema>;
type Section = z.output<typeof cfsSectionSchema>;

interface P { readonly x: number; readonly y: number }
/** A straight piece between two nodes. A link joins two sheets and has no steel of its own. */
interface Strip { readonly a: number; readonly b: number; readonly t: number; readonly link?: true }

export interface CfsSectionProperties {
  readonly areaIn2: number;
  readonly weightLbPerFt: number;
  /** About the centroid, along the axes the section was given in. */
  readonly ixIn4: number;
  readonly iyIn4: number;
  readonly ixyIn4: number;
  /** The lesser of the two faces' moduli about each axis. */
  readonly sxIn3: number;
  readonly syIn3: number;
  readonly rxIn: number;
  readonly ryIn: number;
  /** Greatest and least inertia, and how far the axis of the greatest is turned from x, counterclockwise. */
  readonly i1In4: number;
  readonly i2In4: number;
  readonly axisDeg: number;
  readonly rMinIn: number;
  /** From the left and bottom of the section's own box. */
  readonly centroidIn: P;
  /** Centroid to shear center. */
  readonly shearCenterIn: P;
  readonly roIn: number;
  readonly jIn4: number;
  /** Null for two sections toe to toe. */
  readonly cwIn6: number | null;
}

export interface CfsSectionResult {
  readonly kind: Section["kind"];
  readonly name: string;
  readonly thicknessIn: number;
  readonly boxIn: { readonly width: number; readonly depth: number };
  readonly symmetry: "both" | "one" | "point" | "none";
  readonly properties: CfsSectionProperties;
  /** Each flat between bends and its width over its thickness, in the order of the path. */
  readonly flats: readonly { readonly widthIn: number; readonly overThickness: number }[];
  /** The steel's outline, inches, its box's left bottom corner at 0,0. None for a tube or a pair. */
  readonly outline: readonly P[] | null;
  /** Which of this program's strength checks take this section. */
  readonly checks: string;
  readonly notes: readonly string[];
}

const ARC = 12;
const DRAWN_ARC = 3;
const rad = (deg: number) => (deg * Math.PI) / 180;
const sub = (a: P, b: P): P => ({ x: a.x - b.x, y: a.y - b.y });
const cross = (a: P, b: P) => a.x * b.y - a.y * b.x;
const unit = (a: P): P => { const l = Math.hypot(a.x, a.y); return { x: a.x / l, y: a.y / l }; };

interface Bent { readonly nodes: P[]; readonly normals: P[]; readonly flats: number[] }

/** Round a path's corners. Each node keeps the way across the sheet there, for its outline. */
function bend(points: readonly P[], closed: boolean, mid: number, t: number, steps: number, maxPerBend = Infinity): Bent | string {
  const n = points.length;
  const at = (i: number): P => points[(i + n) % n] as P;
  const ways: P[] = [];
  const lengths: number[] = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const d = sub(at(i + 1), at(i));
    lengths.push(Math.hypot(d.x, d.y));
    if ((lengths[i] ?? 0) < 1e-9) return "two of its corners are in the same place.";
    ways.push(unit(d));
  }
  const way = (i: number): P => ways[(i + ways.length) % ways.length] as P;
  const isBend = (i: number) => closed || (i > 0 && i < n - 1);
  const turn = (i: number): number => (isBend(i) ? Math.atan2(cross(way(i - 1), way(i)), way(i - 1).x * way(i).x + way(i - 1).y * way(i).y) : 0);
  const turns = points.map((_, i) => turn(i));
  if (turns.some((a) => Math.abs(a) > rad(150))) return "a bend turns the sheet back on itself.";
  const cut = turns.map((a) => mid * Math.tan(Math.abs(a) / 2));
  const flats = lengths.map((l, i) => l - (cut[i] ?? 0) - (cut[(i + 1) % n] ?? 0));
  if (flats.some((w) => w <= t * 1e-6)) return "a flat between bends has no width left. Check the sizes, the bend radius and the thickness.";
  const nodes: P[] = [];
  const normals: P[] = [];
  points.forEach((p, i) => {
    const a = turns[i] ?? 0;
    const into = way(isBend(i) ? i - 1 : Math.max(0, i - 1));
    const out = i === 0 && !closed ? way(0) : into;
    if (Math.abs(a) < 1e-9 || mid === 0) { nodes.push(p); normals.push({ x: -out.y, y: out.x }); return; }
    const side = Math.sign(a);
    const from = { x: p.x - into.x * (cut[i] ?? 0), y: p.y - into.y * (cut[i] ?? 0) };
    const center = { x: from.x - into.y * side * mid, y: from.y + into.x * side * mid };
    const count = Math.min(maxPerBend, Math.max(1, Math.ceil((Math.abs(a) / (Math.PI / 2)) * steps - 1e-6)));
    for (let k = 0; k <= count; k++) {
      const q = Math.atan2(into.y, into.x) + (a * k) / count;
      const normal = { x: -Math.sin(q), y: Math.cos(q) };
      nodes.push({ x: center.x - normal.x * side * mid, y: center.y - normal.y * side * mid });
      normals.push(normal);
    }
  });
  return { nodes, normals, flats };
}

const offset = (b: Bent, by: number): P[] => b.nodes.map((p, i) => ({ x: p.x + (b.normals[i]?.x ?? 0) * by, y: p.y + (b.normals[i]?.y ?? 0) * by }));

const NEAR = 1e-9;
/** A square inside corner is one point, however many its bend was drawn with. */
const cornersOf = (points: readonly P[]) => points.filter((p, i) => {
  const d = sub(p, points[(i + 1) % points.length] as P);
  return Math.hypot(d.x, d.y) > NEAR;
});

/** Whether two pieces of a ring that aren't neighbors cross or touch. */
function crosses(ring: readonly P[]): boolean {
  const n = ring.length;
  const side = (a: P, b: P, p: P) => cross(sub(b, a), sub(p, a));
  const on = (a: P, b: P, p: P) => { const d = sub(b, a); const k = Math.min(1, Math.max(0, ((p.x - a.x) * d.x + (p.y - a.y) * d.y) / (d.x ** 2 + d.y ** 2))); return Math.hypot(p.x - a.x - k * d.x, p.y - a.y - k * d.y) <= NEAR; };
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue;
    const [a, b, p, q] = [ring[i], ring[i + 1], ring[j], ring[(j + 1) % n]] as [P, P, P, P];
    if ((side(a, b, p) * side(a, b, q) < 0 && side(p, q, a) * side(p, q, b) < 0) || on(a, b, p) || on(a, b, q) || on(p, q, a) || on(p, q, b)) return true;
  }
  return false;
}

interface Drawn { readonly points: P[]; readonly closed: boolean; readonly t: number; readonly r: number }

/** The corners of the path a stated shape runs along at mid-thickness. */
function pathOf(s: Exclude<Section, { kind: "pair" | "designation" }>): Drawn {
  const { thicknessIn: t, radiusIn: r } = s;
  const h = t / 2;
  const open = (points: P[]): Drawn => ({ points, closed: false, t, r });
  if (s.kind === "path") return { points: s.points.map((p) => ({ ...p })), closed: s.closed, t, r };
  if (s.kind === "strip") return open([{ x: 0, y: 0 }, { x: s.widthIn, y: 0 }]);
  if (s.kind === "angle") {
    const [a, b] = s.legsIn;
    const lip = s.lipIn ? s.lipIn - h : 0;
    const x = b - h - (lip ? h : 0);
    const y = a - h - (lip ? h : 0);
    return open([...(lip ? [{ x: lip, y }] : []), { x: 0, y }, { x: 0, y: 0 }, { x, y: 0 }, ...(lip ? [{ x, y: lip }] : [])]);
  }
  if (s.kind === "hat") {
    const lean = rad(s.webAngleDeg ?? 90);
    const back = h * Math.tan(lean / 2);
    const top = s.topIn / 2 - back;
    const tall = s.depthIn - t;
    const foot = top + tall / Math.tan(lean);
    const brim = foot + s.brimIn - back;
    return open([{ x: -brim, y: 0 }, { x: -foot, y: 0 }, { x: -top, y: tall }, { x: top, y: tall }, { x: foot, y: 0 }, { x: brim, y: 0 }]);
  }
  const angle = rad(s.kind === "z" ? (s.lipAngleDeg ?? 90) : 90);
  const lip = s.lipIn ? s.lipIn - h * Math.tan(angle / 2) : 0;
  const web = s.webIn - t;
  const wide = (b: number) => b - h - (lip ? h * Math.tan(angle / 2) : 0);
  const low = wide(s.flangeIn);
  const high = wide(s.topFlangeIn ?? s.flangeIn) * (s.kind === "z" ? -1 : 1);
  const tip = (x: number, y: number, inward: 1 | -1): P => ({ x: x + Math.sign(x) * lip * Math.cos(angle), y: y + inward * lip * Math.sin(angle) });
  return open([...(lip ? [tip(low, 0, 1)] : []), { x: low, y: 0 }, { x: 0, y: 0 }, { x: 0, y: web }, { x: high, y: web }, ...(lip ? [tip(high, web, -1)] : [])]);
}

/** A named C or track as the same stated shape. */
const stated = (s: CfsShape): Section & { kind: "c" } => ({ kind: "c", webIn: s.depthIn, flangeIn: s.flangeIn, ...(s.lipIn ? { lipIn: s.lipIn } : {}), thicknessIn: s.thicknessIn, radiusIn: s.radiusIn, source: s.designation });

/** ∫ of the product of two things that vary evenly along a piece, over its length. */
const along = (l: number, f1: number, f2: number, g1: number, g2: number) => (l / 6) * (2 * f1 * g1 + f1 * g2 + f2 * g1 + 2 * f2 * g2);

/** Everything from the pieces. Strips after the first reach a node already reached; `closed` pieces go around one cell. */
function integrate(nodes: readonly P[], strips: readonly Strip[], closed: boolean): Omit<CfsSectionProperties, "sxIn3" | "syIn3" | "centroidIn"> & { readonly center: P } {
  const node = (i: number): P => nodes[i] as P;
  const len = (s: Strip) => { const d = sub(node(s.b), node(s.a)); return Math.hypot(d.x, d.y); };
  const steel = strips.filter((s) => !s.link).map((s) => ({ ...s, l: len(s) }));
  const area = steel.reduce((v, s) => v + s.l * s.t, 0);
  const center = {
    x: steel.reduce((v, s) => v + (s.l * s.t * (node(s.a).x + node(s.b).x)) / 2, 0) / area,
    y: steel.reduce((v, s) => v + (s.l * s.t * (node(s.a).y + node(s.b).y)) / 2, 0) / area,
  };
  const at = nodes.map((p) => sub(p, center));
  const q = (i: number): P => at[i] as P;
  let [lx, ly, lxy, ix, iy, ixy, j] = [0, 0, 0, 0, 0, 0, 0];
  for (const s of steel) {
    const [a, b] = [q(s.a), q(s.b)];
    lx += s.t * along(s.l, a.y, b.y, a.y, b.y);
    ly += s.t * along(s.l, a.x, b.x, a.x, b.x);
    lxy += s.t * along(s.l, a.x, b.x, a.y, b.y);
    // The sheet's own thickness, small but all a flat strip has about its length.
    const own = (s.l * s.t ** 3) / 12;
    const w = { x: (b.x - a.x) / s.l, y: (b.y - a.y) / s.l };
    ix += own * w.x * w.x;
    iy += own * w.y * w.y;
    ixy -= own * w.x * w.y;
    j += (s.l * s.t ** 3) / 3;
  }
  ix += lx; iy += ly; ixy += lxy;
  // Warping about the centroid. Around a closed cell the shear flow takes most of it out.
  const swept = strips.map((s) => cross(q(s.a), q(s.b)));
  const around = closed ? strips.reduce((v, s) => v + len(s) / s.t, 0) : 1;
  const flow = closed ? swept.reduce((v, x) => v + x, 0) / around : 0;
  j += flow * flow * (closed ? around : 0);
  const warp = nodes.map(() => 0);
  const seen = new Set([strips[0]?.a ?? 0]);
  strips.forEach((s, i) => {
    const step = (swept[i] ?? 0) - (closed ? (flow * len(s)) / s.t : 0);
    if (seen.has(s.b)) return;
    warp[s.b] = (warp[s.a] ?? 0) + step;
    seen.add(s.b);
  });
  const w = (i: number) => warp[i] ?? 0;
  const wx = steel.reduce((v, s) => v + s.t * along(s.l, w(s.a), w(s.b), q(s.a).x, q(s.b).x), 0);
  const wy = steel.reduce((v, s) => v + s.t * along(s.l, w(s.a), w(s.b), q(s.a).y, q(s.b).y), 0);
  const det = lx * ly - lxy * lxy;
  // All in one line: it twists about its own middle and doesn't warp.
  const flat = det <= 1e-12 * (lx + ly) ** 2;
  const shear = flat ? { x: 0, y: 0 } : { x: (ly * wy - lxy * wx) / det, y: (lxy * wy - lx * wx) / det };
  const own = flat ? warp.map(() => 0) : warp.map((v, i) => v - shear.x * q(i).y + shear.y * q(i).x);
  const mean = steel.reduce((v, s) => v + (s.t * s.l * ((own[s.a] ?? 0) + (own[s.b] ?? 0))) / 2, 0) / area;
  const cw = flat ? 0 : steel.reduce((v, s) => v + s.t * along(s.l, (own[s.a] ?? 0) - mean, (own[s.b] ?? 0) - mean, (own[s.a] ?? 0) - mean, (own[s.b] ?? 0) - mean), 0);
  const half = Math.hypot((ix - iy) / 2, ixy);
  const turned = half < 1e-9 * (ix + iy) ? 0 : (Math.atan2(-2 * ixy, ix - iy) / 2) * (180 / Math.PI);
  // Rounding leaves a few parts in 1e15 where the answer is none.
  const none = 1e-9 * Math.sqrt((ix + iy) / area);
  const tidy = (v: number) => (Math.abs(v) < none ? 0 : v);
  const i1 = (ix + iy) / 2 + half;
  const i2 = (ix + iy) / 2 - half;
  return {
    areaIn2: area, weightLbPerFt: area * 12 * STEEL_LB_PER_IN3, ixIn4: ix, iyIn4: iy, ixyIn4: Math.abs(ixy) < 1e-9 * (ix + iy) ? 0 : ixy,
    rxIn: Math.sqrt(ix / area), ryIn: Math.sqrt(iy / area), i1In4: i1, i2In4: i2, axisDeg: Math.abs(turned) < 1e-9 ? 0 : turned <= -90 + 1e-9 ? 90 : turned,
    rMinIn: Math.sqrt(i2 / area), shearCenterIn: { x: tidy(shear.x), y: tidy(shear.y) }, roIn: Math.sqrt((ix + iy) / area + shear.x ** 2 + shear.y ** 2), jIn4: j, cwIn6: cw, center,
  };
}

/** What the nodes themselves say, so a path of anyone's own is judged as a named shape is. */
function symmetryOf(nodes: readonly P[], center: P, axisDeg: number): CfsSectionResult["symmetry"] {
  const [cos, sin] = [Math.cos(rad(axisDeg)), Math.sin(rad(axisDeg))];
  const own = nodes.map((p) => { const d = sub(p, center); return { x: d.x * cos + d.y * sin, y: d.y * cos - d.x * sin }; });
  const near = 1e-6 * Math.max(...own.map((p) => Math.hypot(p.x, p.y)));
  const same = (sx: number, sy: number) => own.every((p) => own.some((o) => Math.abs(o.x - sx * p.x) <= near && Math.abs(o.y - sy * p.y) <= near));
  const [x, y] = [same(1, -1), same(-1, 1)];
  return x && y ? "both" : x || y ? "one" : same(-1, -1) ? "point" : "none";
}

const boxOf = (points: readonly P[]) => ({ x0: Math.min(...points.map((p) => p.x)), x1: Math.max(...points.map((p) => p.x)), y0: Math.min(...points.map((p) => p.y)), y1: Math.max(...points.map((p) => p.y)) });
const NO_CHECK = "None. This program's strength checks take lipped C-sections, and track where a check says so.";

export type CfsSectionCorners = "bends" | "square";

/** Properties of a stated section, or why there are none. `square` leaves the bends out, as the trade's tables do for warping. */
export function cfsSectionProperties(input: Section, corners: CfsSectionCorners = "bends"): CfsSectionResult | { readonly refused: string } {
  const one = input.kind === "pair" ? input.of : input;
  let shape: CfsShape | null = null;
  let drawn: Exclude<Section, { kind: "pair" | "designation" }>;
  if (one.kind === "designation") {
    const { source: _source, ...sizes } = one.dimensions ?? { source: "" };
    const p = parseCfsDesignation(one.designation, sizes);
    if (!p.ok) return { refused: p.reason };
    if (p.shape.kind === "furring") return { refused: `${p.shape.designation}: a furring channel's designation gives its depth and face, not its brims. State it as a hat with its maker's sizes.` };
    shape = p.shape;
    drawn = p.shape.kind === "angle"
      ? { kind: "angle", legsIn: [p.shape.depthIn, p.shape.flangeIn], thicknessIn: p.shape.thicknessIn, radiusIn: p.shape.radiusIn, source: p.shape.designation } : stated(p.shape);
  } else drawn = one;
  const name = shape?.designation ?? ("webIn" in drawn ? `${drawn.webIn} in ${drawn.kind.toUpperCase()}` : drawn.kind === "path" ? "section" : drawn.kind);
  const { points, closed, t, r } = pathOf(drawn);
  if (closed && points.length < 3) return { refused: `${name}: a closed path needs three corners or more.` };
  const mid = corners === "square" ? 0 : r + t / 2;
  const bent = bend(points, closed, mid, t, ARC);
  // The sizes have to work with their real bends, whichever way the properties are wanted.
  const real = corners === "square" ? bend(points, closed, r + t / 2, t, DRAWN_ARC) : bend(points, closed, mid, t, DRAWN_ARC);
  if (typeof bent === "string") return { refused: `${name}: ${bent}` };
  if (typeof real === "string") return { refused: `${name}: ${real}` };
  const developed = real.flats.reduce((v, w) => v + w, 0);
  if (developed < 10 * t) return { refused: `${name}: the sheet is under ten thicknesses wide between its bends, which is too stocky to work out as a thin section.` };
  const faces = [offset(real, t / 2), offset(real, -t / 2)] as const;
  let outline = closed ? [] : cornersOf([...faces[1], ...faces[0].toReversed()]);
  const crossing = { refused: `${name}: the sheet runs into itself. Check the lips and flanges.` };
  if (closed ? faces.some((face) => crosses(cornersOf(face))) : crosses(outline)) return crossing;
  // Only the drawing needs a corner budget. Each face keeps all path points plus the arc steps at each inner turn.
  if (outline.length > SECTION_OUTLINE_MAX_POINTS) {
    const steps = Math.floor((SECTION_OUTLINE_MAX_POINTS / 2 - points.length) / (points.length - 2));
    const drawing = bend(points, false, r + t / 2, t, DRAWN_ARC, steps);
    if (typeof drawing === "string") return { refused: `${name}: ${drawing}` };
    outline = cornersOf([...offset(drawing, -t / 2), ...offset(drawing, t / 2).toReversed()]);
    if (crosses(outline)) return crossing;
  }
  const box = boxOf([...faces[0], ...faces[1]]);

  let nodes: P[] = bent.nodes;
  const count = nodes.length;
  let strips: Strip[] = nodes.slice(1).map((_, i) => ({ a: i, b: i + 1, t }));
  if (closed) strips.push({ a: count - 1, b: 0, t });
  let whole = { x0: box.x0, x1: box.x1, y0: box.y0, y1: box.y1 };
  const notes: string[] = [];
  const pair = input.kind === "pair" ? input.arrangement : null;
  if (pair) {
    if (shape && shape.kind !== "stud" && shape.kind !== "track" && shape.kind !== "channel") return { refused: `${name}: a pair is two equal C-sections or tracks.` };
    if (drawn.kind === "c" && drawn.topFlangeIn && Math.abs(drawn.topFlangeIn - drawn.flangeIn) > 1e-9) return { refused: `${name}: a pair is worked out for C-sections with equal flanges.` };
    // Its web's back at x = 0, or its lips' outside there, and the other one turned over.
    const move = pair === "back_to_back" ? t / 2 : -(box.x1);
    const first = nodes.map((p) => ({ x: p.x + move, y: p.y }));
    // The web is the longest piece down the back.
    const back = (x: Strip) => { const [p, q] = [nodes[x.a] as P, nodes[x.b] as P]; return Math.max(Math.abs(p.x), Math.abs(q.x)) < 1e-9 ? Math.abs(p.y - q.y) : 0; };
    const web = strips.reduce((best, x, i) => (back(x) > back(strips[best] as Strip) ? i : best), 0);
    const cut = strips[web] as Strip;
    const middle = { x: ((first[cut.a] as P).x + (first[cut.b] as P).x) / 2, y: ((first[cut.a] as P).y + (first[cut.b] as P).y) / 2 };
    const each = [...first, middle];
    const M = count;
    const fanned: Strip[] = [{ a: M, b: cut.b, t }, ...strips.slice(web + 1), { a: M, b: cut.a, t }, ...strips.slice(0, web).toReversed().map((s) => ({ a: s.b, b: s.a, t }))];
    nodes = [...each, ...each.map((p) => ({ x: -p.x, y: p.y }))];
    strips = [...fanned, { a: M, b: M + count + 1, t, link: true }, ...fanned.map((s) => ({ ...s, a: s.a + count + 1, b: s.b + count + 1 }))];
    const reach = pair === "back_to_back" ? box.x1 + t / 2 : box.x1 - box.x0;
    whole = { x0: -reach, x1: reach, y0: box.y0, y1: box.y1 };
    notes.push("The two act as one only as far as their screws or welds make them. S100 I1.2 lengthens the slenderness for the gaps between fasteners. The checks here count joint action in columns only.");
    if (pair === "back_to_back") notes.push("J and Cw take the webs as joined along their middle only. Webs fused over their height would give more. struct.cfs_built_up_column takes square corners and counts 2 to 9% more Cw than this, which can raise its strength where its twist bracing is farther apart than its weak-axis bracing.");
    if (pair === "toe_to_toe") notes.push("No warping constant, and twist is resisted as by two open sections: flanges fastened at points don't make a tube.");
  }
  const { center, ...found } = integrate(nodes, strips, closed);
  const top = Math.max(whole.y1 - center.y, center.y - whole.y0);
  const wide = Math.max(whole.x1 - center.x, center.x - whole.x0);
  const properties: CfsSectionProperties = {
    ...found, ...(pair === "toe_to_toe" ? { cwIn6: null } : {}),
    sxIn3: found.ixIn4 / top, syIn3: found.iyIn4 / wide, centroidIn: { x: center.x - whole.x0, y: center.y - whole.y0 },
  };
  return {
    kind: input.kind, name: pair ? `2 x ${name}, ${pair.replaceAll("_", " ")}` : name, thicknessIn: t, boxIn: { width: whole.x1 - whole.x0, depth: whole.y1 - whole.y0 },
    symmetry: symmetryOf(nodes, center, properties.axisDeg), properties,
    flats: real.flats.map((widthIn) => ({ widthIn, overThickness: widthIn / t })),
    outline: closed || pair ? null : outline.map((p) => ({ x: p.x - box.x0, y: p.y - box.y0 })),
    checks: pair ? "Pairs have their own checks: struct.cfs_built_up_column and struct.cfs_header. They work out their own properties."
      : shape?.kind === "stud" ? "struct.cfs_member and the wall, floor and roof checks, which take square corners for warping and the shear center."
      : shape?.kind === "track" ? "struct.cfs_track, and struct.cfs_header as a part." : NO_CHECK,
    notes,
  };
}
