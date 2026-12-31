import { insetPlanOutline, outlineAreaMm2, type Vec2 } from "@permitzip/bim-kernel";
import type { ModelState, PackReadDef, PackReadScope } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "./site-layout";
import { containsOutline, derivedSetbackSummary, envelopeInputSchema, findBuildable, formatter, zoningControlsSchema, type ZoningControlsInput } from "./site-yield-shared";
import { isZoneOfCivilClass, zoneOutlineOf } from "./site-zoning";
import { evaluateZoningEnvelope } from "./zoning-envelope";

export { containsOutline, findBuildable, formatter, zoningControlsSchema, type ZoningControlsInput };

/**
 * Site yield study (#2268): the most gross floor area, net area, homes and
 * parking stalls a parcel's zoning envelope allows, worked from either a drawn
 * buildable footprint (`civil.setback`) or derived parcel setbacks (`envelope`
 * via `civil.zoning_envelope`), with optional per-storey step-backs and either
 * a single average unit size or an explicit unit mix.
 *
 * Nothing is built in. There is no code table and no fallback value: a
 * missing control or assumption gives `not_checked` with no figures, and a
 * control or setback not marked verified gives `not_checked` with the figures
 * shown. It writes no geometry.
 */

export const SITE_YIELD_READ_ID = "civil.site_yield_study";

const SHARE_TOL = 1e-6;

/** Allow roundoff in the area labels only. The smaller cap always sets the area. */
const equalArea = (a: number, b: number) => Math.abs(a - b) <= 4 * Number.EPSILON * Math.max(a, b, 1);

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

/** Round a summed stall demand up to whole stalls without overshooting exact floating-point integers. */
function ceilExactStalls(raw: number): number {
  if (raw <= 0) return 0;
  const whole = Math.floor(raw);
  return raw - whole <= 4 * Number.EPSILON * Math.max(1, raw) ? whole : whole + 1;
}

const cleanFloat = (v: number) => (Math.abs(v - Math.round(v)) <= 4 * Number.EPSILON * Math.max(1, Math.abs(v)) ? Math.round(v) : v);

const id = z.string().trim().min(1).max(200);
const source = z.string().trim().min(1).max(240);
const positive = z.number().finite().positive();

const unitMixEntrySchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  areaMm2: positive,
  share: z.number().finite().gt(0).max(1),
  parkingPerUnit: z.number().finite().min(0).optional(),
});

const stepBackSchema = z.strictObject({
  fromStorey: z.number().int().min(2).max(200),
  insetMm: positive.optional(),
  footprintFactor: z.number().finite().gt(0).max(1).optional(),
  maxFootprintMm2: positive.optional(),
  source: source.optional(),
});

const inputSchema = z.strictObject({
  parcelId: id,
  buildableZoneId: id.optional(),
  envelope: envelopeInputSchema.optional(),
  display: z.enum(["imperial", "metric"]),
  basis: source.optional(),
  controls: zoningControlsSchema.optional(),
  floorToFloor: z.strictObject({ groundMm: positive.optional(), typicalMm: positive.optional() }).optional(),
  efficiency: z.number().finite().gt(0).max(1).optional(),
  unitSizeMm2: positive.optional(),
  unitMix: z.array(unitMixEntrySchema).min(1).max(50).readonly().optional(),
  stepBacks: z.array(stepBackSchema).max(50).readonly().optional(),
  parkingPerUnit: z.number().finite().min(0).optional(),
});

export type SiteYieldInput = z.input<typeof inputSchema>;
/** The same fields with nothing checked yet, as a sheet block stores them. */
export type UncheckedSiteYieldInput = { readonly [K in keyof SiteYieldInput]: unknown };
export type SiteYieldControl = "far" | "height" | "coverage" | "setbacks";

export type SiteYieldFootprintSource =
  | { readonly kind: "drawn_setback_zone"; readonly zoneId: string; readonly zoneName: string | null; readonly source: string }
  | { readonly kind: "derived_setbacks"; readonly geometry: "exact" | "approximate" | null; readonly source: string };

export interface SiteYieldUnitMixRow {
  readonly name: string;
  readonly areaMm2: number;
  readonly targetShare: number;
  readonly actualShare: number;
  readonly units: number;
  readonly allocatedAreaMm2: number;
  readonly parkingPerUnit: number | null;
  /** Exact parking demand for this unit type (`units × parkingPerUnit`), or null when no parking ratio is given. */
  readonly stalls: number | null;
}

