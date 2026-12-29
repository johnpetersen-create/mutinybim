import { areaRingsProblem, clipSegmentToPolygon, isLiveElement, elementsOfKind, outlineAreaMm2, type Vec2, type Zone } from "@permitzip/bim-kernel";
import type { ModelState, PackReadDef, PackReadScope } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "./site-layout";
import { isZoneOfCivilClass, zoneOutlineOf } from "./site-zoning";

/**
 * Site yield study (#2268, first slice): the most gross floor area, net area,
 * homes and parking stalls a parcel's zoning envelope allows, worked from a
 * drawn buildable footprint and controls the caller states with their source.
 *
 * Nothing is built in. There is no code table and no fallback value: a
 * missing control or assumption gives `not_checked` with no figures, and a
 * control not marked verified gives `not_checked` with the figures shown.
 * The buildable footprint is the drawn setback zone (`civil.setback`) inside
 * the parcel, the envelope a planner draws today. It writes no geometry.
 */

export const SITE_YIELD_READ_ID = "civil.site_yield_study";

const MM_PER_FT = 304.8;
const MM2_PER_FT2 = MM_PER_FT * MM_PER_FT;
const MM2_PER_M2 = 1e6;

/** Allow roundoff in the area labels only. The smaller cap always sets the area. */
const equalArea = (a: number, b: number) => Math.abs(a - b) <= 4 * Number.EPSILON * Math.max(a, b);

/** Subtracting converted heights can leave an exact fit just short of a whole storey.
 * Check the nearest whole count against the cap, allowing only roundoff at that height. */
function storeysUnderCap(capMm: number, groundMm: number, typicalMm: number): number {
  if (groundMm > capMm) return 0;
  const aboveGround = (capMm - groundMm) / typicalMm;
  const nearest = Math.round(aboveGround);
  const differenceMm = groundMm + nearest * typicalMm - capMm;
  return 1 + (Math.abs(differenceMm) <= 2 * Number.EPSILON * capMm ? nearest : Math.floor(aboveGround));
}

/** Round up if the whole stalls would fall short of the stated ratio.
 * Comparing per unit also keeps 100 × 0.07 at seven despite floating-point multiplication. */
function requiredStalls(units: number, perUnit: number): number {
  if (units === 0) return 0;
  const whole = Math.floor(units * perUnit);
  return whole / units < perUnit ? whole + 1 : whole;
}

const id = z.string().trim().min(1).max(200);
const source = z.string().trim().min(1).max(240);
const positive = z.number().finite().positive();
const verified = z.boolean().optional();

/** A control with a value, or a stated "no such control applies", each with where it came from. */
const valueOrNone = <T extends z.ZodTypeAny>(value: T) => z.union([
  z.strictObject({ value, source, verified }),
  z.strictObject({ none: z.literal(true), source, verified }),
]);

/** The envelope controls, each stated with its source: shared with the massing fit check (`civil.massing_fit`). */
export const zoningControlsSchema = z.strictObject({
  maxHeightMm: z.strictObject({ value: positive, source, verified }).optional(),
  maxFar: z.union([
    valueOrNone(positive),
    z.strictObject({ fromParcel: z.literal(true), source: source.optional(), verified }),
  ]).optional(),
  maxCoveragePct: valueOrNone(z.number().finite().gt(0).max(100)).optional(),
});
export type ZoningControlsInput = z.input<typeof zoningControlsSchema>;

const inputSchema = z.strictObject({
  parcelId: id,
  buildableZoneId: id.optional(),
  display: z.enum(["imperial", "metric"]),
  basis: source.optional(),
  controls: zoningControlsSchema.optional(),
  floorToFloor: z.strictObject({ groundMm: positive.optional(), typicalMm: positive.optional() }).optional(),
  efficiency: z.number().finite().gt(0).max(1).optional(),
  unitSizeMm2: positive.optional(),
  parkingPerUnit: z.number().finite().min(0).optional(),
});

