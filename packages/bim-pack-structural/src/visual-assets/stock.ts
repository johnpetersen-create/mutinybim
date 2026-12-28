// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "@permitzip/bim-kernel";
import { STRUCTURAL_MATERIAL } from "../materials";
import { circle, frame, grain, inFrame, layers, neg, nest, plain, rect, strands, vadd, type Frame, type Paint, type Sculpture, type Tiling, type V3 } from "./sculpt";

/** What structural pieces are made of and how each is cut, bent, cast and fastened, for display meshes only. */

// A Realistic view lays a finish's picture over the paint. Only long sawn faces take one: a picture of plain grain
// would hide the layers, strands, glue lines and end grain that tell the other woods apart.
const wood = (name: string, finish: string | null, roughness: number, ...colors: string[]): Paint[] => colors.map((color, i) => ({ name: `${name}_${i + 1}`, color, roughness, metalness: 0, ...(finish ? { finish } : {}) }));
const F = STRUCTURAL_MATERIAL;

const SAWN = wood("sawn_lumber", F.framingLumber, 0.82, "#dcc293", "#d5b885", "#cfae7a", "#e0c99e", "#c8a46e");
const SAWN_END = wood("sawn_end", null, 0.9, "#c9a874", "#bb9660", "#d2b484");
const TREATED = wood("treated_lumber", null, 0.86, "#aba377", "#a0986c", "#b3ab82", "#989063");
const VENEER = wood("veneer_face", null, 0.7, "#cda878", "#c8a272", "#d2af80");
const VENEER_EDGE = wood("veneer_edge", null, 0.78, "#d9b680", "#a87a45", "#cda56b", "#b98a53");
const PSL = wood("parallel_strand", null, 0.72, "#ba8550", "#a87243", "#c9975f", "#96643a", "#b27b48");
const LSL = wood("laminated_strand", null, 0.74, "#d2b17d", "#c49e67", "#dcc092", "#b8905a");
const OSB = wood("strand_board", null, 0.8, "#d2b684", "#c9ab78", "#d9c092", "#c0a06d", "#d5ba8a");
const LAM = wood("lamination", null, 0.62, "#c4945e", "#b7864f", "#cda06b", "#be8d57");
const GLUE: Paint = { name: "glue_line", color: "#7d5733", roughness: 0.6, metalness: 0 };
const PLYWOOD = wood("plywood_edge", null, 0.85, "#c9a56e", "#9c7646");

export const GALVANIZED: Paint = { name: "galvanized_sheet", color: "#b4bbc0", roughness: 0.46, metalness: 0.55, finish: F.connectorPlate };
export const ZINC: Paint = { name: "zinc_fastener", color: "#8f969b", roughness: 0.4, metalness: 0.6, finish: F.connectorPlate };
export const NAIL: Paint = { name: "nail_head", color: "#7d8387", roughness: 0.42, metalness: 0.6 };
export const STEEL: Paint = { name: "rolled_steel", color: "#6b737a", roughness: 0.56, metalness: 0.5, finish: F.steelA992 };
export const STEEL_CUT: Paint = { name: "steel_cut_edge", color: "#8b9399", roughness: 0.4, metalness: 0.6, finish: F.steelA992 };
export const PRIMED: Paint = { name: "primed_steel", color: "#7c4238", roughness: 0.68, metalness: 0.15, finish: F.steelPrimer };
export const WELD: Paint = { name: "weld_bead", color: "#575d62", roughness: 0.62, metalness: 0.5 };
export const REBAR: Paint = { name: "reinforcing_bar", color: "#735245", roughness: 0.8, metalness: 0.3 };
export const GROUT: Paint = { name: "grout_bed", color: "#96948e", roughness: 0.92, metalness: 0 };
export const SEAL: Paint = { name: "sill_seal", color: "#8fa3ae", roughness: 0.95, metalness: 0 };
const CONCRETE: readonly Paint[] = ["#b7b4ac", "#b3b0a8", "#bab7af"].map((color, i) => ({ name: `cast_concrete_${i + 1}`, color, roughness: 0.93, metalness: 0, finish: F.castConcrete }));
const CAST_LINE: Paint = { name: "form_joint", color: "#a19e96", roughness: 0.95, metalness: 0 };

