// SPDX-License-Identifier: Apache-2.0
import { clipSegmentToPolygon, lengthText, outlineFault, pointInPolygon, uncoveredPolygonPieces, type Tilt, type Vec2 } from "@permitzip/bim-kernel";

/**
 * The shape of a pool, worked out from what is stated about it: an outline, how deep the water is along one line, steps,
 * benches and ledges standing off straight sides, a coping and a deck. Every part and quantity is read from the one result,
 * so none is counted twice. Heights here are depths below the water line, mm, down positive.
 */

export interface PoolTread { readonly runMm: number; readonly depthMm: number }
export interface PoolFeature {
  readonly kind: "steps" | "bench" | "ledge";
  readonly name: string;
  /** The side it stands off: 0 runs from the outline's first point to its second. */
  readonly side: number;
  /** From where that side's straight part starts. */
  readonly fromMm: number;
  readonly lengthMm: number;
  /** Outward from the side, each deeper than the one before. */
  readonly treads: readonly PoolTread[];
}
export interface PoolShapeInput {
  readonly outline: readonly { readonly x: number; readonly y: number; readonly radiusMm?: number | undefined }[];
  /** Water depth along the line from `from` toward `to`. Absent with one depth: level. */
  readonly depthLine?: { readonly from: Vec2; readonly to: Vec2 } | undefined;
  readonly depths: readonly { readonly alongMm: number; readonly depthMm: number }[];
  /** From the top of the coping down to the water. */
  readonly waterBelowMm: number;
  readonly features: readonly PoolFeature[];
  readonly coping?: { readonly widthMm: number; readonly thicknessMm: number; readonly overhangMm: number } | undefined;
  readonly deck?: { readonly thicknessMm: number; readonly widthMm?: number | undefined; readonly outline?: readonly Vec2[] | undefined } | undefined;
  readonly finishMm?: number | undefined;
}

export interface PoolBlock { readonly outline: readonly Vec2[]; readonly topMm: number; readonly bottomMm: number; readonly topTilt?: Tilt; readonly bottomTilt?: Tilt }
/** A stretch of floor between two stated depths. */
export interface PoolSlope { readonly fromMm: number; readonly toMm: number; readonly fromDepthMm: number; readonly toDepthMm: number; readonly planMm2: number }
export interface PoolRiser { readonly featureIndex: number; readonly heightsMm: readonly { readonly from: string; readonly minMm: number; readonly maxMm: number }[] }
export interface PoolQuantities {
  readonly waterAreaMm2: number; readonly waterVolumeMm3: number; readonly perimeterMm: number;
  readonly floorFinishMm2: number; readonly wallFinishMm2: number; readonly featureTopsMm2: number; readonly featureFacesMm2: number;
  readonly featureVolumesMm3: readonly number[];
  readonly copingLengthMm: number | null; readonly copingAreaMm2: number | null; readonly deckAreaMm2: number | null;
}
export interface PoolShape {
  /** Every point here is measured from this one, which keeps small numbers small on a large site. */
  readonly origin: Vec2;
  /** The outline with its curves as short chords, counterclockwise. */
  readonly outline: readonly Vec2[];
  readonly minDepthMm: number; readonly maxDepthMm: number;
  readonly slopes: readonly PoolSlope[];
  /** Where the floor changes slope, across the pool. */
  readonly breaks: readonly { readonly depthMm: number; readonly a: Vec2; readonly b: Vec2 }[];
  readonly featureRects: readonly (readonly { readonly outline: readonly Vec2[]; readonly depthMm: number }[])[];
  readonly risers: readonly PoolRiser[];
  readonly copingRings: { readonly inner: readonly Vec2[]; readonly outer: readonly Vec2[] } | null;
  readonly deckRings: { readonly inner: readonly Vec2[]; readonly outer: readonly Vec2[] } | null;
  readonly blocks: { readonly water: readonly PoolBlock[]; readonly floorFinish: readonly PoolBlock[]; readonly wallFinish: readonly PoolBlock[]; readonly features: readonly (readonly PoolBlock[])[]; readonly coping: readonly PoolBlock[]; readonly deck: readonly PoolBlock[] };
  readonly quantities: PoolQuantities;
}

