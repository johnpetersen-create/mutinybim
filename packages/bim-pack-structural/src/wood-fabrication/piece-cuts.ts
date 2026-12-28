// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "@permitzip/bim-kernel";
import type { FloorMember } from "../wood-floor/floor-framing-members";
import type { FramingMember } from "../wood-framing/wall-framing-members";
import type { RoofMember, RoofPlane } from "../wood-roof/roof-framing-members";

/**
 * The cuts on one stick of framing, from where it stands and what it meets.
 *
 * A piece has its own axes, in mm: `s` along it from its low or first end, `h`
 * across its wide face with its top edge at 0 and the rest below, and `t`
 * through its thickness from the middle. Each end is cut by one plane, or two
 * for a hip's tail. Everything else here (saw angles, long and short points,
 * the stick it is cut from) comes from those planes, so no angle is typed.
 */
const DEG = 180 / Math.PI;
const EPS = 1e-6;

/** A cut plane in the piece's axes: a point on it, and its normal. */
export interface CutPlane { readonly s: number; readonly h: number; readonly t: number; readonly ns: number; readonly nh: number; readonly nt: number }
export type EndKind = "square" | "plumb" | "cheek" | "double_cheek" | "on_plate" | "angled";
export interface PieceEnd {
  readonly kind: EndKind;
  /** What it is cut to, by its name in the framing. */
  readonly to: string | null;
  readonly planes: readonly CutPlane[];
  /** The line marked across the wide face, off square, degrees. */
  readonly faceDeg: number;
  /** The saw's tilt with its shoe on that face, degrees. Both, for a double cheek. */
  readonly tiltDeg: number;
}
/** A seat cut in the bottom edge: a level cut `seatMm` long and a plumb cut `heelMm` high. */
export interface PieceSeat {
  readonly on: string;
  /** Along the bottom edge from the piece's first end to the plumb cut. */
  readonly atMm: number;
  readonly seatMm: number;
  readonly heelMm: number;
  /** What is left over the seat, plumb and square to the piece. */
  readonly overPlumbMm: number;
  readonly overSquareMm: number;
}
export interface PieceCuts {
  readonly widthMm: number;
  readonly depthMm: number;
  /** Tip to tip: the longest measure along any of its four edges, cut ends included. */
  readonly longMm: number;
  /** The least length its top edge has, along the middle of the thickness. */
  readonly topMm: number;
  /** The shortest square-ended stick it can be cut from. */
  readonly stickMm: number;
  readonly ends: readonly [PieceEnd, PieceEnd];
  readonly seats: readonly PieceSeat[];
  /** Its side, corners in (s, h), with its seats. */
  readonly side: readonly Vec2[];
  /** Its top edge, corners in (s, t). */
  readonly edge: readonly Vec2[];
  /** A hip's top edge stands above the two roofs beside it by `dropMm` at its corners: bevel each side by `deg`, or set the hip down by `dropMm`. */
  readonly backing?: { readonly deg: readonly number[]; readonly dropMm: number };
  /** What these cuts leave to the framer, in words. */
  readonly open: readonly string[];
}

type V3 = readonly [number, number, number];
const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.y * b.y;
const cross = (a: Vec2, b: Vec2) => a.x * b.y - a.y * b.x;
const unit = (a: Vec2): Vec2 => { const l = Math.hypot(a.x, a.y) || 1; return { x: a.x / l, y: a.y / l }; };

/** Where the plane crosses the edge at (h, t). */
const sAt = (p: CutPlane, h: number, t: number) => p.s - (p.nh * (h - p.h) + p.nt * (t - p.t)) / p.ns;
/** Of an end cut by two planes, the piece is what both leave: the later at its first end, the earlier at its last. */
const endAt = (planes: readonly CutPlane[], first: boolean, h: number, t: number) => { const s = planes.map((p) => sAt(p, h, t)); return first ? Math.max(...s) : Math.min(...s); };