export type SiteYieldInput = z.input<typeof inputSchema>;
/** The same fields with nothing checked yet, as a sheet block stores them. */
export type UncheckedSiteYieldInput = { readonly [K in keyof SiteYieldInput]: unknown };
export type SiteYieldControl = "far" | "height" | "coverage" | "setbacks";

export interface SiteYieldStep {
  readonly label: string;
  readonly value: string;
  readonly source: string;
}

export interface SiteYieldControlRow {
  readonly control: "height" | "far" | "coverage";
  readonly label: string;
  readonly value: string;
  readonly source: string;
  readonly verified: boolean;
}

export interface SiteYieldResult {
  readonly schema: "civil-site-yield/1";
  readonly parcelId: string;
  readonly parcelName: string | null;
  readonly buildableZoneId: string | null;
  /** `computed`: every input given and every control verified. `not_checked`: an input is missing (no figures) or a control is unverified (figures shown). `blocked`: the model lacks the parcel or its buildable footprint. */
  readonly state: "computed" | "not_checked" | "blocked";
  readonly reasons: readonly string[];
  readonly missing: readonly string[];
  readonly unverified: readonly string[];
  readonly display: "imperial" | "metric";
  readonly storeys: number | null;
  readonly parcelAreaMm2: number | null;
  readonly buildableFootprintMm2: number | null;
  readonly footprintPerStoreyMm2: number | null;
  readonly envelopeGrossMm2: number | null;
  /** Null when no FAR control applies (stated `none`) or the study stopped. */
  readonly farCapMm2: number | null;
  readonly grossAreaMm2: number | null;
  readonly netAreaMm2: number | null;
  readonly units: number | null;
  /** Null when no parking ratio was supplied: stalls are not worked, not zero. */
  readonly stalls: number | null;
  /** The controls that set the gross area, including both FAR and the envelope when they tie. */
  readonly binding: readonly SiteYieldControl[] | null;
  readonly bindingMessage: string | null;
  readonly controls: readonly SiteYieldControlRow[];
  readonly steps: readonly SiteYieldStep[];
}


export function containsOutline(boundary: readonly Vec2[], inner: readonly Vec2[]): boolean {
  return inner.every((point, i) => {
    const next = inner[(i + 1) % inner.length] ?? point;
    const length = Math.hypot(next.x - point.x, next.y - point.y);
    const pieces = clipSegmentToPolygon(point, next, boundary);
    return pieces.length > 0 && length - pieces.reduce((sum, [a, b]) => sum + Math.hypot(b.x - a.x, b.y - a.y), 0) <= 0.001;
  });
}

/** Area, length, count and ratio words for a display system, as the yield study prints them. */
export function formatter(display: "imperial" | "metric") {
  const n = (v: number, digits: number) => v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: digits });
  return {
    area: (mm2: number) => display === "imperial" ? `${n(Math.round(mm2 / MM2_PER_FT2), 0)} sf` : `${n(Math.round(mm2 / MM2_PER_M2), 0)} m²`,
    length: (mm: number) => display === "imperial" ? `${n(mm / MM_PER_FT, 1)} ft` : `${n(mm / 1000, 2)} m`,
    count: (v: number) => n(v, 0),
    ratio: (v: number) => n(v, 3),
  };
}

function blocked(base: Pick<SiteYieldResult, "parcelId" | "parcelName" | "buildableZoneId" | "display">, reason: string): SiteYieldResult {
  return {
    schema: "civil-site-yield/1", ...base, state: "blocked", reasons: [reason], missing: [], unverified: [],
    storeys: null, parcelAreaMm2: null, buildableFootprintMm2: null, footprintPerStoreyMm2: null, envelopeGrossMm2: null,
    farCapMm2: null, grossAreaMm2: null, netAreaMm2: null, units: null, stalls: null, binding: null, bindingMessage: null,
    controls: [], steps: [],
  };
}