/** Curves are drawn as chords this close to them. */
export const POOL_CHORD_MM = 1;
/** Side lengths, depths and gaps under this are treated as none. */
const TOUCH_MM = 0.1;
const MAX_CORNERS = 1500;

type Say = (mm: number) => string;

class PoolFault extends Error {}
function fail(why: string): never { throw new PoolFault(why); }

const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
const add = (a: Vec2, b: Vec2, k = 1): Vec2 => ({ x: a.x + b.x * k, y: a.y + b.y * k });
const unitOf = (a: Vec2): Vec2 => { const n = Math.hypot(a.x, a.y) || 1; return { x: a.x / n, y: a.y / n }; };
const at = <T>(ring: readonly T[], i: number): T => ring[((i % ring.length) + ring.length) % ring.length] as T;
export const signedAreaMm2 = (ring: readonly Vec2[]): number => ring.reduce((s, p, i) => s + cross(p, at(ring, i + 1)), 0) / 2;
/** Area, and the integral of x and y over it. */
function moments(ring: readonly Vec2[]): { readonly area: number; readonly x: number; readonly y: number } {
  // About the first corner, which loses less in rounding.
  const o = at(ring, 0);
  let area = 0, x = 0, y = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = sub(at(ring, i), o), b = sub(at(ring, i + 1), o), c = cross(a, b);
    area += c / 2;
    x += ((a.x + b.x) * c) / 6;
    y += ((a.y + b.y) * c) / 6;
  }
  return { area, x: x + o.x * area, y: y + o.y * area };
}

interface Side { readonly start: Vec2; readonly end: Vec2 }

/** The outline as chords, and the straight part of each of its sides. */
function drawOutline(points: PoolShapeInput["outline"]): { readonly ring: Vec2[]; readonly sides: Side[] } {
  const corners = points.map((p, i) => {
    const back = sub(at(points, i - 1), p), on = sub(at(points, i + 1), p);
    const lb = Math.hypot(back.x, back.y), lo = Math.hypot(on.x, on.y);
    if (lb < 1 || lo < 1) fail(`points ${i + 1} and ${lo < 1 ? ((i + 1) % points.length) + 1 : ((i - 1 + points.length) % points.length) + 1} of the outline are the same place`);
    const u = unitOf(back), v = unitOf(on), turn = Math.PI - Math.acos(Math.max(-1, Math.min(1, dot(u, v))));
    if (p.radiusMm === undefined) return { p, tangent: 0, turn, u, v };
    if (turn < 1e-6) fail(`point ${i + 1} of the outline doesn't turn, so it can't have a radius`);
    if (turn > Math.PI - 0.02) fail(`point ${i + 1} of the outline turns straight back on itself`);
    return { p, tangent: p.radiusMm * Math.tan(turn / 2), turn, u, v };
  });
  const ring: Vec2[] = [], sides: Side[] = [];
  for (const [i, c] of corners.entries()) {
    const next = at(corners, i + 1), leg = Math.hypot(next.p.x - c.p.x, next.p.y - c.p.y);
    if (c.tangent + next.tangent > leg + 0.01) fail(`the curves at points ${i + 1} and ${((i + 1) % corners.length) + 1} of the outline don't fit on the side between them. Use smaller radii`);
    const enter = add(c.p, c.u, c.tangent), leave = add(c.p, c.v, c.tangent);
    const r = c.p.radiusMm;
    if (r === undefined) ring.push({ x: c.p.x, y: c.p.y });
    else {
      const n = Math.max(2, Math.ceil(c.turn / (2 * Math.acos(Math.max(0, 1 - POOL_CHORD_MM / Math.max(r, POOL_CHORD_MM))))));
      // The curve's centre is along the corner's middle line.
      const mid = unitOf(add(c.u, c.v)), centre = add(c.p, mid, r / Math.cos(c.turn / 2));
      const a0 = Math.atan2(enter.y - centre.y, enter.x - centre.x);
      const sweep = Math.sign(cross(sub(c.p, enter), sub(leave, c.p))) * c.turn;
      for (let k = 0; k <= n; k++) ring.push(k === 0 ? enter : k === n ? leave : { x: centre.x + r * Math.cos(a0 + (sweep * k) / n), y: centre.y + r * Math.sin(a0 + (sweep * k) / n) });
    }
    sides.push({ start: leave, end: add(next.p, next.u, next.tangent) });
    if (ring.length > MAX_CORNERS) fail("its curves need too many pieces. Use fewer points or smaller radii");
  }
  // Two curves that meet leave the same point twice.
  const clean = ring.filter((p, i) => Math.hypot(p.x - at(ring, i - 1).x, p.y - at(ring, i - 1).y) > 0.01);
  return { ring: clean, sides };
}

