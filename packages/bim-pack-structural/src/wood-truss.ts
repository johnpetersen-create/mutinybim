// SPDX-License-Identifier: Apache-2.0
import { clipConvexHalfPlane, convexIntersectionArea, fineLengthText, signedPolygonArea, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { z } from "zod";

/**
 * Prefabricated wood trusses with metal connector plates, as their shop drawing gives them: panel points, chord and web
 * members with their sizes and grades, plates, bearings, and the reactions and loads the supplier states.
 *
 * This file holds the data and turns it into cut members. It designs nothing: no member, plate, reaction or load is
 * calculated, sized or filled in. What the supplier didn't give is left out.
 *
 * The truss is drawn in its own elevation, in millimetres: x along the span from its left end, z up. A chord's points lie
 * on its outside edge (the top of a top chord, the bottom of a bottom chord), where a shop drawing measures pitch, heel
 * height and overall height. A web's points are on those chord lines, or on another web.
 */

export const WOOD_TRUSS_CLASS = "struct.wood_truss";
/** A truss of cold-formed steel C-sections, entered from its shop drawing the same way. */
export const CFS_TRUSS_CLASS = "struct.cfs_truss";
export const WOOD_TRUSS_MAX_PLIES = 6;

const finite = z.number().finite();
const positive = z.number().finite().positive();
const id = z.string().trim().min(1).max(24);
const words = z.string().trim().min(1).max(200);

const memberSchema = {
  id,
  from: id,
  to: id,
  /** The size as the drawing calls it ("2x6"). */
  size: z.string().trim().min(1).max(40),
  /** Its depth in the truss's elevation. */
  depthMm: positive,
  /** Species and grade as the drawing gives them ("SP No.2"). */
  grade: z.string().trim().min(1).max(80).optional(),
  /** Steel trusses: the C-section's flange across the truss, its steel and its lip. */
  steel: z.strictObject({ flangeMm: positive, thicknessMm: positive, lipMm: finite.nonnegative() }).optional(),
};
const endCut = z.enum(["plumb", "square"]);

/** The load cases a supplier's reactions are given in, by the names the gravity load path uses. */
export const TRUSS_REACTION_CASES = ["dead", "floor_live", "roof_live", "snow", "wind_down", "wind_up"] as const;
export type TrussReactionCase = (typeof TRUSS_REACTION_CASES)[number];

export const woodTrussDataSchema = z.looseObject({
  schema: z.literal(1),
  mark: z.string().trim().min(1).max(48),
  /** Left out for wood. */
  material: z.literal("steel").optional(),
  /** The named shape it was made from, or "explicit". */
  configuration: z.string().trim().min(1).max(40),
  plies: z.number().int().min(1).max(WOOD_TRUSS_MAX_PLIES),
  /** One ply's thickness, square to the elevation. */
  plyThicknessMm: positive,
  spanMm: positive,
  /** As written ("6/12"). */
  pitch: z.string().trim().min(1).max(40).optional(),
  /** The same pitch as a number: rise over run. */
  slope: finite.nonnegative().optional(),
  heelMm: finite.nonnegative().optional(),
  points: z.record(id, z.tuple([finite, finite])),
  chords: z.array(z.looseObject({ ...memberSchema, kind: z.enum(["top", "bottom"]), startCut: endCut.optional(), endCut: endCut.optional() })).min(2).max(40),
  webs: z.array(z.looseObject({ ...memberSchema, line: z.enum(["center", "left", "right"]).optional() })).max(80),
  plates: z.array(z.looseObject({
    /** Its centre in the elevation. */
    xMm: finite, zMm: finite,
    /** Along the angle, and across it. */
    lengthMm: positive, widthMm: positive, angleDeg: finite,
    face: z.enum(["both", "front", "back"]),
    thicknessMm: positive,
    at: id.optional(),
    type: z.string().trim().min(1).max(80).optional(),
  })).max(120),
  bearings: z.array(z.looseObject({
    id,
    fromMm: finite, widthMm: positive, elevationMm: finite,
    support: z.string().trim().min(1).max(80).optional(),
    downN: finite.nonnegative().optional(), upliftN: finite.nonnegative().optional(), horizontalN: finite.nonnegative().optional(),
    /**
     * The supplier's reactions one load case at a time, unfactored and uncombined: down positive, lifting negative;
     * horizontal positive along the truss's x. `downN` and `upliftN` stay the largest of the supplier's combinations.
     */
    cases: z.array(z.looseObject({ case: z.enum(TRUSS_REACTION_CASES), verticalN: finite, horizontalN: finite.optional() })).max(6).optional(),
  })).min(1).max(8),
  designLoads: z.looseObject({
    topLivePa: finite.nonnegative().optional(), topSnowPa: finite.nonnegative().optional(), topDeadPa: finite.nonnegative().optional(),
    bottomLivePa: finite.nonnegative().optional(), bottomDeadPa: finite.nonnegative().optional(),
    windMps: finite.nonnegative().optional(), notes: z.string().trim().min(1).max(400).optional(),
  }).optional(),
  supplier: z.looseObject({ name: words.optional(), job: words.optional(), drawing: words.optional(), revision: words.optional(), date: words.optional() }).optional(),
  /** Where the reactions and loads were read. */
  source: words.optional(),
  /** How many the supplier ships of this mark. */
  quantity: z.number().int().min(1).max(10_000).optional(),
  spacingMm: positive.optional(),
});
export type WoodTrussData = z.infer<typeof woodTrussDataSchema>;
export type WoodTrussChord = WoodTrussData["chords"][number];
export type WoodTrussWeb = WoodTrussData["webs"][number];
export type WoodTrussPlate = WoodTrussData["plates"][number];
export type WoodTrussBearing = WoodTrussData["bearings"][number];

/** Dressed widths of nominal 2 to 14 in. softwood lumber, inches (PS 20, American Softwood Lumber Standard, dry). */
const DRESSED_IN: Readonly<Record<string, number>> = { 2: 1.5, 3: 2.5, 4: 3.5, 5: 4.5, 6: 5.5, 8: 7.25, 10: 9.25, 12: 11.25, 14: 13.25 };

/** A nominal size ("2x6") as its dressed thickness and width, or null when it isn't one this list has. */
export function dressedLumber(size: string): { readonly thicknessMm: number; readonly widthMm: number } | null {
  const m = /^\s*(\d+)\s*[x×]\s*(\d+)\s*$/i.exec(size);
  const [a, b] = [DRESSED_IN[m?.[1] ?? ""], DRESSED_IN[m?.[2] ?? ""]];
  return a !== undefined && b !== undefined && a <= b ? { thicknessMm: a * 25.4, widthMm: b * 25.4 } : null;
}

export type WoodTrussRole = "top_chord" | "bottom_chord" | "web";

export interface WoodTrussMember {
  readonly id: string;
  readonly role: WoodTrussRole;
  readonly size: string;
  readonly grade?: string;
  /** Its outline in the elevation, ends cut. */
  readonly outline: readonly Vec2[];
  /** The stock it is cut from: its longest dimension along its own line. */
  readonly lengthMm: number;
}

export interface WoodTrussShape {
  readonly members: readonly WoodTrussMember[];
  /** Each plate's four corners, in the order of `data.plates`. */
  readonly plates: readonly (readonly Vec2[])[];
  /** Things to check against the drawing that don't stop it being drawn. */
  readonly warnings: readonly string[];
}
export type WoodTrussResult = ({ readonly ok: true } & WoodTrussShape) | { readonly ok: false; readonly problems: readonly string[] };

// ---------------------------------------------------------------- small geometry

/** How far a web's end may be from a chord's line and still be on it: 1/8 in., what a drawing's sixteenths add up to. */
const ON_LINE_MM = 3.2;
/** How far timber may be from a bearing's seat: 1/4 in. */
const SEAT_MM = 6.35;
/** Less overlap than this is rounding. */
const OVERLAP_MM2 = 65;

interface Line { readonly p: Vec2; readonly d: Vec2 }

const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: Vec2, b: Vec2, by = 1): Vec2 => ({ x: a.x + b.x * by, y: a.y + b.y * by });
const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
const unit = (a: Vec2): Vec2 => { const l = Math.hypot(a.x, a.y); return { x: a.x / l, y: a.y / l }; };
const left = (d: Vec2): Vec2 => ({ x: -d.y, y: d.x });
const side = (l: Line, p: Vec2): number => cross(l.d, sub(p, l.p));
const areaOf = (ring: readonly Vec2[]): number => Math.abs(signedPolygonArea(ring));

