// SPDX-License-Identifier: Apache-2.0
import {
  areaConvexPieces, asElementId, clipPolygonToConvex, componentBaseMm, componentHeightMm, componentPlanOutline, distanceToOutline, elementsOfKind, forEachRingEdge, instanceMaterialId, isLiveElement, lengthText, outlineAreaMm2, planAreaCoverage, planObstaclesInBand, planRings, pointInOutline, recordsOfKinds, signedPolygonArea, unitSystemOf,
  type BimElement, type ElementId, type ElementKindItem, type MeasureRuleDef, type ModelState, type ParamValue, type PlanGraphic, type StoredAddOnElement, type Vec2,
} from "@permitzip/bim-kernel";
import type { PackClass } from "@permitzip/bim-pack/runtime";
import { measureIn } from "@permitzip/bim-units";

/**
 * Countertops. A top is a flat plate with cutouts, a kind of its own: drawn as a slab, load, enclosure and fall checks
 * would take it for a floor. What holds it up and what sits in it are read from where things stand, so nothing
 * stored can go out of date.
 */
export const COUNTERTOP_KIND = "architecture.countertop";
export const COUNTERTOP_CLASS = "arch.countertop";
const BASE_KEY = "architecture.base_offset_mm";

export interface CountertopRecord {
  readonly id: string;
  readonly kind: typeof COUNTERTOP_KIND;
  readonly levelId: string;
  readonly outline: readonly Vec2[];
  readonly holes?: readonly (readonly Vec2[])[];
  readonly thicknessMm: number;
  /** Its underside above the level, mm. */
  readonly baseOffsetMm: number;
}

declare module "@permitzip/bim-kernel/types" {
  interface AddOnElementTypes {
    "architecture.countertop": StoredAddOnElement<CountertopRecord>;
  }
}

export const COUNTERTOP_CLASSES: readonly PackClass[] = [{
  id: COUNTERTOP_CLASS, label: "Countertops", discipline: "architecture",
  ifc: { entity: "IfcFurniture", predefinedType: "USERDEFINED", objectType: "COUNTERTOP", exportOnly: true },
  recognize: { elementKinds: [COUNTERTOP_KIND] },
  description: "A counter or vanity top with its cutouts. It isn't a floor, and no floor schedule or area counts it.",
}];

const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

export function asCountertop(el: BimElement | undefined): CountertopRecord | null {
  if (el?.kind !== COUNTERTOP_KIND) return null;
  const r: Record<string, unknown> = { ...el };
  const rings = planRings(el);
  if (!rings || typeof r.levelId !== "string" || !positive(r.thicknessMm) || typeof r.baseOffsetMm !== "number" || !Number.isFinite(r.baseOffsetMm)) return null;
  return { id: el.id, kind: COUNTERTOP_KIND, levelId: r.levelId, outline: rings.outline, ...(rings.holes.length > 0 ? { holes: rings.holes } : {}), thicknessMm: r.thicknessMm, baseOffsetMm: r.baseOffsetMm };
}

