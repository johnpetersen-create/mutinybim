import { elementsOfKind, explicitGroupMemberIds, measuredPlanRings, organizationOf, outlineAreaMm2, planAreaCoverage, planUnionAreaMm2, slabTopRange, type BimElement, type Slab, type Vec2 } from "@permitzip/bim-kernel";
import { measureIn } from "@permitzip/bim-units";
import type { ModelState, PackReadDef, PackReadScope } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "./site-layout";
import { derivedSetbackSummary, envelopeInputSchema, findBuildable, formatter, zoningControlsSchema } from "./site-yield-shared";
import { isZoneOfCivilClass, zoneOutlineOf } from "./site-zoning";
import { evaluateZoningEnvelope } from "./zoning-envelope";

/**
 * Massing fit (#2290, first slice): how one massing option, the slabs in one
 * group, sits in a parcel's zoning envelope. It reads the same envelope the
 * site yield study (`civil.site_yield_study`) works from: the setback zone
 * inside the parcel, and the height, FAR and lot coverage controls the caller
 * states with their source. Nothing is trimmed and nothing is assumed: a
 * floor outside the buildable footprint, a top over the height cap, a
 * footprint over the coverage cap or a gross area over the FAR cap is each
 * reported with by how much and where. A control not stated leaves that check
 * open, so the envelope is "unknown" unless another check already fails.
 *
 * A slab whose use (`struct.occupancy`) starts `struct.roof` is the roof: it
 * sets the top and is not floor area. Height is measured from the top of the
 * lowest floor to the top of the highest slab. Writes nothing.
 */

export const MASSING_FIT_READ_ID = "civil.massing_fit";
export const MASSING_USE_KEY = "struct.occupancy";
export const MASSING_BUILDING_KEY = "development.building";
const ROOF_USE_PREFIX = "struct.roof";

const id = z.string().trim().min(1).max(200);

const inputSchema = z.strictObject({
  parcelId: id,
  groupId: id,
  buildableZoneId: id.optional(),
  envelope: envelopeInputSchema.optional(),
  display: z.enum(["imperial", "metric"]),
  controls: zoningControlsSchema.optional(),
  targetGrossMm2: z.number().finite().positive().optional(),
});

export type MassingFitInput = z.input<typeof inputSchema>;
/** The same fields with nothing checked yet, as a sheet block stores them. */
export type UncheckedMassingFitInput = { readonly [K in keyof MassingFitInput]: unknown };
export type MassingFitControl = "setbacks" | "height" | "coverage" | "far";

export interface MassingFitBreach {
  readonly control: MassingFitControl;
  readonly message: string;
  /** How far over: mm for height, mm² for the others. */
  readonly overMm: number | null;
  readonly overMm2: number | null;
  readonly elementIds: readonly string[];
  /** Setbacks only: the pieces of floor outside the buildable footprint, in model coordinates (mm). */
  readonly regions: readonly { readonly elementId: string; readonly storey: number; readonly outline: readonly Vec2[]; readonly areaMm2: number }[];
}

export interface MassingFitCheck {
  readonly control: MassingFitControl;
  readonly label: string;
  /** What the option has, and the limit, as words. */
  readonly value: string;
  readonly limit: string;
  /** inside: within the limit (an exact fit is inside). outside: over it. unknown: the control is not stated or a floor can't be read. none: no such control applies. */
  readonly result: "inside" | "outside" | "unknown" | "none";
  readonly source: string;
  readonly verified: boolean;
}

export interface MassingFitResult {
  readonly schema: "civil-massing-fit/1";
  readonly groupId: string;
  readonly groupName: string | null;
  readonly parcelId: string;
  readonly parcelName: string | null;
  readonly buildableZoneId: string | null;
  /** inside: every control is stated (or stated as none) and nothing breaks it. outside: something breaks a control. unknown: no breach found, but a check is open. */
  readonly envelope: "inside" | "outside" | "unknown";
  /** checked: every control stated and verified, every floor read. not_checked: a control is missing or unverified, or a floor can't be read. blocked: no parcel, setback zone or group to read. */
  readonly state: "checked" | "not_checked" | "blocked";
  readonly reasons: readonly string[];
  readonly missing: readonly string[];
  readonly unverified: readonly string[];
  readonly display: "imperial" | "metric";
  readonly floorIds: readonly string[];
  readonly roofIds: readonly string[];
  /** Slabs in the group that can't be measured (sloped, no level, a bad outline), with why. Reported, never dropped silently. */
  readonly unreadable: readonly { readonly id: string; readonly reason: string }[];
  /** Members of the group that are not slabs, so not part of the massing. */
  readonly otherMembers: number;
  readonly storeys: number | null;
  readonly baseMm: number | null;
  readonly topMm: number | null;
  readonly heightMm: number | null;
  readonly grossAreaMm2: number | null;
  readonly footprintMm2: number | null;
  readonly parcelAreaMm2: number | null;
  readonly byUse: readonly { readonly use: string; readonly areaMm2: number; readonly floors: number }[];
  readonly target: { readonly areaMm2: number; readonly differenceMm2: number | null; readonly met: boolean | null } | null;
  readonly checks: readonly MassingFitCheck[];
  readonly breaches: readonly MassingFitBreach[];
}

