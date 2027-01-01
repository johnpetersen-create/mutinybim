// SPDX-License-Identifier: Apache-2.0
import { clipPolygonToConvex, elementLevel, signedPolygonArea, elementsOfKind, slabIsSloped, type BimElement, type Slab, type Vec2 } from "@permitzip/bim-kernel";
import { clip, convexHull2, feet, verticalSpan, type LinkedRef, type RuleParamDef, type RuleParamValue } from "@permitzip/bim-lint";
import { checkStairArrival } from "./stair-arrival";
import { insideSlab, resolvedStair, slabEdges, slabTop, spansAt, type CodeScene, type CodeSolid } from "./building-code-geometry";
import { asStair, stairLandingDepth, STAIR_KIND, type StairFlightLayout, type StairLandingLayout, type StairRecord } from "./kinds";
import { RAILING_KIND } from "./railing";
import { blockersIn, flightZone, landingZone } from "./stair-blocked";

/**
 * Building-code geometry checks for stairs, guards and parking garages.
 *
 * Each check names the IBC 2021 section it reads (a wall or column standing in
 * a flight is plain geometry and names none), and every limit is a typed
 * parameter defaulting to the IBC 2021 value, so a jurisdiction or project
 * that adopts other numbers sets them (`checks.configureRules`) instead of
 * editing code. A check returns one item per thing it measured:
 *
 * - `fail`: measured, and outside the limit;
 * - `pass`: measured, and within it (the item carries the evidence);
 * - `unverified`: the model lacks what the check needs (no guard, wall or
 *   railing modelled at an open edge; no floor at a stair's foot), or
 *   stairs are in a linked model (`linked-stairs.ts`).
 *
 * The lint rules (`building-code-rules.ts`) report fails and unverified items
 * as findings; `checks.buildingCode` returns every item, passes included.
 * Check limits and methods against the adopted code before relying on them.
 */

export const CODE_EDITION = "IBC 2021";

/** The section of a check on the model's own geometry, with no code section behind it. */
export const NO_SECTION = "no code section";

export const STAIR_RISER_TREAD_RULE = "architecture.stair_riser_tread";
export const STAIR_WIDTH_RULE = "architecture.stair_width";
export const STAIR_LANDING_RULE = "architecture.stair_landing";
export const STAIR_FLIGHT_RISE_RULE = "architecture.stair_flight_rise";
export const STAIR_HEADROOM_RULE = "architecture.stair_headroom";
export const STAIR_BLOCKED_RULE = "architecture.stair_blocked";
export const GUARD_HEIGHT_RULE = "architecture.guard_height";
export const GARAGE_CLEAR_HEIGHT_RULE = "architecture.garage_clear_height";
export const GARAGE_VEHICLE_BARRIER_RULE = "architecture.garage_vehicle_barrier";
export const GARAGE_OPENNESS_RULE = "architecture.garage_openness";

export type CodeStatus = "fail" | "pass" | "unverified";

export interface CodeMarker {
  readonly level: string;
  readonly x_ft: number;
  readonly y_ft: number;
  readonly z_ft: number;
}

/** One measured condition. Lengths are in `unit` (inches, feet or percent). */
export interface CodeCheckItem {
  readonly rule: string;
  /** Code and section, e.g. "IBC 2021 1011.5.2", or `NO_SECTION` for a check that reads none. */
  readonly section: string;
  readonly status: CodeStatus;
  /** Ours. Empty for stairs in a linked model. */
  readonly elementIds: readonly string[];
  /** The stairs and flights of one linked model that a review couldn't measure. */
  readonly linked?: readonly LinkedRef[];
  /** What was measured: "flight 1", "edge 3", "tier Level 2". Part of a finding's id. */
  readonly subject: string;
  readonly measured?: number;
  readonly required?: number;
  readonly unit?: "in" | "ft" | "%";
  readonly message: string;
  readonly at: CodeMarker;
  /** More figures the check worked out (openness ratios, counts), by name. */
  readonly values?: Readonly<Record<string, number>>;
}

export type CodeParams = Readonly<Record<string, RuleParamValue>>;

/** Per-run memo shared by every subject (one tier's openness, one scan per stair). */
export type Once = <T>(key: string, compute: () => T) => T;

export interface BuildingCodeCheck {
  readonly id: string;
  readonly section: string;
  readonly title: string;
  readonly severity: "error" | "warning";
  readonly kinds: readonly string[];
  readonly params: Readonly<Record<string, RuleParamDef>>;
  evaluate(scene: CodeScene, el: BimElement, params: CodeParams, once: Once): readonly CodeCheckItem[];
}

const IN = 25.4;
const FT = 304.8;
const EPS = 3; // mm: rounding allowance on a measured limit
const NEAR_FLOOR_MM = 600; // a floor this close to a stair's level is the floor it stands on
const SURFACE_KINDS = new Set(["slab", "roof", STAIR_KIND, "stair"]);

const num = (p: CodeParams, key: string, fallback: number): number => {
  const v = p[key];
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
};
const words = (p: CodeParams, key: string, fallback: readonly string[]): readonly string[] => {
  const v = p[key];
  return Array.isArray(v) ? v.filter((w): w is string => typeof w === "string" && w.trim().length > 0).map((w) => w.trim().toLowerCase()) : fallback;
};
const r2 = (v: number) => Math.round(v * 100) / 100;
const inch = (mm: number) => r2(mm / IN);
const ftOf = (mm: number) => r2(mm / FT);
/** Inches as a drawing reads them, to the nearest 1/8 in. */
const inText = (mm: number) => `${Math.round((mm / IN) * 8) / 8} in.`;
const ftInText = (mm: number) => {
  const total = Math.round(mm / IN);
  return `${total < 0 ? "-" : ""}${Math.floor(Math.abs(total) / 12)}'-${Math.abs(total) % 12}"`;
};

function levelName(scene: CodeScene, el: BimElement): string {
  const level = elementLevel(scene.model.elements, el);
  if (level) return level.name;
  const id = (el as { levelId?: unknown }).levelId;
  const named = typeof id === "string" ? scene.model.elements[id] : undefined;
  return named?.kind === "level" ? named.name : "";
}

function marker(level: string, p: Vec2, z: number): CodeMarker {
  return { level, x_ft: feet(p.x, 2), y_ft: feet(p.y, 2), z_ft: feet(z, 2) };
}

/** One unverified item for a slab these checks can't measure: sloped (a ramp), or with no level. */
function notMeasured(scene: CodeScene, el: Slab, rule: string, section: string, what: string, subject = "slab"): CodeCheckItem {
  const n = Math.max(1, el.outline.length);
  const c = { x: el.outline.reduce((s, q) => s + q.x, 0) / n, y: el.outline.reduce((s, q) => s + q.y, 0) / n };
  const why = slabIsSloped(el) ? "it slopes, and only flat floors are measured" : "it has no level";
  return { rule, section, status: "unverified", elementIds: [el.id], subject: `${subject} not measured`, at: marker(levelName(scene, el), c, 0), message: clip(`${what} not checked on ${el.id}: ${why} (${section}).`) };
}

const VEHICLE_WORDS_DEF: RuleParamDef = {
  type: "string_list",
  default: ["parking", "garage", "ramp", "vehicle", "drive aisle"],
  description: "Words that mark a slab as a vehicle area: matched against the slab's mark, live-load use and other text values, and its type's name.",
};

// ── Stairs ─────────────────────────────────────────────────────────────────

interface StairContext {
  readonly stair: StairRecord;
  readonly flights: readonly StairFlightLayout[];
  readonly firstFlight: StairFlightLayout;
  readonly lastFlight: StairFlightLayout;
  readonly landings: readonly StairLandingLayout[];
  readonly level: string;
}

function stairContext(scene: CodeScene, el: BimElement, once: Once): StairContext | null {
  return once(`architecture.code.stair:${el.id}`, () => {
    const stair = asStair(el);
    const resolved = stair && resolvedStair(scene.model.elements, stair);
    if (!stair || !resolved) return null;
    const { flights, landings } = resolved.layout;
    const firstFlight = flights[0], lastFlight = flights.at(-1);
    if (!firstFlight || !lastFlight) throw new Error("The stair layout has no flights.");
    return { stair, flights, firstFlight, lastFlight, landings, level: levelName(scene, el) };
  });
}

function unresolvedStair(rule: string, section: string, scene: CodeScene, el: BimElement): CodeCheckItem[] {
  const stair = asStair(el);
  const at = marker(levelName(scene, el), stair?.start ?? { x: 0, y: 0 }, 0);
  return [{
    rule, section, status: "unverified", elementIds: [el.id], subject: "stair", at,
    message: "Stair not checked: it has no level above to rise to, or no width or run. Set its top level.",
  }];
}