export const COUNTERTOP_KIND_ROW: ElementKindItem = {
  kind: COUNTERTOP_KIND,
  label: "Countertop",
  nature: "physical",
  newForOlderPeers: true,
  play: { fields: ["levelId", "outline", "holes", "thicknessMm", "baseOffsetMm"] },
  shape: {
    fields: [{ name: "levelId", form: "id" }, { name: "outline", form: "points" }, { name: "holes", form: "architecture.rings", optional: true }, { name: "thicknessMm", form: "number" }, { name: "baseOffsetMm", form: "number" }],
    points: (el) => asCountertop(el)?.outline ?? [],
    accepts: (record) => positive((record as { thicknessMm?: unknown }).thicknessMm) && typeof (record as { baseOffsetMm?: unknown }).baseOffsetMm === "number" && Array.isArray((record as { outline?: unknown }).outline),
  },
  validateValues: (_el, incoming) => (incoming[BASE_KEY] === undefined || incoming[BASE_KEY] === null ? null : `${BASE_KEY} is read only when a countertop is made. To change its height, delete it and draw it again.`),
  create: {
    placements: ["area"],
    make(input, elements) {
      if (input.placement.kind !== "area") return { refused: "A countertop is drawn as an area: give its corners" };
      const thicknessMm = input.size?.thicknessMm;
      const { [BASE_KEY]: base, ...values } = input.values ?? {};
      if (!positive(thicknessMm)) return { refused: "Give the countertop's thickness" };
      if (typeof base !== "number" || !Number.isFinite(base)) return { refused: `Give the underside's height above the level as ${BASE_KEY}` };
      const level = elements[input.levelId];
      const record: CountertopRecord & { readonly values?: Readonly<Record<string, ParamValue>> } = {
        id: input.id, kind: COUNTERTOP_KIND, levelId: input.levelId, outline: input.placement.outline,
        ...(input.placement.holes.length > 0 ? { holes: input.placement.holes } : {}), thicknessMm, baseOffsetMm: base,
        ...(Object.keys(values).length > 0 ? { values } : {}),
      };
      return { ...record, id: asElementId(input.id), partition: { level: level?.kind === "level" ? level.name : input.levelId, zone: "*", discipline: "architecture" }, version: 0, authoredRev: {} };
    },
    relocate(saved, placement) {
      if (placement.kind !== "area") return { refused: "A countertop moves as an area: give its corners" };
      const { holes: _holes, ...rest } = saved as BimElement & { readonly holes?: unknown };
      return { ...rest, outline: placement.outline, ...(placement.holes.length > 0 ? { holes: placement.holes } : {}) } as BimElement;
    },
  },
  planGraphics(el, ctx) {
    const top = asCountertop(el);
    if (!top || top.levelId !== ctx.levelId || ctx.lookingUp) return null;
    return [top.outline, ...(top.holes ?? [])].map((points): PlanGraphic => ({ form: "polyline", points, closed: true, pen: "thin" }));
  },
  solid(el, ctx) {
    const top = asCountertop(el);
    if (!top) return null;
    const level = ctx.elements[top.levelId];
    const z0 = (level?.kind === "level" ? level.elevationMm : ctx.floorMm) + top.baseOffsetMm;
    const blocks = areaConvexPieces(top.outline, top.holes).map((outline) => ({ outline, z0, z1: z0 + top.thicknessMm }));
    return blocks.length === 0 ? null : { form: "prisms", ...(blocks.length > 1 ? { divided: true } : {}), blocks, category: "equipment", role: "architecture" };
  },
};

const ringLengthMm = (ring: readonly Vec2[]): number => ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length] ?? p; return sum + Math.hypot(q.x - p.x, q.y - p.y); }, 0);
const netMm2 = (top: CountertopRecord): number => outlineAreaMm2(top.outline) - (top.holes ?? []).reduce((sum, h) => sum + outlineAreaMm2(h), 0);

export const COUNTERTOP_MEASURE_RULE: MeasureRuleDef = {
  id: COUNTERTOP_KIND,
  label: "Countertops",
  kinds: [COUNTERTOP_KIND],
  countsAsFloorArea: false,
  measures: [
    { key: "qto.area", kind: "area", unit: "m2", from: "top less its cutouts", label: "Area", primary: true },
    { key: "qto.volume", kind: "volume", unit: "m3", from: "area × thickness", label: "Volume" },
    { key: "qto.perimeter", kind: "length", unit: "m", from: "outer edge", label: "Outer edge" },
    { key: "qto.count", kind: "count", unit: "ea", from: "one per element", label: "Count" },
  ],
  measure(el): Readonly<Record<string, number>> {
    const top = asCountertop(el);
    if (!top) return {};
    const areaM2 = netMm2(top) / 1e6;
    return { "qto.area": areaM2, "qto.volume": (areaM2 * top.thicknessMm) / 1000, "qto.perimeter": ringLengthMm(top.outline) / 1000, "qto.count": 1 };
  },
};

export type CountertopProblemKind = "nothing_under" | "reaches_too_far" | "empty_cutout" | "strip_too_thin" | "runs_into" | "no_material" | "unread";

export interface CountertopCutout {
  /** Along its longest side, and across. */
  readonly lengthMm: number;
  readonly widthMm: number;
  readonly areaM2: number;
  /** The narrowest strip of top left beside it, to the edge or to another cutout. */
  readonly stripMm: number;
  /** What stands in it: the sink, the cooktop. */
  readonly itemIds: readonly ElementId[];
}