/** The faces of a length of stock: its wide side, its narrow side, and its cut end. Each is drawn with x along the piece (an end's x along its depth). */
export interface Stock {
  readonly face: (seed: number) => Tiling;
  readonly edge: (seed: number) => Tiling;
  readonly end: (seed: number) => Tiling;
  /** The eased corner between them. */
  readonly arris: Paint;
}

const first = (paints: readonly Paint[]): Paint => paints[0] ?? SEAL;
const sawnOf = (paints: readonly Paint[], end: readonly Paint[]): Stock => ({ face: (s) => grain(paints, s, 17), edge: (s) => grain(paints, s + 7, 10), end: (s) => grain(end, s, 8), arris: first(paints) });
export const sawn = sawnOf(SAWN, SAWN_END);
export const treated = sawnOf(TREATED, TREATED);
/** Veneers laid flat: broad figure on the wide side, thin alternating layers on the edges and ends. */
export const lvl: Stock = { face: (s) => grain(VENEER, s, 42), edge: () => layers(VENEER_EDGE, 3.6), end: () => layers(VENEER_EDGE, 3.6), arris: first(VENEER) };
/** Long strands bonded side by side, seen the same from every side and as a mosaic on the end. */
export const psl: Stock = { face: (s) => strands(PSL, s, 13, 420), edge: (s) => strands(PSL, s + 3, 12, 420), end: (s) => strands(PSL, s + 5, 10, 16), arris: first(PSL) };
/** Short flakes pressed flat: patches on the wide side, fine layers on the edge. */
export const lsl: Stock = { face: (s) => strands(LSL, s, 24, 150), edge: (s) => strands(LSL, s + 3, 6, 130), end: (s) => strands(LSL, s + 5, 6, 40), arris: first(LSL) };
export const osb: Stock = { face: (s) => strands(OSB, s, 27, 95), edge: (s) => strands(OSB, s + 3, 5, 80), end: (s) => strands(OSB, s + 5, 5, 40), arris: first(OSB) };
export const plywood: Stock = { face: (s) => grain(VENEER, s, 45), edge: () => layers(PLYWOOD, 2.6), end: () => layers(PLYWOOD, 2.6), arris: first(PLYWOOD) };
/** Laminations stacked through the depth with a dark glue line between. */
export const glulam: Stock = {
  face: () => layers(LAM, 38.1, "y", { paint: GLUE, mm: 1.4 }),
  edge: (s) => grain(LAM, s, 22),
  end: () => layers(LAM, 38.1, "x", { paint: GLUE, mm: 1.4 }),
  arris: first(LAM),
};

type Cut = (y: number, z: number) => number;

/**
 * A length of stock: its cross-section (y through its depth, z through its thickness) pushed along the frame's x. Each
 * end is where a cut puts it, so an end can be square, plumb on a slope, or cheeked both ways (`split` at the middle).
 */
export function stick(s: Sculpture, stock: Stock, f: Frame, section: readonly Vec2[], x0: number | Cut, x1: number | Cut, seed: number, split = false): void {
  const from: Cut = typeof x0 === "number" ? () => x0 : x0, to: Cut = typeof x1 === "number" ? () => x1 : x1;
  const n = section.length;
  section.forEach((a, i) => {
    const b = section[(i + 1) % n] ?? a;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l < 0.01) return;
    const d: V3 = [0, (b.x - a.x) / l, (b.y - a.y) / l];
    const side = nest(f, frame([0, b.x, b.y], [1, 0, 0], neg(d)));
    const ring = [{ x: from(b.x, b.y), y: 0 }, { x: to(b.x, b.y), y: 0 }, { x: to(a.x, a.y), y: l }, { x: from(a.x, a.y), y: l }];
    s.tiled(l < 9 ? plain(stock.arris) : Math.abs(d[1]) >= Math.abs(d[2]) ? stock.face(seed + i) : stock.edge(seed + i), ring, side);
  });
  const square = typeof x0 === "number" && typeof x1 === "number";
  if (square) {
    s.tiled(stock.end(seed), section, nest(f, frame([to(0, 0), 0, 0], [0, 1, 0], [0, 0, 1])));
    s.tiled(stock.end(seed + 1), section.map((p) => ({ x: p.x, y: -p.y })), nest(f, frame([from(0, 0), 0, 0], [0, 1, 0], [0, 0, -1])));
    return;
  }
  const halves = split ? [section.filter((p) => p.y >= -1e-6), section.filter((p) => p.y <= 1e-6)] : [section];
  for (const half of halves) for (const [cut, out] of [[to, true], [from, false]] as const) {
    const pts = (out ? half : [...half].reverse()).map((p) => inFrame(f, [cut(p.x, p.y), p.x, p.y]));
    const [a, b, c] = pts;
    if (!a || !b || !c) continue;
    const u: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], last = pts[pts.length - 1] ?? c;
    const v: V3 = [last[0] - a[0], last[1] - a[1], last[2] - a[2]];
    const m: V3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const k = Math.hypot(...m) || 1;
    s.face(stock.arris, pts, [m[0] / k, m[1] / k, m[2] / k]);
  }
}