const flightPoint = (f: StairFlightLayout, d: number, side = 0): Vec2 => ({
  x: f.start.x + f.u.x * d + f.n.x * (f.widthMm / 2) * side,
  y: f.start.y + f.u.y * d + f.n.y * (f.widthMm / 2) * side,
});
/** The line through the nosings: height above a point `d` along the flight. */
const nosingZ = (f: StairFlightLayout, d: number) => f.z0 + f.riserMm + d * (f.treadMm > 0 ? f.riserMm / f.treadMm : 0);

/** The top of the floor slab at a point near `z`, or null when none is modelled there. */
function floorTopNear(scene: CodeScene, p: Vec2, z: number, exclude: string): { readonly top: number; readonly id: string } | null {
  let best: { top: number; id: string } | null = null;
  for (const s of spansAt(scene, p.x, p.y, z - NEAR_FLOOR_MM, z + NEAR_FLOOR_MM, (solid) => solid.id !== exclude && SURFACE_KINDS.has(solid.kind))) {
    if (s.hi < z - NEAR_FLOOR_MM || s.hi > z + NEAR_FLOOR_MM) continue;
    if (!best || Math.abs(s.hi - z) < Math.abs(best.top - z)) best = { top: s.hi, id: s.solid.id };
  }
  return best;
}

const RISER_TREAD_PARAMS = {
  riser_min_in: { type: "number", default: 4, unit: "in", min: 0, max: 12, description: "Lowest riser allowed (IBC 2021 1011.5.2)." },
  riser_max_in: { type: "number", default: 7, unit: "in", min: 1, max: 12, description: "Highest riser allowed (IBC 2021 1011.5.2)." },
  tread_min_in: { type: "number", default: 11, unit: "in", min: 6, max: 24, description: "Shallowest tread allowed, nosing to nosing (IBC 2021 1011.5.2)." },
  uniformity_in: { type: "number", default: 0.375, unit: "in", min: 0, max: 2, description: "Largest difference between the tallest and shortest riser, or deepest and shallowest tread, in one flight, the floors at the foot and head included (IBC 2021 1011.5.4)." },
} as const satisfies Readonly<Record<string, RuleParamDef>>;

function riserTread(scene: CodeScene, el: BimElement, p: CodeParams, once: Once): CodeCheckItem[] {
  const section = `${CODE_EDITION} 1011.5.2, 1011.5.4`;
  const c = stairContext(scene, el, once);
  if (!c) return unresolvedStair(STAIR_RISER_TREAD_RULE, section, scene, el);
  const rMin = num(p, "riser_min_in", 4) * IN, rMax = num(p, "riser_max_in", 7) * IN;
  const tMin = num(p, "tread_min_in", 11) * IN, tol = num(p, "uniformity_in", 0.375) * IN;
  const items: CodeCheckItem[] = [];
  const last = c.flights.length - 1;
  // The first and last risers are set by the floors, not the stair: read them from the slabs modelled there.
  const { firstFlight: first, lastFlight: end } = c;
  const foot = floorTopNear(scene, flightPoint(first, -150), first.z0, el.id);
  const headPoint = flightPoint(end, end.runMm + 150);
  const arrival = c.stair.arrivalSlabId ? checkStairArrival(scene.model.elements, c.stair, 0) : null;
  const head = arrival?.slabTopMm !== undefined && arrival.slabId
    ? { top: arrival.slabTopMm, id: arrival.slabId }
    : floorTopNear(scene, headPoint, end.z1, el.id);
  c.flights.forEach((f, i) => {
    const subject = `flight ${i + 1}`;
    const at = marker(c.level, flightPoint(f, f.runMm / 2), (f.z0 + f.z1) / 2);
    const bad: string[] = [];
    if (f.riserMm > rMax + EPS) bad.push(`risers ${inText(f.riserMm)} exceed ${inText(rMax)}`);
    if (f.riserMm < rMin - EPS) bad.push(`risers ${inText(f.riserMm)} are under ${inText(rMin)}`);
    if (f.treadMm < tMin - EPS) bad.push(`treads ${inText(f.treadMm)} are under ${inText(tMin)}`);
    items.push({
      rule: STAIR_RISER_TREAD_RULE, section: `${CODE_EDITION} 1011.5.2`, status: bad.length ? "fail" : "pass", elementIds: [el.id], subject, at,
      measured: inch(f.riserMm), required: inch(rMax), unit: "in",
      values: { riser_in: inch(f.riserMm), tread_in: inch(f.treadMm), risers: f.risers },
      message: clip(bad.length
        ? `Stair ${subject}: ${bad.join("; ")} (${CODE_EDITION} 1011.5.2).`
        : `Stair ${subject}: ${f.risers} risers at ${inText(f.riserMm)}, treads ${inText(f.treadMm)}; within ${inText(rMin)} to ${inText(rMax)} and ${inText(tMin)} min.`),
    });
    // Uniformity: risers inside a native flight are equal; the floors decide the first and last.
    const risers = [f.riserMm];
    const ids: string[] = [el.id];
    let missing = "";
    if (i === 0) {
      if (foot) {
        risers.push(f.z0 + f.riserMm - foot.top);
        ids.push(foot.id);
      } else missing = "no floor slab modelled at the foot";
    }
    if (i === last) {
      if (head) {
        risers.push(f.riserMm + (head.top - f.z1));
        ids.push(head.id);
      } else missing = missing ? "no floor slab modelled at the foot or head" : "no floor slab modelled at the head";
    }
    const spread = Math.max(...risers) - Math.min(...risers);
    const uniformAt = marker(c.level, i === 0 ? flightPoint(f, 0) : flightPoint(f, f.runMm), i === 0 ? f.z0 : f.z1);
    items.push({
      rule: STAIR_RISER_TREAD_RULE, section: `${CODE_EDITION} 1011.5.4`,
      status: spread > tol + EPS / 3 ? "fail" : missing ? "unverified" : "pass",
      elementIds: [...new Set(ids)], subject: `${subject} uniformity`, at: uniformAt,
      measured: inch(spread), required: inch(tol), unit: "in",
      values: { tallest_riser_in: inch(Math.max(...risers)), shortest_riser_in: inch(Math.min(...risers)) },
      message: clip(spread > tol + EPS / 3
        ? `Stair ${subject}: risers vary by ${inText(spread)} with the floor slabs (${inText(Math.min(...risers))} to ${inText(Math.max(...risers))}); limit ${inText(tol)}.`
        : missing
          ? `Stair ${subject}: riser uniformity unverified, ${missing}.`
          : `Stair ${subject}: risers vary by ${inText(spread)} including the floors; limit ${inText(tol)}.`),
    });
  });
  return items;
}

const WIDTH_PARAMS = {
  min_width_in: { type: "number", default: 44, unit: "in", min: 24, max: 120, description: "Narrowest stair allowed (IBC 2021 1011.2)." },
  reduced_min_width_in: { type: "number", default: 36, unit: "in", min: 24, max: 120, description: "Narrowest stair allowed when it serves fewer occupants than reduced_below_occupants (IBC 2021 1011.2 exception 1)." },
  reduced_below_occupants: { type: "number", default: 50, unit: "occupants", min: 0, max: 10000, description: "Occupant load under which the reduced width applies." },
  occupant_load: { type: "number", default: 50, unit: "occupants", min: 0, max: 100000, description: "Occupant load the stairs serve (IBC 2021 1004). The default assumes 50 or more." },
} as const satisfies Readonly<Record<string, RuleParamDef>>;

function stairWidth(scene: CodeScene, el: BimElement, p: CodeParams, once: Once): CodeCheckItem[] {
  const section = `${CODE_EDITION} 1011.2`;
  const c = stairContext(scene, el, once);
  if (!c) return unresolvedStair(STAIR_WIDTH_RULE, section, scene, el);
  const reduced = num(p, "occupant_load", 50) < num(p, "reduced_below_occupants", 50);
  const need = (reduced ? num(p, "reduced_min_width_in", 36) : num(p, "min_width_in", 44)) * IN;
  const w = c.stair.widthMm;
  const f = c.firstFlight;
  const ok = w >= need - EPS;
  return [{
    rule: STAIR_WIDTH_RULE, section, status: ok ? "pass" : "fail", elementIds: [el.id], subject: "width",
    at: marker(c.level, flightPoint(f, f.runMm / 2), f.z0), measured: inch(w), required: inch(need), unit: "in",
    message: clip(`Stair width ${inText(w)} ${ok ? "meets" : "is under"} the ${inText(need)} minimum (${section}${reduced ? ", fewer than the occupant limit" : ""}).`),
  }];
}

const LANDING_PARAMS = {
  straight_run_cap_in: { type: "number", default: 48, unit: "in", min: 0, max: 240, description: "On a straight run, a landing need be no deeper than this even on a wider stair (IBC 2021 1011.6)." },
} as const satisfies Readonly<Record<string, RuleParamDef>>;