function meet(a: Line, b: Line): Vec2 | null {
  const den = cross(a.d, b.d);
  return Math.abs(den) < 1e-6 ? null : add(a.p, a.d, cross(sub(b.p, a.p), b.d) / den);
}

/** The part of a convex ring on the same side of the line as `keep`. */
function cut(ring: readonly Vec2[], line: Line, keep: Vec2): Vec2[] {
  const sign = side(line, keep) >= 0 ? 1 : -1;
  return tidy(clipConvexHalfPlane(ring, (p) => side(line, p) * sign));
}

/** Corners closer than 0.01 mm are one, and a corner on a straight edge is none. */
function tidy(ring: readonly Vec2[]): Vec2[] {
  const near = ring.filter((p, i) => dist(p, ring[(i + 1) % ring.length] ?? p) > 0.01 || ring.length === 1);
  return near.filter((p, i) => {
    const a = near[(i + near.length - 1) % near.length] ?? p, b = near[(i + 1) % near.length] ?? p;
    return Math.abs(cross(sub(p, a), sub(b, p))) > 1e-3 * Math.max(1, dist(a, b));
  });
}

const overlapOf = (a: readonly (readonly Vec2[])[], b: readonly (readonly Vec2[])[]): number => a.reduce((s, x) => s + b.reduce((t, y) => t + convexIntersectionArea(x, y), 0), 0);