export interface SiteYieldStoreyRow {
  readonly storey: number;
  readonly elevationFromMm: number;
  readonly floorToFloorMm: number;
  /** Active step-back description on this storey, or null when using the base buildable footprint. */
  readonly stepBack: string | null;
  /** Stepped buildable footprint for this storey before applying lot coverage. */
  readonly buildableFootprintMm2: number;
  /** Envelope gross area for this storey (smaller of stepped buildable footprint and lot coverage cap). */
  readonly envelopeGrossMm2: number;
  /** Gross floor area used on this storey after applying the FAR cap (bottom-up). */
  readonly grossAreaMm2: number;
  /** Net rentable area on this storey (`grossAreaMm2 × efficiency`). */
  readonly netAreaMm2: number;
  /** Controls limiting this storey's gross area. */
  readonly binding: readonly SiteYieldControl[];
}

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
  /** Where the buildable footprint came from: a drawn setback zone or derived parcel setbacks. Null when blocked before footprint resolution. */
  readonly footprintSource: SiteYieldFootprintSource | null;
  /** `computed`: every input given and every control verified. `not_checked`: an input is missing (no figures) or a control is unverified (figures shown). `blocked`: the model lacks the parcel or its buildable footprint, or a step-back cannot be inset. */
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
  /** Weighted average unit area (`unitSizeMm2` in single-unit mode, or `sum(share × areaMm2)` for `unitMix`). */
  readonly weightedAverageUnitSizeMm2: number | null;
  /** Unallocated net rentable area remaining after whole unit counts (`netAreaMm2 - allocatedUnitAreaMm2`). */
  readonly residualNetAreaMm2: number | null;
  readonly units: number | null;
  /** Null when no parking ratio was supplied: stalls are not worked, not zero. */
  readonly stalls: number | null;
  /** Per-type unit counts and parking demand when `unitMix` is supplied; null otherwise. */
  readonly unitMixBreakdown: readonly SiteYieldUnitMixRow[] | null;
  /** Per-storey gross, net, step-back and binding summary when computed; null when stopped or blocked. */
  readonly storeyBreakdown: readonly SiteYieldStoreyRow[] | null;
  /** The controls that set the gross area, including both FAR and the envelope when they tie. */
  readonly binding: readonly SiteYieldControl[] | null;
  readonly bindingMessage: string | null;
  readonly controls: readonly SiteYieldControlRow[];
  readonly steps: readonly SiteYieldStep[];
}

function blocked(
  base: Pick<SiteYieldResult, "parcelId" | "parcelName" | "buildableZoneId" | "display" | "footprintSource">,
  reason: string,
): SiteYieldResult {
  return {
    schema: "civil-site-yield/1", ...base, state: "blocked", reasons: [reason], missing: [], unverified: [],
    storeys: null, parcelAreaMm2: null, buildableFootprintMm2: null, footprintPerStoreyMm2: null, envelopeGrossMm2: null,
    farCapMm2: null, grossAreaMm2: null, netAreaMm2: null, weightedAverageUnitSizeMm2: null, residualNetAreaMm2: null,
    units: null, stalls: null, unitMixBreakdown: null, storeyBreakdown: null, binding: null, bindingMessage: null,
    controls: [], steps: [],
  };
}

type ParsedRequest = z.infer<typeof inputSchema>;
type ParsedUnitMix = NonNullable<ParsedRequest["unitMix"]>;
type ParsedStepBack = NonNullable<ParsedRequest["stepBacks"]>[number];

/** Validate cross-field invariants that cannot be guessed or resolved silently. */
function validateRequest(request: ParsedRequest): string | null {
  if (request.buildableZoneId !== undefined && request.envelope !== undefined) {
    return "Provide either buildableZone or envelope (derived setbacks), not both.";
  }
  if (request.unitSizeMm2 !== undefined && request.unitMix !== undefined) {
    return "Provide either unitSize or unitMix, not both.";
  }
  if (request.unitMix !== undefined) {
    const seen = new Set<string>();
    let shareSum = 0;
    const withParking: string[] = [];
    const withoutParking: string[] = [];
    for (const entry of request.unitMix) {
      const key = entry.name.toLowerCase();
      if (seen.has(key)) return `unitMix: duplicate unit type name "${entry.name}".`;
      seen.add(key);
      shareSum += entry.share;
      if (entry.parkingPerUnit !== undefined) withParking.push(entry.name);
      else withoutParking.push(entry.name);
    }
    if (Math.abs(shareSum - 1) > SHARE_TOL) {
      return `unitMix: shares must sum to 1.0 (got ${Number(shareSum.toFixed(6))}).`;
    }
    if (request.parkingPerUnit !== undefined && withParking.length > 0) {
      return "Supply parkingPerUnit either once at the top level or on every entry of unitMix, not both.";
    }
    if (withParking.length > 0 && withoutParking.length > 0) {
      return `unitMix: parkingPerUnit is missing on ${withoutParking.join(", ")}. Supply parkingPerUnit on every unit type or once at the top level.`;
    }
  }
  if (request.stepBacks !== undefined) {
    const seenStoreys = new Set<number>();
    for (const [i, sb] of request.stepBacks.entries()) {
      const modes = [sb.insetMm !== undefined, sb.footprintFactor !== undefined, sb.maxFootprintMm2 !== undefined].filter(Boolean).length;
      if (modes !== 1) return `stepBacks[${i}]: supply exactly one of inset, footprintFactor, or maxFootprint.`;
      if (seenStoreys.has(sb.fromStorey)) return `stepBacks: duplicate fromStorey ${sb.fromStorey}.`;
      seenStoreys.add(sb.fromStorey);
    }
  }
  return null;
}