function stairLanding(scene: CodeScene, el: BimElement, p: CodeParams, once: Once): CodeCheckItem[] {
  const section = `${CODE_EDITION} 1011.6`;
  const c = stairContext(scene, el, once);
  if (!c) return unresolvedStair(STAIR_LANDING_RULE, section, scene, el);
  const w = c.stair.widthMm;
  const straight = (c.stair.form ?? "straight") === "straight";
  const need = straight ? Math.min(w, num(p, "straight_run_cap_in", 48) * IN) : w;
  const { u } = c.firstFlight;
  return c.landings.map((l, i) => {
    // Depth in the direction of travel: the landing's extent along the first flight.
    const depth = stairLandingDepth(l, u);
    const cx = l.outline.reduce((s, q) => s + q.x, 0) / l.outline.length;
    const cy = l.outline.reduce((s, q) => s + q.y, 0) / l.outline.length;
    const ok = depth >= need - EPS;
    const landing = {
      rule: STAIR_LANDING_RULE, section, elementIds: [el.id], subject: `landing ${i + 1}`,
      at: marker(c.level, { x: cx, y: cy }, l.zTop), required: inch(need), unit: "in",
    } as const;
    // Older stairs draw at least the stair width. That extra depth cannot establish
    // compliance when the depth saved on the stair is short of the minimum.
    const saved = c.stair.landingDepthMm;
    if (ok && c.stair.treadMm === undefined && saved !== undefined && saved < need - EPS && depth - saved > EPS) {
      return {
        ...landing, status: "unverified",
        values: { saved_depth_in: inch(saved), drawn_depth_in: inch(depth) },
        message: clip(`Stair landing ${i + 1} was saved at ${inch(saved)} in. and drawn at ${inch(depth)} in. Verify the depth against the ${inch(need)} in. minimum (${section}).`),
      } satisfies CodeCheckItem;
    }
    return {
      ...landing, status: ok ? "pass" : "fail", measured: inch(depth),
      message: clip(`Stair landing ${i + 1} is ${inText(depth)} deep in the direction of travel; ${ok ? "meets" : "under"} the ${inText(need)} minimum (${section}).`),
    } satisfies CodeCheckItem;
  });
}

const FLIGHT_RISE_PARAMS = {
  max_rise_ft: { type: "number", default: 12, unit: "ft", min: 1, max: 40, description: "Highest a flight may rise between floors or landings (IBC 2021 1011.8)." },
} as const satisfies Readonly<Record<string, RuleParamDef>>;

function flightRise(scene: CodeScene, el: BimElement, p: CodeParams, once: Once): CodeCheckItem[] {
  const section = `${CODE_EDITION} 1011.8`;
  const c = stairContext(scene, el, once);
  if (!c) return unresolvedStair(STAIR_FLIGHT_RISE_RULE, section, scene, el);
  const max = num(p, "max_rise_ft", 12) * FT;
  return c.flights.map((f, i) => {
    const rise = f.z1 - f.z0;
    const ok = rise <= max + EPS;
    return {
      rule: STAIR_FLIGHT_RISE_RULE, section, status: ok ? "pass" : "fail", elementIds: [el.id], subject: `flight ${i + 1}`,
      at: marker(c.level, flightPoint(f, f.runMm / 2), (f.z0 + f.z1) / 2), measured: ftOf(rise), required: ftOf(max), unit: "ft",
      message: clip(`Stair flight ${i + 1} rises ${ftInText(rise)} between landings; ${ok ? "within" : "over"} the ${ftInText(max)} limit (${section}).`),
    } satisfies CodeCheckItem;
  });
}

const HEADROOM_PARAMS = {
  min_headroom_in: { type: "number", default: 80, unit: "in", min: 60, max: 120, description: "Least clear height above the nosing line and landings (IBC 2021 1011.3)." },
} as const satisfies Readonly<Record<string, RuleParamDef>>;

const NOT_OVERHEAD = new Set(["wall", "column", RAILING_KIND]);

const OVERHEAD_GAP_MM = 25; // Ignore material resting at or crossing the walking surface.

/** The lowest thing over a set of points, each with its walking height. */
function lowestAbove(scene: CodeScene, points: readonly { p: Vec2; z: number }[], searchMm: number, exclude: ReadonlySet<string>, skipKinds: ReadonlySet<string>) {
  let best: { clear: number; id: string; p: Vec2; z: number } | null = null;
  for (const { p, z } of points) {
    for (const s of spansAt(scene, p.x, p.y, z + OVERHEAD_GAP_MM, z + searchMm, (solid) => !exclude.has(solid.id) && !skipKinds.has(solid.kind))) {
      if (s.lo <= z + OVERHEAD_GAP_MM) continue; // resting on it or standing through it: not overhead
      const clear = s.lo - z;
      if (!best || clear < best.clear) best = { clear, id: s.solid.id, p, z };
    }
  }
  return best;
}

/**
 * A floor or beam can end between nosings. Over a flat underside the least
 * clearance is at the uphill end of its overlap with the flight. Clip each
 * convex piece separately so a floor opening stays open.
 */
function flightEdgeClearance(scene: CodeScene, f: StairFlightLayout, search: number, best: ReturnType<typeof lowestAbove>) {
  const strip = [flightPoint(f, 0, -1), flightPoint(f, f.runMm, -1), flightPoint(f, f.runMm, 1), flightPoint(f, 0, 1)];
  const xs = strip.map(p => p.x), ys = strip.map(p => p.y);
  const near = scene.near({
    min: { x: Math.min(...xs), y: Math.min(...ys), z: f.z0 },
    max: { x: Math.max(...xs), y: Math.max(...ys), z: f.z1 + search },
  });
  for (const solid of near) {
    const kind = scene.model.elements[solid.id]?.kind;
    if (kind !== "slab" && kind !== "beam") continue;
    for (const piece of solid.pieces()) {
      const overlap = clipPolygonToConvex(convexHull2(piece.points), strip);
      if (Math.abs(signedPolygonArea(overlap)) < 1e-6) continue; // touching the side alone is clear
      for (const p of overlap) {
        const d = (p.x - f.start.x) * f.u.x + (p.y - f.start.y) * f.u.y;
        const z = nosingZ(f, d);
        const span = verticalSpan(piece, p.x, p.y);
        if (!span || span.lo <= z + OVERHEAD_GAP_MM || span.lo > z + search) continue;
        const clear = span.lo - z;
        if (!best || clear < best.clear) best = { clear, id: solid.id, p, z };
      }
    }
  }
  return best;
}

function headroom(scene: CodeScene, el: BimElement, p: CodeParams, once: Once): CodeCheckItem[] {
  const section = `${CODE_EDITION} 1011.3`;
  const c = stairContext(scene, el, once);
  if (!c) return unresolvedStair(STAIR_HEADROOM_RULE, section, scene, el);
  const need = num(p, "min_headroom_in", 80) * IN;
  const search = Math.max(need * 1.5, 3000);
  const self = new Set([el.id]);
  const out: CodeCheckItem[] = [];
  const judge = (subject: string, points: { p: Vec2; z: number }[], fallback: { p: Vec2; z: number }, flight?: StairFlightLayout) => {
    const sampled = lowestAbove(scene, points, search, self, NOT_OVERHEAD);
    const low = flight ? flightEdgeClearance(scene, flight, search, sampled) : sampled;
    const ok = !low || low.clear >= need - EPS;
    const at = low ? marker(c.level, low.p, low.z) : marker(c.level, fallback.p, fallback.z);
    out.push({
      rule: STAIR_HEADROOM_RULE, section, status: ok ? "pass" : "fail", elementIds: low ? [el.id, low.id] : [el.id], subject, at,
      ...(low ? { measured: inch(low.clear) } : {}), required: inch(need), unit: "in",
      message: clip(low
        ? `Stair ${subject}: headroom ${ftInText(low.clear)} under ${scene.model.elements[low.id]?.kind ?? "an element"} ${low.id}; ${ok ? "meets" : "under"} the ${ftInText(need)} minimum (${section}).`
        : `Stair ${subject}: nothing modelled within ${ftInText(search)} above the nosings (${section}).`),
    });
  };
  c.flights.forEach((f, i) => {
    const points: { p: Vec2; z: number }[] = [];
    for (let k = 0; k <= f.treads; k++) {
      for (const side of [-0.9, 0, 0.9]) {
        const d = Math.min(k * f.treadMm, f.runMm - 1);
        points.push({ p: flightPoint(f, d, side), z: nosingZ(f, d) });
      }
    }
    judge(`flight ${i + 1}`, points, { p: flightPoint(f, f.runMm / 2), z: nosingZ(f, f.runMm / 2) }, f);
  });
  c.landings.forEach((l, i) => {
    const cx = l.outline.reduce((s, q) => s + q.x, 0) / l.outline.length;
    const cy = l.outline.reduce((s, q) => s + q.y, 0) / l.outline.length;
    const points = [{ x: cx, y: cy }, ...l.outline.map((q) => ({ x: q.x + (cx - q.x) * 0.1, y: q.y + (cy - q.y) * 0.1 }))].map((q) => ({ p: q, z: l.zTop }));
    judge(`landing ${i + 1}`, points, { p: { x: cx, y: cy }, z: l.zTop });
  });
  return out;
}