/** The setback zone a study reads inside the parcel: the one named, or the only one there (shared with `civil.massing_fit`). */
export function findBuildable(model: ModelState, parcelOutline: readonly Vec2[], request: { readonly buildableZoneId?: string | undefined }, scope: PackReadScope | undefined) {
  if (request.buildableZoneId !== undefined) {
    const record = model.elements[request.buildableZoneId];
    if (!isLiveElement(record) || record.kind !== "zone") return { error: `No zone "${request.buildableZoneId}" in the script's reads. Add its id to reads.ids.` } as const;
    if (!isZoneOfCivilClass(record, SITE_LAYOUT_CLASS.setback)) return { error: `Zone "${request.buildableZoneId}" is not a building setback zone (civil.setback).` } as const;
    const outline = zoneOutlineOf(record);
    if (!outline) return { error: `Setback zone "${request.buildableZoneId}" has no outline.` } as const;
    if (areaRingsProblem(outline)) return { error: `Setback zone "${request.buildableZoneId}" has an invalid outline.` } as const;
    if (!containsOutline(parcelOutline, outline)) return { error: `Setback zone "${request.buildableZoneId}" is not inside the parcel.` } as const;
    return { zone: record, outline } as const;
  }
  if (!scope?.holdsAll("zone")) {
    return { error: "The script's reads do not hold every zone, so the setback zone inside the parcel can't be found. Add \"zone\" to reads.kinds or pass buildableZone." } as const;
  }
  const inside = ([...elementsOfKind(model.elements, "zone")] as Zone[]).flatMap((z) => {
    if (!isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.setback)) return [];
    const outline = zoneOutlineOf(z);
    return outline && !areaRingsProblem(outline) && containsOutline(parcelOutline, outline) ? [{ zone: z, outline }] : [];
  });
  if (inside.length === 0) return { error: "No building setback zone (civil.setback) is drawn inside the parcel. Draw the buildable footprint with civil.siteZone first." } as const;
  if (inside.length > 1) return { error: `More than one setback zone is inside the parcel (${inside.map((s) => s.zone.id).join(", ")}). Pass buildableZone to choose one.` } as const;
  return inside[0] ?? { error: "No building setback zone (civil.setback) is drawn inside the parcel." } as const;
}

/** Works the yield study on a model. Pure: reads zones, writes nothing. */
export function evaluateSiteYield(model: ModelState, input: SiteYieldInput, scope?: PackReadScope): SiteYieldResult | { readonly refused: string } {
  return evaluateUncheckedSiteYield(model, input, scope);
}

