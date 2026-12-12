import { runOuterSize, wallBaseAtMm, elementsOfKind, fineLengthText, hostVoidsOf, lengthText, sizeHeight, sizeWidth, unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { growAabb, measurePair, sharedCentre, type Convex, type P3, type PairMeasure } from "../../geometry/convex";
import { intersectsSlabVoid, measureSlabPair } from "../../geometry/slab-overlap";
import type { BodyRecord } from "../../index-state";
import { boreEntries, convexHull2, isHollowBody, levelElevation } from "../../shapes";
import { clip, feet } from "../format";
import type { RuleContext, RuleDef } from "../registry";

/**
 * Clashes between solids: ours against ours, ours against linked models.
 * Deterministic geometry with tolerance classes (LINT-CLASH-ENGINE.md):
 *
 * - clash-hard: the solids overlap by more than the tolerance (0.5 in.).
 * - clash-self: the same, between two runs of one system (a duct crossing
 *   itself or its own branch, bug log #21).
 * - clash-soft: closer than the clearance (1 in. between services, 2 in. to
 *   structure and architecture), or overlapping within the tolerance.
 *
 * Elements that meet by design (a link, or both joined to the same fitting
 * or segment) are never a clash. Equipment on a slab or roof belongs to the
 * placement rules, not here.
 *
 * - penetration: a straight run passes through a wall inside an opening that
 *   nothing fills (a wall opening, not a door or window), or a riser passes
 *   through a floor slab. Listed, not a clash: someone has to sleeve and seal
 *   it (#847). A crossing outside such an opening stays clash-hard.
 */

const MM_PER_IN = 25.4;
const INITIATORS = new Set(["mep", "equipment"]);
const OUR_OBSTACLES = new Set(["mep", "equipment", "architecture", "structure"]);

interface PairResult {
  readonly other: BodyRecord;
  readonly measure: PairMeasure;
  readonly clearanceMm: number;
  readonly isStructure: boolean;
  readonly clipsHole?: boolean;
}

/** Numerical contact epsilon (mm) so flush tangent faces never false-positive as service hard clashes. */
const SERVICE_OVERLAP_EPS_MM = 0.1;

function isHardOverlap(p: PairResult, tolMm: number): boolean {
  if (p.measure.kind !== "overlap") return false;
  // Two MEP services physically overlapping is always a hard/self clash;
  // tolerance_in applies only against architecture/structure.
  return p.isStructure && !p.clipsHole ? p.measure.depthMm > tolMm : p.measure.depthMm > SERVICE_OVERLAP_EPS_MM;
}

const cache = new WeakMap<RuleContext, Map<string, PairResult[]>>();

function boxGap(a: BodyRecord["box"], b: BodyRecord["box"]): number {
  const dx = Math.max(0, a.min.x - b.max.x, b.min.x - a.max.x);
  const dy = Math.max(0, a.min.y - b.max.y, b.min.y - a.max.y);
  const dz = Math.max(0, a.min.z - b.max.z, b.min.z - a.max.z);
  return Math.hypot(dx, dy, dz);
}

function isSurfaceKind(b: BodyRecord, ctx: RuleContext): boolean {
  if (b.linkedKind === "slab" || b.linkedKind === "roof") return true;
  if (b.elementId) return ctx.model.elements[b.elementId]?.kind === "slab";
  return false;
}

function systemOf(el: BimElement | undefined): string | null {
  return el && (el.kind === "run_segment" || el.kind === "run_fitting") ? (el.systemId as string) : null;
}

function measureNeighbor(ctx: RuleContext, body: BodyRecord, other: BodyRecord, far: number): PairMeasure {
  const a = body.pieces();
  const b = other.pieces();
  const element = b.length > 1 && other.elementId !== null ? ctx.model.elements[other.elementId] : undefined;
  return element?.kind === "slab" ? measureSlabPair(a, b, element, other.box, far) : measurePair(a, b, far);
}

/** The indexed wall box starts at its midpoint base. Preserve its world
 * level and use the same station as the kernel for each hosted cut. */
function voidBase(wall: Extract<BimElement, { kind: "wall" }>, boxBase: number, length: number, profile: readonly { x: number }[]): number {
  let lo = Infinity, hi = -Infinity;
  for (const p of profile) {
    lo = Math.min(lo, p.x);
    hi = Math.max(hi, p.x);
  }
  return boxBase - wallBaseAtMm(wall, length / 2) + wallBaseAtMm(wall, (lo + hi) / 2);
}

/** A hollow insert must span the wall and its complete projected solid must
 * fit a single open profile. Half-plane tests are conservative for concave
 * profiles and never treat a window or door as an unfilled hole. */
function shellFitsWall(model: ModelState, pieces: readonly Convex[], wall: Extract<BimElement, { kind: "wall" }>, base: number): boolean {
  const dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y;
  const len = Math.hypot(dx, dy);
  if (!len) return false;
  let low = Infinity, high = -Infinity;
  const projection = pieces.flatMap((piece) => piece.points.map((p) => {
    const x = p.x - wall.start.x, y = p.y - wall.start.y;
    const depth = (y * dx - x * dy) / len;
    low = Math.min(low, depth);
    high = Math.max(high, depth);
    return { x: (x * dx + y * dy) / len, y: p.z };
  }));
  if (low > -wall.thickness / 2 + 1e-6 || high < wall.thickness / 2 - 1e-6) return false;
  const hull = convexHull2(projection);
  return hostVoidsOf(model.elements, wall.id).some((v) => {
    if (v.role !== "open" || v.profile.length < 3) return false;
    const z = voidBase(wall, base, len, v.profile);
    let sign = 0;
    for (const [i, a] of v.profile.entries()) {
      const b = v.profile[(i + 1) % v.profile.length]!;
      for (const p of hull) {
        const side = (b.x - a.x) * (p.y - z - a.y) - (b.y - a.y) * (p.x - a.x);
        if (Math.abs(side) < 1e-6) continue;
        if (sign && Math.sign(side) !== sign) return false;
        sign = Math.sign(side);
      }
    }
    return sign !== 0;
  });
}

/** Only after SAT proves a clear gap: a run threading the bore does not need
 * the normal between-services clearance. Nearby runs outside still do. */
function threadsShell(model: ModelState, run: BimElement | undefined, pieces: readonly Convex[]): boolean {
  if (run?.kind !== "run_segment" || !isHollowBody(pieces)) return false;
  const first = pieces[0]!;
  const a = first.points[0]!, b = first.points[first.points.length / 2]!;
  const axis = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const dot = (p: P3, q: P3) => p.x * q.x + p.y * q.y + p.z * q.z;
  const length2 = dot(axis, axis);
  const base = levelElevation(model.elements, run.levelId);
  const start = { ...run.start, z: run.start.z + base }, end = { ...run.end, z: run.end.z + base };
  const s = dot(start, axis) - dot(a, axis), t = dot(end, axis) - dot(a, axis);
  if (!length2 || s === t || Math.min(s, t) >= length2 || Math.max(s, t) <= 0) return false;
  // Routing splits a straight riser at the level datum, often inside the
  // sleeve. Only continue across a directly linked, collinear segment.
  const reaches = (port: "start" | "end", target: number): boolean => {
    const here = port === "start" ? s : t;
    if (target === 0 ? here <= 1e-6 : here >= length2 - 1e-6) return true;
    const link = run.links[port];
    const next = link && model.elements[link.elementId];
    if (!link || next?.kind !== "run_segment" || next.systemId !== run.systemId || next.flex) return false;
    const far = link.port === "start" ? next.end : next.start;
    const p = { ...far, z: far.z + levelElevation(model.elements, next.levelId) };
    const station = dot(p, axis) - dot(a, axis);
    if (target === 0 ? station > 1e-6 : station < length2 - 1e-6) return false;
    const u = (station - s) / (t - s);
    return Math.hypot(p.x - start.x - u * (end.x - start.x), p.y - start.y - u * (end.y - start.y), p.z - start.z - u * (end.z - start.z)) < 1e-5;
  };
  if (!reaches(s < t ? "start" : "end", 0) || !reaches(s < t ? "end" : "start", length2)) return false;
  // Project on the cap plane by dropping the largest axis component.
  const ax = Math.abs(axis.x), ay = Math.abs(axis.y), az = Math.abs(axis.z);
  const project = (p: P3) => ax >= ay && ax >= az ? { x: p.y, y: p.z } : ay >= az ? { x: p.x, y: p.z } : { x: p.x, y: p.y };
  const u = -s / (t - s);
  const point = project({ x: start.x + u * (end.x - start.x), y: start.y + u * (end.y - start.y), z: start.z + u * (end.z - start.z) });
  // Test the actual inner ring. A concave outside recess is not a bore.
  return boreEntries(pieces).some((ring) => {
    let inside = false;
    for (let i = 0; i < ring.length; i++) {
      const p = project(ring[i]!), q = project(ring[(i + 1) % ring.length]!);
      if ((p.y > point.y) !== (q.y > point.y) &&
          point.x < p.x + (q.x - p.x) * (point.y - p.y) / (q.y - p.y)) inside = !inside;
    }
    return inside;
  });
}

/** Every body `el` comes within clearance of, measured once per element per run. */
export function pairsOf(ctx: RuleContext, el: BimElement): PairResult[] {
  let byEl = cache.get(ctx);
  if (!byEl) {
    byEl = new Map();
    cache.set(ctx, byEl);
  }
  const known = byEl.get(el.id);
  if (known) return known;
  const out: PairResult[] = [];
  byEl.set(el.id, out);
  if (ctx.pairsFrom !== null && !ctx.pairsFrom.has(el.id)) return out;
  const body = ctx.body(el.id);
  if (!body || !INITIATORS.has(body.kind)) return out;
  const soft = ctx.config.soft_clearance_in * MM_PER_IN;
  const structure = ctx.config.structure_clearance_in * MM_PER_IN;
  const far = Math.max(soft, structure, 1);
  const isPart = el.kind === "part";
  for (const other of ctx.obstaclesNear(growAabb(body.box, far))) {
    if (other.key === body.key) continue;
    // Two elements whose heights are both assumed from different level names can't be compared in height.
    if (body.layer !== null && other.layer !== null && body.layer !== other.layer) continue;
    if (other.elementId) {
      if (!OUR_OBSTACLES.has(other.kind)) continue;
      if (ctx.joined(el.id, other.elementId)) continue;
    } else {
      if (other.kind !== "linked_obstacle" || !ctx.config.include_linked) continue;
    }
    const surface = isSurfaceKind(other, ctx);
    const obstacle = other.elementId ? ctx.model.elements[other.elementId] : undefined;
    if (surface && isPart && (obstacle?.kind !== "slab" || !isHollowBody(body.pieces()))) continue;
    const floor = surface && body.plumb && other.elementId ? ctx.model.elements[other.elementId] : undefined;
    if (surface && body.plumb && (floor?.kind !== "slab" || floor.placement?.kind !== "area" || !floor.placement.holes?.length)) continue;
    const isStructure = other.kind === "architecture" || other.kind === "structure" || (other.kind === "linked_obstacle" && other.linkedKind !== "mep");
    const clearanceMm = isStructure ? structure : soft;
    // Boxes farther apart than the clearance can't hold solids closer than it (overlapping boxes have gap 0 and must still be tested when clearance is 0).
    const gap = boxGap(body.box, other.box);
    if (gap > 0 && gap >= clearanceMm) continue;
    const known = ctx.measured(body.key, other.key, far);
    const measure = known ?? measureNeighbor(ctx, body, other, far);
    if (!known) ctx.remember(body.key, other.key, far, measure);
    if (measure.kind === "gap" && measure.gapMm >= clearanceMm) continue;
    const shell = isPart && isHollowBody(body.pieces());
    if (shell && obstacle?.kind === "wall" && shellFitsWall(ctx.model, body.pieces(), obstacle, other.box.min.z)) continue;
    if (measure.kind === "gap") {
      if (shell && obstacle?.kind === "slab" && intersectsSlabVoid(body.pieces(), other.pieces(), obstacle, other.box)) continue;
      if (shell && threadsShell(ctx.model, obstacle, body.pieces())) continue;
      if (el.kind === "run_segment" && obstacle?.kind === "part" && threadsShell(ctx.model, el, other.pieces())) continue;
    }
    // An ordinary uncut riser retains its penetration review. A riser
    // intersecting both void and solid is an undersized or misplaced cut.
    if (floor?.kind === "slab" && (measure.kind !== "overlap" || !intersectsSlabVoid(body.pieces(), other.pieces(), floor, other.box))) continue;
    out.push({ other, measure, clearanceMm, isStructure, clipsHole: floor?.kind === "slab" || (shell && (obstacle?.kind === "wall" || obstacle?.kind === "slab")) });
  }
  return out;
}

function otherName(ctx: RuleContext, b: BodyRecord): string {
  if (b.linked) return `${b.linked.name || b.linked.ifcClass} (linked)`;
  return b.elementId ? ctx.name(b.elementId) : b.key;
}

/** Ours-against-ours findings are worded from the side the edit changed; only another initiator's run can report it. */
function otherSideSpeaks(ctx: RuleContext, el: BimElement, p: PairResult): boolean {
  return p.other.elementId !== null && INITIATORS.has(p.other.kind) && ctx.changed.has(p.other.elementId) && !ctx.changed.has(el.id);
}

function emitPair(ctx: RuleContext, rule: string, severity: "error" | "warning" | "info", el: BimElement, p: PairResult, message: string, fixHint: string, fixTool: string): void {
  const body = ctx.body(el.id);
  if (!body) return;
  const c = sharedCentre(body.box, p.other.box);
  ctx.emit({
    rule,
    severity,
    elementIds: p.other.elementId ? [el.id, p.other.elementId] : [el.id],
    ...(p.other.linked ? { linked: [p.other.linked] } : {}),
    at: { level: ctx.levelNameOf(el), x_ft: feet(c.x), y_ft: feet(c.y), z_ft: feet(c.z) },
    message: clip(message),
    fix: { tool: fixTool, hint: clip(fixHint, 120) },
  });
}

function moveTool(el: BimElement): string {
  if (el.kind === "part") return "bim_move_elements";
  if (el.kind === "run_segment" || el.kind === "run_fitting") return "bim_offset_run";
  return "bim_move_elements";
}

function hardOrSelf(ctx: RuleContext, el: BimElement, wantSelf: boolean): void {
  const tol = ctx.config.tolerance_in * MM_PER_IN;
  const mySystem = systemOf(el);
  const units = unitSystemOf(ctx.model);
  for (const p of pairsOf(ctx, el)) {
    if (p.measure.kind !== "overlap" || !isHardOverlap(p, tol) || otherSideSpeaks(ctx, el, p)) continue;
    const same = mySystem !== null && p.other.elementId !== null && systemOf(ctx.model.elements[p.other.elementId]) === mySystem;
    if (same !== wantSelf) continue;
    if (!wantSelf && isPenetration(ctx, el, p)) continue;
    const depth = p.measure.depthMm < MM_PER_IN ? fineLengthText(p.measure.depthMm, units) : lengthText(p.measure.depthMm, units);
    const a = ctx.name(el.id);
    const b = otherName(ctx, p.other);
    const rule = wantSelf ? "clash-self" : "clash-hard";
    const message = wantSelf ? `${a} crosses its own system's ${b}, ${depth} deep` : `${a} passes ${depth} into ${b}`;
    const by = lengthText(p.measure.depthMm + tol, units, { round: "up" });
    // A straight run into a wall may be meant to pass: say how to mark that (#847), first, so the clip keeps it.
    const throughWall = !wantSelf && el.kind === "run_segment" && p.other.elementId !== null && ctx.model.elements[p.other.elementId]?.kind === "wall";
    const hint = throughWall ? `if it is meant to pass, add a wall opening there (building.wallOpening); else move it at least ${by}` : `move or reroute ${a} by at least ${by}`;
    emitPair(ctx, rule, "error", el, p, message, hint, moveTool(el));
  }
}


type OpenVoid = ReturnType<typeof hostVoidsOf>[number];

/** Where a straight run crosses a wall, and the open void in that wall the whole section passes through, if any. */
export function openVoidCrossing(model: ModelState, run: BimElement, wall: BimElement, wallBaseZ: number): { readonly void: OpenVoid; readonly at: { x: number; y: number; z: number } } | null {
  if (run.kind !== "run_segment" || wall.kind !== "wall") return null;
  const lx = wall.end.x - wall.start.x;
  const ly = wall.end.y - wall.start.y;
  const len = Math.hypot(lx, ly);
  if (len < 1e-6) return null;
  const u = { x: lx / len, y: ly / len };
  const n = { x: -u.y, y: u.x };
  const z0 = levelElevation(model.elements, run.levelId);
  const a = { x: run.start.x, y: run.start.y, z: run.start.z + z0 };
  const b = { x: run.end.x, y: run.end.y, z: run.end.z + z0 };
  const da = (a.x - wall.start.x) * n.x + (a.y - wall.start.y) * n.y;
  const db = (b.x - wall.start.x) * n.x + (b.y - wall.start.y) * n.y;
  // The segment must reach both faces. A centre-line-only check can
  // approve an oblique run that breaks through the jamb at either face.
  const half = wall.thickness / 2;
  // Route endpoints are stored in whole mm. Allow half a millimetre at
  // each face only. The projected section must still clear the full wall.
  const endRoundingMm = 0.5;
  if (Math.min(da, db) > -half + endRoundingMm || Math.max(da, db) < half - endRoundingMm || da === db) return null;
  const t = da / (da - db);
  const at = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), z: a.z + t * (b.z - a.z) };
  const along = (at.x - wall.start.x) * u.x + (at.y - wall.start.y) * u.y;
  const du = ((b.x - a.x) * u.x + (b.y - a.y) * u.y) / (db - da);
  const dz = (b.z - a.z) / (db - da);
  const size = runOuterSize(run.size, run.insulation);
  const hw = sizeWidth(size) / 2;
  const hh = sizeHeight(size) / 2;
  // Test each edge of the convex opening in host coordinates. Project
  // the swept section along the run onto each wall face. For round pipe
  // the projected support is exact, even at grazing angles.
  for (const v of hostVoidsOf(model.elements, wall.id)) {
    if (v.role !== "open" || v.profile.length < 3) continue;
    const up = at.z - voidBase(wall, wallBaseZ, len, v.profile);
    let winding = 0;
    const fits = v.profile.every((p, i) => {
      const q = v.profile[(i + 1) % v.profile.length]!;
      const x = q.y - p.y;
      const y = p.x - q.x;
      if (x === 0 && y === 0) return true;
      const d = x * (along - p.x) + y * (up - p.y);
      if (winding && Math.sign(d) !== winding) return false;
      winding = Math.sign(d);
      const drift = x * du + y * dz;
      const horizontal = Math.hypot(1, du);
      const width = hw * Math.abs(x * horizontal + y * du * dz / horizontal);
      const height = hh * Math.abs(y) * Math.hypot(horizontal, dz) / horizontal;
      const section = size.shape === "rect" ? width + height : Math.hypot(width, height);
      return Math.abs(d) >= section + half * Math.abs(drift);
    });
    if (fits && winding) return { void: v, at };
  }
  return null;
}