const BLOCKED_PARAMS = {
  edge_allowance_in: { type: "number", default: 1, unit: "in", min: 0, max: 12, description: "How far a wall or column may reach over the edge of a flight or landing before it is reported. A wall built against a stair often laps it by its finish." },
  clear_height_in: { type: "number", default: 80, unit: "in", min: 24, max: 120, description: "Height above the nosing line and landings to keep free of walls and columns." },
} as const satisfies Readonly<Record<string, RuleParamDef>>;

/** Unread walls and columns named in one item; its message counts them all. */
const MAX_NAMED_UNREAD = 20;

function stairBlocked(scene: CodeScene, el: BimElement, p: CodeParams, once: Once): CodeCheckItem[] {
  const section = NO_SECTION;
  const c = stairContext(scene, el, once);
  if (!c) return unresolvedStair(STAIR_BLOCKED_RULE, section, scene, el);
  const edge = num(p, "edge_allowance_in", 1) * IN, height = num(p, "clear_height_in", 80) * IN;
  const judge = (subject: string, zone: ReturnType<typeof flightZone>, middle: Vec2, middleZ: number): CodeCheckItem[] => {
    const base = { rule: STAIR_BLOCKED_RULE, section, subject };
    const at = marker(c.level, middle, middleZ);
    if (!zone) return [{ ...base, status: "unverified", elementIds: [el.id], at, message: `Stair ${subject} not checked for walls and columns in the way: it has no width or run to walk on.` }];
    const found = blockersIn(scene, el, zone);
    if (found.length === 0) {
      return [{ ...base, status: "pass", elementIds: [el.id], at, message: `Stair ${subject}: no wall or column of this model in the way, up to ${ftInText(height)} above the ${zone.across ? "nosings" : "landing"}.` }];
    }
    // One item for everything unread: a file that isn't loaded can leave out every wall it holds.
    const unread = found.filter((b) => !b.read), [first] = unread;
    const missed: CodeCheckItem[] = first ? [{
      ...base, status: "unverified", elementIds: [el.id, ...unread.slice(0, MAX_NAMED_UNREAD).map((b) => b.id)], at: marker(c.level, first.p, first.z),
      message: clip(unread.length === 1
        ? `Stair ${subject} not checked against ${first.what} ${first.id}: its shape can't be read.`
        : `Stair ${subject} not checked against ${unread.length} walls and columns whose shapes can't be read, ${first.id} among them.`),
    }] : [];
    return [...found.filter((b) => b.read).map((b): CodeCheckItem => {
      const spot = { ...base, elementIds: [el.id, b.id], at: marker(c.level, b.p, b.z) };
      const width = zone.across?.widthMm;
      const takes = b.takesMm === undefined || width === undefined ? "" : b.takesMm >= width - EPS ? `, across its whole ${inText(width)} width` : `, which takes ${inText(b.takesMm)} of its ${inText(width)} width`;
      return {
        ...spot, status: "fail",
        ...(b.takesMm === undefined || width === undefined ? {} : { measured: inch(b.takesMm), unit: "in" as const, values: { blocked_width_in: inch(b.takesMm), stair_width_in: inch(width) } }),
        message: clip(`Stair ${subject} is blocked by ${b.what} ${b.id}${takes}${b.underMm > 0 ? `, from ${ftInText(b.underMm)} up` : ""}.`),
      };
    }), ...missed];
  };
  return [
    ...c.flights.flatMap((f, i) => judge(`flight ${i + 1}`, flightZone(f, edge, height), flightPoint(f, f.runMm / 2), nosingZ(f, f.runMm / 2))),
    ...c.landings.flatMap((l, i) => {
      const n = l.outline.length;
      return judge(`landing ${i + 1}`, landingZone(l, edge, height), { x: l.outline.reduce((s, q) => s + q.x, 0) / n, y: l.outline.reduce((s, q) => s + q.y, 0) / n }, l.zTop);
    }),
  ];
}

// ── Open edges: guards and vehicle barriers ───────────────────────────────────

export interface EdgeSpec {
  readonly a: Vec2;
  readonly b: Vec2;
  /** Unit normal away from the walking surface. */
  readonly out: Vec2;
  /** Walking height at a distance along the edge from `a`. */
  walk(s: number): number;
  /** Supply the full vertical range for a non-linear walk such as a roof. */
  readonly walkRange?: { readonly minTop: number; readonly maxTop: number };
  readonly requiredMm: number;
  readonly dropMm: number;
  readonly reachMm: number;
  readonly bandMm: number;
  readonly maxGapMm: number;
  /** The walking surface itself: never its own guard. */
  readonly self: ReadonlySet<string>;
  /** Pieces not built yet at the moment read (a later construction stage): neither a guard nor somewhere to stand or fall to. */
  readonly notYet?: ReadonlySet<string>;
}

export interface EdgeScan {
  readonly lengthMm: number;
  /** Stations where the drop calls for a guard or barrier. */
  readonly needed: number;
  readonly ok: number;
  readonly low: number;
  readonly missing: number;
  readonly stations: number;
  readonly neededMm: number;
  readonly lowMm: number;
  readonly missingMm: number;
  readonly maxDropMm: number;
  /** The lowest guard top found where one is needed, above the walking surface. */
  readonly lowestMm?: number;
  readonly worst?: { readonly p: Vec2; readonly z: number };
  readonly guardIds: readonly string[];
}

/** One station of an edge walk: its drop and, where the drop calls for one, what stands at the edge. */
export interface EdgeStation {
  /** Distance of the station's middle along the edge from `a`, mm. */
  readonly s: number;
  /** Half the station's length along the edge, mm. */
  readonly halfMm: number;
  readonly p: Vec2;
  /** Walking height at the station, mm. */
  readonly z: number;
  readonly dropMm: number;
  /** `clear`: the drop is within the limit. Otherwise the guard found is `ok`, `low` or `missing` (25 mm or less). */
  readonly state: "clear" | "ok" | "low" | "missing";
  /** Height of the guard found above the walking surface, mm (0 where the drop is within the limit). */
  readonly guardMm: number;
  readonly guardIds: readonly string[];
  /** Surfaces limiting the drop to within the threshold, including lower landings. */
  readonly standIds?: readonly string[];
}

/**
 * Walk an open edge in stations. At each, find the drop within `reachMm`
 * outward (the highest surface below, else grade), and where it is more
 * than `dropMm`, the top of whatever stands at the edge: modelled pieces
 * stacked from the walking surface up with gaps no larger than `maxGapMm`.
 * Floors, roofs and stairs are somewhere to stand, never a guard.
 */
