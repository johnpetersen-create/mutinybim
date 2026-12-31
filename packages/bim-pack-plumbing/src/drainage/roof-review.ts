// SPDX-License-Identifier: Apache-2.0
import {
  add, convexFaceDistance3, hostLineOf, openingHoleSpan, perp, scale, sub, unit, type Opening,
  elementLevel, elementsOfKind, openingPosition, lengthText, loadPointPosition, loadPointSystemKind, measuredValue, openingBottomOffsetMm, partBaseMm, pointInOutline, polygonAreaAndCentroid, resolveConnectors, runNeighbours,
  surfaceFaceRow, unitSystemOf, type BimElement, type ElementId, type LoadPointElement, type ModelState, type PartInstance, type SurfaceFaceRow, type Vec2,
} from "@permitzip/bim-kernel";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import { round } from "@permitzip/bim-calc";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { z } from "zod";
import { enteredRoofArea, SQFT_PER_GPM_AT_1_IN_PER_HR } from "../calc/plumbing/vent-storm-sizing";
import { lowestRimMm, scupperOpening, standingWater, type ScupperOpening, type StandingWater } from "./scupper-depth";

/**
 * One roof's drains against the roof itself. Storm sizing takes each drain's
 * roof area as entered; this adds those areas up and compares them with the
 * area the roof is drawn at, and reads what an overflow drain or scupper
 * needs from the model: that there is one, that it has its own system, and
 * that it opens above the drain it stands in for.
 *
 * It also gives the depth and weight of water behind the scuppers with every
 * drain blocked (scupper-depth.ts), or says why that is unknown.
 *
 * It sizes nothing and passes nothing. Drain capacity, the depth of water the
 * structure can hold and where the overflow lets go are listed in
 * `notChecked` every time.
 */

const FT2_PER_M2 = 1 / 0.09290304;
/** Areas are entered rounded, so a difference under this share of the roof is not reported. */
const AREA_SLACK = 0.01;
/** A drain this far above the lowest point of the plane it sits in is reported. */
const LOW_POINT_SLACK_MM = 25;
/** A drain sits this close to the roof it drains, so one under a canopy or on the roof below is not taken for it. */
const ON_ROOF_MM = 600;
const EVEN_MM = 1;

const id = z.string().trim().min(1);
const inputSchema = z.object({
  roof: id,
  drains: z.array(id).max(500).optional(),
  scuppers: z.array(id).max(500).optional(),
  excludeOpenings: z.boolean().optional(),
  addedArea: z.object({ kind: z.literal("area"), value: z.number().finite().min(0) }).strict().optional(),
  rainfallInPerHr: z.number().finite().positive().max(50).optional(),
  parapetHeight: z.object({ kind: z.literal("length"), value: z.number().finite().positive() }).strict().optional(),
}).strict();

export type RoofDrainRole = "primary" | "overflow" | "not_stated";
export type RoofDrainageProblem =
  | "no_drain" | "no_overflow" | "not_on_roof" | "area_missing" | "area_from_type" | "area_short" | "area_over" | "overflow_area_short"
  | "role_not_stated" | "not_piped" | "shared_system" | "inlet_unknown" | "overflow_too_low" | "above_low_point" | "no_rainfall" | "over_parapet";

export interface RoofDrainRow {
  readonly id: string;
  readonly mark: string;
  readonly role: RoofDrainRole;
  /** The roof area entered for it. Null: none is. */
  readonly area: Measure | null;
  /** Its area at the design rainfall. Null without both. */
  readonly flow: Measure | null;
  readonly systemId: string | null;
  readonly rainfallInPerHr: number | null;
  /** How far the roof under it is above the lowest point of the same plane. Null when the roof's planes aren't known. */
  readonly aboveLowPoint: Measure | null;
}

export interface RoofOverflowRow {
  readonly id: string;
  readonly mark: string;
  readonly kind: "drain" | "scupper";
  /** How deep water stands at the lowest primary drain before this starts to take it. Zero or less: it runs first. Null without a known primary and overflow elevation. */
  readonly standsAtDrain: Measure | null;
  /** How deep it stands at the roof's lowest point by then. Null when the overflow elevation or roof planes are unknown. */
  readonly deepest: Measure | null;
}