interface Floor {
  readonly slab: Slab;
  readonly use: string;
  readonly building: string;
  readonly topMm: number;
  readonly areaMm2: number;
  readonly outline: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
}

function blocked(base: Pick<MassingFitResult, "groupId" | "groupName" | "parcelId" | "parcelName" | "buildableZoneId" | "display">, reason: string): MassingFitResult {
  return {
    schema: "civil-massing-fit/1", ...base, envelope: "unknown", state: "blocked", reasons: [reason], missing: [], unverified: [],
    floorIds: [], roofIds: [], unreadable: [], otherMembers: 0, storeys: null, baseMm: null, topMm: null, heightMm: null,
    grossAreaMm2: null, footprintMm2: null, parcelAreaMm2: null, byUse: [], target: null, checks: [], breaches: [],
  };
}

const isDeleted = (el: BimElement | undefined) => !el || ("deleted" in el && el.deleted === true);
/** Exact fits stay inside: allow only roundoff from adding many areas or heights. */
const over = (value: number, limit: number) => value - limit > 4 * Number.EPSILON * Math.max(Math.abs(value), Math.abs(limit), 1);

/** Checks one massing option (a group of slabs) against a parcel's zoning envelope. Pure: reads, writes nothing. */
export function evaluateMassingFit(model: ModelState, input: MassingFitInput, scope?: PackReadScope): MassingFitResult | { readonly refused: string } {
  return evaluateUncheckedMassingFit(model, input, scope);
}