/** Two convex rings that share an edge, as one outline (a web cut to a chord that turns away from it). */
function joined(a: readonly Vec2[], b: readonly Vec2[]): Vec2[] | null {
  const ccw = (r: readonly Vec2[]) => (signedPolygonArea(r) < 0 ? [...r].reverse() : [...r]);
  const [A, B] = [ccw(a), ccw(b)];
  for (let i = 0; i < A.length; i++) for (let j = 0; j < B.length; j++) {
    const [p, q, r, s] = [A[i], A[(i + 1) % A.length], B[j], B[(j + 1) % B.length]];
    if (!p || !q || !r || !s || dist(p, s) > 0.05 || dist(q, r) > 0.05) continue;
    // From q round A to p, then on round B to the corner before r.
    const rest = Array.from({ length: B.length - 2 }, (_, k) => B[(j + 2 + k) % B.length]).filter((c): c is Vec2 => c !== undefined);
    return tidy([...A.slice(i + 1), ...A.slice(0, i + 1), ...rest]);
  }
  return null;
}

/** Where a segment a–b passes nearest p. */
function nearest(p: Vec2, a: Vec2, b: Vec2): { readonly gap: number; readonly t: number } {
  const d = sub(b, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), d) / dot(d, d)));
  return { gap: dist(p, add(a, d, t)), t };
}

/** Whether two segments cross away from their ends (3.2 mm), and where. */
function crossing(a: Vec2, b: Vec2, c: Vec2, d: Vec2): Vec2 | null {
  const at = meet({ p: a, d: sub(b, a) }, { p: c, d: sub(d, c) });
  if (!at) return null;
  const inside = (p: Vec2, q: Vec2) => dot(sub(at, p), sub(q, p)) > 0 && dot(sub(at, q), sub(p, q)) > 0 && dist(at, p) > ON_LINE_MM && dist(at, q) > ON_LINE_MM;
  return inside(a, b) && inside(c, d) ? at : null;
}