const square = (s: number): CutPlane => ({ s, h: 0, t: 0, ns: 1, nh: 0, nt: 0 });
function endOf(kind: EndKind, to: string | null, planes: readonly CutPlane[]): PieceEnd {
  const [p] = planes;
  if (!p) return { kind: "square", to, planes: [square(0)], faceDeg: 0, tiltDeg: 0 };
  const n = Math.hypot(p.ns, p.nh, p.nt);
  const faceDeg = Math.abs(Math.atan(p.nh / p.ns)) * DEG;
  const tiltDeg = Math.asin(Math.min(1, Math.abs(p.nt) / n)) * DEG;
  return { kind: kind !== "square" && faceDeg < 0.05 && tiltDeg < 0.05 ? "square" : kind, to, planes, faceDeg, tiltDeg };
}

function made(x: { readonly widthMm: number; readonly depthMm: number; readonly ends: readonly [PieceEnd, PieceEnd]; readonly seats?: readonly PieceSeat[]; readonly notches?: readonly (readonly Vec2[])[]; readonly backing?: PieceCuts["backing"]; readonly open?: readonly string[] }): PieceCuts {
  const { widthMm: w, depthMm: d, ends } = x;
  const at = (i: 0 | 1, h: number, t: number) => endAt(ends[i].planes, i === 0, h, t);
  // Two planes can meet inside the thickness, so its middle is looked at with its corners.
  const edges = [0, -d].flatMap((h) => [-w / 2, 0, w / 2].map((t) => [at(0, h, t), at(1, h, t)] as const));
  const lo = Math.min(...edges.map((e) => e[0]));
  const hi = Math.max(...edges.map((e) => e[1]));
  // The outline of the side is the farthest the piece reaches at the top and at the bottom.
  const reach = (h: number) => [Math.min(...[-w / 2, 0, w / 2].map((t) => at(0, h, t))), Math.max(...[-w / 2, 0, w / 2].map((t) => at(1, h, t)))] as const;
  const [top, bottom] = [reach(0), reach(-d)];
  return {
    widthMm: w, depthMm: d, ends, seats: x.seats ?? [], open: x.open ?? [], ...(x.backing ? { backing: x.backing } : {}),
    longMm: Math.max(...edges.map((e) => e[1] - e[0])), topMm: at(1, 0, 0) - at(0, 0, 0), stickMm: hi - lo,
    side: [{ x: bottom[0], y: -d }, ...(x.notches ?? []).flat(), { x: bottom[1], y: -d }, { x: top[1], y: 0 }, { x: top[0], y: 0 }],
    edge: [...[-w / 2, 0, w / 2].map((t) => ({ x: at(1, 0, t), y: t })), ...[w / 2, 0, -w / 2].map((t) => ({ x: at(0, 0, t), y: t }))],
  };
}

const vertical = (s: number, theta: number, across: Vec2, dir: Vec2, side: Vec2): CutPlane => {
  // An upright plane with plan normal `across`, in the axes of a piece that runs along `dir` at `theta`.
  const [along, off] = [dot(across, dir), dot(across, side)];
  return { s, h: 0, t: 0, ns: along * Math.cos(theta), nh: -along * Math.sin(theta), nt: off };
};

export interface RoofPieceContext {
  /** The set's members, by key: what an end meets. */
  readonly members: ReadonlyMap<string, RoofMember>;
  /** The roof planes, for the sides of a hip. */
  readonly planes: readonly { readonly id: string; readonly outline: readonly Vec2[]; readonly plane: RoofPlane }[];
}
const LINES = new Set(["hip_rafter", "valley_rafter", "ridge_board", "ridge_beam"]);

/** The line a hip, valley or ridge runs on, by the name a member's end gives it: a ridge beam is in pieces named after it. */
function lineOf(ctx: RoofPieceContext, id: string): { readonly role: string; readonly a: Vec2; readonly dir: Vec2; readonly halfMm: number } | null {
  const m = ctx.members.get(id) ?? [...ctx.members.values()].find((x) => LINES.has(x.role) && x.key.startsWith(`${id}-`));
  return m && LINES.has(m.role) ? { role: m.role, a: m.a, dir: unit(sub(m.b, m.a)), halfMm: m.widthMm / 2 } : null;
}