/** A wall crossing that is a penetration through an open void, so it is listed and not a clash. */
function isPenetration(ctx: RuleContext, el: BimElement, p: PairResult): ReturnType<typeof openVoidCrossing> {
  const wall = p.other.elementId ? ctx.model.elements[p.other.elementId] : undefined;
  return wall?.kind === "wall" ? openVoidCrossing(ctx.model, el, wall, p.other.box.min.z) : null;
}

const plannedCounts = new WeakMap<object, number>();

/** Planned parts in the model, counted once per model state from the per-kind index. */
function plannedCount(model: ModelState): number {
  let n = plannedCounts.get(model.elements);
  if (n === undefined) {
    n = 0;
    for (const part of elementsOfKind(model.elements, "part")) if (part.planned !== undefined) n += 1;
    plannedCounts.set(model.elements, n);
  }
  return n;
}

export const coordinationRules: readonly RuleDef[] = [
  {
    // Planned parts have no location, so the clash rules never see them; this says so instead of staying silent.
    id: "planned-not-checked",
    version: 1,
    pack: "coordination",
    severity: "info",
    title: "A part that isn't placed yet, so nothing checks it for clashes",
    scope: "element",
    kinds: ["part"],
    run: (ctx, el) => {
      if (el.kind !== "part" || el.planned === undefined) return;
      const n = plannedCount(ctx.model);
      const hint = el.planned.levelHint ? ctx.model.elements[el.planned.levelHint] : undefined;
      ctx.emit({
        rule: "planned-not-checked",
        severity: "info",
        elementIds: [el.id],
        at: { level: hint?.kind === "level" ? hint.name : (el.partition?.level ?? ""), x_ft: 0, y_ft: 0, z_ft: 0 },
        message: clip(`${ctx.name(el.id)} isn't placed yet: ${n} planned element${n === 1 ? "" : "s"} not checked for clashes`),
        fix: { tool: "bim_place_part", hint: clip(`place ${ctx.name(el.id)} (Not placed yet › Place, or bim_place_part with part_id) to check it`, 120) },
      });
    },
  },
  {
    id: "clash-hard",
    version: 1,
    pack: "coordination",
    pairsOnly: true,
    severity: "error",
    title: "Solids overlap by more than the tolerance (ours against ours, or a linked model)",
    scope: "element",
    kinds: ["run_segment", "run_fitting", "part", "duct_segment", "equipment"],
    run: (ctx, el) => hardOrSelf(ctx, el, false),
  },
  {
    id: "penetration",
    version: 1,
    pack: "coordination",
    severity: "info",
    title: "A run passes through a wall opening or a floor slab: it needs a sleeve and a seal",
    scope: "element",
    kinds: ["run_segment"],
    run: (ctx, el) => {
      if (el.kind !== "run_segment") return;
      const a = ctx.name(el.id);
      for (const p of pairsOf(ctx, el)) {
        if (p.measure.kind !== "overlap" || otherSideSpeaks(ctx, el, p)) continue;
        const crossing = isPenetration(ctx, el, p);
        if (!crossing) continue;
        const opening = ctx.name(crossing.void.elementId);
        emitPair(ctx, "penetration", "info", el, p, `${a} passes through ${otherName(ctx, p.other)} at ${opening}`, `sleeve and seal ${a} where it passes ${opening}`, "bim_set_element_values");
      }
      // Risers: the clash pairs leave plumb runs and slabs alone, so every floor they pass is listed here.
      const body = ctx.body(el.id);
      if (!body?.plumb) return;
      for (const other of ctx.obstaclesNear(body.box)) {
        if (!other.elementId || ctx.model.elements[other.elementId]?.kind !== "slab") continue;
        if (body.layer !== null && other.layer !== null && body.layer !== other.layer) continue;
        if (pairsOf(ctx, el).some((pair) => pair.clipsHole && pair.other.key === other.key)) continue;
        if ((ctx.measured(body.key, other.key, 1) ?? measureNeighbor(ctx, body, other, 1)).kind !== "overlap") continue;
        const p: PairResult = { other, measure: { kind: "gap", gapMm: 0 }, clearanceMm: 0, isStructure: true };
        emitPair(ctx, "penetration", "info", el, p, `${a} passes through floor ${otherName(ctx, other)}`, `sleeve and seal ${a} where it passes ${otherName(ctx, other)}, or model a shaft`, "bim_set_element_values");
      }
    },
  },
  {
    id: "clash-self",
    version: 1,
    pack: "coordination",
    pairsOnly: true,
    severity: "error",
    title: "A run crosses another run of the same system",
    scope: "element",
    kinds: ["run_segment", "run_fitting"],
    run: (ctx, el) => hardOrSelf(ctx, el, true),
  },
  {
    id: "clash-soft",
    version: 1,
    pack: "coordination",
    pairsOnly: true,
    severity: "warning",
    title: "Closer than the clearance distance",
    scope: "element",
    kinds: ["run_segment", "run_fitting", "part", "duct_segment", "equipment"],
    run: (ctx, el) => {
      const tol = ctx.config.tolerance_in * MM_PER_IN;
      const units = unitSystemOf(ctx.model);
      for (const p of pairsOf(ctx, el)) {
        if (isHardOverlap(p, tol) || otherSideSpeaks(ctx, el, p) || isPenetration(ctx, el, p)) continue;
        const a = ctx.name(el.id);
        const b = otherName(ctx, p.other);
        const clearance = lengthText(p.clearanceMm, units);
        if (p.measure.kind === "overlap") {
          if (p.measure.depthMm > SERVICE_OVERLAP_EPS_MM) {
            const depth = fineLengthText(p.measure.depthMm, units);
            const message = `${a} overlaps ${b} by ${depth} (clearance ${clearance})`;
            const hint = `move or reroute ${a} by at least ${lengthText(p.measure.depthMm + p.clearanceMm, units, { round: "up" })} (${depth} overlap + ${clearance} clearance)`;
            emitPair(ctx, "clash-soft", "warning", el, p, message, hint, moveTool(el));
          } else {
            const message = `${a} touches ${b} (clearance ${clearance})`;
            emitPair(ctx, "clash-soft", "warning", el, p, message, `give ${a} ${lengthText(p.clearanceMm, units, { round: "up" })} more room`, moveTool(el));
          }
          continue;
        }
        if (p.measure.kind !== "gap") continue;
        const gap = p.measure.gapMm;
        const message = `${a} is ${fineLengthText(gap, units)} from ${b} (clearance ${clearance})`;
        emitPair(ctx, "clash-soft", "warning", el, p, message, `give ${a} ${lengthText(p.clearanceMm - gap, units, { round: "up" })} more room`, moveTool(el));
      }
    },
  },
];