// ---------------------------------------------------------------- members

interface Chord {
  readonly data: WoodTrussChord;
  readonly a: Vec2;
  readonly b: Vec2;
  readonly d: Vec2;
  /** The way into the truss from its outside edge. */
  readonly inward: Vec2;
  readonly inner: Line;
  ring: Vec2[];
}
interface Web {
  readonly data: WoodTrussWeb;
  readonly a: Vec2;
  readonly b: Vec2;
  readonly d: Vec2;
  /** How far it reaches each side of its line, to the left of a → b. */
  readonly lo: number;
  readonly hi: number;
  rings: Vec2[][];
}

const LONG = 1e5;

/** The line two pieces meeting at `p` are both cut along: from `p` through where their facing edges cross; square to `d` when they run on. */
function miter(p: Vec2, a: Line, b: Line, d: Vec2): Line {
  const at = meet(a, b);
  return at && dist(at, p) > 0.01 && dist(at, p) < 5000 ? { p, d: unit(sub(at, p)) } : { p, d: left(d) };
}

/**
 * The truss's members with their ends cut, or what is wrong with the data in plain words.
 *
 * - Top chords run through to their ends (plumb cut unless the drawing says square); two that meet share one cut.
 * - A bottom chord is cut to the underside of a top chord that crosses it, at the heel.
 * - A web is cut to the inside edge of each chord it meets, and to its neighbour where two webs meet.
 */