/** `evaluateMassingFit` for input nothing has checked yet, from a script or a sheet. Refuses a wrong field by name. */
export function evaluateUncheckedMassingFit(model: ModelState, input: unknown, scope?: PackReadScope): MassingFitResult | { readonly refused: string } {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { refused: issue ? `${issue.path.join(".") || "input"}: ${issue.message}` : "Supply a parcel id, a group id and a display system." };
  }
  const request = parsed.data;
  if (request.buildableZoneId !== undefined && request.envelope !== undefined) {
    return { refused: "Provide either buildableZone or envelope (derived setbacks), not both." };
  }
  const fmt = formatter(request.display);
  const parcel = model.elements[request.parcelId];
  const org = organizationOf(model);
  const group = org.groupById.get(request.groupId);
  const base = {
    groupId: request.groupId, groupName: group?.entry.name ?? null,
    parcelId: request.parcelId, parcelName: parcel?.kind === "zone" ? (parcel.name || null) : null,
    buildableZoneId: request.buildableZoneId ?? null, display: request.display,
  };
  if (parcel?.kind !== "zone") return blocked(base, `No zone "${request.parcelId}" in the script's reads. Add its id to reads.ids or "zone" to reads.kinds.`);
  if (!isZoneOfCivilClass(parcel, SITE_LAYOUT_CLASS.parcel)) return blocked(base, `Zone "${request.parcelId}" is not a parcel (civil.parcel).`);
  const parcelOutline = zoneOutlineOf(parcel);
  if (!parcelOutline) return blocked(base, `Parcel "${request.parcelId}" has no outline.`);

  let buildableZoneId: string | null = null;
  let buildableOutline: readonly Vec2[] | null = null;
  let zoneName = "derived setbacks";
  let setbackSource = "Derived from parcel setbacks";
  let setbackVerified = true;
  const envelopeMissing: string[] = [];
  const envelopeUnverified: string[] = [];
  const envelopeReasons: string[] = [];

  if (request.envelope !== undefined) {
    const env = evaluateZoningEnvelope(model, {
      parcelId: request.parcelId,
      display: request.display,
      ...(request.envelope.edges !== undefined ? { edges: [...request.envelope.edges] } : {}),
      ...(request.envelope.setbacks !== undefined ? { setbacks: request.envelope.setbacks } : {}),
    }, scope);
    if ("refused" in env) return { refused: env.refused };
    if (env.state === "blocked") return blocked(base, env.reasons.join(" "));
    for (const m of env.missing) envelopeMissing.push(`envelope.${m}`);
    for (const u of env.unverified) envelopeUnverified.push(u);
    if (env.missing.length === 0 && env.footprint !== null) {
      buildableOutline = env.footprint;
      const summary = derivedSetbackSummary(env.edges, fmt);
      const geomNote = env.geometry === "approximate" ? "approximate, concave parcel" : "exact";
      setbackSource = summary ? `Derived from parcel setbacks (${geomNote}: ${summary})` : `Derived from parcel setbacks (${geomNote})`;
      zoneName = summary ? `derived setbacks (${summary})` : "derived setbacks";
      setbackVerified = env.unverified.length === 0;
      if (env.geometry === "approximate") {
        envelopeReasons.push("Approximate footprint: the parcel is concave, so each edge is moved in by its setback and the corners mitred. Check the footprint near inside corners.");
      }
    } else {
      setbackVerified = false;
      setbackSource = "Derived from parcel setbacks (missing inputs)";
    }
  } else {
    const buildable = findBuildable(model, parcelOutline, request, scope);
    if ("error" in buildable) return blocked(base, buildable.error as string);
    buildableZoneId = buildable.zone.id;
    buildableOutline = buildable.outline;
    zoneName = buildable.zone.name || buildable.zone.id;
    setbackSource = `Setback zone outline (${zoneName})`;
  }
  const withZone = { ...base, buildableZoneId };
  if (!group) return blocked(withZone, `No group "${request.groupId}" in the script's reads. Add "organization" to reads.kinds, or create the group first.`);
  if (scope && !scope.holdsAll("slab")) {
    return blocked(withZone, `The script's reads do not hold every slab, so the floors in group "${request.groupId}" can't all be found. Add "slab" to reads.kinds, and read the whole model rather than one level or zone.`);
  }

  // The option: the slabs in the group, floors and roof. Anything that can't be measured is named.
  const floors: Floor[] = [];
  const roofs: { slab: Slab; topMm: number }[] = [];
  const unreadable: { id: string; reason: string }[] = [];
  let otherMembers = 0;
  for (const memberId of explicitGroupMemberIds(model.elements, request.groupId)) {
    const el = model.elements[memberId];
    if (isDeleted(el) || !el) continue;
    if (el.kind !== "slab") { otherMembers++; continue; }
    const slab = el as Slab;
    const levelId = slab.placement?.kind === "area" ? slab.placement.levelId : undefined;
    const level = levelId ? model.elements[levelId] : undefined;
    if (level?.kind !== "level") { unreadable.push({ id: slab.id, reason: levelId ? `its level "${levelId}" isn't in the script's reads` : "it has no area placement on a level" }); continue; }
    const range = slabTopRange(slab);
    if (range.lowMm !== range.highMm) { unreadable.push({ id: slab.id, reason: "it is sloped, so it has no one floor height" }); continue; }
    const rings = measuredPlanRings(slab);
    if (!rings) { unreadable.push({ id: slab.id, reason: "its outline or holes can't be measured" }); continue; }
    const topMm = level.elevationMm + range.highMm;
    const use = typeof slab.values?.[MASSING_USE_KEY] === "string" ? String(slab.values[MASSING_USE_KEY]) : "";
    const building = typeof slab.values?.[MASSING_BUILDING_KEY] === "string" ? String(slab.values[MASSING_BUILDING_KEY]).trim() : "";
    if (use.startsWith(ROOF_USE_PREFIX)) roofs.push({ slab, topMm });
    else floors.push({ slab, use, building, topMm, areaMm2: rings.netAreaMm2, outline: rings.outline, holes: rings.holes });
  }
  if (floors.length === 0 && unreadable.length === 0) {
    return blocked(withZone, `Group "${request.groupId}" holds no floor slabs to check.`);
  }

  const parcelAreaMm2 = outlineAreaMm2(parcelOutline);
  const missing: string[] = [...envelopeMissing];
  const unverified: string[] = [...envelopeUnverified];
  const checks: MassingFitCheck[] = [];
  const breaches: MassingFitBreach[] = [];
  const reasons: string[] = [...envelopeReasons];
  const allReadable = unreadable.length === 0;
  for (const u of unreadable) reasons.push(`Slab ${u.id} can't be read: ${u.reason}. Its area and height are not counted, so the fit is not proven.`);

  // Count storeys per building when slabs carry development.building, so two wings with
  // different floor-to-floor heights keep their own storey numbers and option storeys is the max.
  const topsByBuilding = new Map<string, number[]>();
  for (const f of floors) {
    const rounded = Math.round(f.topMm);
    const list = topsByBuilding.get(f.building) ?? [];
    if (!list.includes(rounded)) list.push(rounded);
    topsByBuilding.set(f.building, list);
  }
  for (const list of topsByBuilding.values()) list.sort((a, b) => a - b);
  const storeyOf = (f: Floor) => (topsByBuilding.get(f.building) ?? []).indexOf(Math.round(f.topMm)) + 1;
  const storeys = topsByBuilding.size > 0 ? Math.max(...[...topsByBuilding.values()].map((t) => t.length)) : null;
  const grossAreaMm2 = floors.reduce((sum, f) => sum + f.areaMm2, 0);
  const baseMm = floors.length > 0 ? Math.min(...floors.map((f) => f.topMm)) : null;
  const topMm = floors.length + roofs.length > 0 ? Math.max(...floors.map((f) => f.topMm), ...roofs.map((r) => r.topMm)) : null;
  const heightMm = baseMm !== null && topMm !== null ? topMm - baseMm : null;
  const union = floors.length > 0 ? planUnionAreaMm2(floors) : 0;
  const footprintMm2 = typeof union === "number" ? union : null;
  if (typeof union === "string") reasons.push(`The footprint can't be measured: ${union}`);

  // 1. Setbacks: every floor inside the buildable footprint. Always checkable once the footprint is resolved.
  const outsideRegions: MassingFitBreach["regions"][number][] = [];
  const outsideIds: string[] = [];
  let outsideMm2 = 0;
  let setbackOpen = !allReadable || buildableOutline === null;
  if (buildableOutline !== null) {
    if (buildableOutline.length < 3) {
      for (const f of floors) {
        outsideMm2 += f.areaMm2;
        outsideIds.push(f.slab.id);
        outsideRegions.push({ elementId: f.slab.id, storey: storeyOf(f), outline: f.outline, areaMm2: f.areaMm2 });
      }
    } else {
      for (const f of floors) {
        const cover = planAreaCoverage(f, [], [{ outline: buildableOutline }]);
        if (typeof cover === "string") { setbackOpen = true; reasons.push(`Slab ${f.slab.id} can't be compared with the buildable footprint: ${cover}`); continue; }
        const uncovered = measureIn(cover.uncoveredArea, "mm2");
        if (uncovered <= 0) continue;
        outsideMm2 += uncovered;
        outsideIds.push(f.slab.id);
        for (const r of cover.regions) {
          outsideRegions.push({ elementId: f.slab.id, storey: storeyOf(f), outline: r.outline.map((p) => ({ x: measureIn(p.x, "mm"), y: measureIn(p.y, "mm") })), areaMm2: measureIn(r.area, "mm2") });
        }
      }
    }
  }
  const setbackStoreys = [...new Set(outsideRegions.map((r) => r.storey))].sort((a, b) => a - b);
  if (outsideIds.length > 0) {
    breaches.push({
      control: "setbacks", overMm: null, overMm2: outsideMm2, elementIds: outsideIds, regions: outsideRegions,
      message: `${fmt.area(outsideMm2)} of floor is outside the buildable footprint (${zoneName}), on storey${setbackStoreys.length === 1 ? "" : "s"} ${setbackStoreys.join(", ")}.`,
    });
  }
  checks.push({
    control: "setbacks", label: "Setbacks", value: outsideIds.length > 0 ? `${fmt.area(outsideMm2)} outside` : setbackOpen ? "not fully checked" : "all floors inside",
    limit: buildableOutline === null ? "not stated" : `inside ${zoneName}`, result: outsideIds.length > 0 ? "outside" : setbackOpen ? "unknown" : "inside", source: setbackSource, verified: setbackVerified,
  });

  // 2. Height: the top over the lowest floor, under the cap.
  const c = request.controls ?? {};
  const height = c.maxHeightMm;
  if (!height) {
    missing.push("controls.maxHeight (the height cap)");
    checks.push({ control: "height", label: "Height", value: heightMm === null ? "—" : fmt.length(heightMm), limit: "not stated", result: "unknown", source: "No input", verified: false });
  } else {
    if (height.verified !== true) unverified.push("height cap");
    const isOver = heightMm !== null && over(heightMm, height.value);
    if (isOver && heightMm !== null && baseMm !== null) {
      const capTop = baseMm + height.value;
      const above = [...floors.filter((f) => over(f.topMm, capTop)).map((f) => f.slab.id), ...roofs.filter((r) => over(r.topMm, capTop)).map((r) => r.slab.id)];
      breaches.push({
        control: "height", overMm: heightMm - height.value, overMm2: null, elementIds: above, regions: [],
        message: `The top is ${fmt.length(heightMm)} above the lowest floor, ${fmt.length(heightMm - height.value)} over the ${fmt.length(height.value)} height cap.`,
      });
    }
    checks.push({
      control: "height", label: "Height", value: heightMm === null ? "—" : fmt.length(heightMm), limit: `${fmt.length(height.value)} cap`,
      result: isOver ? "outside" : allReadable && heightMm !== null ? "inside" : "unknown", source: height.source, verified: height.verified === true,
    });
  }

  // 3. Lot coverage: the footprint (all floors' outlines in plan) under the cap.
  const coverage = c.maxCoveragePct;
  if (!coverage) {
    missing.push("controls.maxCoveragePct (the lot coverage limit, or { none: true } with its source)");
    checks.push({ control: "coverage", label: "Lot coverage", value: footprintMm2 === null ? "—" : fmt.area(footprintMm2), limit: "not stated", result: "unknown", source: "No input", verified: false });
  } else if ("none" in coverage) {
    if (coverage.verified !== true) unverified.push("lot coverage limit");
    checks.push({ control: "coverage", label: "Lot coverage", value: footprintMm2 === null ? "—" : fmt.area(footprintMm2), limit: "none applies", result: "none", source: coverage.source, verified: coverage.verified === true });
  } else {
    if (coverage.verified !== true) unverified.push("lot coverage limit");
    const capMm2 = (coverage.value / 100) * parcelAreaMm2;
    const isOver = footprintMm2 !== null && over(footprintMm2, capMm2);
    if (isOver && footprintMm2 !== null) {
      breaches.push({
        control: "coverage", overMm: null, overMm2: footprintMm2 - capMm2, elementIds: floors.map((f) => f.slab.id), regions: [],
        message: `The footprint is ${fmt.area(footprintMm2)}, ${fmt.area(footprintMm2 - capMm2)} over the ${fmt.ratio(coverage.value)}% coverage cap (${fmt.area(capMm2)}).`,
      });
    }
    checks.push({
      control: "coverage", label: "Lot coverage", value: footprintMm2 === null ? "—" : fmt.area(footprintMm2), limit: `${fmt.ratio(coverage.value)}% = ${fmt.area(capMm2)}`,
      result: isOver ? "outside" : allReadable && footprintMm2 !== null ? "inside" : "unknown", source: coverage.source, verified: coverage.verified === true,
    });
  }

  // 4. FAR: the gross floor area under the cap.
  const farControl = c.maxFar;
  let far: number | null | undefined;
  let farSource = "No input";
  let farVerified = false;
  if (!farControl) missing.push("controls.maxFar (the FAR limit, or { none: true } with its source)");
  else if ("fromParcel" in farControl) {
    const stored = parcel.values?.[SITE_LAYOUT_PARAM.maxFar];
    if (typeof stored !== "number" || !Number.isFinite(stored) || stored <= 0) {
      missing.push(`controls.maxFar (parcel "${parcel.id}" stores no FAR; set it with civil.setZoningRequirements or state it here)`);
    } else {
      far = stored;
      farSource = farControl.source ?? `Stored on the parcel as ${SITE_LAYOUT_PARAM.maxFar} (${parcel.name || parcel.id})`;
      farVerified = farControl.verified === true;
    }
  } else if ("none" in farControl) {
    far = null; farSource = farControl.source; farVerified = farControl.verified === true;
  } else {
    far = farControl.value; farSource = farControl.source; farVerified = farControl.verified === true;
  }
  if (far !== undefined && !farVerified) unverified.push("FAR limit");
  if (far === undefined) {
    checks.push({ control: "far", label: "FAR", value: fmt.area(grossAreaMm2), limit: "not stated", result: "unknown", source: farSource, verified: false });
  } else if (far === null) {
    checks.push({ control: "far", label: "FAR", value: fmt.area(grossAreaMm2), limit: "none applies", result: "none", source: farSource, verified: farVerified });
  } else {
    const capMm2 = far * parcelAreaMm2;
    const isOver = over(grossAreaMm2, capMm2);
    if (isOver) {
      breaches.push({
        control: "far", overMm: null, overMm2: grossAreaMm2 - capMm2, elementIds: floors.map((f) => f.slab.id), regions: [],
        message: `The gross area is ${fmt.area(grossAreaMm2)}, ${fmt.area(grossAreaMm2 - capMm2)} over the FAR cap (${fmt.ratio(far)} × ${fmt.area(parcelAreaMm2)} = ${fmt.area(capMm2)}).`,
      });
    }
    checks.push({
      control: "far", label: "FAR", value: `${fmt.area(grossAreaMm2)} (${fmt.ratio(grossAreaMm2 / parcelAreaMm2)})`, limit: `${fmt.ratio(far)} = ${fmt.area(capMm2)}`,
      result: isOver ? "outside" : allReadable ? "inside" : "unknown", source: farSource, verified: farVerified,
    });
  }

  const byUseMap = new Map<string, { areaMm2: number; floors: number }>();
  for (const f of floors) {
    const key = f.use || "(no use)";
    const row = byUseMap.get(key) ?? { areaMm2: 0, floors: 0 };
    byUseMap.set(key, { areaMm2: row.areaMm2 + f.areaMm2, floors: row.floors + 1 });
  }
  const target = request.targetGrossMm2 === undefined ? null : {
    areaMm2: request.targetGrossMm2,
    differenceMm2: allReadable ? grossAreaMm2 - request.targetGrossMm2 : null,
    // An exact hit meets the target; a shortfall of roundoff only is no shortfall.
    met: allReadable ? !over(request.targetGrossMm2, grossAreaMm2) : null,
  };

  if (missing.length > 0) reasons.push(...missing.map((m) => `Missing input: ${m}. That check stays open; nothing is assumed in its place.`));
  if (unverified.length > 0) reasons.push(`Unverified: ${unverified.join(", ")}. Confirm against the zoning code before relying on the fit.`);
  const open = checks.some((ch) => ch.result === "unknown");
  const envelope = breaches.length > 0 ? "outside" : open ? "unknown" : "inside";
  const state = missing.length > 0 || unverified.length > 0 || !allReadable || open ? "not_checked" : "checked";
  return {
    schema: "civil-massing-fit/1", ...withZone, envelope, state, reasons, missing, unverified, display: request.display,
    floorIds: floors.map((f) => f.slab.id), roofIds: roofs.map((r) => r.slab.id), unreadable, otherMembers,
    storeys, baseMm, topMm, heightMm,
    grossAreaMm2, footprintMm2, parcelAreaMm2,
    byUse: [...byUseMap.entries()].map(([use, v]) => ({ use, ...v })),
    target, checks, breaches,
  };
}

/** Every slab in the model's elements a massing fit block on `groupId` reads, for sheet redraws. */
export function massingFitMemberIds(elements: ModelState["elements"], groupId: string): string[] {
  return [...explicitGroupMemberIds(elements, groupId)];
}

/** Every parcel and setback zone: a massing fit block reads its parcel and the setback zone inside it. */
export function massingFitZoneIds(elements: ModelState["elements"]): string[] {
  const out: string[] = [];
  for (const z of elementsOfKind(elements, "zone")) {
    if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.parcel) || isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.setback)) out.push(z.id);
  }
  return out;
}

export const CIVIL_MASSING_FIT_READ = {
  id: MASSING_FIT_READ_ID,
  label: "Check one massing option (a group of slabs) against a parcel's zoning envelope: setbacks, height, coverage and FAR",
  run(model: ModelState, input: unknown, scope?: PackReadScope) {
    return evaluateUncheckedMassingFit(model, input, scope);
  },
} satisfies PackReadDef;