export function scanEdgeStations(scene: CodeScene, e: EdgeSpec): EdgeStation[] {
  const len = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y);
  if (!(len > 0)) return [];
  const ux = (e.b.x - e.a.x) / len, uy = (e.b.y - e.a.y) / len;
  const step = Math.max(300, len / 60);
  const n = Math.max(1, Math.round(len / step));
  const reaches = [25, e.reachMm / 3, (2 * e.reachMm) / 3, e.reachMm].filter((r, i, all) => r > 0 && all.indexOf(r) === i);
  const stations: EdgeStation[] = [];
  // Keep the regular probes for changes in the drop. A cap on their number
  // must never bridge an opening between two guards, even on a very long edge.
  const cuts = Array.from({ length: n + 1 }, (_, i) => i * len / n);
  const range = e.walkRange ?? (() => {
    const a = e.walk(0), b = e.walk(len);
    return { minTop: Math.min(a, b), maxTop: Math.max(a, b) };
  })();
  const returns: { at: number; start: boolean; corner: Vec2; solid: CodeSolid }[] = [];
  const depth = (p: Vec2) => (e.a.x - p.x) * e.out.x + (e.a.y - p.y) * e.out.y;
  const project = (p: Vec2) => (p.x - e.a.x) * ux + (p.y - e.a.y) * uy;
  const split = (s: number) => { if (s > 0 && s < len) cuts.push(s); };
  for (const solid of scene.near({
    min: { x: Math.min(e.a.x, e.b.x) - e.bandMm, y: Math.min(e.a.y, e.b.y) - e.bandMm, z: range.minTop - 2 * e.maxGapMm - 25 },
    max: { x: Math.max(e.a.x, e.b.x) + e.bandMm, y: Math.max(e.a.y, e.b.y) + e.bandMm, z: range.maxTop + 3 * e.requiredMm },
  })) {
    // Keep the same station cuts for every stage. Only credit pieces already built.
    if (e.self.has(solid.id)) continue;
    const path = solid.guardPath ?? [];
    for (const v of path) split(project(v));
    // At a corner an inset rail can turn continuously onto the adjacent edge.
    // Only credit the same physical bend, never two separate near-miss ends.
    for (let i = 1; i < path.length - 1; i++) {
      const prev = path[i - 1], v = path[i], next = path[i + 1];
      if (!prev || !v || !next || depth(v) < 0 || depth(v) > e.bandMm) continue;
      const at = project(v);
      if (at < 0 || at > len || Math.min(at, len - at) > e.bandMm) continue;
      const start = at < len / 2;
      const wraps = (arm: Vec2, back: Vec2) =>
        (project(arm) - at) * (start ? 1 : -1) > e.bandMm && Math.abs(depth(arm) - depth(v)) < 1 &&
        Math.abs(project(back) - at) < 1 && depth(back) > e.bandMm;
      if (wraps(prev, next) || wraps(next, prev)) returns.push({ at, start, corner: v, solid });
    }
    const wall = solid.wall;
    if (!wall) continue;
    const a = project(wall.start);
    const ratio = (project(wall.end) - a) / Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
    for (const h of wall.holes) {
      split(a + h.from * ratio);
      split(a + h.to * ratio);
    }
  }
  cuts.sort((a, b) => a - b);
  let previous = 0;
  for (const end of cuts) {
    const start = previous;
    if (end - start < 1e-6) continue;
    previous = end;
    const s = (start + end) / 2;
    const p = { x: e.a.x + ux * s, y: e.a.y + uy * s };
    const w = e.walk(s);
    // Walk outward. A surface level with the walking one (a floor that carries on, a stair that
    // starts there) is somewhere to stand, not a drop, and nothing past it can be fallen to.
    let floor = w;
    const standIds = new Set<string>();
    for (const r of reaches) {
      const q = { x: p.x + e.out.x * r, y: p.y + e.out.y * r };
      const spans = spansAt(scene, q.x, q.y, scene.gradeMm - 1, w + 25, (solid) => SURFACE_KINDS.has(solid.kind) && !e.notYet?.has(solid.id));
      const level = spans.filter((sp) => sp.lo <= w + 25 && sp.hi >= w - 25);
      if (level.length > 0) {
        for (const sp of level) standIds.add(sp.solid.id);
        break;
      }
      let top = scene.gradeMm;
      for (const sp of spans) if (sp.hi < w - 25 && sp.hi > top) top = sp.hi;
      // A landing below the walking level can still prevent an excessive drop.
      // Each reach contributes, even if a flush floor ends the walk farther out.
      if (top > scene.gradeMm && w - top <= e.dropMm + EPS) {
        for (const sp of spans) if (sp.hi === top) standIds.add(sp.solid.id);
      }
      floor = Math.min(floor, top);
    }
    const drop = w - floor;
    const station = { s, halfMm: (end - start) / 2, p, z: w, dropMm: drop };
    if (drop <= e.dropMm + EPS) {
      stations.push({ ...station, state: "clear", guardMm: 0, guardIds: [], ...(standIds.size ? { standIds: [...standIds].sort() } : {}) });
      continue;
    }
    let best = 0;
    let bestIds: string[] = [];
    for (let o = -e.bandMm; o <= e.bandMm + 1e-6; o += Math.max(25, Math.min(75, e.bandMm / 4 || 25))) {
      const q = { x: p.x + e.out.x * o, y: p.y + e.out.y * o };
      const spans = spansAt(scene, q.x, q.y, w - 2 * e.maxGapMm - 25, w + e.requiredMm * 3, (solid) => !e.self.has(solid.id) && !e.notYet?.has(solid.id) && !SURFACE_KINDS.has(solid.kind))
        .filter((sp) => sp.hi > w + 25)
        .sort((a, b) => a.lo - b.lo);
      let top = w;
      const ids: string[] = [];
      for (const sp of spans) {
        if (sp.lo > top + e.maxGapMm) break;
        if (sp.hi > top) {
          top = sp.hi;
          ids.push(sp.solid.id);
        }
      }
      if (top - w > best) {
        best = top - w;
        bestIds = ids;
      }
    }
    for (const bend of returns) {
      if (bend.start ? s > bend.at : s < bend.at) continue;
      const { solid, corner } = bend;
      if (e.notYet?.has(solid.id)) continue;
      for (const span of spansAt(scene, corner.x, corner.y, w - e.maxGapMm, w + e.requiredMm * 3, item => item.id === solid.id)) {
        if (span.lo <= w + e.maxGapMm && span.hi - w > best) {
          best = span.hi - w;
          bestIds = [solid.id];
        }
      }
    }
    stations.push({ ...station, state: best <= 25 ? "missing" : best < e.requiredMm - EPS ? "low" : "ok", guardMm: best, guardIds: bestIds });
  }
  return stations;
}

/** `scanEdgeStations` summed up: how many stations need a guard and how many have one, too low or none. */
export function scanEdge(scene: CodeScene, e: EdgeSpec): EdgeScan {
  const len = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y);
  const stations = scanEdgeStations(scene, e);
  let needed = 0, ok = 0, low = 0, missing = 0, maxDrop = 0;
  let neededMm = 0, lowMm = 0, missingMm = 0;
  let lowest: number | undefined;
  let worst: { p: Vec2; z: number } | undefined;
  let worstRank = -1;
  const guardIds = new Set<string>();
  for (const st of stations) {
    if (st.dropMm > maxDrop) maxDrop = st.dropMm;
    if (st.state === "clear") continue;
    needed++;
    neededMm += 2 * st.halfMm;
    if (st.state === "low") lowMm += 2 * st.halfMm;
    if (st.state === "missing") missingMm += 2 * st.halfMm;
    for (const id of st.guardIds) guardIds.add(id);
    const rank = st.state === "missing" ? 1 : st.state === "low" ? 2 : 0;
    if (rank === 1) missing++;
    else if (rank === 2) low++;
    else ok++;
    if (rank === 2 && (lowest === undefined || st.guardMm < lowest)) lowest = st.guardMm;
    if (rank > worstRank || (rank === 2 && lowest === st.guardMm)) {
      worstRank = rank;
      worst = { p: st.p, z: st.z };
    }
  }
  return { lengthMm: len, needed, ok, low, missing, neededMm, lowMm, missingMm, stations: stations.length, maxDropMm: maxDrop, ...(lowest !== undefined ? { lowestMm: lowest } : {}), ...(worst ? { worst } : {}), guardIds: [...guardIds].sort() };
}

function edgeItem(rule: string, section: string, subject: string, owner: string, level: string, scan: EdgeScan, need: number, what: string): CodeCheckItem | null {
  if (scan.needed === 0) return null;
  const status: CodeStatus = scan.low > 0 ? "fail" : scan.missing > 0 ? "unverified" : "pass";
  const at = marker(level, scan.worst?.p ?? { x: 0, y: 0 }, scan.worst?.z ?? 0);
  const share = (mm: number) => {
    const percent = Math.round((100 * mm) / scan.neededMm);
    return mm > 0 && !percent ? "<1%" : `${percent}%`;
  };
  const message = status === "fail"
    ? `${subject}: ${what} only ${inText(scan.lowestMm ?? 0)} high over ${share(scan.lowMm)} of the open edge (drop ${ftInText(scan.maxDropMm)}); needs ${inText(need)} (${section}).`
    : status === "unverified"
      ? `${subject}: no ${what} modelled along ${share(scan.missingMm)} of an edge that drops ${ftInText(scan.maxDropMm)}; needs ${inText(need)} (${section}).`
      : `${subject}: ${what} at least ${inText(need)} along the open edge (drop ${ftInText(scan.maxDropMm)}).`;
  return {
    rule, section, status, elementIds: [owner, ...(status === "fail" ? scan.guardIds : [])], subject, at,
    ...(scan.lowestMm !== undefined ? { measured: inch(scan.lowestMm) } : status === "pass" ? { measured: inch(need) } : {}),
    required: inch(need), unit: "in",
    values: { stations: scan.needed, low: scan.low, missing: scan.missing, drop_ft: ftOf(scan.maxDropMm), length_ft: ftOf(scan.lengthMm) },
    message: clip(message),
  };
}