export interface RoofDrainageReview {
  readonly roof: string;
  /** The roof's plan area, to its outline. A skylight or hatch sheds onto the roof, so openings count unless excludeOpenings leaves them out. */
  readonly roofArea: Measure;
  readonly openingArea: Measure;
  readonly addedArea: Measure;
  /** Both together: what the drains have to take. */
  readonly area: Measure;
  readonly primaryArea: Measure;
  readonly overflowArea: Measure;
  readonly drains: readonly RoofDrainRow[];
  readonly overflows: readonly RoofOverflowRow[];
  /** The water with every drain blocked, overflow drains too, and only the named scuppers running. */
  readonly standingWater: StandingWater;
  readonly problems: readonly { readonly problem: RoofDrainageProblem; readonly elementIds: readonly string[]; readonly message: string }[];
  /** What this review never looks at. */
  readonly notChecked: readonly string[];
}

const NOT_CHECKED = [
  "Drain capacity. Compare each drain's flow with its maker's rating.",
  "Scupper capacity beyond the depth given: debris, and the conductor head and leader behind it. Published tests of clear scuppers have measured deeper water than this formula gives.",
  "Whether water can cross the roof to every scupper. The depth takes it as one level pool.",
  "The other edges of the roof. Water can go over a lower one first, so it can stand less deep than this.",
  "The depth of water the roof structure can hold.",
  "Where the overflow discharges, and whether people would see it.",
  "Leader and storm drain sizes. Use plumbing.sizeSystem.",
] as const;

type Drain = LoadPointElement | PartInstance;
interface Placed { readonly el: Drain; readonly at: Vec2; readonly topMm: number; readonly flush: boolean }

const m2 = (value: number): Measure => measure("area", value, "m2");
const mm = (value: number): Measure => measure("length", value, "mm");

function typeValue(elements: ModelState["elements"], part: PartInstance, key: string): unknown {
  const type = elements[part.typeId];
  return part.values[key] ?? (type?.kind === "part_type" ? type.definition.typeValues[key] : undefined);
}

/** A part or a storm load point that drains a roof: it says which kind of roof drain it is, or it has a roof area. */
function isRoofDrain(elements: ModelState["elements"], el: Drain): boolean {
  if (el.kind === "load_point") return loadPointSystemKind(elements, el) === "storm" && enteredRoofArea(elements, el) !== null;
  return typeof typeValue(elements, el, "drain_role") === "string" || enteredRoofArea(elements, el) !== null;
}

function roleOf(elements: ModelState["elements"], el: Drain): RoofDrainRole {
  const said = el.kind === "part" ? typeValue(elements, el, "drain_role") : undefined;
  return said === "primary" || said === "overflow" ? said : "not_stated";
}

/** The storm system the drain's outlet is piped to, or null when no pipe is on it. */
function systemOf(elements: ModelState["elements"], el: Drain): string | null {
  if (el.kind === "load_point") return loadPointPosition(elements, el)?.systemId ?? null;
  const type = elements[el.typeId];
  if (type?.kind !== "part_type") return null;
  for (const c of resolveConnectors(type.definition, el.values)) {
    if (c.domain !== "pipe" || c.systemKind !== "storm") continue;
    for (const n of runNeighbours(elements, `${el.id}#${c.id}`)) {
      const run = elements[n.split("#")[0] ?? n];
      if (run?.kind === "run_segment" || run?.kind === "run_fitting") return run.systemId;
    }
  }
  return null;
}

/** How far the roof at `p` is above the lowest corner of the plane (or planes) it is in. */
function aboveLowPoint(row: SurfaceFaceRow, roof: BimElement, elements: ModelState["elements"], p: Vec2, topMm: number): number | null {
  const facets = row.planarFacets?.(roof, elements, true)?.filter((f) => pointInOutline(p, f));
  if (!facets?.length) return null;
  let low = topMm;
  for (const facet of facets) for (const v of facet) low = Math.min(low, row.faceAt(roof, elements, v)?.top ?? low);
  return topMm - low;
}