/** A rectangular section with its corners eased, depth from 0 up and centred on its thickness. */
export function eased(depth: number, thickness: number, ease = 2.5): Vec2[] {
  const h = thickness / 2, e = Math.min(ease, depth / 5, thickness / 5);
  return [{ x: e, y: -h }, { x: depth - e, y: -h }, { x: depth, y: -h + e }, { x: depth, y: h - e }, { x: depth - e, y: h }, { x: e, y: h }, { x: 0, y: h - e }, { x: 0, y: -h + e }];
}

/** A flat piece cut to an outline in its frame's x and y (`parts` tile it when it isn't convex), `z0` to `z1` thick. */
export function sawnTo(s: Sculpture, stock: Stock, f: Frame, outline: readonly Vec2[], z0: number, z1: number, seed: number, parts: readonly (readonly Vec2[])[] = [outline], along: V3 = [1, 0, 0]): void {
  // The faces are tiled in a frame turned to the way the grain runs.
  const [c, d] = [along[0], along[1]];
  const turn = (p: Vec2): Vec2 => ({ x: p.x * c + p.y * d, y: -p.x * d + p.y * c });
  const top = nest(f, frame([0, 0, z1], [c, d, 0], [-d, c, 0])), bottom = nest(f, frame([0, 0, z0], [c, d, 0], [d, -c, 0]));
  parts.forEach((part, i) => {
    const ring = part.map(turn);
    s.tiled(stock.face(seed + i), ring, top);
    s.tiled(stock.face(seed + 11 + i), ring.map((p) => ({ x: p.x, y: -p.y })), bottom);
  });
  const area = outline.reduce((t, p, i) => { const q = outline[(i + 1) % outline.length] ?? p; return t + p.x * q.y - q.x * p.y; }, 0);
  const ring = area < 0 ? [...outline].reverse() : outline;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length] ?? a;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l < 0.01) return;
    const e: V3 = [(b.x - a.x) / l, (b.y - a.y) / l, 0];
    const runs = Math.abs(e[0] * c + e[1] * d) > 0.8;
    s.tiled(runs ? stock.edge(seed + i) : stock.end(seed + i), rect(0, 0, l, z1 - z0), nest(f, frame([a.x, a.y, z0], e, [0, 0, 1])));
  });
}

/** A horizontal length along x, centred on y, its underside at z. */
export function board(s: Sculpture, stock: Stock, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, seed: number): void {
  stick(s, stock, frame([0, (y0 + y1) / 2, z0], [1, 0, 0], [0, 0, 1]), eased(z1 - z0, y1 - y0), x0, x1, seed);
}
/** An upright length: its wide side runs along y (or x when `wide` is "x"). */
export function upright(s: Sculpture, stock: Stock, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, seed: number, wide: "x" | "y" = "y", ease?: number): void {
  const f = wide === "y" ? frame([(x0 + x1) / 2, y0, 0], [0, 0, 1], [0, 1, 0]) : frame([x0, (y0 + y1) / 2, 0], [0, 0, 1], [1, 0, 0]);
  stick(s, stock, f, wide === "y" ? eased(y1 - y0, x1 - x0, ease) : eased(x1 - x0, y1 - y0, ease), z0, z1, seed);
}