const FAULT_WORDS = { too_few_corners: "it needs at least three corners", not_a_number: "a corner isn't a number", crosses_itself: "it crosses itself", too_small: "it has almost no area" } as const;
const faultWords = (ring: readonly Vec2[]): string | null => {
  const fault = outlineFault(ring, 1e4);
  return fault === null ? null : FAULT_WORDS[fault];
};

/** A ring moved out (or in, below zero) with its corners kept sharp, or null when it doesn't fit. */
export function offsetRing(ring: readonly Vec2[], outMm: number): Vec2[] | null {
  if (Math.abs(outMm) < 1e-9) return [...ring];
  const out: Vec2[] = [];
  for (let i = 0; i < ring.length; i++) {
    const p = at(ring, i), u = unitOf(sub(p, at(ring, i - 1))), v = unitOf(sub(at(ring, i + 1), p));
    // The outside of a counterclockwise ring is on its right.
    const nu = { x: u.y, y: -u.x }, nv = { x: v.y, y: -v.x }, k = 1 + dot(nu, nv);
    if (k < 0.05) return null;
    out.push(add(p, add(nu, nv), outMm / k));
  }
  for (let i = 0; i < ring.length; i++) if (dot(sub(at(out, i + 1), at(out, i)), sub(at(ring, i + 1), at(ring, i))) <= 0) return null;
  return faultWords(out) === null ? out : null;
}

const quads = (inner: readonly Vec2[], outer: readonly Vec2[], topMm: number, bottomMm: number): PoolBlock[] =>
  inner.map((p, i) => ({ outline: [p, at(outer, i), at(outer, i + 1), at(inner, i + 1)], topMm, bottomMm }));

interface Floor { depthAt(p: Vec2): number; readonly bands: readonly { readonly from: number; readonly to: number; readonly fromDepth: number; readonly toDepth: number }[]; along(p: Vec2): number; readonly axis: Vec2 }

function floorOf(input: PoolShapeInput, ring: readonly Vec2[], say: Say): Floor {
  const d = input.depths, first = d[0];
  if (!first) return fail("give its depth");
  if (d.length === 1) return { depthAt: () => first.depthMm, bands: [{ from: -Infinity, to: Infinity, fromDepth: first.depthMm, toDepth: first.depthMm }], along: () => 0, axis: { x: 1, y: 0 } };
  const line = input.depthLine;
  if (!line) return fail("give the line its depths run along");
  if (Math.hypot(line.to.x - line.from.x, line.to.y - line.from.y) < 1) fail("the line its depths run along has no length");
  const axis = unitOf(sub(line.to, line.from)), along = (p: Vec2): number => dot(sub(p, line.from), axis);
  const bands = d.slice(1).map((b, i) => {
    const a = at(d, i);
    if (b.alongMm - a.alongMm < 10) fail(`depths ${i + 1} and ${i + 2} aren't in order along the line. Give each at least ${say(10)} past the one before. A floor that drops straight down can't be drawn`);
    return { from: a.alongMm, to: b.alongMm, fromDepth: a.depthMm, toDepth: b.depthMm };
  });
  const reach = ring.map(along), lo = Math.min(...reach), hi = Math.max(...reach), last = at(d, -1);
  if (lo < first.alongMm - 1 || hi > last.alongMm + 1) fail(`its depths are given from ${say(first.alongMm)} to ${say(last.alongMm)} along the line, but the pool reaches from ${say(lo)} to ${say(hi)}. Give a depth at or past each end`);
  return {
    bands, along, axis,
    depthAt(p) {
      const s = along(p), band = bands.find((b) => s <= b.to) ?? at(bands, -1);
      return band.fromDepth + ((band.toDepth - band.fromDepth) * (s - band.from)) / (band.to - band.from);
    },
  };
}