const nameOf = (el: BimElement): string => ("mark" in el && typeof el.mark === "string" && el.mark !== "" ? el.mark : el.id);
const list = (names: readonly string[]): string => names.join(", ");

/** Test the cut through the wall in plan. The wall can run past the roof, and either face can be flush with its edge. */
function scupperAtPerimeter(opening: Opening, wall: BimElement, elements: ModelState["elements"], outline: readonly Vec2[]): boolean {
  const line = hostLineOf(wall, elements);
  if (!line || !(line.widthMm > 0)) return false;
  const along = unit(sub(line.end, line.start));
  if (along.x === 0 && along.y === 0) return false;
  const { a, b } = openingHoleSpan(opening, elements);
  const start = add(line.start, scale(along, a)), end = add(line.start, scale(along, b));
  const side = scale(perp(along), line.widthMm / 2);
  // Flatten both to the same plane. The sill height is checked separately.
  const plan = (p: Vec2) => ({ x: p.x, y: p.y, z: 0 });
  const cut = convexFaceDistance3([sub(start, side), sub(end, side), add(end, side), add(start, side)].map(plan), { x: 0, y: 0, z: 1 });
  return outline.some((p, i) => {
    const q = outline[(i + 1) % outline.length];
    return q !== undefined && cut(plan(p), plan(q), 1e-12) !== null; // Squared mm, for roundoff at a shared face.
  });
}