export function woodTrussShape(data: WoodTrussData, units: UnitSystem = "imperial"): WoodTrussResult {
  const problems: string[] = [];
  const warnings: string[] = [];
  const len = (mm: number) => fineLengthText(mm, units);
  const point = (name: string, owner: string): Vec2 | null => {
    const p = Object.hasOwn(data.points, name) ? data.points[name] : undefined;
    if (p) return { x: p[0], y: p[1] };
    problems.push(`${owner} names panel point "${name}", which the truss doesn't have. Its points are ${Object.keys(data.points).join(", ")}.`);
    return null;
  };

  const ids = new Set<string>();
  for (const m of [...data.chords, ...data.webs]) {
    if (ids.has(m.id)) problems.push(`Two members are called "${m.id}". Give each member its own name.`);
    ids.add(m.id);
  }
  const bearingIds = new Set<string>();
  for (const b of data.bearings) {
    if (bearingIds.has(b.id)) problems.push(`Two bearings are called "${b.id}". Give each bearing its own name.`);
    bearingIds.add(b.id);
  }

  const chords: Chord[] = [];
  for (const c of data.chords) {
    let a = point(c.from, `Chord ${c.id}`), b = point(c.to, `Chord ${c.id}`);
    if (!a || !b) continue;
    let chord = c;
    if (b.x < a.x) {
      [a, b] = [b, a];
      chord = { ...c, from: c.to, to: c.from, startCut: c.endCut, endCut: c.startCut };
    }
    if (b.x - a.x < 1) {
      problems.push(`Chord ${c.id} doesn't run along the span: "${c.from}" and "${c.to}" are at the same distance from the left end. Enter an upright member as a web.`);
      continue;
    }
    const d = unit(sub(b, a));
    const inward = c.kind === "top" ? add({ x: 0, y: 0 }, left(d), -1) : left(d);
    chords.push({ data: chord, a, b, d, inward, inner: { p: add(a, inward, c.depthMm), d }, ring: [] });
  }
  const webs: Web[] = [];
  for (const w of data.webs) {
    const a = point(w.from, `Web ${w.id}`), b = point(w.to, `Web ${w.id}`);
    if (!a || !b) continue;
    if (dist(a, b) < 1) {
      problems.push(`Web ${w.id} has no length: "${w.from}" and "${w.to}" are the same place.`);
      continue;
    }
    const d = unit(sub(b, a));
    const n = left(d);
    // "left" puts the line on the web's left edge in the elevation (its lower edge when it is level).
    const toRight = n.x > 1e-9 || (Math.abs(n.x) <= 1e-9 && n.y > 0) ? 1 : -1;
    const [lo, hi] = w.line === "left" ? [0, w.depthMm] : w.line === "right" ? [-w.depthMm, 0] : [-w.depthMm / 2, w.depthMm / 2];
    webs.push({ data: w, a, b, d, lo: toRight === 1 ? lo : -hi, hi: toRight === 1 ? hi : -lo, rings: [] });
  }
  if (problems.length > 0) return { ok: false, problems };

  // The profile: each chord line in one connected chain, the top one above the bottom one, neither crossing.
  for (const kind of ["top", "bottom"] as const) {
    const chain = chords.filter((c) => c.data.kind === kind).sort((p, q) => p.a.x - q.a.x);
    if (chain.length === 0) problems.push(`The truss has no ${kind} chord. Add at least one chord with kind "${kind}".`);
    chain.slice(1).forEach((c, i) => {
      const before = chain[i];
      if (before && dist(before.b, c.a) > ON_LINE_MM) problems.push(`${kind === "top" ? "Top" : "Bottom"} chords ${before.data.id} and ${c.data.id} don't meet: ${before.data.id} ends at ${len(before.b.x)} and ${c.data.id} starts at ${len(c.a.x)}. End both at one panel point.`);
    });
  }
  chords.forEach((c, i) => chords.slice(i + 1).forEach((q) => {
    const at = crossing(c.a, c.b, q.a, q.b);
    if (at) problems.push(`The profile crosses itself: chord ${c.data.id} crosses chord ${q.data.id} ${len(at.x)} from the left end. Check the panel points of both.`);
  }));
  const zAt = (kind: "top" | "bottom", x: number): number | null => {
    const c = chords.find((k) => k.data.kind === kind && x >= k.a.x - 1e-6 && x <= k.b.x + 1e-6);
    return c ? c.a.y + (c.d.y / c.d.x) * (x - c.a.x) : null;
  };
  if (problems.length === 0) {
    const under = [...new Set(chords.flatMap((c) => [c.a.x, c.b.x]))].find((x) => {
      const [top, bottom] = [zAt("top", x), zAt("bottom", x)];
      return top !== null && bottom !== null && top < bottom - ON_LINE_MM;
    });
    if (under !== undefined) problems.push(`The top chord is below the bottom chord ${len(under)} from the left end. Check the heel height and the panel points there.`);
  }

  // What each web's ends stand on.
  const chordsAt = (p: Vec2) => chords.filter((c) => nearest(p, c.a, c.b).gap <= ON_LINE_MM);
  const websThrough = (p: Vec2, self: Web) => webs.filter((w) => w !== self && nearest(p, w.a, w.b).gap <= ON_LINE_MM && dist(p, w.a) > ON_LINE_MM && dist(p, w.b) > ON_LINE_MM);
  const websEnding = (p: Vec2, self: Web) => webs.filter((w) => w !== self && (dist(p, w.a) <= ON_LINE_MM || dist(p, w.b) <= ON_LINE_MM));
  for (const w of webs) for (const [p, name] of [[w.a, w.data.from], [w.b, w.data.to]] as const) {
    if (chordsAt(p).length > 0 || websThrough(p, w).length > 0 || websEnding(p, w).length > 1) continue;
    const gap = Math.min(...chords.map((c) => nearest(p, c.a, c.b).gap));
    problems.push(`Web ${w.data.id} doesn't touch a chord at panel point "${name}": the nearest chord edge is ${len(gap)} away. Put the point on the chord's outside edge, or on another web.`);
  }
  webs.forEach((w, i) => {
    for (const q of webs.slice(i + 1)) {
      const at = crossing(w.a, w.b, q.a, q.b);
      if (at) problems.push(`Webs ${w.data.id} and ${q.data.id} cross ${len(at.x)} from the left end, away from a panel point. They lie in one plane, so end one of them at the other.`);
    }
    for (const c of chords) {
      const at = crossing(w.a, w.b, c.a, c.b);
      if (at) problems.push(`Web ${w.data.id} passes through chord ${c.data.id} ${len(at.x)} from the left end. End it at a panel point on that chord.`);
    }
  });
  if (problems.length > 0) return { ok: false, problems };

  // Chords: a strip from the outside edge inward, each end cut.
  const strip = (p: Vec2, d: Vec2, n: Vec2, lo: number, hi: number, l: number): Vec2[] => [add(add(p, d, -LONG), n, lo), add(add(p, d, l + LONG), n, lo), add(add(p, d, l + LONG), n, hi), add(add(p, d, -LONG), n, hi)];
  for (const c of chords) {
    const middle = add(add(c.a, sub(c.b, c.a), 0.5), c.inward, c.data.depthMm / 2);
    let ring = strip(c.a, c.d, c.inward, 0, c.data.depthMm, dist(c.a, c.b));
    for (const [p, how] of [[c.a, c.data.startCut], [c.b, c.data.endCut]] as const) {
      const next = chords.find((q) => q !== c && q.data.kind === c.data.kind && (dist(q.a, p) <= ON_LINE_MM || dist(q.b, p) <= ON_LINE_MM));
      const line = next ? miter(p, c.inner, next.inner, c.d) : how === "square" ? { p, d: left(c.d) } : { p, d: { x: 0, y: 1 } };
      ring = cut(ring, line, middle);
    }
    c.ring = ring;
  }
  for (const c of chords) {
    if (c.data.kind !== "bottom") continue;
    for (const t of chords) if (t.data.kind === "top" && convexIntersectionArea(c.ring, t.ring) > 0.01) c.ring = cut(c.ring, t.inner, add(t.inner.p, t.inward, 10));
    if (c.ring.length < 3) problems.push(`Nothing is left of bottom chord ${c.data.id} under the top chord. Check the heel height against the top chord's depth.`);
  }

  // Webs: a strip along the line, cut to what each end stands on, then to its neighbours.
  for (const w of webs) {
    const l = dist(w.a, w.b);
    const middle = add(add(w.a, sub(w.b, w.a), 0.5), left(w.d), (w.lo + w.hi) / 2);
    w.rings = [strip(w.a, w.d, left(w.d), w.lo, w.hi, l)];
    const clip = (line: Line, keep: Vec2) => { w.rings = w.rings.map((r) => cut(r, line, keep)).filter((r) => r.length > 2); };
    for (const [p, far] of [[w.a, w.b], [w.b, w.a]] as const) {
      const on = chordsAt(p);
      if (on.length > 0) {
        for (const kind of ["top", "bottom"] as const) {
          const here = on.filter((c) => c.data.kind === kind).sort((x, y) => x.a.x - y.a.x);
          const [first, second] = here;
          if (!first) continue;
          const inside = (c: Chord) => add(c.inner.p, c.inward, 10);
          const turn = second ? cross(first.d, second.d) * (kind === "top" ? -1 : 1) : 0;
          if (second && turn < -1e-6) {
            // The chords turn away from the web (the ridge of a scissor's bottom chord): it is notched over both.
            const at = miter(first.b, first.inner, second.inner, first.d);
            const parts = [first, second].map((c) => w.rings.map((r) => cut(cut(r, at, add(at.p, c === first ? first.d : second.d, c === first ? -10 : 10)), c.inner, inside(c))));
            w.rings = parts.flat().filter((r) => r.length > 2 && areaOf(r) > 1);
          } else for (const c of here) clip(c.inner, inside(c));
        }
      } else for (const h of websThrough(p, w)) {
        const n = left(h.d);
        const away = dot(sub(far, h.a), n) > 0;
        clip({ p: add(h.a, n, away ? h.hi : h.lo), d: h.d }, far);
      }
      if (on.length === 0 && websThrough(p, w).length === 0) clip({ p, d: left(w.d) }, middle);
    }
    // One that ends on another web beside a chord (an attic's side wall under its ceiling) is cut to that chord too.
    for (const c of chords) if (![w.a, w.b].some((p) => chordsAt(p).includes(c)) && overlapOf(w.rings, [c.ring]) > 1) clip(c.inner, add(c.inner.p, c.inward, 10));
  }
  const ends = (w: Web, p: Vec2): Vec2 | null => (dist(w.a, p) <= ON_LINE_MM ? w.d : dist(w.b, p) <= ON_LINE_MM ? { x: -w.d.x, y: -w.d.y } : null);
  const places: Vec2[] = [];
  for (const p of webs.flatMap((w) => [w.a, w.b])) if (!places.some((q) => dist(p, q) <= ON_LINE_MM)) places.push(p);
  for (const p of places) {
    const here = webs.flatMap((w) => { const d = ends(w, p); return d ? [{ w, d, turn: Math.atan2(d.y, d.x) }] : []; }).sort((a, b) => a.turn - b.turn);
    // Neighbours first, then the pairs with a web between them.
    for (let step = 1; step < here.length; step++) for (let i = 0; i < here.length; i++) {
      const a = here[i], b = here[(i + step) % here.length];
      if (!a || !b || a.w === b.w || overlapOf(a.w.rings, b.w.rings) < 1) continue;
      const way = cross(a.d, b.d) >= 0 ? 1 : -1;
      const edge = (e: typeof a, sideways: number): Line => {
        const along = e.d.x === e.w.d.x && e.d.y === e.w.d.y ? 1 : -1;
        const reach = sideways * along > 0 ? e.w.hi : e.w.lo;
        return { p: add(p, left(e.w.d), reach), d: e.d };
      };
      const [ea, eb] = [edge(a, way), edge(b, -way)];
      const at = meet(ea, eb);
      if (!at || dist(at, p) < 0.01) continue;
      const line = { p, d: unit(sub(at, p)) };
      const split = [side(line, add(p, a.d, 100)), side(line, add(p, b.d, 100))] as const;
      if (split[0] * split[1] >= 0) continue;
      a.w.rings = a.w.rings.map((r) => cut(r, line, add(p, a.d, 100))).filter((r) => r.length > 2);
      b.w.rings = b.w.rings.map((r) => cut(r, line, add(p, b.d, 100))).filter((r) => r.length > 2);
    }
  }

  const members: WoodTrussMember[] = [];
  const pieces: { readonly id: string; readonly rings: readonly (readonly Vec2[])[] }[] = [];
  const keep = (m: { readonly id: string; readonly size: string; readonly grade?: string | undefined }, role: WoodTrussRole, rings: readonly Vec2[][], d: Vec2) => {
    const outline = rings.slice(1).reduce<Vec2[] | null>((whole, ring) => (whole ? joined(whole, ring) : null), rings[0] ?? null);
    if (!outline || outline.length < 3 || areaOf(outline) < 1) {
      problems.push(`Nothing is left of ${role === "web" ? "web" : "chord"} ${m.id} once its ends are cut to the members it meets. Check its panel points and size.`);
      return;
    }
    const reach = outline.map((p) => dot(p, d));
    const round = (v: number) => Math.round(v * 1000) / 1000 + 0;
    members.push({ id: m.id, role, size: m.size, ...(m.grade ? { grade: m.grade } : {}), outline: outline.map((p) => ({ x: round(p.x), y: round(p.y) })), lengthMm: Math.round((Math.max(...reach) - Math.min(...reach)) * 10) / 10 });
    pieces.push({ id: m.id, rings });
  };
  for (const c of chords) if (c.ring.length > 2) keep(c.data, c.data.kind === "top" ? "top_chord" : "bottom_chord", [c.ring], c.d);
  for (const w of webs) keep(w.data, "web", w.rings, w.d);
  pieces.forEach((a, i) => pieces.slice(i + 1).forEach((b) => {
    const mm2 = overlapOf(a.rings, b.rings);
    if (mm2 > OVERLAP_MM2) warnings.push(`${a.id} and ${b.id} overlap in the elevation. Check their panel points and sizes against the drawing.`);
  }));

  const timber = (rings: readonly (readonly Vec2[])[], x: number): [number, number][] => rings.flatMap((r) => {
    const ys = r.flatMap((a, i) => {
      const b = r[(i + 1) % r.length] ?? a;
      return Math.min(a.x, b.x) <= x && Math.max(a.x, b.x) >= x && Math.abs(b.x - a.x) > 1e-9 ? [a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y)] : [];
    });
    return ys.length > 0 ? [[Math.min(...ys), Math.max(...ys)] as [number, number]] : [];
  });
  const [minX, maxX] = [Math.min(...chords.filter((c) => c.data.kind === "bottom").map((c) => c.a.x)), Math.max(...chords.filter((c) => c.data.kind === "bottom").map((c) => c.b.x))];
  for (const b of data.bearings) {
    const to = b.fromMm + b.widthMm;
    const inset = Math.min(1, b.widthMm / 10);
    const gaps = [b.fromMm + inset, (b.fromMm + to) / 2, to - inset].flatMap((x) => {
      const under = pieces.flatMap((p) => timber(p.rings, x)).map(([z]) => z);
      return under.length > 0 ? [Math.min(...under.map((z) => Math.abs(z - b.elevationMm)))] : [];
    });
    const seated = gaps.length > 0 && Math.min(...gaps) <= SEAT_MM;
    // A truss hung by its top chord bears past the bottom chord's end: right where timber sits on it.
    if ((b.fromMm < minX - ON_LINE_MM || to > maxX + ON_LINE_MM) && !seated) problems.push(`Bearing ${b.id} (${len(b.fromMm)} to ${len(to)} from the left end) is outside the truss's span, which runs from ${len(minX)} to ${len(maxX)}. Check its distance from the left end.`);
    else if (!seated) problems.push(`Bearing ${b.id} doesn't touch the truss: ${gaps.length > 0 ? `the nearest underside there is ${len(Math.min(...gaps))} from its top` : "there is no member above it"}. Check its distance from the left end and its height.`);
  }

  const plates = data.plates.map((p) => {
    const a = (p.angleDeg * Math.PI) / 180;
    const u = { x: Math.cos(a), y: Math.sin(a) };
    const c = { x: p.xMm, y: p.zMm };
    return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([i, j]) => add(add(c, u, (i * p.lengthMm) / 2), left(u), (j * p.widthMm) / 2));
  });
  plates.forEach((ring, i) => {
    const p = data.plates[i];
    const on = pieces.filter((m) => overlapOf([ring], m.rings) > OVERLAP_MM2);
    const name = `The plate ${p?.at ? `at ${p.at}` : `${len(p?.xMm ?? 0)} from the left end`}`;
    if (on.length === 0) problems.push(`${name} doesn't cover any member. Check its position.`);
    else if (on.length === 1) warnings.push(`${name} covers only ${on[0]?.id}, so it joins nothing. Check its position and size.`);
  });
  return problems.length > 0 ? { ok: false, problems } : { ok: true, members, plates, warnings };
}

/** The underside of the truss over a stretch of its span: the elevation a bearing there is at when the drawing gives none. */
export function woodTrussSeatMm(data: Pick<WoodTrussData, "chords" | "points">, fromMm: number, widthMm: number): number | null {
  const zs = data.chords.flatMap((c) => {
    const [p, q] = [data.points[c.from], data.points[c.to]];
    if (c.kind !== "bottom" || !p || !q || p[0] === q[0]) return [];
    return [fromMm, fromMm + widthMm].flatMap((x) => (x >= Math.min(p[0], q[0]) - ON_LINE_MM && x <= Math.max(p[0], q[0]) + ON_LINE_MM ? [p[1] + ((q[1] - p[1]) * (x - p[0])) / (q[0] - p[0])] : []));
  });
  return zs.length > 0 ? Math.min(...zs) : null;
}