/** The part of a convex ring between two distances along the axis. */
function between(ring: readonly Vec2[], along: (p: Vec2) => number, from: number, to: number): Vec2[] {
  const keep = (poly: readonly Vec2[], side: (p: Vec2) => number): Vec2[] => poly.flatMap((p, i) => {
    const q = at(poly, i + 1), a = side(p), b = side(q);
    return [...(a >= 0 ? [p] : []), ...((a > 0 && b < 0) || (a < 0 && b > 0) ? [add(p, sub(q, p), a / (a - b))] : [])];
  });
  let out = [...ring];
  if (Number.isFinite(from)) out = keep(out, (p) => along(p) - from);
  if (Number.isFinite(to)) out = keep(out, (p) => to - along(p));
  return out;
}

interface Tread { readonly outline: readonly Vec2[]; readonly depthMm: number; readonly feature: number; readonly order: number }

/** Each tread as a rectangle off its side, checked against the pool, the floor and the others. */
function placeTreads(input: PoolShapeInput, ring: readonly Vec2[], sides: readonly Side[], floor: Floor, say: Say): Tread[] {
  const treads: Tread[] = [];
  for (const [f, feature] of input.features.entries()) {
    const side = sides[feature.side];
    if (!side) fail(`${feature.name} names side ${feature.side}, and the outline's sides are 0 to ${sides.length - 1}`);
    const length = Math.hypot(side.end.x - side.start.x, side.end.y - side.start.y);
    if (feature.fromMm + feature.lengthMm > length + TOUCH_MM) fail(`${feature.name} runs past the straight part of side ${feature.side}, which is ${say(length)} long`);
    const u = unitOf(sub(side.end, side.start)), inward = { x: -u.y, y: u.x };
    let out = 0, before = 0;
    for (const [k, t] of feature.treads.entries()) {
      if (t.depthMm <= before) fail(k === 0 ? `the top of ${feature.name} has to be under water` : `tread ${k + 1} of ${feature.name} isn't deeper than the one before`);
      const a = add(add(side.start, u, feature.fromMm), inward, out), b = add(a, u, feature.lengthMm);
      const outline = [a, b, add(b, inward, t.runMm), add(a, inward, t.runMm)];
      treads.push({ outline, depthMm: t.depthMm, feature: f, order: k });
      out += t.runMm;
      before = t.depthMm;
    }
  }
  for (const t of treads) {
    const { name } = input.features[t.feature] ?? { name: "A step" };
    if (!insideRing(t.outline, ring)) fail(`${name} doesn't fit inside the pool`);
    const over = [...t.outline, ...floor.bands.flatMap((b) => crossings(t.outline, floor.along, b.to))].find((p) => floor.depthAt(p) - t.depthMm < 1);
    if (over) fail(`${name} at ${say(t.depthMm)} deep is at or below the pool's floor, which is ${say(floor.depthAt(over))} deep there`);
    for (const o of treads) if (o !== t && overlapMm2(t.outline, o.outline) > 100) fail(`${name} and ${input.features[o.feature]?.name ?? "another step"} are in the same place`);
  }
  return treads;
}

const crossings = (ring: readonly Vec2[], along: (p: Vec2) => number, s: number): Vec2[] => !Number.isFinite(s) ? [] : ring.flatMap((p, i) => {
  const q = at(ring, i + 1), a = along(p) - s, b = along(q) - s;
  return (a < 0 && b > 0) || (a > 0 && b < 0) ? [add(p, sub(q, p), a / (a - b))] : [];
});