const GUARD_PARAMS = {
  min_height_in: { type: "number", default: 42, unit: "in", min: 24, max: 72, description: "Lowest guard allowed, above the walking surface or the stair nosing line (IBC 2021 1015.3)." },
  drop_in: { type: "number", default: 30, unit: "in", min: 0, max: 120, description: "A guard is required where the surface below is more than this far down (IBC 2021 1015.2)." },
  reach_in: { type: "number", default: 36, unit: "in", min: 0, max: 120, description: "How far out from the edge the drop is measured (IBC 2021 1015.2)." },
  band_in: { type: "number", default: 12, unit: "in", min: 0, max: 48, description: "How far either side of the edge a modelled guard, wall or railing may stand." },
  max_gap_in: { type: "number", default: 6, unit: "in", min: 0, max: 36, description: "Largest vertical gap below or between modelled pieces that still reads as one guard." },
  exempt_words: {
    type: "string_list", default: ["roof ordinary", "canopy"],
    description: "Words that mark a slab as no walking surface (an ordinary roof, a canopy): matched like vehicle_area_words. Its edges are not checked.",
  },
} as const satisfies Readonly<Record<string, RuleParamDef>>;

function guardSpec(p: CodeParams) {
  return {
    requiredMm: num(p, "min_height_in", 42) * IN,
    dropMm: num(p, "drop_in", 30) * IN,
    reachMm: num(p, "reach_in", 36) * IN,
    bandMm: num(p, "band_in", 12) * IN,
    maxGapMm: num(p, "max_gap_in", 6) * IN,
  };
}

function guards(scene: CodeScene, el: BimElement, p: CodeParams, once: Once): CodeCheckItem[] {
  const section = `${CODE_EDITION} 1015.2, 1015.3`;
  const g = guardSpec(p);
  const self = new Set([el.id]);
  const items: CodeCheckItem[] = [];
  if (String(el.kind) === STAIR_KIND) {
    const c = stairContext(scene, el, once);
    if (!c) return unresolvedStair(GUARD_HEIGHT_RULE, section, scene, el);
    c.flights.forEach((f, i) => {
      for (const side of [1, -1] as const) {
        const a = flightPoint(f, 0, side), b = flightPoint(f, f.runMm, side);
        const scan = scanEdge(scene, { ...g, a, b, out: { x: f.n.x * side, y: f.n.y * side }, walk: (s) => nosingZ(f, s), self });
        const item = edgeItem(GUARD_HEIGHT_RULE, section, `stair flight ${i + 1} ${side > 0 ? "left" : "right"} side`, el.id, c.level, scan, g.requiredMm, "guard");
        if (item) items.push(item);
      }
    });
    c.landings.forEach((l, i) => {
      const cx = l.outline.reduce((s, q) => s + q.x, 0) / l.outline.length;
      const cy = l.outline.reduce((s, q) => s + q.y, 0) / l.outline.length;
      l.openEdges.forEach(([a, b], k) => {
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (len < 50) return;
        let out = { x: (b.y - a.y) / len, y: -(b.x - a.x) / len };
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        if ((cx - mx) * out.x + (cy - my) * out.y > 0) out = { x: -out.x, y: -out.y };
        const scan = scanEdge(scene, { ...g, a, b, out, walk: () => l.zTop, self });
        const item = edgeItem(GUARD_HEIGHT_RULE, section, `stair landing ${i + 1} edge ${k + 1}`, el.id, c.level, scan, g.requiredMm, "guard");
        if (item) items.push(item);
      });
    });
    return items;
  }
  if (el.kind !== "slab" || slabNamed(scene, el, words(p, "exempt_words", GUARD_PARAMS.exempt_words.default))) return items;
  const top = slabTop(scene.model.elements, el);
  if (top === null) return [notMeasured(scene, el, GUARD_HEIGHT_RULE, `${CODE_EDITION} 1015.2, 1015.3`, "Guards")];
  const level = levelName(scene, el);
  for (const edge of slabEdges(el)) {
    const scan = scanEdge(scene, { ...g, a: edge.a, b: edge.b, out: edge.out, walk: () => top, self });
    const item = edgeItem(GUARD_HEIGHT_RULE, section, `slab ${edge.ring === "hole" ? "opening " : ""}edge ${edge.index + 1}`, el.id, level, scan, g.requiredMm, "guard");
    if (item) items.push(item);
  }
  return items;
}

// ── Parking garages ────────────────────────────────────────────────────────

/** True when a slab's mark, use or type names a vehicle area. */
export function isVehicleSlab(scene: CodeScene, slab: Slab, vehicleWords: readonly string[]): boolean {
  return slabNamed(scene, slab, vehicleWords);
}

/** True when any of the words is in a slab's text values (mark, live-load use), its type's name or its class. */
function slabNamed(scene: CodeScene, slab: Slab, vehicleWords: readonly string[]): boolean {
  if (vehicleWords.length === 0) return false;
  const texts: string[] = [];
  for (const v of Object.values(slab.values ?? {})) if (typeof v === "string") texts.push(v);
  const type = slab.typeId ? scene.model.elements[slab.typeId] : undefined;
  if (type && "name" in type && typeof type.name === "string") texts.push(type.name);
  if (slab.classId) texts.push(slab.classId);
  const hay = texts.join(" ").toLowerCase().replace(/[_-]+/g, " ");
  return vehicleWords.some((w) => hay.includes(w.replace(/[_-]+/g, " ")));
}

const CLEAR_HEIGHT_PARAMS = {
  min_clear_height_in: { type: "number", default: 84, unit: "in", min: 60, max: 240, description: "Least clear height over vehicle and pedestrian traffic areas, from the deck to the lowest beam, stem, slab, duct, pipe or fixture above (IBC 2021 406.2.2)." },
  sample_spacing_ft: { type: "number", default: 10, unit: "ft", min: 1, max: 50, description: "Grid spacing for points on the deck, besides the corners of everything above it." },
  vehicle_area_words: VEHICLE_WORDS_DEF,
} as const satisfies Readonly<Record<string, RuleParamDef>>;

const NOT_OVER_TRAFFIC = new Set(["wall", "column", RAILING_KIND, STAIR_KIND, "stair"]);
const MAX_DECK_POINTS = 20000;