/** `evaluateSiteYield` for input nothing has checked yet, from a script or a sheet. Refuses a wrong field by name. */
export function evaluateUncheckedSiteYield(model: ModelState, input: unknown, scope?: PackReadScope): SiteYieldResult | { readonly refused: string } {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { refused: issue ? `${issue.path.join(".") || "input"}: ${issue.message}` : "Supply a parcel id, a display system and the study's inputs." };
  }
  const request = parsed.data;
  const fmt = formatter(request.display);
  const parcel = model.elements[request.parcelId];
  const base = { parcelId: request.parcelId, parcelName: parcel?.kind === "zone" ? (parcel.name || null) : null, buildableZoneId: request.buildableZoneId ?? null, display: request.display };
  if (parcel?.kind !== "zone") return blocked(base, `No zone "${request.parcelId}" in the script's reads. Add its id to reads.ids or "zone" to reads.kinds.`);
  if (!isZoneOfCivilClass(parcel, SITE_LAYOUT_CLASS.parcel)) return blocked(base, `Zone "${request.parcelId}" is not a parcel (civil.parcel).`);
  const parcelOutline = zoneOutlineOf(parcel);
  if (!parcelOutline) return blocked(base, `Parcel "${request.parcelId}" has no outline.`);
  const buildable = findBuildable(model, parcelOutline, request, scope);
  if ("error" in buildable) return blocked(base, buildable.error as string);
  const withZone = { ...base, buildableZoneId: buildable.zone.id };

  const parcelAreaMm2 = outlineAreaMm2(parcelOutline);
  const footprintMm2 = outlineAreaMm2(buildable.outline);
  const assumptionSource = request.basis ? `Supplied: ${request.basis}` : "Supplied by the script";

  // Controls, each with its source. The parcel's stored FAR is used only when asked for.
  const missing: string[] = [];
  const unverified: string[] = [];
  const controls: SiteYieldControlRow[] = [];
  const c = request.controls ?? {};
  const height = c.maxHeightMm;
  if (!height) missing.push("controls.maxHeight (the height cap)");
  else {
    controls.push({ control: "height", label: "Height cap", value: fmt.length(height.value), source: height.source, verified: height.verified === true });
    if (height.verified !== true) unverified.push("height cap");
  }
  let far: number | null | undefined; // undefined: missing; null: no FAR control applies
  if (!c.maxFar) missing.push("controls.maxFar (the FAR limit, or { none: true } with its source)");
  else if ("fromParcel" in c.maxFar) {
    const stored = parcel.values?.[SITE_LAYOUT_PARAM.maxFar];
    if (typeof stored !== "number" || !Number.isFinite(stored) || stored <= 0) {
      missing.push(`controls.maxFar (parcel "${parcel.id}" stores no FAR; set it with civil.setZoningRequirements or state it here)`);
    } else {
      far = stored;
      const src = c.maxFar.source ?? `Stored on the parcel as ${SITE_LAYOUT_PARAM.maxFar} (${parcel.name || parcel.id})`;
      controls.push({ control: "far", label: "FAR limit", value: fmt.ratio(stored), source: src, verified: c.maxFar.verified === true });
      if (c.maxFar.verified !== true) unverified.push("FAR limit");
    }
  } else if ("none" in c.maxFar) {
    far = null;
    controls.push({ control: "far", label: "FAR limit", value: "none applies", source: c.maxFar.source, verified: c.maxFar.verified === true });
    if (c.maxFar.verified !== true) unverified.push("FAR limit");
  } else {
    far = c.maxFar.value;
    controls.push({ control: "far", label: "FAR limit", value: fmt.ratio(c.maxFar.value), source: c.maxFar.source, verified: c.maxFar.verified === true });
    if (c.maxFar.verified !== true) unverified.push("FAR limit");
  }
  let coveragePct: number | null | undefined;
  if (!c.maxCoveragePct) missing.push("controls.maxCoveragePct (the lot coverage limit, or { none: true } with its source)");
  else if ("none" in c.maxCoveragePct) {
    coveragePct = null;
    controls.push({ control: "coverage", label: "Lot coverage limit", value: "none applies", source: c.maxCoveragePct.source, verified: c.maxCoveragePct.verified === true });
    if (c.maxCoveragePct.verified !== true) unverified.push("lot coverage limit");
  } else {
    coveragePct = c.maxCoveragePct.value;
    controls.push({ control: "coverage", label: "Lot coverage limit", value: `${fmt.ratio(coveragePct)}%`, source: c.maxCoveragePct.source, verified: c.maxCoveragePct.verified === true });
    if (c.maxCoveragePct.verified !== true) unverified.push("lot coverage limit");
  }
  const groundMm = request.floorToFloor?.groundMm;
  const typicalMm = request.floorToFloor?.typicalMm;
  if (groundMm === undefined) missing.push("floorToFloor.ground (ground storey floor-to-floor height)");
  if (typicalMm === undefined) missing.push("floorToFloor.typical (typical storey floor-to-floor height)");
  if (request.efficiency === undefined) missing.push("efficiency (net-to-gross)");
  if (request.unitSizeMm2 === undefined) missing.push("unitSize (average unit size)");

  const parcelSteps: SiteYieldStep[] = [
    { label: "Parcel area", value: fmt.area(parcelAreaMm2), source: `Outline of ${parcel.name || parcel.id}` },
    { label: "Buildable footprint", value: fmt.area(footprintMm2), source: `Outline of ${buildable.zone.name || buildable.zone.id}` },
  ];
  if (missing.length > 0 || height === undefined || far === undefined || coveragePct === undefined
    || groundMm === undefined || typicalMm === undefined || request.efficiency === undefined || request.unitSizeMm2 === undefined) {
    return {
      ...blocked(withZone, ""), state: "not_checked",
      reasons: missing.map((m) => `Missing input: ${m}. Nothing is assumed in its place.`),
      missing, unverified, parcelAreaMm2, buildableFootprintMm2: footprintMm2, controls, steps: parcelSteps,
    };
  }

  // 1. Storeys under the height cap: the ground storey, then typical storeys.
  const storeys = storeysUnderCap(height.value, groundMm, typicalMm);
  const usedHeight = storeys === 0 ? 0 : groundMm + (storeys - 1) * typicalMm;
  // 2. Gross area per storey: the buildable footprint, or the coverage cap if smaller.
  const coverageCapMm2 = coveragePct === null ? null : (coveragePct / 100) * parcelAreaMm2;
  const coverageTies = coverageCapMm2 !== null && equalArea(coverageCapMm2, footprintMm2);
  const coverageBinds = coverageCapMm2 !== null && coverageCapMm2 < footprintMm2;
  const perStoreyMm2 = coverageCapMm2 === null ? footprintMm2 : Math.min(coverageCapMm2, footprintMm2);
  // 3. The envelope's gross area, then the FAR cap.
  const envelopeGrossMm2 = storeys * perStoreyMm2;
  const farCapMm2 = far === null ? null : far * parcelAreaMm2;
  const farTies = farCapMm2 !== null && equalArea(farCapMm2, envelopeGrossMm2);
  const farBinds = farCapMm2 !== null && !farTies && farCapMm2 < envelopeGrossMm2;
  const grossAreaMm2 = farCapMm2 === null ? envelopeGrossMm2 : Math.min(farCapMm2, envelopeGrossMm2);
  // 4. Net area, units rounded down, stalls rounded up.
  const netAreaMm2 = grossAreaMm2 * request.efficiency;
  // A FAR cap followed by efficiency can put an exact fit just below an integer.
  // Compare the areas at machine precision so a real shortfall still rounds down.
  const count = netAreaMm2 / request.unitSizeMm2;
  const nearest = Math.round(count);
  const shortfall = nearest * request.unitSizeMm2 - netAreaMm2;
  const units = shortfall <= 2 * Number.EPSILON * netAreaMm2 ? nearest : Math.floor(count);
  const stalls = request.parkingPerUnit === undefined ? null : requiredStalls(units, request.parkingPerUnit);

  const footprintControls: SiteYieldControl[] = coverageTies ? ["coverage", "setbacks"] : [coverageBinds ? "coverage" : "setbacks"];
  const binding: SiteYieldControl[] = farBinds ? ["far"] : ["height", ...footprintControls];
  if (farTies) binding.unshift("far");
  const envelopeWords = coverageTies ? "height, lot coverage and setbacks" : `height and ${coverageBinds ? "lot coverage" : "setbacks"}`;
  let bindingMessage: string;
  if (farCapMm2 === null) {
    bindingMessage = `The ${envelopeWords} limit this site to ${fmt.area(grossAreaMm2)}. No FAR control applies.`;
  } else if (farTies) {
    bindingMessage = `FAR and the envelope set by ${envelopeWords} both limit this site to ${fmt.area(grossAreaMm2)}.`;
  } else if (farBinds) {
    bindingMessage = `FAR limits this site to ${fmt.area(grossAreaMm2)}, below the ${fmt.area(envelopeGrossMm2)} the ${envelopeWords} allow.`;
  } else {
    bindingMessage = `The ${envelopeWords} limit this site to ${fmt.area(grossAreaMm2)}, below the ${fmt.area(farCapMm2)} FAR allows.`;
  }
  const sourceOf = (control: SiteYieldControlRow["control"]) => controls.find((r) => r.control === control)?.source ?? "";

  const heightSrc = `Height cap: ${height.source}`;
  const steps: SiteYieldStep[] = [
    ...parcelSteps,
    {
      label: "Storeys under the height cap",
      value: storeys === 0
        ? `0 (the ${fmt.length(groundMm)} ground storey is taller than the ${fmt.length(height.value)} cap)`
        : `${storeys} (${fmt.length(groundMm)} ground + ${storeys - 1} × ${fmt.length(typicalMm)} = ${fmt.length(usedHeight)} ≤ ${fmt.length(height.value)})`,
      source: `${heightSrc}; floor-to-floor heights: ${assumptionSource}`,
    },
    {
      label: "Gross area per storey",
      value: coverageCapMm2 === null
        ? `${fmt.area(perStoreyMm2)} (buildable footprint; no coverage limit applies)`
        : coverageTies
          ? `${fmt.area(perStoreyMm2)} (buildable footprint equals the ${fmt.ratio(coveragePct ?? 0)}% coverage cap)`
          : `${fmt.area(perStoreyMm2)} (smaller of the ${fmt.area(footprintMm2)} footprint and ${fmt.ratio(coveragePct ?? 0)}% coverage = ${fmt.area(coverageCapMm2)})`,
      source: `Setback zone outline; coverage: ${sourceOf("coverage")}`,
    },
    { label: "Envelope gross area", value: `${fmt.area(envelopeGrossMm2)} (${storeys} × ${fmt.area(perStoreyMm2)})`, source: "Storeys × gross area per storey" },
    {
      label: "FAR cap",
      value: far === null || farCapMm2 === null ? "none applies" : `${fmt.area(farCapMm2)} (${fmt.ratio(far)} × ${fmt.area(parcelAreaMm2)})`,
      source: sourceOf("far"),
    },
    {
      label: "Gross floor area",
      value: `${fmt.area(grossAreaMm2)} (${farTies ? "FAR cap and envelope" : farBinds ? "FAR cap" : "envelope"})`,
      source: farTies ? "FAR cap equals the envelope" : farBinds ? "Smaller of envelope and FAR cap: FAR" : "Smaller of envelope and FAR cap: envelope",
    },
    { label: "Net area", value: `${fmt.area(netAreaMm2)} (${fmt.ratio(request.efficiency)} net-to-gross)`, source: `Efficiency: ${assumptionSource}` },
    { label: "Units", value: `${fmt.count(units)} (${fmt.area(netAreaMm2)} ÷ ${fmt.area(request.unitSizeMm2)}, rounded down using unrounded areas)`, source: `Average unit size: ${assumptionSource}` },
    stalls === null || request.parkingPerUnit === undefined
      ? { label: "Parking stalls", value: "not worked (no parking ratio supplied)", source: "No input" }
      : { label: "Parking stalls", value: `${fmt.count(stalls)} (${fmt.count(units)} units × ${request.parkingPerUnit} per unit, rounded up)`, source: `Parking ratio: ${assumptionSource}` },
  ];

  const state = unverified.length > 0 ? "not_checked" : "computed";
  return {
    schema: "civil-site-yield/1", ...withZone, state,
    reasons: unverified.length > 0 ? [`Unverified: ${unverified.join(", ")}. The figures follow from the stated controls; confirm them against the zoning code before relying on them.`] : [],
    missing: [], unverified, storeys, parcelAreaMm2, buildableFootprintMm2: footprintMm2, footprintPerStoreyMm2: perStoreyMm2,
    envelopeGrossMm2, farCapMm2, grossAreaMm2, netAreaMm2, units, stalls, binding, bindingMessage, controls, steps,
  };
}

export const CIVIL_SITE_YIELD_READ = {
  id: SITE_YIELD_READ_ID,
  label: "Work the most floor area and units a parcel's zoning envelope allows from stated controls",
  run(model: ModelState, input: unknown, scope?: PackReadScope) {
    return evaluateUncheckedSiteYield(model, input, scope);
  },
} satisfies PackReadDef;