function planesBeside(ctx: RoofPieceContext, m: RoofMember): readonly RoofPlane[] {
  const dir = unit(sub(m.b, m.a));
  const mid = { x: (m.a.x + m.b.x) / 2, y: (m.a.y + m.b.y) / 2 };
  return ctx.planes.filter((f) => f.outline.some((p, i) => {
    const q = f.outline[(i + 1) % f.outline.length];
    if (!q) return false;
    const e = unit(sub(q, p));
    const s = dot(sub(mid, p), e);
    return Math.abs(cross(e, dir)) < 0.01 && Math.abs(cross(e, sub(mid, p))) < 5 && s > 0 && s < Math.hypot(q.x - p.x, q.y - p.y);
  })).map((f) => f.plane);
}

export function roofPieceCuts(m: RoofMember, ctx: RoofPieceContext): PieceCuts {
  const open: string[] = [];
  if (m.role === "post" || Math.hypot(m.b.x - m.a.x, m.b.y - m.a.y) < EPS) return made({ widthMm: m.widthMm, depthMm: m.depthMm, ends: [endOf("square", null, [square(0)]), endOf("square", null, [square(m.lengthMm)])] });
  const dir = unit(sub(m.b, m.a));
  const side = { x: -dir.y, y: dir.x };
  const run = Math.hypot(m.b.x - m.a.x, m.b.y - m.a.y);
  const theta = Math.atan(m.slope);
  const cos = Math.cos(theta);
  const w = m.assembly && LINES.has(m.role) ? m.widthMm / Math.max(1, Number(/^(\d+)-/.exec(m.assembly)?.[1] ?? 1)) : m.widthMm;
  const plumb = (at: number, to: string | null) => endOf("plumb", to, [vertical(at / cos, theta, dir, dir, side)]);

  const end = (i: 0 | 1): PieceEnd => {
    const at = i === 0 ? 0 : run;
    const to = m.bearsOn?.[i] ?? null;
    const line = to ? lineOf(ctx, to) : null;
    const corner = i === 0 && m.role === "hip_rafter" ? planesBeside(ctx, m) : [];
    const [f, g] = corner;
    // A hip's tail is cut to the two eaves that meet at its corner.
    if (f && g && Math.abs(cross(unit(f.rise), unit(g.rise))) > 0.05) return endOf("double_cheek", null, [f, g].map((p) => vertical(0, theta, unit(p.rise), dir, side)));
    if (line && (m.role === "jack_rafter" || m.role === "tail_rafter" || m.role === "rafter" || m.role === "hip_rafter" || m.role === "valley_rafter")) {
      const across = { x: -line.dir.y, y: line.dir.x };
      const k = dot(across, dir);
      if (Math.abs(k) > 0.05) {
        // A ridge's face passes through the end's centre. A hip or valley's face is half its width off its own line, on this piece's side.
        const ridge = line.role.startsWith("ridge");
        const from = dot(sub(m.a, line.a), across);
        const near = Math.sign(dot(sub({ x: (m.a.x + m.b.x) / 2, y: (m.a.y + m.b.y) / 2 }, line.a), across)) || 1;
        const s = ridge ? at : (near * line.halfMm - from) / k;
        const e = endOf(Math.abs(Math.abs(k) - 1) < 1e-6 ? "plumb" : "cheek", to, [vertical(s / cos, theta, across, dir, side)]);
        if (ridge && m.role === "hip_rafter" && [...ctx.members.values()].some((o) => o.key !== m.key && o.role === "hip_rafter" && Math.hypot(o.b.x - m.b.x, o.b.y - m.b.y) < 4 * m.widthMm)) open.push("Two hips meet at the ridge's end: cut the second cheek to the hip or rafter beside it.");
        return e;
      }
    }
    const plate = to ? ctx.members.get(to) : undefined;
    if (i === 0 && plate?.role === "valley_plate") {
      const r = plate.top.rise;
      const n: V3 = [-r.x, -r.y, 1];
      const [x, h, t]: [V3, V3, V3] = [[dir.x * cos, dir.y * cos, Math.sin(theta)], [-dir.x * Math.sin(theta), -dir.y * Math.sin(theta), cos], [side.x, side.y, 0]];
      // Where the rafter's top corner stands over the plate it is cut to the plate's slope, from the corner down.
      return endOf("on_plate", to, [{ s: 0, h: 0, t: 0, ns: dot3(n, x), nh: dot3(n, h), nt: dot3(n, t) }]);
    }
    if (i === 1 && !to && (m.role === "jack_rafter" || m.role === "hip_rafter" || m.role === "valley_rafter")) open.push("What its upper end meets isn't found: its cut there is drawn plumb and square. Give the roof its supports.");
    if (to === "apex") open.push("The hips meet at a point: cut the cheeks there to each other.");
    return plumb(at, to);
  };
  const ends: [PieceEnd, PieceEnd] = [end(0), end(1)];
  if (m.role === "valley_plate") open.push("Trim its ends to the ridge and the eave when it is laid.");

  // The bottom edge is one drop below the top, plumb: a point `x` along the plan is at x/cos - depth*tan(theta) along the piece.
  const bottomAt = (x: number) => x / cos - m.depthMm * Math.tan(theta);
  const lean = Math.sin(theta);
  const notches: Vec2[][] = [];
  const seats: PieceSeat[] = [];
  // A hip over a corner sits on both walls in one cut.
  const bearings: { on: string; atMm: number; seatMm: number; heelMm: number }[] = [];
  for (const b of [...(m.seats ?? [])].sort((x, y) => x.atMm - y.atMm)) {
    const last = bearings[bearings.length - 1];
    if (!last || b.atMm > last.atMm + last.seatMm - 1) { bearings.push({ ...b }); continue; }
    last.on = `${last.on} and ${b.on}`;
    last.seatMm = Math.max(last.seatMm, b.atMm + b.seatMm - last.atMm);
    last.heelMm = Math.max(last.heelMm, b.heelMm);
  }
  if (m.role === "hip_rafter" && bearings.length) open.push("Its heel stands over a corner of the walls: cut it to the corner, or clip the plates.");
  for (const b of bearings) {
    const heel = Math.min(b.heelMm, m.dropMm);
    if (heel < 0.5) continue;
    const start = bottomAt(b.atMm);
    // Up a plumb line by `heel`, along a level line by the seat, and down plumb again where the seat stops short of the bottom edge.
    const rise = (s: number, up: number): Vec2 => ({ x: s + up * lean, y: -m.depthMm + up * cos });
    const inner = heel - b.seatMm * m.slope;
    const ring = [rise(start, 0), rise(start, heel), { x: start + heel * lean + b.seatMm * cos, y: -m.depthMm + heel * cos - b.seatMm * lean }];
    if (inner > 0.5) ring.push(rise(bottomAt(b.atMm + b.seatMm), 0));
    notches.push(ring);
    seats.push({ on: b.on, atMm: start - (endAt(ends[0].planes, true, -m.depthMm, 0)), seatMm: b.seatMm, heelMm: heel, overPlumbMm: m.dropMm - heel, overSquareMm: (m.dropMm - heel) * cos });
  }

  const beside = m.role === "hip_rafter" ? planesBeside(ctx, m) : [];
  const n: V3 = [-m.slope * dir.x, -m.slope * dir.y, 1];
  const backing = beside.length ? {
    deg: beside.map((p) => { const f: V3 = [-p.rise.x, -p.rise.y, 1]; return Math.acos(Math.min(1, dot3(n, f) / (Math.hypot(...n) * Math.hypot(...f)))) * DEG; }),
    dropMm: Math.max(...beside.map((p) => (Math.abs(dot(p.rise, side)) * m.widthMm) / 2)),
  } : undefined;
  if (backing && backing.dropMm > 0.5) open.push("Bevel the hip's top edge to the two roofs, or set it down by the drop given.");
  return made({ widthMm: w, depthMm: m.depthMm, ends, seats, notches, open, ...(backing && backing.dropMm > 0.5 ? { backing } : {}) });
}