// ---------------------------------------------------------------- fasteners

/** Which way a surface looks, as the frame a head stands on. */
export const facing = (at: V3, toward: "+x" | "-x" | "+y" | "-y" | "+z" | "-z"): Frame => {
  switch (toward) {
    case "+x": return frame(at, [0, 1, 0], [0, 0, 1]);
    case "-x": return frame(at, [0, -1, 0], [0, 0, 1]);
    case "+y": return frame(at, [-1, 0, 0], [0, 0, 1]);
    case "-y": return frame(at, [1, 0, 0], [0, 0, 1]);
    case "+z": return frame(at, [1, 0, 0], [0, 1, 0]);
    case "-z": return frame(at, [1, 0, 0], [0, -1, 0]);
  }
};
export const nail = (s: Sculpture, at: V3, toward: Parameters<typeof facing>[1], r = 4): void => s.dome(NAIL, facing(at, toward), 0, 0, r, 1.3);
/** A hex nut or bolt head, its outer corners turned down. */
export function hex(s: Sculpture, f: Frame, d: number, z0: number, height: number): void {
  s.prism(ZINC, circle(0, 0, d * 0.87, 6), f, z0, z0 + height * 0.86);
  s.lathe(ZINC, f, [[d * 0.78, z0 + height * 0.86], [d * 0.7, z0 + height]], 12);
}
export const washer = (s: Sculpture, f: Frame, d: number, z0: number, t = 3): void => s.lathe(ZINC, f, [[d * 1.12, z0], [d * 1.12, z0 + t]], 16);
/** A bolt head on its washer. */
export function boltHead(s: Sculpture, f: Frame, d: number): void {
  washer(s, f, d, 0);
  hex(s, f, d, 3, d * 0.64);
}
/** A rod's thread: ridges at a coarse pitch, close enough to read as a thread and no finer. */
export function thread(s: Sculpture, f: Frame, d: number, z0: number, z1: number): void {
  const n = Math.max(2, Math.min(18, Math.round((z1 - z0) / Math.max(4, d * 0.24))));
  const step = (z1 - z0) / n;
  s.lathe(ZINC, f, [[d * 0.44, z0], ...Array.from({ length: n }, (_, i): [number, number][] => [[d * 0.5, z0 + (i + 0.5) * step], [d * 0.44, z0 + (i + 1) * step]]).flat()], 10);
}
/** The end of an anchor over a surface: plate washer or round washer, nut, and thread standing past it. */
export function nutOn(s: Sculpture, f: Frame, d: number, projection: number): void {
  washer(s, f, d, 0);
  hex(s, f, d, 3, d * 0.86);
  thread(s, f, d, 3 + d * 0.86, Math.max(projection, 3 + d * 0.86 + 6));
}

// ---------------------------------------------------------------- sheet steel