function clearHeight(scene: CodeScene, el: BimElement, p: CodeParams): CodeCheckItem[] {
  if (el.kind !== "slab" || !isVehicleSlab(scene, el, words(p, "vehicle_area_words", VEHICLE_WORDS_DEF.default as readonly string[]))) return [];
  const section = `${CODE_EDITION} 406.2.2`;
  const level = levelName(scene, el);
  const top = slabTop(scene.model.elements, el);
  const need = num(p, "min_clear_height_in", 84) * IN;
  const outline = el.outline;
  const cx = outline.reduce((s, q) => s + q.x, 0) / Math.max(1, outline.length);
  const cy = outline.reduce((s, q) => s + q.y, 0) / Math.max(1, outline.length);
  if (top === null) return [notMeasured(scene, el, GARAGE_CLEAR_HEIGHT_RULE, section, "Garage clear height", "deck")];
  const above = scene.levels.find((l) => l.elevationMm > top + 1000);
  const search = above ? above.elevationMm - top + 600 : Math.max(need * 2, 6000);
  // Points: a grid on the deck, its corners, and the corners and centre of every piece above it.
  const xs = outline.map((q) => q.x), ys = outline.map((q) => q.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const spacing = Math.max(num(p, "sample_spacing_ft", 10) * FT, Math.sqrt(((x1 - x0) * (y1 - y0)) / (MAX_DECK_POINTS / 2)));
  const pts: Vec2[] = [];
  for (let x = x0 + spacing / 2; x < x1; x += spacing) for (let y = y0 + spacing / 2; y < y1; y += spacing) pts.push({ x, y });
  for (const q of outline) pts.push({ x: q.x + (cx - q.x) * 0.02, y: q.y + (cy - q.y) * 0.02 });
  const box = { min: { x: x0, y: y0, z: top + 25 }, max: { x: x1, y: y1, z: top + search } };
  for (const solid of scene.near(box)) {
    if (solid.id === el.id || NOT_OVER_TRAFFIC.has(solid.kind) || solid.box.max.z <= top + 25) continue;
    for (const piece of solid.pieces()) {
      if (pts.length >= MAX_DECK_POINTS) break;
      const mx = piece.points.reduce((s, q) => s + q.x, 0) / piece.points.length;
      const my = piece.points.reduce((s, q) => s + q.y, 0) / piece.points.length;
      pts.push({ x: mx, y: my });
      for (const q of piece.points) pts.push({ x: q.x + (mx - q.x) * 0.01, y: q.y + (my - q.y) * 0.01 });
    }
  }
  const onDeck = pts.filter((q) => insideSlab(el, q.x, q.y)).map((q) => ({ p: q, z: top }));
  const low = lowestAbove(scene, onDeck, search, new Set([el.id]), NOT_OVER_TRAFFIC);
  const ok = !low || low.clear >= need - EPS;
  return [{
    rule: GARAGE_CLEAR_HEIGHT_RULE, section, status: ok ? "pass" : "fail", elementIds: low ? [el.id, low.id] : [el.id], subject: "deck",
    at: low ? marker(level, low.p, top) : marker(level, { x: cx, y: cy }, top),
    ...(low ? { measured: inch(low.clear) } : {}), required: inch(need), unit: "in",
    values: { points: onDeck.length },
    message: clip(low
      ? `Garage deck clear height ${ftInText(low.clear)} under ${scene.model.elements[low.id]?.kind ?? "an element"} ${low.id}; ${ok ? "meets" : "under"} the ${ftInText(need)} minimum (${section}).`
      : `Garage deck: nothing modelled over the traffic area within ${ftInText(search)} (${section}).`),
  }];
}

const BARRIER_PARAMS = {
  min_height_in: { type: "number", default: 33, unit: "in", min: 12, max: 72, description: "Lowest vehicle barrier allowed above the deck, 2'-9\" (IBC 2021 406.4.3). Design loads are ASCE 7 4.5.3 and are not checked here." },
  drop_in: { type: "number", default: 12, unit: "in", min: 0, max: 120, description: "A barrier is required where the deck edge drops more than this (IBC 2021 406.4.3)." },
  band_in: { type: "number", default: 24, unit: "in", min: 0, max: 72, description: "How far either side of the edge a modelled barrier, spandrel or wall may stand." },
  max_gap_in: { type: "number", default: 12, unit: "in", min: 0, max: 36, description: "Largest vertical gap below or between modelled pieces (cables, rails) that still reads as one barrier." },
  vehicle_area_words: VEHICLE_WORDS_DEF,
} as const satisfies Readonly<Record<string, RuleParamDef>>;

function vehicleBarriers(scene: CodeScene, el: BimElement, p: CodeParams): CodeCheckItem[] {
  if (el.kind !== "slab" || !isVehicleSlab(scene, el, words(p, "vehicle_area_words", VEHICLE_WORDS_DEF.default as readonly string[]))) return [];
  const section = `${CODE_EDITION} 406.4.3`;
  const top = slabTop(scene.model.elements, el);
  if (top === null) return [notMeasured(scene, el, GARAGE_VEHICLE_BARRIER_RULE, section, "Vehicle barriers")];
  const level = levelName(scene, el);
  const spec = {
    requiredMm: num(p, "min_height_in", 33) * IN,
    dropMm: num(p, "drop_in", 12) * IN,
    reachMm: 300,
    bandMm: num(p, "band_in", 24) * IN,
    maxGapMm: num(p, "max_gap_in", 12) * IN,
  };
  const items: CodeCheckItem[] = [];
  for (const edge of slabEdges(el)) {
    const scan = scanEdge(scene, { ...spec, a: edge.a, b: edge.b, out: edge.out, walk: () => top, self: new Set([el.id]) });
    const item = edgeItem(GARAGE_VEHICLE_BARRIER_RULE, section, `deck ${edge.ring === "hole" ? "opening " : ""}edge ${edge.index + 1}`, el.id, level, scan, spec.requiredMm, "vehicle barrier");
    if (item) items.push(item);
  }
  return items;
}

const OPENNESS_PARAMS = {
  min_open_area_pct: { type: "number", default: 20, unit: "%", min: 0, max: 100, description: "Openings on each tier as a share of its total perimeter wall area, perimeter times tier height (IBC 2021 406.5.2)." },
  min_open_length_pct: { type: "number", default: 40, unit: "%", min: 0, max: 100, description: "Aggregate length of the openings as a share of the tier's perimeter (IBC 2021 406.5.2)." },
  min_open_sides: { type: "number", default: 2, unit: "sides", min: 1, max: 4, description: "Fewest sides (N, E, S, W) the openings are spread over (IBC 2021 406.5.2)." },
  band_in: { type: "number", default: 24, unit: "in", min: 0, max: 72, description: "How far either side of the deck edge a spandrel, wall, column or beam counts as perimeter construction." },
  vehicle_area_words: VEHICLE_WORDS_DEF,
} as const satisfies Readonly<Record<string, RuleParamDef>>;

export interface TierOpenness {
  readonly levelId: string;
  readonly slabIds: readonly string[];
  readonly perimeterMm: number;
  readonly tierHeightMm: number;
  readonly openAreaMm2: number;
  readonly openLengthMm: number;
  readonly sides: Readonly<Record<"N" | "E" | "S" | "W", number>>;
  readonly worst: { readonly p: Vec2; readonly z: number };
}

/** Everything that blocks air at a garage's perimeter: guards that let air through do not. */
const blocksAir = (solid: CodeSolid) => !solid.airy && !["part", "run_segment", "run_fitting", "opening"].includes(solid.kind);

function sideOf(out: Vec2): "N" | "E" | "S" | "W" {
  return Math.abs(out.x) >= Math.abs(out.y) ? (out.x > 0 ? "E" : "W") : out.y > 0 ? "N" : "S";
}

/** One tier's perimeter openness: every vehicle deck on a level, its outer edges and what stands along them. */
/** Gap between two decks' plan extents within which they count as one garage. */
const TIER_JOIN_MM = 1000;

/**
 * The flat vehicle decks on one level, grouped into garages: decks whose plan
 * extents come within 1 m of each other are one tier. Two garages on the same
 * level are measured apart. Sorted ids in each group.
 */
export function vehicleDeckGroups(scene: CodeScene, levelId: string, vehicleWords: readonly string[]): readonly (readonly string[])[] {
  const elements = scene.model.elements;
  const decks = elementsOfKind(elements, "slab")
    .filter((e): e is Slab => e.placement?.kind === "area" && e.placement.levelId === levelId && !slabIsSloped(e) && isVehicleSlab(scene, e, vehicleWords))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const boxes = decks.map((d) => {
    const xs = d.outline.map((q) => q.x), ys = d.outline.map((q) => q.y);
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  });
  // Sweep by the left edge, then assemble groups in the original id order.
  // Do not allocate a copy of the remaining decks for each comparison.
  const sorted = boxes.map((box, index) => ({ ...box, index })).sort((a, b) => a.x0 - b.x0);
  const parent = decks.map((_, i) => i);
  const find = (i: number): number => {
    let root = i;
    for (;;) {
      const up = parent[root];
      if (up === undefined) throw new Error(`Vehicle deck ${root} has no group.`);
      if (up === root) break;
      root = up;
    }
    parent[i] = root;
    return root;
  };
  sorted.forEach((a, i) => {
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      if (!b || b.x0 - a.x1 > TIER_JOIN_MM) break;
      const gap = Math.max(a.x0 - b.x1, b.x0 - a.x1, a.y0 - b.y1, b.y0 - a.y1);
      if (gap <= TIER_JOIN_MM) parent[find(b.index)] = find(a.index);
    }
  });
  const groups = new Map<number, string[]>();
  decks.forEach((d, i) => {
    const root = find(i);
    const group = groups.get(root);
    if (group) group.push(d.id);
    else groups.set(root, [d.id]);
  });
  return [...groups.values()];
}

/** Openness of the garage tier on `levelId` that holds `slabIds` (one group from `vehicleDeckGroups`; absent: every flat vehicle deck on the level). */
export function tierOpenness(scene: CodeScene, levelId: string, vehicleWords: readonly string[], bandMm: number, slabIds?: readonly string[]): TierOpenness | null {
  const elements = scene.model.elements;
  const only = slabIds ? new Set(slabIds) : null;
  const decks = elementsOfKind(elements, "slab").filter((e): e is Slab => e.placement?.kind === "area" && e.placement.levelId === levelId && (!only || only.has(e.id)) && !slabIsSloped(e) && isVehicleSlab(scene, e, vehicleWords));
  const level = elements[levelId];
  if (decks.length === 0 || level?.kind !== "level") return null;
  const above = scene.levels.find((l) => l.elevationMm > level.elevationMm + 1000 && (elements[l.id] as { buildingStory?: boolean } | undefined)?.buildingStory !== false);
  if (!above) return null;
  let perimeter = 0, openArea = 0, openLength = 0;
  const sides = { N: 0, E: 0, S: 0, W: 0 };
  let worst: { p: Vec2; z: number; open: number } | null = null;
  for (const deck of decks) {
    const top = slabTop(elements, deck);
    if (top === null) continue;
    const H = above.elevationMm - level.elevationMm;
    for (const edge of slabEdges(deck)) {
      if (edge.ring === "hole") continue;
      const len = Math.hypot(edge.b.x - edge.a.x, edge.b.y - edge.a.y);
      const ux = (edge.b.x - edge.a.x) / len, uy = (edge.b.y - edge.a.y) / len;
      const step = Math.max(300, len / 80);
      const n = Math.max(1, Math.round(len / step));
      const ds = len / n;
      for (let i = 0; i < n; i++) {
        const s = (i + 0.5) * ds;
        const p = { x: edge.a.x + ux * s, y: edge.a.y + uy * s };
        // Another floor just past the edge (a stair tower, a ramp, the next deck) puts this stretch inside the tier.
        const past = { x: p.x + edge.out.x * 150, y: p.y + edge.out.y * 150 };
        if (spansAt(scene, past.x, past.y, top - 600, top + 600, (x) => x.kind === "slab" || x.kind === "roof").some((x) => Math.abs(x.hi - top) <= 600)) continue;
        perimeter += ds;
        const covered: { lo: number; hi: number }[] = [];
        for (let o = -bandMm; o <= bandMm + 1e-6; o += 75) {
          const q = { x: p.x + edge.out.x * o, y: p.y + edge.out.y * o };
          for (const sp of spansAt(scene, q.x, q.y, top, top + H, blocksAir)) {
            if (sp.solid.id === deck.id) continue;
            covered.push({ lo: Math.max(top, sp.lo), hi: Math.min(top + H, sp.hi) });
          }
        }
        covered.sort((a, b) => a.lo - b.lo);
        let solid = 0, cursor = top;
        for (const c of covered) {
          if (c.hi <= cursor) continue;
          solid += c.hi - Math.max(cursor, c.lo);
          cursor = c.hi;
        }
        const open = Math.max(0, H - solid);
        openArea += open * ds;
        if (open >= 25) {
          openLength += ds;
          sides[sideOf(edge.out)] += open * ds;
        }
        if (!worst || open < worst.open) worst = { p, z: top, open };
      }
    }
  }
  if (perimeter <= 0) return null;
  return {
    levelId, slabIds: decks.map((d) => d.id).sort(), perimeterMm: perimeter, tierHeightMm: above.elevationMm - level.elevationMm,
    openAreaMm2: openArea, openLengthMm: openLength, sides, worst: worst ?? { p: { x: 0, y: 0 }, z: level.elevationMm },
  };
}