export function floorPieceCuts(m: FloorMember): PieceCuts {
  const depth = m.z1 - m.z0;
  if (!m.corners) {
    const along = Math.abs(m.u1 - m.u0 - m.lengthMm) <= Math.abs(m.v1 - m.v0 - m.lengthMm);
    return made({ widthMm: along ? m.v1 - m.v0 : m.u1 - m.u0, depthMm: depth, ends: [endOf("square", m.bearsOn?.[0] ?? null, [square(0)]), endOf("square", m.bearsOn?.[1] ?? null, [square(m.lengthMm)])] });
  }
  // Its corners: low end, high end and back. The piece runs along its longer pair of sides.
  let [p, q, r, s] = m.corners;
  if (Math.hypot(q.x - p.x, q.y - p.y) < Math.hypot(r.x - q.x, r.y - q.y)) [p, q, r, s] = [q, r, s, p];
  const dir = unit({ x: q.x - p.x + (r.x - s.x), y: q.y - p.y + (r.y - s.y) });
  const side = { x: -dir.y, y: dir.x };
  const o = { x: (p.x + s.x) / 2, y: (p.y + s.y) / 2 };
  const w = Math.abs(dot(sub(s, p), side) + dot(sub(r, q), side)) / 2;
  const plane = (a: Vec2, b: Vec2): CutPlane => { const e = sub(b, a); const n = { x: e.y, y: -e.x }; const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; return { s: dot(sub(mid, o), dir), h: 0, t: 0, ns: dot(n, dir), nh: 0, nt: dot(n, side) }; };
  const taper = Math.abs(cross(unit(sub(q, p)), unit(sub(r, s)))) > 0.005;
  return made({
    widthMm: w, depthMm: depth, open: taper ? ["Its two sides aren't parallel: rip it to the plan."] : [],
    ends: [endOf("angled", m.bearsOn?.[0] ?? null, [plane(p, s)]), endOf("angled", m.bearsOn?.[1] ?? null, [plane(q, r)])],
  });
}