/** Read one roof's drainage. `refused` says what the call got wrong; everything about the roof itself is in `problems`. */
export function reviewRoofDrainage(model: ModelState, input: unknown, scope?: PackReadScope): RoofDrainageReview | { readonly refused: string } {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { refused: "Name the roof. drains and scuppers are lists of ids, excludeOpenings is true or false, addedArea is an area of zero or more, rainfallInPerHr is a positive number of inches an hour, and parapetHeight is a length above the roof's lowest point." };
  const { roof: roofId, addedArea, rainfallInPerHr, parapetHeight } = parsed.data;
  if (scope && !["part", "part_type", "load_point", "run_segment", "run_fitting", "mep_system"].every((k) => scope.holdsAll(k)))
    return { refused: "This counts every drain on the roof, so read them all: add part, part_type, load_point, run_segment, run_fitting and mep_system to reads.kinds." };
  const { elements } = model;
  const roof = elements[roofId];
  const row = roof ? surfaceFaceRow(roof.kind) : null;
  if (!roof || !row || (row.role !== "roof" && roof.kind !== "slab")) return { refused: `${roofId} is not a roof, or a slab used as one, in this read.` };
  const outline = row.footprint(roof, elements);
  const netM2 = measuredValue(elements, roofId, "qto.area");
  const grossM2 = outline ? Math.abs(polygonAreaAndCentroid(outline).areaMm2) / 1e6 : 0;
  if (!outline || netM2 === null || grossM2 <= 0) return { refused: `${roofId}'s plan area can't be measured. Read its level too.` };

  const openingM2 = Math.max(0, grossM2 - netM2);
  const roofM2 = parsed.data.excludeOpenings === true ? netM2 : grossM2;
  const units = unitSystemOf(model);
  const areaText = (value: number): string => (units === "metric" ? `${round(value, 1)} m²` : `${round(value * FT2_PER_M2, 0)} sq ft`);
  const problems: { problem: RoofDrainageProblem; elementIds: readonly string[]; message: string }[] = [];
  const say = (problem: RoofDrainageProblem, els: readonly { readonly id: string }[], message: string): void => { problems.push({ problem, elementIds: els.map((e) => e.id), message }); };

  // ---- the drains on this roof
  const placedOn = (el: Drain): Placed | null => {
    const pos = el.kind === "part" ? { x: el.position.x, y: el.position.y, z: partBaseMm(model, el) } : loadPointPosition(elements, el)?.point;
    if (!pos || !pointInOutline(pos, outline)) return null;
    const topMm = row.faceAt(roof, elements, pos)?.top;
    return topMm === undefined || Math.abs(pos.z - topMm) > ON_ROOF_MM ? null : { el, at: { x: pos.x, y: pos.y }, topMm, flush: Math.abs(pos.z - topMm) <= EVEN_MM };
  };
  const placed: Placed[] = [];
  if (parsed.data.drains) {
    for (const drainId of new Set(parsed.data.drains)) {
      const el = elements[drainId];
      if (el?.kind !== "part" && el?.kind !== "load_point") return { refused: `${drainId} is not a roof drain in this read.` };
      const on = placedOn(el);
      if (on) placed.push(on);
      else say("not_on_roof", [el], `${nameOf(el)} is not on this roof, so its area is not counted.`);
    }
  } else {
    for (const kind of ["part", "load_point"] as const) for (const el of elementsOfKind(elements, kind)) {
      if (!isRoofDrain(elements, el)) continue;
      const on = placedOn(el);
      if (on) placed.push(on);
    }
    placed.sort((a, b) => nameOf(a.el).localeCompare(nameOf(b.el), "en", { numeric: true }) || a.el.id.localeCompare(b.el.id));
  }

  let noRate = false;
  const read = placed.map((d) => {
    const entered = enteredRoofArea(elements, d.el);
    const systemId = systemOf(elements, d.el);
    const system = systemId === null ? undefined : elements[systemId];
    const rate = rainfallInPerHr ?? (system?.kind === "mep_system" ? system.design?.pipe?.rainfallInPerHr : undefined) ?? null;
    if (rate === null) noRate = true;
    return { ...d, role: roleOf(elements, d.el), entered, systemId, rate, above: aboveLowPoint(row, roof, elements, d.at, d.topMm) };
  });
  const overflow = read.filter((d) => d.role === "overflow");
  const primary = read.filter((d) => d.role !== "overflow");
  const sum = (rows: typeof read): number => rows.reduce((t, d) => t + (d.entered?.sqft ?? 0), 0) / FT2_PER_M2;
  const added = addedArea ? measureIn(addedArea, "m2") : 0;
  const total = roofM2 + added;
  const [primaryM2, overflowM2] = [sum(primary), sum(overflow)];

  if (primary.length === 0) say("no_drain", [roof], "No primary roof drain is on this roof. If it drains to a gutter, check that instead.");
  const missing = read.filter((d) => d.entered === null);
  if (missing.length > 0) say("area_missing", missing.map((d) => d.el), `${list(missing.map((d) => nameOf(d.el)))}: no roof area is entered, so storm sizing leaves it out.`);
  const fromType = read.filter((d) => d.entered?.from === "type");
  if (fromType.length > 0) say("area_from_type", fromType.map((d) => d.el), `${list(fromType.map((d) => nameOf(d.el)))}: the roof area is its library type's starting figure. Enter the area it drains here.`);
  const unsaid = read.filter((d) => d.role === "not_stated");
  if (unsaid.length > 0) say("role_not_stated", unsaid.map((d) => d.el), `${list(unsaid.map((d) => nameOf(d.el)))} doesn't say whether it is a primary or an overflow drain. It is counted as primary.`);

  const compare = (rows: typeof read, area: number, short: RoofDrainageProblem, what: string): void => {
    if (rows.length === 0 || rows.some((d) => d.entered === null) || Math.abs(area - total) <= total * AREA_SLACK) return;
    const els = rows.map((d) => d.el);
    if (area < total) say(short, els, `The ${what} drains are entered for ${areaText(area)}, ${areaText(total - area)} less than the ${areaText(total)} that falls to them.`);
    else say("area_over", els, `The ${what} drains are entered for ${areaText(area)}, ${areaText(area - total)} more than the ${areaText(total)} that falls to them. Their pipes would be sized for roof that isn't there.`);
  };
  compare(primary, primaryM2, "area_short", "primary");

  // ---- the overflow
  const tops = (row.planarFacets?.(roof, elements, true) ?? []).flatMap((facet) => facet.map((v) => row.faceAt(roof, elements, v)?.top ?? Infinity));
  const bottom = tops.length > 0 ? tops.reduce((low, z) => Math.min(low, z), Infinity) : null;
  // The placement tolerance associates a fixture with a roof. It does not
  // establish where an offset product starts to take water.
  const unknownInlet = (el: Drain): void => say("inlet_unknown", [el], `${nameOf(el)}: check the inlet elevation against the roof before comparing the overflow.`);
  for (const d of primary) if (!d.flush) unknownInlet(d.el);
  const lowest = primary.length > 0 && primary.every((d) => d.flush) ? Math.min(...primary.map((d) => d.topMm)) : null;
  const overflows: RoofOverflowRow[] = [];
  const opensAt = (el: BimElement, kind: RoofOverflowRow["kind"], inletMm: number): void => {
    overflows.push({ id: el.id, mark: nameOf(el), kind, standsAtDrain: lowest === null ? null : mm(round(inletMm - lowest, 1)), deepest: bottom === null || !Number.isFinite(bottom) ? null : mm(round(inletMm - bottom, 1)) });
    if (lowest !== null && inletMm - lowest <= EVEN_MM) say("overflow_too_low", [el], `${nameOf(el)} opens ${inletMm < lowest - EVEN_MM ? `${lengthText(lowest - inletMm, units)} below` : "level with"} the roof at the lowest primary drain, so it takes water before that drain does.`);
  };
  for (const d of overflow) {
    const dam = d.el.kind === "part" ? typeValue(elements, d.el, "dam_height") : undefined;
    if (!d.flush || typeof dam !== "number" || !Number.isFinite(dam) || dam < 0) {
      unknownInlet(d.el);
      overflows.push({ id: d.el.id, mark: nameOf(d.el), kind: "drain", standsAtDrain: null, deepest: null });
    } else opensAt(d.el, "drain", d.topMm + dam);
  }
  const openings: ScupperOpening[] = [];
  for (const scupperId of new Set(parsed.data.scuppers ?? [])) {
    const el = elements[scupperId];
    const host = el?.kind === "opening" ? elements[el.hostId] : undefined;
    const level = host?.kind === "wall" ? elementLevel(elements, host) : null;
    if (el?.kind !== "opening" || host?.kind !== "wall" || level === null) return { refused: `${scupperId} is not an opening in a wall. Read the opening, its wall and its level.` };
    const at = openingPosition(host, el.offset, el);
    const inlet = level.elevationMm + openingBottomOffsetMm(el, elements);
    const localTop = row.faceAt(roof, elements, at)?.top;
    if (!scupperAtPerimeter(el, host, elements, outline) ||
        localTop === undefined || Math.abs(inlet - localTop) > ON_ROOF_MM) {
      say("not_on_roof", [el, host], `${nameOf(el)} is outside this roof's perimeter or elevation. Check the overflow path.`);
      continue;
    }
    opensAt(el, "scupper", inlet);
    const rimMm = lowestRimMm(host, level.elevationMm, outline, (p) => row.faceAt(roof, elements, p)?.top, row.planarFacets?.(roof, elements, true) ?? []);
    openings.push(scupperOpening(model, el, host, rimMm, level.elevationMm, localTop, nameOf(el), (part, key) => typeValue(elements, part, key)));
  }
  const scuppers = overflows.some((o) => o.kind === "scupper");
  if (overflows.length === 0) say("no_overflow", [roof], "No overflow drain or scupper was found on this roof. Where water could be trapped, IPC 2021 1108.1 asks for one or the other.");
  if (!scuppers) compare(overflow, overflowM2, "overflow_area_short", "overflow");

  for (const systemId of new Set(overflow.flatMap((d) => (d.systemId === null ? [] : [d.systemId])))) {
    const both = read.filter((d) => d.systemId === systemId);
    if (!both.some((d) => d.role !== "overflow")) continue;
    const system = elements[systemId];
    const [mains, spares] = [both.filter((d) => d.role !== "overflow"), both.filter((d) => d.role === "overflow")];
    say("shared_system", both.map((d) => d.el), `${list(spares.map((d) => nameOf(d.el)))} and ${list(mains.map((d) => nameOf(d.el)))} are on one system, ${system?.kind === "mep_system" ? system.name : systemId}. IPC 2021 1108.2 asks for a separate outlet. Where their pipes join, storm sizing also counts the same roof twice.`);
  }
  const loose = read.filter((d) => d.systemId === null);
  if (loose.length > 0) say("not_piped", loose.map((d) => d.el), `${list(loose.map((d) => nameOf(d.el)))}: no pipe is on the outlet.`);
  for (const d of read) if (d.above !== null && d.above > LOW_POINT_SLACK_MM && d.role !== "overflow") say("above_low_point", [d.el], `${nameOf(d.el)} sits ${lengthText(d.above, units)} above the lowest point of the roof plane it is in, so water stands below it.`);
  if (noRate && read.length > 0) say("no_rainfall", read.filter((d) => d.rate === null).map((d) => d.el), "No design rainfall is set, so no flow is given. Set it on the storm system from local weather data, or pass rainfallInPerHr.");

  // ---- how deep it stands with every drain blocked
  const rates = read.flatMap((d) => (d.rate === null ? [] : [d.rate]));
  const rate = rainfallInPerHr ?? (rates.length > 0 ? Math.max(...rates) : null);
  const { overParapet, ...water } = standingWater({
    gpm: rate === null ? null : (total * FT2_PER_M2 * rate) / SQFT_PER_GPM_AT_1_IN_PER_HR, rainfallInPerHr: rate,
    scuppers: openings, overflowDrains: overflow.length, lowMm: bottom === null || !Number.isFinite(bottom) ? null : bottom,
    parapetMm: parapetHeight ? measureIn(parapetHeight, "mm") : null,
    units,
  });
  if (overParapet !== null) say("over_parapet", openings, `The scuppers need ${lengthText(overParapet, units)} of water at the low point to take this rain, more than the parapet holds, so water goes over the parapet.`);

  return {
    roof: roofId,
    roofArea: m2(roofM2), openingArea: m2(openingM2), addedArea: m2(added), area: m2(total), primaryArea: m2(primaryM2), overflowArea: m2(overflowM2),
    drains: read.map((d) => ({
      id: d.el.id, mark: nameOf(d.el), role: d.role, area: d.entered === null ? null : m2(d.entered.sqft / FT2_PER_M2),
      flow: d.entered === null || d.rate === null ? null : measure("flow_liquid", round((d.entered.sqft * d.rate) / SQFT_PER_GPM_AT_1_IN_PER_HR, 2), "gpm"),
      systemId: d.systemId, rainfallInPerHr: d.rate, aboveLowPoint: d.above === null ? null : mm(round(d.above, 1)),
    })),
    overflows, standingWater: water, problems, notChecked: NOT_CHECKED,
  };
}

/** What a sheet that prints this read must watch: the roof, every drain and scupper, and the pipes, systems, types and walls behind them. */
export function roofDrainageReads(model: ModelState, review: RoofDrainageReview): readonly ElementId[] {
  const { elements } = model;
  const out = new Set<string>([review.roof]);
  for (const problem of review.problems) for (const id of problem.elementIds) out.add(id);
  for (const { id, systemId } of review.drains) {
    out.add(id);
    if (systemId !== null) out.add(systemId);
    const el = elements[id];
    if (el?.kind === "part") {
      out.add(el.typeId);
      const type = elements[el.typeId];
      if (type?.kind === "part_type") for (const c of resolveConnectors(type.definition, el.values)) for (const n of runNeighbours(elements, `${id}#${c.id}`)) out.add(n.split("#")[0] ?? n);
    }
  }
  for (const { id } of review.overflows) {
    out.add(id);
    const el = elements[id];
    if (el?.kind === "opening") out.add(el.hostId);
  }
  for (const { sizedBy } of review.standingWater.scuppers) {
    out.add(sizedBy);
    const el = elements[sizedBy];
    if (el?.kind === "part") out.add(el.typeId);
  }
  return [...out].filter((id) => elements[id] !== undefined) as ElementId[];
}