/** Reconcile whole unit counts across unit types against net rentable area in O(k²) worst-case steps. */
function reconcileUnitMix(
  netAreaMm2: number,
  unitMix: ParsedUnitMix,
  topLevelParking: number | undefined,
): {
  readonly weightedAvgMm2: number;
  readonly totalUnits: number;
  readonly allocatedAreaMm2: number;
  readonly residualNetAreaMm2: number;
  readonly totalStalls: number | null;
  readonly rawStallsSum: number | null;
  readonly rows: readonly SiteYieldUnitMixRow[];
} {
  const weightedAvgMm2 = unitMix.reduce((sum, u) => sum + u.share * u.areaMm2, 0);
  const hasParking = topLevelParking !== undefined || unitMix.some((u) => u.parkingPerUnit !== undefined);
  const rateOf = (u: ParsedUnitMix[number]) => (topLevelParking !== undefined ? topLevelParking : u.parkingPerUnit ?? null);

  if (netAreaMm2 <= 0) {
    return {
      weightedAvgMm2,
      totalUnits: 0,
      allocatedAreaMm2: 0,
      residualNetAreaMm2: 0,
      totalStalls: hasParking ? 0 : null,
      rawStallsSum: hasParking ? 0 : null,
      rows: unitMix.map((u) => ({
        name: u.name, areaMm2: u.areaMm2, targetShare: u.share, actualShare: 0,
        units: 0, allocatedAreaMm2: 0, parkingPerUnit: rateOf(u), stalls: hasParking ? 0 : null,
      })),
    };
  }

  const eps = 2 * Number.EPSILON * netAreaMm2;
  const rawTotal = netAreaMm2 / weightedAvgMm2;
  const targets = unitMix.map((u) => rawTotal * u.share);
  const counts = targets.map((t) => Math.floor(t));
  let usedMm2 = unitMix.reduce((sum, u, i) => sum + (counts[i] ?? 0) * u.areaMm2, 0);

  while (true) {
    const remainingMm2 = netAreaMm2 - usedMm2;
    const fitting: { readonly index: number; readonly entry: ParsedUnitMix[number] }[] = [];
    for (const [index, entry] of unitMix.entries()) {
      if (entry.areaMm2 <= remainingMm2 + eps) fitting.push({ index, entry });
    }
    const firstFit = fitting[0];
    if (!firstFit) break;

    // If a large leftover would require many single-unit steps (e.g. extreme area ratio),
    // allocate a safe proportional batch across the fitting subset in O(k) without overshooting.
    const fittingAreaSum = fitting.reduce((sum, f) => sum + f.entry.areaMm2, 0);
    if (remainingMm2 > 2 * fittingAreaSum) {
      const shareSum = fitting.reduce((sum, f) => sum + f.entry.share, 0);
      const avgFitting = fitting.reduce((sum, f) => sum + (f.entry.share / shareSum) * f.entry.areaMm2, 0);
      const batchUnits = Math.floor((remainingMm2 - fittingAreaSum) / avgFitting);
      let addedAny = false;
      if (batchUnits > 0) {
        for (const f of fitting) {
          const add = Math.floor(batchUnits * (f.entry.share / shareSum));
          if (add > 0) {
            counts[f.index] = (counts[f.index] ?? 0) + add;
            usedMm2 += add * f.entry.areaMm2;
            addedAny = true;
          }
        }
      }
      if (addedAny) continue;
    }

    // Assign one whole unit to the fitting type furthest below its continuous target (largest remainder).
    let best = firstFit;
    let bestDeficit = (targets[best.index] ?? 0) - (counts[best.index] ?? 0);
    for (let k = 1; k < fitting.length; k++) {
      const candidate = fitting[k];
      if (!candidate) continue;
      const deficit = (targets[candidate.index] ?? 0) - (counts[candidate.index] ?? 0);
      if (
        deficit > bestDeficit + 1e-12
        || (Math.abs(deficit - bestDeficit) <= 1e-12 && candidate.entry.share > best.entry.share + 1e-12)
      ) {
        best = candidate;
        bestDeficit = deficit;
      }
    }
    counts[best.index] = (counts[best.index] ?? 0) + 1;
    usedMm2 += best.entry.areaMm2;
  }

  const totalUnits = counts.reduce((sum, c) => sum + c, 0);
  const allocatedAreaMm2 = usedMm2;
  const residualNetAreaMm2 = Math.max(0, netAreaMm2 - allocatedAreaMm2);
  const rows: SiteYieldUnitMixRow[] = unitMix.map((u, i) => {
    const count = counts[i] ?? 0;
    const rate = rateOf(u);
    return {
      name: u.name, areaMm2: u.areaMm2, targetShare: u.share,
      actualShare: totalUnits > 0 ? count / totalUnits : 0,
      units: count, allocatedAreaMm2: count * u.areaMm2,
      parkingPerUnit: rate, stalls: rate === null ? null : cleanFloat(count * rate),
    };
  });
  const rawStallsSum = hasParking ? cleanFloat(rows.reduce((sum, r) => sum + (r.stalls ?? 0), 0)) : null;
  const totalStalls = !hasParking
    ? null
    : topLevelParking !== undefined
      ? requiredStalls(totalUnits, topLevelParking)
      : ceilExactStalls(rawStallsSum ?? 0);

  return { weightedAvgMm2, totalUnits, allocatedAreaMm2, residualNetAreaMm2, totalStalls, rawStallsSum, rows };
}