const FLAT_ROLES = new Set(["bottom_plate", "top_plate", "sill"]);
export function wallPieceCuts(m: FramingMember): PieceCuts {
  const slope = m.tops ? (m.tops[1] - m.tops[0]) / Math.max(EPS, m.u1 - m.u0) : 0;
  if (FLAT_ROLES.has(m.role)) {
    // Plates lie flat: the wide face is up, and the cut is plumb.
    const [width, thick] = [m.v1 - m.v0, slope ? (m.dropMm ?? 0) * Math.cos(Math.atan(slope)) : m.z1 - m.z0];
    const theta = Math.atan(slope);
    // Seen on its face the cut is square; the saw tilts by the wall's pitch.
    const cut = (s: number): CutPlane => ({ s, h: 0, t: 0, ns: Math.cos(theta), nh: 0, nt: -Math.sin(theta) });
    return made({ widthMm: thick, depthMm: width, ends: [endOf("plumb", null, [cut(0)]), endOf("plumb", null, [cut(slope ? (m.u1 - m.u0) / Math.cos(theta) : m.lengthMm)])] });
  }
  const level = m.role === "header" || m.role === "backing";
  if (level) return made({ widthMm: Math.min(m.v1 - m.v0, m.z1 - m.z0), depthMm: Math.max(m.v1 - m.v0, m.z1 - m.z0), ends: [endOf("square", null, [square(0)]), endOf("square", null, [square(m.lengthMm)])] });
  const w = m.u1 - m.u0;
  // The stud's top follows the plate over it; its length is to its long point.
  const top: CutPlane = { s: m.lengthMm - Math.abs(slope) * (w / 2), h: 0, t: 0, ns: 1, nh: 0, nt: -slope };
  return made({ widthMm: w, depthMm: m.v1 - m.v0, ends: [endOf("square", null, [square(0)]), endOf(slope ? "angled" : "square", null, [top])] });
}