function openness(scene: CodeScene, el: BimElement, p: CodeParams, once: Once): CodeCheckItem[] {
  const vehicleWords = words(p, "vehicle_area_words", VEHICLE_WORDS_DEF.default as readonly string[]);
  if (el.kind !== "slab" || el.placement?.kind !== "area" || !isVehicleSlab(scene, el, vehicleWords)) return [];
  const levelId = el.placement.levelId;
  if (!levelId) return [];
  const section = `${CODE_EDITION} 406.5.2`;
  const bandMm = num(p, "band_in", 24) * IN;
  if (slabIsSloped(el)) return [notMeasured(scene, el, GARAGE_OPENNESS_RULE, section, "Garage openness")];
  const wordsKey = vehicleWords.join("|");
  const group = once(`architecture.code.decks:${levelId}:${wordsKey}`, () => vehicleDeckGroups(scene, levelId, vehicleWords)).find((g) => g.includes(el.id));
  if (!group) return [];
  const tier = once(`architecture.code.tier:${levelId}:${bandMm}:${wordsKey}:${group.join(",")}`, () => tierOpenness(scene, levelId, vehicleWords, bandMm, group));
  if (!tier) return [];
  const level = scene.model.elements[levelId];
  const name = level?.kind === "level" ? level.name : levelId;
  const areaPct = r2((100 * tier.openAreaMm2) / (tier.perimeterMm * tier.tierHeightMm));
  const lengthPct = r2((100 * tier.openLengthMm) / tier.perimeterMm);
  const openSides = (Object.keys(tier.sides) as (keyof typeof tier.sides)[]).filter((k) => tier.sides[k] > 0);
  const needArea = num(p, "min_open_area_pct", 20), needLength = num(p, "min_open_length_pct", 40), needSides = num(p, "min_open_sides", 2);
  const bad: string[] = [];
  if (areaPct < needArea) bad.push(`openings ${areaPct}% of the wall area (min ${needArea}%)`);
  if (lengthPct < needLength) bad.push(`${lengthPct}% of the perimeter length (min ${needLength}%)`);
  if (openSides.length < needSides) bad.push(`open on ${openSides.length} side${openSides.length === 1 ? "" : "s"} (min ${needSides})`);
  return [{
    rule: GARAGE_OPENNESS_RULE, section, status: bad.length ? "fail" : "pass", elementIds: tier.slabIds, subject: `tier ${name}`,
    at: marker(name, tier.worst.p, tier.worst.z), measured: areaPct, required: needArea, unit: "%",
    values: {
      open_area_pct: areaPct, open_length_pct: lengthPct, open_sides: openSides.length,
      perimeter_ft: ftOf(tier.perimeterMm), tier_height_ft: ftOf(tier.tierHeightMm),
      open_area_sf: r2(tier.openAreaMm2 / (FT * FT)), wall_area_sf: r2((tier.perimeterMm * tier.tierHeightMm) / (FT * FT)),
    },
    message: clip(bad.length
      ? `Garage tier ${name} is not open enough: ${bad.join("; ")} (${section}).`
      : `Garage tier ${name}: openings ${areaPct}% of wall area, ${lengthPct}% of perimeter, on ${openSides.join(", ")} (${section}).`),
  }];
}

// ── The checks ────────────────────────────────────────────────────────────

/** Every building-code check, in report order. The lint rules and `checks.buildingCode` both read this list. */
export const BUILDING_CODE_CHECKS: readonly BuildingCodeCheck[] = [
  {
    id: STAIR_RISER_TREAD_RULE, section: `${CODE_EDITION} 1011.5.2, 1011.5.4`, severity: "error", kinds: [STAIR_KIND], params: RISER_TREAD_PARAMS,
    title: "Stair riser height, tread depth and their uniformity in a flight, the floor slabs included (IBC 2021 1011.5.2, 1011.5.4)",
    evaluate: riserTread,
  },
  {
    id: STAIR_WIDTH_RULE, section: `${CODE_EDITION} 1011.2`, severity: "error", kinds: [STAIR_KIND], params: WIDTH_PARAMS,
    title: "Stair narrower than the minimum width (IBC 2021 1011.2)",
    evaluate: stairWidth,
  },
  {
    id: STAIR_LANDING_RULE, section: `${CODE_EDITION} 1011.6`, severity: "error", kinds: [STAIR_KIND], params: LANDING_PARAMS,
    title: "Stair landing shallower than the stair width in the direction of travel (IBC 2021 1011.6)",
    evaluate: stairLanding,
  },
  {
    id: STAIR_FLIGHT_RISE_RULE, section: `${CODE_EDITION} 1011.8`, severity: "error", kinds: [STAIR_KIND], params: FLIGHT_RISE_PARAMS,
    title: "Stair flight rising more than 12 ft between landings (IBC 2021 1011.8)",
    evaluate: flightRise,
  },
  {
    id: STAIR_HEADROOM_RULE, section: `${CODE_EDITION} 1011.3`, severity: "error", kinds: [STAIR_KIND], params: HEADROOM_PARAMS,
    title: "Stair headroom under 80 in above the nosing line or a landing (IBC 2021 1011.3)",
    evaluate: headroom,
  },
  {
    id: STAIR_BLOCKED_RULE, section: NO_SECTION, severity: "error", kinds: [STAIR_KIND], params: BLOCKED_PARAMS,
    title: "Wall or column standing in a stair flight or landing",
    evaluate: stairBlocked,
  },
  {
    id: GUARD_HEIGHT_RULE, section: `${CODE_EDITION} 1015.2, 1015.3`, severity: "error", kinds: [STAIR_KIND, "slab"], params: GUARD_PARAMS,
    title: "Open side of a stair, landing or floor more than 30 in above the surface below without a 42 in guard (IBC 2021 1015.2, 1015.3)",
    evaluate: guards,
  },
  {
    id: GARAGE_CLEAR_HEIGHT_RULE, section: `${CODE_EDITION} 406.2.2`, severity: "error", kinds: ["slab"], params: CLEAR_HEIGHT_PARAMS,
    title: "Parking garage clear height under 7 ft over a traffic area (IBC 2021 406.2.2)",
    evaluate: (scene, el, p) => clearHeight(scene, el, p),
  },
  {
    id: GARAGE_VEHICLE_BARRIER_RULE, section: `${CODE_EDITION} 406.4.3`, severity: "error", kinds: ["slab"], params: BARRIER_PARAMS,
    title: "Parking deck edge dropping more than 1 ft without a 2'-9\" vehicle barrier (IBC 2021 406.4.3; loads per ASCE 7 4.5.3 not checked)",
    evaluate: (scene, el, p) => vehicleBarriers(scene, el, p),
  },
  {
    id: GARAGE_OPENNESS_RULE, section: `${CODE_EDITION} 406.5.2`, severity: "warning", kinds: ["slab"], params: OPENNESS_PARAMS,
    title: "Open parking garage tier with openings under 20% of the perimeter wall area or 40% of its length, or on fewer than 2 sides (IBC 2021 406.5.2)",
    evaluate: openness,
  },
];