/** Internal geometry alongside a worked yield study, shared with `civil.site_yield_massing_plan` so zoning math is never duplicated. */
export interface SiteYieldInternalResult {
  readonly study: SiteYieldResult;
  readonly parcelLevelId: string | null;
  readonly maxHeightMm: number | null;
  readonly buildableOutline: readonly Vec2[] | null;
  readonly activeTierOutlines: readonly { readonly fromStorey: number; readonly insetMm: number; readonly outline: readonly Vec2[] }[];
}

/** Works the yield study on a model. Pure: reads zones, writes nothing. */
export function evaluateSiteYield(model: ModelState, input: SiteYieldInput, scope?: PackReadScope): SiteYieldResult | { readonly refused: string } {
  return evaluateUncheckedSiteYield(model, input, scope);
}

/** `evaluateSiteYield` for input nothing has checked yet, from a script or a sheet. Refuses a wrong field by name. */
export function evaluateUncheckedSiteYield(model: ModelState, input: unknown, scope?: PackReadScope): SiteYieldResult | { readonly refused: string } {
  const res = evaluateSiteYieldInternal(model, input, scope);
  return "refused" in res ? res : res.study;
}

/** Shared single-source-of-truth evaluator returning the yield study plus the exact resolved buildable & stepped outlines. */
export function evaluateSiteYieldInternal(model: ModelState, input: unknown, scope?: PackReadScope): SiteYieldInternalResult | { readonly refused: string } {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { refused: issue ? `${issue.path.join(".") || "input"}: ${issue.message}` : "Supply a parcel id, a display system and the study's inputs." };
  }
  const request = parsed.data;
  const crossError = validateRequest(request);
  if (crossError) return { refused: crossError };

  const fmt = formatter(request.display);
  const parcel = model.elements[request.parcelId];
  const parcelLevelId = parcel?.kind === "zone" && parcel.bounds?.kind === "outline" && typeof parcel.bounds.levelId === "string"
    ? parcel.bounds.levelId
    : null;
  const base = {
    parcelId: request.parcelId,
    parcelName: parcel?.kind === "zone" ? (parcel.name || null) : null,
    buildableZoneId: request.buildableZoneId ?? null,
    footprintSource: null as SiteYieldFootprintSource | null,
    display: request.display,
  };
  const emptyInternal = (study: SiteYieldResult, outline: readonly Vec2[] | null = null, maxHeightMm: number | null = null): SiteYieldInternalResult => ({
    study, parcelLevelId, maxHeightMm, buildableOutline: outline, activeTierOutlines: [],
  });
  if (parcel?.kind !== "zone") return emptyInternal(blocked(base, `No zone "${request.parcelId}" in the script's reads. Add its id to reads.ids or "zone" to reads.kinds.`));
  if (!isZoneOfCivilClass(parcel, SITE_LAYOUT_CLASS.parcel)) return emptyInternal(blocked(base, `Zone "${request.parcelId}" is not a parcel (civil.parcel).`));
  const parcelOutline = zoneOutlineOf(parcel);
  if (!parcelOutline) return emptyInternal(blocked(base, `Parcel "${request.parcelId}" has no outline.`));

  const parcelAreaMm2 = outlineAreaMm2(parcelOutline);
  const missing: string[] = [];
  const unverified: string[] = [];
  const extraReasons: string[] = [];

  // Resolve buildable footprint: either derived from parcel setbacks (`envelope`) or a drawn `civil.setback` zone.
  let buildableZoneId: string | null = null;
  let buildableOutline: readonly Vec2[] | null = null;
  let footprintMm2: number | null = null;
  let footprintSource: SiteYieldFootprintSource;
  let footprintStepSource: string;
  let perStoreyFootprintSourcePrefix: string;

  if (request.envelope !== undefined) {
    const env = evaluateZoningEnvelope(model, {
      parcelId: request.parcelId,
      display: request.display,
      ...(request.envelope.edges !== undefined ? { edges: [...request.envelope.edges] } : {}),
      ...(request.envelope.setbacks !== undefined ? { setbacks: request.envelope.setbacks } : {}),
    }, scope);
    if ("refused" in env) return { refused: env.refused };
    if (env.state === "blocked") {
      return emptyInternal(blocked({
        ...base,
        buildableZoneId: null,
        footprintSource: { kind: "derived_setbacks", geometry: null, source: "Derived from parcel setbacks (blocked)" },
      }, env.reasons.join(" ")));
    }
    if (env.missing.length > 0 || env.footprint === null || env.footprintAreaMm2 === null) {
      for (const m of env.missing) missing.push(`envelope.${m}`);
      for (const u of env.unverified) unverified.push(u);
      footprintSource = { kind: "derived_setbacks", geometry: null, source: "Derived from parcel setbacks (missing inputs)" };
      footprintStepSource = footprintSource.source;
      perStoreyFootprintSourcePrefix = "Derived setback footprint";
    } else {
      buildableOutline = env.footprint;
      footprintMm2 = env.footprintAreaMm2;
      const summary = derivedSetbackSummary(env.edges, fmt);
      const geomNote = env.geometry === "approximate" ? "approximate, concave parcel" : "exact";
      const label = summary ? `Derived from parcel setbacks (${geomNote}: ${summary})` : `Derived from parcel setbacks (${geomNote})`;
      footprintSource = { kind: "derived_setbacks", geometry: env.geometry, source: label };
      footprintStepSource = label;
      perStoreyFootprintSourcePrefix = "Derived setback footprint";
      for (const u of env.unverified) unverified.push(u);
      if (env.geometry === "approximate") {
        extraReasons.push("Approximate footprint: the parcel is concave, so each edge is moved in by its setback and the corners mitred. Check the footprint near inside corners.");
      }
      if (env.footprint.length === 0) {
        extraReasons.push("The setbacks leave no buildable footprint on this parcel.");
      }
    }
  } else {
    const buildable = findBuildable(model, parcelOutline, request, scope);
    if ("error" in buildable) return emptyInternal(blocked(base, buildable.error as string));
    buildableZoneId = buildable.zone.id;
    buildableOutline = buildable.outline;
    footprintMm2 = outlineAreaMm2(buildable.outline);
    const zoneLabel = buildable.zone.name || buildable.zone.id;
    footprintSource = {
      kind: "drawn_setback_zone",
      zoneId: buildable.zone.id,
      zoneName: buildable.zone.name || null,
      source: `Drawn setback zone: ${zoneLabel}`,
    };
    footprintStepSource = `Outline of ${zoneLabel}`;
    perStoreyFootprintSourcePrefix = "Setback zone outline";
  }

  const withFootprint = { ...base, buildableZoneId, footprintSource };
  const assumptionSource = request.basis ? `Supplied: ${request.basis}` : "Supplied by the script";

  // Controls, each with its source. The parcel's stored FAR is used only when asked for.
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
  if (request.unitSizeMm2 === undefined && request.unitMix === undefined) missing.push("unitSize (average unit size) or unitMix");

  const parcelSteps: SiteYieldStep[] = [
    { label: "Parcel area", value: fmt.area(parcelAreaMm2), source: `Outline of ${parcel.name || parcel.id}` },
    ...(footprintMm2 !== null
      ? [{ label: "Buildable footprint", value: fmt.area(footprintMm2), source: footprintStepSource }]
      : [{ label: "Buildable footprint", value: "not worked (missing envelope inputs)", source: footprintStepSource }]),
  ];
  if (missing.length > 0 || height === undefined || far === undefined || coveragePct === undefined
    || groundMm === undefined || typicalMm === undefined || request.efficiency === undefined
    || (request.unitSizeMm2 === undefined && request.unitMix === undefined)
    || footprintMm2 === null || buildableOutline === null) {
    return emptyInternal({
      ...blocked(withFootprint, ""), state: "not_checked",
      reasons: missing.map((m) => `Missing input: ${m}. Nothing is assumed in its place.`),
      missing, unverified, parcelAreaMm2, buildableFootprintMm2: footprintMm2, controls, steps: parcelSteps,
    }, buildableOutline, height?.value ?? null);
  }

  // 1. Storeys under the height cap: the ground storey, then typical storeys.
  const efficiency = request.efficiency;
  const storeys = storeysUnderCap(height.value, groundMm, typicalMm);
  const usedHeight = storeys === 0 ? 0 : groundMm + (storeys - 1) * typicalMm;

  // 2. Per-storey buildable footprint (applying step-backs where active) and lot coverage cap.
  const coverageCapMm2 = coveragePct === null ? null : (coveragePct / 100) * parcelAreaMm2;
  const sortedStepBacks: readonly ParsedStepBack[] = [...(request.stepBacks ?? [])].sort((a, b) => a.fromStorey - b.fromStorey);
  const activeTiers: { readonly fromStorey: number; readonly label: string; readonly areaMm2: number; readonly source: string }[] = [];
  const activeTierOutlines: { readonly fromStorey: number; readonly insetMm: number; readonly outline: readonly Vec2[] }[] = [];

  for (const tier of sortedStepBacks) {
    if (tier.fromStorey > storeys) continue;
    let tierAreaMm2: number;
    let tierLabel: string;
    if (tier.insetMm !== undefined) {
      if (buildableOutline.length < 3) {
        tierAreaMm2 = 0;
        tierLabel = `${fmt.length(tier.insetMm)} inset`;
      } else {
        const inset = insetPlanOutline(buildableOutline, tier.insetMm, request.display);
        if (!inset.ok) return emptyInternal(blocked(withFootprint, `Step-back from storey ${tier.fromStorey}: ${inset.message}`), buildableOutline, height.value);
        tierAreaMm2 = outlineAreaMm2(inset.points);
        tierLabel = `${fmt.length(tier.insetMm)} inset`;
        activeTierOutlines.push({ fromStorey: tier.fromStorey, insetMm: tier.insetMm, outline: inset.points });
      }
    } else if (tier.footprintFactor !== undefined) {
      tierAreaMm2 = footprintMm2 * tier.footprintFactor;
      tierLabel = `${fmt.ratio(tier.footprintFactor * 100)}% of base footprint`;
    } else {
      const cap = tier.maxFootprintMm2 ?? footprintMm2;
      tierAreaMm2 = Math.min(footprintMm2, cap);
      tierLabel = cap < footprintMm2
        ? `${fmt.area(cap)} max floorplate`
        : `${fmt.area(cap)} max floorplate (base footprint is smaller)`;
    }
    const prevTier = activeTiers.at(-1);
    const prevArea = prevTier ? prevTier.areaMm2 : footprintMm2;
    const prevStorey = prevTier ? prevTier.fromStorey : 1;
    if (tierAreaMm2 > prevArea + 4 * Number.EPSILON * Math.max(footprintMm2, 1)) {
      return {
        refused: `stepBacks: storey ${tier.fromStorey} footprint (${fmt.area(tierAreaMm2)}) exceeds storey ${prevStorey} (${fmt.area(prevArea)}). Upper-storey step-backs cannot expand outside lower storeys.`,
      };
    }
    activeTiers.push({ fromStorey: tier.fromStorey, label: tierLabel, areaMm2: tierAreaMm2, source: tier.source ?? assumptionSource });
  }

  const hasActiveStepBack = activeTiers.length > 0;

  // Base (ground) storey footprint vs coverage cap.
  const baseCoverageTies = coverageCapMm2 !== null && equalArea(coverageCapMm2, footprintMm2);
  const baseCoverageBinds = coverageCapMm2 !== null && !baseCoverageTies && coverageCapMm2 < footprintMm2;
  const perStoreyMm2 = coverageCapMm2 === null ? footprintMm2 : Math.min(coverageCapMm2, footprintMm2);

  interface RawStorey {
    readonly storey: number;
    readonly elevationFromMm: number;
    readonly floorToFloorMm: number;
    readonly stepBack: string | null;
    readonly buildableFootprintMm2: number;
    readonly envelopeGrossMm2: number;
    readonly footprintControls: readonly SiteYieldControl[];
  }

  const rawStoreys: RawStorey[] = [];
  let elevMm = 0;
  for (let s = 1; s <= storeys; s++) {
    const f2f = s === 1 ? groundMm : typicalMm;
    let tier: (typeof activeTiers)[number] | undefined;
    for (const candidate of activeTiers) {
      if (candidate.fromStorey <= s) tier = candidate;
    }
    const storeyBuildableMm2 = tier ? tier.areaMm2 : footprintMm2;
    const covTies = coverageCapMm2 !== null && equalArea(coverageCapMm2, storeyBuildableMm2);
    const covBinds = coverageCapMm2 !== null && !covTies && coverageCapMm2 < storeyBuildableMm2;
    const storeyEnvMm2 = coverageCapMm2 === null ? storeyBuildableMm2 : Math.min(coverageCapMm2, storeyBuildableMm2);
    const footprintControls: SiteYieldControl[] = covTies ? ["coverage", "setbacks"] : [covBinds ? "coverage" : "setbacks"];
    rawStoreys.push({
      storey: s, elevationFromMm: elevMm, floorToFloorMm: f2f,
      stepBack: tier ? tier.label : null,
      buildableFootprintMm2: storeyBuildableMm2,
      envelopeGrossMm2: storeyEnvMm2,
      footprintControls,
    });
    elevMm += f2f;
  }

  // 3. The envelope's gross area, then the FAR cap.
  const envelopeGrossMm2 = hasActiveStepBack
    ? rawStoreys.reduce((sum, r) => sum + r.envelopeGrossMm2, 0)
    : storeys * perStoreyMm2;
  const farCapMm2 = far === null ? null : far * parcelAreaMm2;
  const farTies = farCapMm2 !== null && equalArea(farCapMm2, envelopeGrossMm2);
  const farBinds = farCapMm2 !== null && !farTies && farCapMm2 < envelopeGrossMm2;
  const grossAreaMm2 = farCapMm2 === null ? envelopeGrossMm2 : Math.min(farCapMm2, envelopeGrossMm2);

  // Allocate gross area bottom-up across storeys for the per-storey breakdown.
  let remainingFarMm2 = grossAreaMm2;
  const storeyBreakdown: SiteYieldStoreyRow[] = rawStoreys.map((r) => {
    let storeyGross: number;
    let storeyBinding: readonly SiteYieldControl[];
    if (!farBinds) {
      storeyGross = r.envelopeGrossMm2;
      storeyBinding = farTies ? ["far", ...r.footprintControls] : r.footprintControls;
    } else {
      storeyGross = Math.min(r.envelopeGrossMm2, Math.max(0, remainingFarMm2));
      remainingFarMm2 = Math.max(0, remainingFarMm2 - storeyGross);
      const cappedByFar = storeyGross < r.envelopeGrossMm2 - 4 * Number.EPSILON * Math.max(r.envelopeGrossMm2, 1);
      storeyBinding = cappedByFar ? ["far"] : r.footprintControls;
    }
    return {
      storey: r.storey,
      elevationFromMm: r.elevationFromMm,
      floorToFloorMm: r.floorToFloorMm,
      stepBack: r.stepBack,
      buildableFootprintMm2: r.buildableFootprintMm2,
      envelopeGrossMm2: r.envelopeGrossMm2,
      grossAreaMm2: storeyGross,
      netAreaMm2: storeyGross * efficiency,
      binding: storeyBinding,
    };
  });

  // 4. Net area, units (single average size or explicit unit mix), and parking stalls.
  const netAreaMm2 = grossAreaMm2 * efficiency;
  let units: number;
  let stalls: number | null;
  let weightedAverageUnitSizeMm2: number;
  let residualNetAreaMm2: number;
  let unitMixBreakdown: readonly SiteYieldUnitMixRow[] | null = null;
  let unitsStep: SiteYieldStep;
  let parkingStep: SiteYieldStep;

  if (request.unitMix !== undefined) {
    const mix = reconcileUnitMix(netAreaMm2, request.unitMix, request.parkingPerUnit);
    units = mix.totalUnits;
    stalls = mix.totalStalls;
    weightedAverageUnitSizeMm2 = mix.weightedAvgMm2;
    residualNetAreaMm2 = mix.residualNetAreaMm2;
    unitMixBreakdown = mix.rows;
    const mixSummary = mix.rows.map((r) => `${fmt.count(r.units)} ${r.name}`).join(", ");
    unitsStep = {
      label: "Units",
      value: `${fmt.count(units)} (${mixSummary}; weighted avg ${fmt.area(weightedAverageUnitSizeMm2)}, ${fmt.area(residualNetAreaMm2)} residual)`,
      source: `Unit mix: ${assumptionSource}`,
    };
    if (stalls === null) {
      parkingStep = { label: "Parking stalls", value: "not worked (no parking ratio supplied)", source: "No input" };
    } else if (request.parkingPerUnit !== undefined) {
      parkingStep = {
        label: "Parking stalls",
        value: `${fmt.count(stalls)} (${fmt.count(units)} units × ${request.parkingPerUnit} per unit, rounded up)`,
        source: `Parking ratio: ${assumptionSource}`,
      };
    } else {
      const perTypeFormula = mix.rows.map((r) => `${fmt.count(r.units)} ${r.name} × ${r.parkingPerUnit}`).join(" + ");
      parkingStep = {
        label: "Parking stalls",
        value: `${fmt.count(stalls)} (${perTypeFormula} = ${fmt.ratio(mix.rawStallsSum ?? 0)}, rounded up)`,
        source: `Per-type parking ratios: ${assumptionSource}`,
      };
    }
  } else if (request.unitSizeMm2 !== undefined) {
    const unitSizeMm2 = request.unitSizeMm2;
    weightedAverageUnitSizeMm2 = unitSizeMm2;
    // A FAR cap followed by efficiency can put an exact fit just below an integer.
    // Compare the areas at machine precision so a real shortfall still rounds down.
    const count = netAreaMm2 / unitSizeMm2;
    const nearest = Math.round(count);
    const shortfall = nearest * unitSizeMm2 - netAreaMm2;
    units = shortfall <= 2 * Number.EPSILON * netAreaMm2 ? nearest : Math.floor(count);
    residualNetAreaMm2 = Math.max(0, netAreaMm2 - units * unitSizeMm2);
    stalls = request.parkingPerUnit === undefined ? null : requiredStalls(units, request.parkingPerUnit);
    unitsStep = {
      label: "Units",
      value: `${fmt.count(units)} (${fmt.area(netAreaMm2)} ÷ ${fmt.area(unitSizeMm2)}, rounded down using unrounded areas)`,
      source: `Average unit size: ${assumptionSource}`,
    };
    parkingStep = stalls === null || request.parkingPerUnit === undefined
      ? { label: "Parking stalls", value: "not worked (no parking ratio supplied)", source: "No input" }
      : { label: "Parking stalls", value: `${fmt.count(stalls)} (${fmt.count(units)} units × ${request.parkingPerUnit} per unit, rounded up)`, source: `Parking ratio: ${assumptionSource}` };
  } else {
    return { refused: "unitSize (average unit size) or unitMix is required." };
  }

  // Binding controls and message.
  let footprintControls: SiteYieldControl[];
  let envelopeWords: string;
  if (!hasActiveStepBack) {
    footprintControls = baseCoverageTies ? ["coverage", "setbacks"] : [baseCoverageBinds ? "coverage" : "setbacks"];
    envelopeWords = baseCoverageTies ? "height, lot coverage and setbacks" : `height and ${baseCoverageBinds ? "lot coverage" : "setbacks"}`;
  } else {
    const anyCoverage = rawStoreys.some((r) => r.footprintControls.includes("coverage"));
    const anySetbacks = rawStoreys.some((r) => r.footprintControls.includes("setbacks"));
    footprintControls = [
      ...(anyCoverage ? ["coverage" as const] : []),
      ...(anySetbacks ? ["setbacks" as const] : []),
    ];
    if (footprintControls.length === 0) footprintControls = ["setbacks"];
    envelopeWords = anyCoverage && anySetbacks
      ? "height, lot coverage and stepped setbacks"
      : anyCoverage
        ? "height and lot coverage"
        : "height and stepped setbacks";
  }

  const binding: SiteYieldControl[] = farBinds ? ["far"] : ["height", ...footprintControls];
  if (farTies) binding.unshift("far");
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

  // Summarise per-storey envelope bands when step-backs are active (e.g. "3 × 14,400 sf + 2 × 9,600 sf").
  const bandSummaryParts: string[] = [];
  const firstStorey = rawStoreys[0];
  if (hasActiveStepBack && firstStorey) {
    let runStart = firstStorey.envelopeGrossMm2;
    let runCount = 1;
    for (let i = 1; i < rawStoreys.length; i++) {
      const a = rawStoreys[i]?.envelopeGrossMm2 ?? runStart;
      if (equalArea(a, runStart)) runCount++;
      else {
        bandSummaryParts.push(`${runCount} × ${fmt.area(runStart)}`);
        runStart = a;
        runCount = 1;
      }
    }
    bandSummaryParts.push(`${runCount} × ${fmt.area(runStart)}`);
  }

  const tierSources = [...new Set(activeTiers.map((t) => t.source))].join("; ");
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
    hasActiveStepBack
      ? {
        label: "Gross area per storey",
        value: `${fmt.area(perStoreyMm2)} (ground; upper storeys stepped: ${activeTiers.map((t) => `from storey ${t.fromStorey}: ${t.label} → ${fmt.area(coverageCapMm2 === null ? t.areaMm2 : Math.min(coverageCapMm2, t.areaMm2))}`).join("; ")})`,
        source: `${perStoreyFootprintSourcePrefix}; coverage: ${sourceOf("coverage")}; step-backs: ${tierSources}`,
      }
      : {
        label: "Gross area per storey",
        value: coverageCapMm2 === null
          ? `${fmt.area(perStoreyMm2)} (buildable footprint; no coverage limit applies)`
          : baseCoverageTies
            ? `${fmt.area(perStoreyMm2)} (buildable footprint equals the ${fmt.ratio(coveragePct ?? 0)}% coverage cap)`
            : `${fmt.area(perStoreyMm2)} (smaller of the ${fmt.area(footprintMm2)} footprint and ${fmt.ratio(coveragePct ?? 0)}% coverage = ${fmt.area(coverageCapMm2)})`,
        source: `${perStoreyFootprintSourcePrefix}; coverage: ${sourceOf("coverage")}`,
      },
    hasActiveStepBack
      ? {
        label: "Envelope gross area",
        value: `${fmt.area(envelopeGrossMm2)} (${bandSummaryParts.join(" + ")})`,
        source: "Sum of per-storey envelope gross areas with step-backs",
      }
      : { label: "Envelope gross area", value: `${fmt.area(envelopeGrossMm2)} (${storeys} × ${fmt.area(perStoreyMm2)})`, source: "Storeys × gross area per storey" },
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
    unitsStep,
    parkingStep,
  ];

  const reasons = [
    ...(unverified.length > 0 ? [`Unverified: ${unverified.join(", ")}. The figures follow from the stated controls; confirm them against the zoning code before relying on them.`] : []),
    ...extraReasons,
  ];
  const state = unverified.length > 0 ? "not_checked" : "computed";
  const study: SiteYieldResult = {
    schema: "civil-site-yield/1", ...withFootprint, state, reasons,
    missing: [], unverified, storeys, parcelAreaMm2, buildableFootprintMm2: footprintMm2, footprintPerStoreyMm2: perStoreyMm2,
    envelopeGrossMm2, farCapMm2, grossAreaMm2, netAreaMm2, weightedAverageUnitSizeMm2, residualNetAreaMm2,
    units, stalls, unitMixBreakdown, storeyBreakdown, binding, bindingMessage, controls, steps,
  };
  return { study, parcelLevelId, maxHeightMm: height.value, buildableOutline, activeTierOutlines };
}

export const CIVIL_SITE_YIELD_READ = {
  id: SITE_YIELD_READ_ID,
  label: "Work the most floor area and units a parcel's zoning envelope allows from stated controls, unit mix and step-backs",
  run(model: ModelState, input: unknown, scope?: PackReadScope) {
    return evaluateUncheckedSiteYield(model, input, scope);
  },
} satisfies PackReadDef;