/** What part of `ring` lies in a convex, counterclockwise `clip`. Exact in area even where a concave ring leaves a seam. */
function clipTo(ring: readonly Vec2[], clip: readonly Vec2[]): Vec2[] {
  let out = [...ring];
  for (let i = 0; i < clip.length && out.length > 0; i++) {
    const a = at(clip, i), n = unitOf(sub(at(clip, i + 1), a));
    const side = (p: Vec2): number => cross(n, sub(p, a));
    const from = out;
    out = from.flatMap((p, k) => { const q = at(from, k + 1), s = side(p), e = side(q); return [...(s >= 0 ? [p] : []), ...((s > 0 && e < 0) || (s < 0 && e > 0) ? [add(p, sub(q, p), s / (s - e))] : [])]; });
  }
  return out;
}
const overlapMm2 = (a: readonly Vec2[], b: readonly Vec2[]): number => Math.abs(signedAreaMm2(clipTo(a, b)));
const insideRing = (rect: readonly Vec2[], ring: readonly Vec2[]): boolean => Math.abs(overlapMm2(ring, rect) - Math.abs(signedAreaMm2(rect))) < 100;

/** Cuts a segment wherever another corner lies on it or the floor changes slope, and gives each piece. */
function piecesOf(a: Vec2, b: Vec2, corners: readonly Vec2[], floor: Floor): (readonly [Vec2, Vec2])[] {
  const d = sub(b, a), len = Math.hypot(d.x, d.y), u = unitOf(d);
  const cuts = [0, len];
  for (const c of corners) {
    const r = sub(c, a), s = dot(r, u);
    if (s > TOUCH_MM && s < len - TOUCH_MM && Math.abs(cross(u, r)) < TOUCH_MM) cuts.push(s);
  }
  const s0 = floor.along(a), ds = floor.along(b) - s0;
  for (const band of floor.bands) if (Number.isFinite(band.to) && Math.abs(ds) > 1e-9) { const s = ((band.to - s0) / ds) * len; if (s > TOUCH_MM && s < len - TOUCH_MM) cuts.push(s); }
  cuts.sort((x, y) => x - y);
  return cuts.slice(1).flatMap((s, i) => (s - at(cuts, i) > TOUCH_MM / 2 ? [[add(a, u, at(cuts, i)), add(a, u, s)] as const] : []));
}

/** Solves a pool, or says why it can't be drawn, with lengths as `say` writes them. */
export function solvePool(input: PoolShapeInput, say: Say = (mm) => lengthText(mm, "metric")): PoolShape | { readonly refused: string } {
  const origin = input.outline[0];
  if (!origin || input.outline.length < 3) return { refused: "its outline needs at least three points" };
  const local = <T extends Vec2>(p: T): T => ({ ...p, x: p.x - origin.x, y: p.y - origin.y });
  try {
    return solve({
      ...input, outline: input.outline.map(local),
      ...(input.depthLine ? { depthLine: { from: local(input.depthLine.from), to: local(input.depthLine.to) } } : {}),
      ...(input.deck ? { deck: { ...input.deck, ...(input.deck.outline ? { outline: input.deck.outline.map(local) } : {}) } } : {}),
    }, { x: origin.x, y: origin.y }, say);
  } catch (error) {
    if (error instanceof PoolFault) return { refused: error.message };
    throw error;
  }
}