export interface CountertopReport {
  readonly id: ElementId;
  readonly mark: string | null;
  readonly levelId: ElementId;
  /** Top surface above its level. */
  readonly heightMm: number;
  readonly thicknessMm: number;
  readonly materialId: string | null;
  /** The whole outline, and what is left after the cutouts. */
  readonly grossM2: number;
  readonly areaM2: number;
  readonly volumeM3: number;
  readonly outerEdgeMm: number;
  readonly cutoutEdgeMm: number;
  readonly cutouts: readonly CountertopCutout[];
  /** Casework whose top meets the underside. */
  readonly onIds: readonly ElementId[];
  /** Top with no casework under it, and how far its furthest spot is from the nearest piece (to 10 mm). Null with none under it. */
  readonly unsupportedM2: number;
  readonly furthestMm: number | null;
  /** What stands on the top, clear of the cutouts. */
  readonly standingIds: readonly ElementId[];
  readonly problems: readonly { readonly problem: CountertopProblemKind; readonly ids: readonly ElementId[]; readonly message: string }[];
}

export interface CountertopOptions {
  /** Only these tops. */
  readonly ids?: readonly string[];
  /** How far a top may reach past the casework under it, mm. */
  readonly maxReachMm?: number;
  /** The narrowest strip to leave beside a cutout, mm. */
  readonly minStripMm?: number;
}

/** Two heights this close meet, mm. */
const MEETS_MM = 2;
/** Less shared plan area than this is a touch, mm². */
const TOUCH_MM2 = 500;
/** How far above the top and below the underside to look for standing items and unread bodies. */
const ABOVE_MM = 30, BELOW_MM = 5;

const sharedMm2 = (shape: readonly Vec2[], pieces: readonly (readonly Vec2[])[]): number => pieces.reduce((sum, piece) => { const cut = clipPolygonToConvex(shape, piece, 0); return cut.length >= 3 ? sum + Math.abs(signedPolygonArea(cut)) : sum; }, 0);

/** The least distance between two rings that don't cross. */
function ringGapMm(a: readonly Vec2[], b: readonly Vec2[]): number {
  return Math.min(...a.map((p) => distanceToOutline(p, b)), ...b.map((p) => distanceToOutline(p, a)));
}

/** A ring's size along its longest side and across it. */
function sizeOf(ring: readonly Vec2[]): { readonly lengthMm: number; readonly widthMm: number } {
  let u: Vec2 = { x: 1, y: 0 }, longest = 0;
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length] ?? p, d = Math.hypot(q.x - p.x, q.y - p.y);
    if (d > longest + 1e-6) { longest = d; u = { x: (q.x - p.x) / d, y: (q.y - p.y) / d }; }
  });
  const along = ring.map((p) => p.x * u.x + p.y * u.y), across = ring.map((p) => p.y * u.x - p.x * u.y);
  const [a, b] = [Math.max(...along) - Math.min(...along), Math.max(...across) - Math.min(...across)];
  return { lengthMm: Math.max(a, b), widthMm: Math.min(a, b) };
}