/** Holes and nail heads on a grid, turn about: a hanger partly nailed shows both. */
export interface Nailing {
  readonly holes: Vec2[][];
  readonly heads: Vec2[];
}
export function nailing(points: readonly Vec2[], r = 2.6, every = 2): Nailing {
  return { holes: points.filter((_, i) => i % every !== 0).map((p) => circle(p.x, p.y, r, 8)), heads: points.filter((_, i) => i % every === 0) };
}
/** A flat sheet with its nailing, heads on its +z side. */
export function sheet(s: Sculpture, paint: Paint, f: Frame, outline: readonly Vec2[], t: number, at: Nailing = { holes: [], heads: [] }): void {
  s.prism(paint, outline, f, 0, t, at.holes);
  for (const p of at.heads) s.dome(NAIL, { ...f, at: inFrame(f, [0, 0, t]) }, p.x, p.y, 4, 1.4);
}
/** A sheet bent along a path in its frame's x and y, `t` thick to the left of the path, pushed z0 to z1. */
export function bent(s: Sculpture, paint: Paint, f: Frame, path: readonly Vec2[], t: number, z0: number, z1: number): void {
  const side = path.map((p, i) => {
    const a = path[i - 1] ?? p, b = path[i + 1] ?? p;
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: p.x - ((b.y - a.y) / l) * t, y: p.y + ((b.x - a.x) / l) * t };
  });
  s.prism(paint, [...path, ...side.reverse()], f, z0, z1);
}
/** A path with each corner rounded to radius `r`, as sheet is bent. */
export function fillet(points: readonly Vec2[], r: number, n = 4): Vec2[] {
  const out: Vec2[] = [];
  points.forEach((p, i) => {
    const a = points[i - 1], b = points[i + 1];
    if (!a || !b) { out.push(p); return; }
    const [la, lb] = [Math.hypot(p.x - a.x, p.y - a.y), Math.hypot(b.x - p.x, b.y - p.y)];
    const d = Math.min(r, la / 2, lb / 2);
    const from = { x: p.x + ((a.x - p.x) / la) * d, y: p.y + ((a.y - p.y) / la) * d }, to = { x: p.x + ((b.x - p.x) / lb) * d, y: p.y + ((b.y - p.y) / lb) * d };
    for (let k = 0; k <= n; k++) {
      const u = k / n, v = 1 - u;
      out.push({ x: v * v * from.x + 2 * u * v * p.x + u * u * to.x, y: v * v * from.y + 2 * u * v * p.y + u * u * to.y });
    }
  });
  return out;
}
/** An arc's points from one bearing to another, degrees. */
export const arc = (cx: number, cy: number, r: number, from: number, to: number, n = 5): Vec2[] =>
  Array.from({ length: n + 1 }, (_, i) => { const a = ((from + ((to - from) * i) / n) * Math.PI) / 180; return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }; });

// ---------------------------------------------------------------- concrete

const cast = (seed: number): Tiling => strands(CONCRETE, seed, 420, 900, 40);
/** A cast block with its upper and upright corners chamfered, `joints` across x where form panels met. */
export function castBlock(s: Sculpture, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, seed: number, chamfer = 12, panelMm = 0): void {
  const c = Math.min(chamfer, (x1 - x0) / 6, (y1 - y0) / 6, (z1 - z0) / 6);
  const plan = [{ x: x0 + c, y: y0 }, { x: x1 - c, y: y0 }, { x: x1, y: y0 + c }, { x: x1, y: y1 - c }, { x: x1 - c, y: y1 }, { x: x0 + c, y: y1 }, { x: x0, y: y1 - c }, { x: x0, y: y0 + c }];
  const paint = CONCRETE[0] ?? GROUT;
  const joint = (ring: readonly Vec2[], f: Frame, k: number) => {
    const long = Math.max(...ring.map((p) => p.x)) - Math.min(...ring.map((p) => p.x));
    if (panelMm > 0 && long > panelMm * 1.2) s.tiled(layers(CONCRETE, panelMm, "x", { paint: CAST_LINE, mm: 4 }), ring, f);
    else s.tiled(cast(seed + k), ring, f);
  };
  plan.forEach((a, i) => {
    const b = plan[(i + 1) % plan.length] ?? a;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    const f = frame([a.x, a.y, z0], [(b.x - a.x) / l, (b.y - a.y) / l, 0], [0, 0, 1]);
    if (l < chamfer * 2) s.tiled(plain(paint), rect(0, 0, l, z1 - z0 - c), f);
    else joint(rect(0, 0, l, z1 - z0 - c), f, i);
    // The chamfer round the top.
    const m = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    const inward = (p: Vec2): V3 => [p.x + Math.sign(m.x - p.x) * c, p.y + Math.sign(m.y - p.y) * c, z1];
    const n = vadd([0, 0, 0.7], f.z, 0.7);
    s.face(paint, [[a.x, a.y, z1 - c], [b.x, b.y, z1 - c], inward(b), inward(a)], n);
  });
  const top = plan.map((p) => ({ x: p.x + Math.sign((x0 + x1) / 2 - p.x) * c, y: p.y + Math.sign((y0 + y1) / 2 - p.y) * c }));
  s.tiled(cast(seed + 20), top, frame([0, 0, z1]));
  s.face(paint, [...plan].reverse().map((p): V3 => [p.x, p.y, z0]), [0, 0, -1]);
}