function solve(input: PoolShapeInput, origin: Vec2, say: Say): PoolShape {
  const turned = signedAreaMm2(input.outline) < 0;
  // Sides are numbered as the points were given, so a clockwise outline is turned round with its numbers kept.
  const drawn = drawOutline(turned ? [...input.outline].reverse() : input.outline);
  const n = input.outline.length;
  const sides = turned ? drawn.sides.map((_, i) => at(drawn.sides, n - 2 - i)) : drawn.sides;
  const ring = drawn.ring;
  const fault = faultWords(ring);
  if (fault !== null) fail(`its outline isn't usable: ${fault}`);
  const floor = floorOf(input, ring, say);
  const features = turned ? input.features.map((f) => { const s = sides[f.side]; return s ? { ...f, fromMm: Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y) - f.fromMm - f.lengthMm } : f; }) : input.features;
  if (features.some((f) => f.fromMm < -TOUCH_MM)) fail("a step, bench or ledge runs past the straight part of its side");
  const treads = placeTreads({ ...input, features }, ring, sides, floor, say);

  // How far the wall's finish stands above the water.
  const aboveMm = input.waterBelowMm - (input.coping?.thicknessMm ?? 0);
  if (aboveMm < 0) fail("the water is above the underside of its coping. Lower the water or use a thinner coping");
  const open = uncoveredPolygonPieces(ring, treads.map((t) => t.outline));
  if (!open) fail("its steps, benches or ledges can't be cut out of the floor");

  const tiltOf = (band: Floor["bands"][number]): Tilt | undefined => {
    const g = Number.isFinite(band.from) ? (band.toDepth - band.fromDepth) / (band.to - band.from) : 0;
    if (Math.abs(g) < 1e-12) return undefined;
    // Depth grows downward, so height falls along the axis. The tilt starts on the band's first line.
    const line = input.depthLine?.from ?? { x: 0, y: 0 };
    return { at: add(line, floor.axis, band.from), rise: { x: -g * floor.axis.x, y: -g * floor.axis.y } };
  };
  const finish = input.finishMm ?? 0;
  const water: PoolBlock[] = [], floorFinish: PoolBlock[] = [], slopes: PoolSlope[] = [];
  let volume = 0, floorArea = 0;
  for (const band of floor.bands) {
    const tilt = tiltOf(band), g = tilt ? Math.hypot(tilt.rise.x, tilt.rise.y) : 0;
    let plan = 0;
    for (const piece of open) {
      const cell = between(piece, floor.along, band.from, band.to), area = Math.abs(signedAreaMm2(cell));
      if (cell.length < 3 || area < 1) continue;
      const m = moments(cell), centre = { x: m.x / m.area, y: m.y / m.area };
      plan += area;
      volume += area * floor.depthAt(centre);
      water.push({ outline: cell, topMm: 0, bottomMm: -band.fromDepth, ...(tilt ? { bottomTilt: tilt } : {}) });
      if (finish > 0) floorFinish.push({ outline: cell, topMm: -band.fromDepth, bottomMm: -band.fromDepth - finish, ...(tilt ? { topTilt: tilt, bottomTilt: tilt } : {}) });
    }
    floorArea += plan * Math.hypot(1, g);
    slopes.push({ fromMm: band.from, toMm: band.to, fromDepthMm: band.fromDepth, toDepthMm: band.toDepth, planMm2: plan });
  }
  for (const t of treads) {
    volume += Math.abs(signedAreaMm2(t.outline)) * t.depthMm;
    water.push({ outline: t.outline, topMm: 0, bottomMm: -t.depthMm });
  }

  const corners = [...ring, ...treads.flatMap((t) => t.outline)];
  const treadAt = (p: Vec2): Tread | undefined => treads.find((t) => pointInPolygon(p, t.outline, 1e-6));
  const middle = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  /** The wall's finish, each piece from the floor or a tread up to the coping's underside. */
  const back = finish > 0 ? offsetRing(ring, finish) : null;
  if (finish > 0 && !back) fail("its finish is too thick for the outline's corners");
  const wallFinish: PoolBlock[] = [];
  let wallArea = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = at(ring, i), b = at(ring, i + 1), len = Math.hypot(b.x - a.x, b.y - a.y), u = unitOf(sub(b, a)), inward = { x: -u.y, y: u.x };
    for (const [p, q] of piecesOf(a, b, corners, floor)) {
      const probe = add(middle(p, q), inward, 0.5), tread = treadAt(probe);
      const dp = tread ? tread.depthMm : floor.depthAt(p), dq = tread ? tread.depthMm : floor.depthAt(q), l = Math.hypot(q.x - p.x, q.y - p.y);
      wallArea += l * ((dp + dq) / 2 + aboveMm);
      if (back) {
        const outAt = (r: Vec2): Vec2 => { const k = Math.hypot(r.x - a.x, r.y - a.y) / len; return add(at(back, i), sub(at(back, i + 1), at(back, i)), k); };
        const g = (dq - dp) / l;
        wallFinish.push({ outline: [p, outAt(p), outAt(q), q], topMm: aboveMm, bottomMm: -dp, ...(Math.abs(g) > 1e-12 ? { bottomTilt: { at: p, rise: { x: -g * u.x, y: -g * u.y } } } : {}) });
      }
    }
  }
  let faceArea = 0;
  for (const t of treads) {
    for (let i = 0; i < 4; i++) {
      const a = at(t.outline, i), b = at(t.outline, i + 1), u = unitOf(sub(b, a)), outward = { x: u.y, y: -u.x };
      for (const [p, q] of piecesOf(a, b, corners, floor)) {
        const probe = add(middle(p, q), outward, 0.5);
        if (!pointInPolygon(probe, ring, 1e-6)) continue;
        const next = treadAt(probe), l = Math.hypot(q.x - p.x, q.y - p.y);
        const below = next ? next.depthMm : (floor.depthAt(p) + floor.depthAt(q)) / 2;
        faceArea += l * Math.max(0, below - t.depthMm);
      }
    }
  }

  const featureBlocks: PoolBlock[][] = features.map(() => []);
  const featureVolumes = features.map(() => 0);
  for (const t of treads) {
    for (const band of floor.bands) {
      const cell = between(t.outline, floor.along, band.from, band.to), area = Math.abs(signedAreaMm2(cell));
      if (cell.length < 3 || area < 1) continue;
      const m = moments(cell), tilt = tiltOf(band);
      featureVolumes[t.feature] = (featureVolumes[t.feature] ?? 0) + area * (floor.depthAt({ x: m.x / m.area, y: m.y / m.area }) - t.depthMm);
      featureBlocks[t.feature]?.push({ outline: cell, topMm: -t.depthMm, bottomMm: -band.fromDepth, ...(tilt ? { bottomTilt: tilt } : {}) });
    }
  }
  const risers = features.map((_, i): PoolRiser => {
    const own = treads.filter((t) => t.feature === i), last = own.at(-1);
    const heights = own.map((t, k) => ({ from: k === 0 ? "coping" : `tread ${k}`, ...((h) => ({ minMm: h, maxMm: h }))(k === 0 ? t.depthMm + input.waterBelowMm : t.depthMm - (own[k - 1]?.depthMm ?? 0)) }));
    if (last) {
      // The floor along the last tread's front edge.
      const front = [at(last.outline, 2), at(last.outline, 3)], ends = [...front, ...crossingsOf(front, floor)].map((p) => floor.depthAt(p) - last.depthMm);
      heights.push({ from: `tread ${own.length}`, minMm: Math.min(...ends), maxMm: Math.max(...ends) });
    }
    return { featureIndex: i, heightsMm: heights };
  });

  let copingRings: PoolShape["copingRings"] = null, deckRings: PoolShape["deckRings"] = null;
  const copingTop = input.waterBelowMm;
  if (input.coping) {
    const { widthMm, overhangMm } = input.coping;
    if (overhangMm >= widthMm) fail("its coping hangs over the water by more than its own width");
    const inner = offsetRing(ring, -overhangMm), outer = offsetRing(ring, widthMm - overhangMm);
    if (!inner || !outer) fail("its coping doesn't fit round the outline's corners. Use a narrower coping, less overhang or larger radii");
    copingRings = { inner, outer };
  }
  if (input.deck) {
    const inner = copingRings?.outer ?? ring;
    const own = input.deck.outline;
    const outer = own ? (signedAreaMm2(own) < 0 ? [...own].reverse() : [...own]) : offsetRing(inner, input.deck.widthMm ?? 0);
    if (!outer) fail("its deck doesn't fit round the outline's corners. Give the deck its own outline");
    const wrong = faultWords(outer);
    if (wrong !== null) fail(`its deck's outline isn't usable: ${wrong}`);
    if (own && !ringInside(inner, outer)) fail("its deck's outline doesn't go all the way round the coping");
    deckRings = { inner, outer };
  }
  const deckPieces = deckRings && uncoveredPolygonPieces(deckRings.outer, [deckRings.inner]);
  if (deckRings && !deckPieces) fail("its deck can't be cut round the pool");
  if (deckRings && !deckPieces?.length) fail("its deck has no area outside the pool or coping");

  const depthsHere = [...ring, ...floor.bands.flatMap((b) => crossings(ring, floor.along, b.to))].map((p) => floor.depthAt(p));
  // Clip each depth break as a line, including corners crossed exactly once.
  // An isolated tangent is not a span. A concave outline can give several spans.
  const transverse = { x: -floor.axis.y, y: floor.axis.x };
  const anchor = at(ring, 0);
  const offsets = ring.map(p => dot(sub(p, anchor), transverse));
  const first = Math.min(...offsets), last = Math.max(...offsets);
  const stations = ring.map(floor.along);
  const start = Math.min(...stations), end = Math.max(...stations);
  const breaks = floor.bands.slice(0, -1).flatMap(band => {
    if (band.to <= start || band.to >= end) return [];
    const p = add(anchor, floor.axis, band.to - floor.along(anchor));
    return clipSegmentToPolygon(add(p, transverse, first), add(p, transverse, last), ring)
      .map(([a, b]) => ({ depthMm: band.toDepth, a, b }));
  });
  const perimeter = ring.reduce((s, p, i) => s + Math.hypot(at(ring, i + 1).x - p.x, at(ring, i + 1).y - p.y), 0);
  const ringArea = (r: { readonly inner: readonly Vec2[]; readonly outer: readonly Vec2[] } | null): number | null => (r ? signedAreaMm2(r.outer) - signedAreaMm2(r.inner) : null);
  return {
    origin, outline: ring, minDepthMm: Math.min(...depthsHere), maxDepthMm: Math.max(...depthsHere), slopes, breaks,
    featureRects: features.map((_, i) => treads.filter((t) => t.feature === i).map(({ outline, depthMm }) => ({ outline, depthMm }))),
    risers, copingRings, deckRings,
    blocks: {
      water, floorFinish, wallFinish, features: featureBlocks,
      coping: copingRings && input.coping ? quads(copingRings.inner, copingRings.outer, copingTop, copingTop - input.coping.thicknessMm) : [],
      deck: input.deck ? (deckPieces ?? []).map((outline) => ({ outline, topMm: copingTop, bottomMm: copingTop - (input.deck?.thicknessMm ?? 0) })) : [],
    },
    quantities: {
      waterAreaMm2: signedAreaMm2(ring), waterVolumeMm3: volume, perimeterMm: perimeter,
      floorFinishMm2: floorArea, wallFinishMm2: wallArea, featureTopsMm2: treads.reduce((s, t) => s + Math.abs(signedAreaMm2(t.outline)), 0), featureFacesMm2: faceArea,
      featureVolumesMm3: featureVolumes, copingLengthMm: input.coping ? perimeter : null, copingAreaMm2: ringArea(copingRings), deckAreaMm2: ringArea(deckRings),
    },
  };
}

const crossingsOf = (line: readonly Vec2[], floor: Floor): Vec2[] => {
  const [a, b] = line;
  return a && b ? floor.bands.flatMap((band) => { const s = floor.along(a) - band.to, e = floor.along(b) - band.to; return Number.isFinite(s) && s * e < 0 ? [add(a, sub(b, a), s / (s - e))] : []; }) : [];
};

/** Every corner of `inner` is in `outer`, and no side of one crosses a side of the other. */
function ringInside(inner: readonly Vec2[], outer: readonly Vec2[]): boolean {
  if (!inner.every((p) => pointInPolygon(p, outer, 0.01))) return false;
  return !outer.some((p, i) => { const q = at(outer, i + 1), d = sub(q, p); return inner.some((a, k) => { const b = at(inner, k + 1), e = sub(b, a), den = cross(d, e); if (Math.abs(den) < 1e-9) return false; const r = sub(a, p), t = cross(r, e) / den, v = cross(r, d) / den; return t > 1e-6 && t < 1 - 1e-6 && v > 1e-6 && v < 1 - 1e-6; }); });
}