/** The furthest any of `regions` is from the nearest outline, found on a 10 mm grid (coarser on a huge top). */
function furthestFrom(regions: readonly (readonly Vec2[])[], outlines: readonly (readonly Vec2[])[]): number {
  const away = (p: Vec2): number => Math.min(...outlines.map((o) => (pointInOutline(p, o) ? 0 : distanceToOutline(p, o))));
  // The coverage sweep returns convex gaps. Sample their edges too: a thin
  // strip beside a cutout can span two cabinets without a single grid point.
  const boxes = regions.map((region) => {
    const xs = region.map((p) => p.x), ys = region.map((p) => p.y);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { region, x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
  });
  // Bound the actual scan, including long diagonal strips and remote origins.
  const scan = boxes.reduce((sum, b) => sum + b.width * b.height, 0);
  const perimeter = regions.reduce((sum, r) => sum + ringLengthMm(r), 0);
  const step = Math.max(10, Math.sqrt(scan / 40_000), perimeter / 40_000);
  let most = 0;
  for (const { region, x, y, width, height } of boxes) {
    forEachRingEdge(region, (a, b) => {
      const dx = b.x - a.x, dy = b.y - a.y;
      const n = Math.ceil(Math.hypot(dx, dy) / step);
      for (let i = 0; i < n; i++) most = Math.max(most, away({ x: a.x + dx * (i / n), y: a.y + dy * (i / n) }));
    });
    for (let i = 0; i + 0.5 < width / step; i++) for (let j = 0; j + 0.5 < height / step; j++) {
      const p = { x: x + (i + 0.5) * step, y: y + (j + 0.5) * step };
      if (pointInOutline(p, region)) most = Math.max(most, away(p));
    }
  }
  return most;
}

/** A shape that can't be read matters only for a fixture this close, mm: ground, or a machine across the site, isn't in a top. */
const NEAR_MM = 5000;
const fixtureNear = (el: BimElement | undefined, outline: readonly Vec2[]): boolean =>
  (el?.kind === "component" || el?.kind === "part") && (pointInOutline(el.position, outline) || distanceToOutline(el.position, outline) <= NEAR_MM);

/** Reads a level's bodies once for each height band, however many tops share it. */
type BandReader = (levelId: string, bottomMm: number, topMm: number) => ReturnType<typeof planObstaclesInBand>;
function bandReader(model: ModelState): BandReader {
  const read = new Map<string, ReturnType<typeof planObstaclesInBand>>();
  return (levelId, bottomMm, topMm) => {
    const key = `${levelId} ${bottomMm} ${topMm}`;
    const found = read.get(key) ?? planObstaclesInBand(model, levelId, { bottomMm, topMm });
    read.set(key, found);
    return found;
  };
}

const some = (ids: readonly string[]): string => `${ids.slice(0, 3).join(", ")}${ids.length > 3 ? ` and ${ids.length - 3} more` : ""}`;

function reportOne(model: ModelState, el: BimElement, top: CountertopRecord, options: CountertopOptions, inBand: BandReader): CountertopReport {
  const topMm = top.baseOffsetMm + top.thicknessMm;
  const long = (mm: number): string => lengthText(mm, unitSystemOf(model));
  const holes = top.holes ?? [];
  const solid = areaConvexPieces(top.outline, holes);
  const holePieces = holes.map((h) => areaConvexPieces(h));
  const problems: CountertopReport["problems"][number][] = [];
  const say = (problem: CountertopProblemKind, ids: readonly ElementId[], message: string): void => void problems.push({ problem, ids, message });
  const ids = (found: Iterable<string>): ElementId[] => [...new Set(found)].sort().map(asElementId);

  const under = elementsOfKind(model.elements, "component").filter((c) => {
    if (c.category !== "casework" || !isLiveElement(c) || c.phaseDemolished !== undefined || c.placement?.kind !== "point" || c.placement.levelId !== top.levelId) return false;
    const height = componentHeightMm(c);
    return height !== null && Math.abs(componentBaseMm(c) + height - top.baseOffsetMm) <= MEETS_MM && sharedMm2(componentPlanOutline(c), solid) > TOUCH_MM2;
  });
  const outlines = under.map((c) => componentPlanOutline(c));
  const cover = planAreaCoverage({ outline: top.outline, ...(holes.length > 0 ? { holes } : {}) }, [], outlines.map((outline) => ({ outline })));
  let unsupportedM2 = netMm2(top) / 1e6;
  let furthestMm: number | null = null;
  if (under.length === 0) say("nothing_under", [], "No casework meets its underside.");
  else if (typeof cover === "string") say("unread", [], `What it rests on couldn't be measured. ${cover}`);
  else {
    unsupportedM2 = measureIn(cover.uncoveredArea, "m2");
    furthestMm = Math.round(furthestFrom(cover.regions.map((r) => r.outline.map((p) => ({ x: measureIn(p.x, "mm"), y: measureIn(p.y, "mm") }))), outlines));
    if (options.maxReachMm !== undefined && furthestMm > options.maxReachMm + 0.5) say("reaches_too_far", ids(under.map((c) => c.id)), `It reaches ${long(furthestMm)} past the casework under it. The most you allow is ${long(options.maxReachMm)}.`);
  }

  const skip = new Set<string>([el.id, ...under.map((c) => c.id)]);
  const level = model.elements[top.levelId];
  const floorMm = level?.kind === "level" ? level.elevationMm : 0;
  const round = inBand(top.levelId, top.baseOffsetMm - BELOW_MM, topMm + ABOVE_MM);
  const inside = inBand(top.levelId, top.baseOffsetMm + Math.min(1, top.thicknessMm / 4), topMm - Math.min(1, top.thicknessMm / 4));
  const cutouts = holes.map((hole, i): CountertopCutout => {
    // A cabinet under an opening or a fixture above it does not occupy the cutout.
    const itemIds = ids(inside.obstacles.filter((o) => !skip.has(o.id) && sharedMm2(o.outline, holePieces[i] ?? []) > TOUCH_MM2).map((o) => o.id));
    const size = sizeOf(hole);
    return { ...size, areaM2: outlineAreaMm2(hole) / 1e6, stripMm: Math.min(ringGapMm(hole, top.outline), ...holes.filter((_, j) => j !== i).map((other) => ringGapMm(hole, other))), itemIds };
  });
  cutouts.forEach((c, i) => {
    if (c.itemIds.length === 0) say("empty_cutout", [], `Nothing stands in cutout ${i + 1}.`);
    if (options.minStripMm !== undefined && c.stripMm < options.minStripMm - 0.5) say("strip_too_thin", [], `Only ${long(c.stripMm)} of top is left beside cutout ${i + 1}. The least you allow is ${long(options.minStripMm)}.`);
  });
  const shared = new Map<string, { solid: number; hole: number }>();
  for (const o of inside.obstacles) {
    if (skip.has(o.id)) continue;
    const had = shared.get(o.id) ?? { solid: 0, hole: 0 };
    shared.set(o.id, { solid: had.solid + sharedMm2(o.outline, solid), hole: had.hole + (o.grade === "exact" ? 0 : sharedMm2(o.outline, holePieces.flat())) });
  }
  // A body known only by an outline larger than itself isn't said to cut the top while it mostly stands in a cutout.
  const into = ids([...shared].filter(([, s]) => s.solid > TOUCH_MM2 && s.solid > s.hole).map(([id]) => id));
  if (into.length > 0) say("runs_into", into, `${some(into)} ${into.length === 1 ? "runs" : "run"} into the top where there is no cutout.`);
  const inCutouts = new Set<string>(cutouts.flatMap((c) => c.itemIds));
  const standingIds = ids(round.obstacles.filter((o) => !skip.has(o.id) && !inCutouts.has(o.id) && !into.includes(asElementId(o.id)) && o.zMm !== undefined && Math.abs(o.zMm.bottom - floorMm - topMm) <= BELOW_MM && sharedMm2(o.outline, solid) > 0).map((o) => o.id));
  const unread = ids([...new Set([...round.unread, ...inside.unread])].filter((id) => !skip.has(id) && fixtureNear(model.elements[id], top.outline)));
  if (unread.length > 0) say("unread", unread, `${some(unread)} on this level couldn't be read, so ${unread.length === 1 ? "it isn't" : "they aren't"} in this list.`);
  const materialId = instanceMaterialId(el) || null;
  if (materialId === null) say("no_material", [], "No material is given.");

  const areaM2 = netMm2(top) / 1e6;
  const mark = (el as { readonly values?: Readonly<Record<string, unknown>> }).values?.mark;
  return {
    id: el.id, mark: typeof mark === "string" && mark.trim() !== "" ? mark.trim() : null, levelId: asElementId(top.levelId), heightMm: topMm, thicknessMm: top.thicknessMm, materialId,
    grossM2: outlineAreaMm2(top.outline) / 1e6, areaM2, volumeM3: (areaM2 * top.thicknessMm) / 1000, outerEdgeMm: ringLengthMm(top.outline), cutoutEdgeMm: holes.reduce((sum, h) => sum + ringLengthMm(h), 0),
    cutouts, onIds: ids(under.map((c) => c.id)), unsupportedM2, furthestMm, standingIds, problems,
  };
}

/** One set of allowance checks for the sheet, script and direct report. */
export function countertopLimitProblem(options: { readonly maxReachMm?: unknown; readonly minStripMm?: unknown }): string | null {
  const wrong = (["maxReachMm", "minStripMm"] as const).filter((k) => {
    const n = options[k];
    return n !== undefined && !(typeof n === "number" && Number.isFinite(n) && n >= 0);
  });
  return wrong.length > 0 ? `${wrong.join(" and ")} must be 0 or more, in mm.` : null;
}

/** Every countertop, or the ones named, with what is under, in and on each. */
export function countertopReports(model: ModelState, options: CountertopOptions = {}): readonly CountertopReport[] | { readonly refused: string } {
  const problem = countertopLimitProblem(options);
  if (problem) return { refused: problem };
  for (const id of options.ids ?? []) if (!asCountertop(model.elements[id])) return { refused: `${id} isn't a countertop in this model.` };
  const all = options.ids ? [...new Set(options.ids)].flatMap((id) => model.elements[id] ?? []) : recordsOfKinds(model.elements, [COUNTERTOP_KIND]).filter(isLiveElement);
  const inBand = bandReader(model);
  return all.flatMap((el) => { const top = asCountertop(el); return top ? [reportOne(model, el, top, options, inBand)] : []; }).sort((a, b) => (a.mark ?? a.id).localeCompare(b.mark ?? b.id, "en", { numeric: true }));
}
