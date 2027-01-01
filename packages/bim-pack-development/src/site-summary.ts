// SPDX-License-Identifier: Apache-2.0
import {
  canonicalJson,
  compareLocationDensity,
  drawingCaps,
  layoutNote,
  materialIn,
  newWorkLayerTakeoff,
  NOTE_LIMITS,
  noteContentFingerprint,
  noteContentProblem,
  sheetDrawingArea,
  type Command,
  type DrawingItem,
  type ModelState,
} from "@permitzip/bim-kernel";
import { formatMoney } from "@permitzip/bim-units";
import type { ProFormaReport } from "./schematic-pro-forma";

/**
 * A one-page site summary: zoning fit, yield, cost, embodied carbon (A1 to A3),
 * optional side-by-side design options and an optional design risk block, each
 * figure with its source and state. It lines up reads that already exist and
 * gives no verdict or score. A block whose inputs are missing, unverified or
 * withheld says so in words, never as a number, and unestimated carbon never
 * prints as zero.
 *
 * The Development add-on imports no other add-on, so the zoning, option and
 * risk reads come in as plain structural records matching
 * `civil.site_statistics`, `checks.compareOptions` and `checks.riskReport`.
 */

/** The civil site statistics fields the zoning and yield blocks read. */
export interface SiteSummaryZoningRead {
  /** Inputs before preliminary defaults, and the scope of the geometry checks. */
  readonly controlBasis: {
    readonly parcelCount: number;
    readonly hasParcelArea: boolean;
    /** Every parking bay has a nonempty outline wholly inside this parcel. */
    readonly parkingWithinParcel: boolean;
    readonly floorsWithinParcel: boolean;
    readonly incompleteFloorArea?: true;
    readonly coverageWithinParcel: boolean;
    readonly imperviousExceedsParcel: boolean;
    readonly openSpaceAreaConflict: boolean;
    readonly zoningDistrict: string | null;
    readonly maxFar: number | null;
    readonly maxImperviousPct: number | null;
    readonly minOpenSpacePct: number | null;
    readonly parkingRatioPer1000Sf: number | null;
    readonly setbacksChecked: boolean;
    readonly easementsChecked: boolean;
  };
  readonly parcelId: string | null;
  readonly parcelName: string;
  readonly zoningDistrict: string;
  readonly totalGfaSqFt: number;
  readonly providedFar: number;
  readonly maxFar: number | null;
  readonly passFar: boolean;
  readonly imperviousBreakdown: { readonly imperviousPct: number; readonly maxImperviousPct: number | null; readonly passImpervious: boolean };
  readonly openSpace: { readonly openSpacePct: number; readonly minOpenSpacePct: number | null; readonly passOpenSpace: boolean };
  readonly parking: {
    readonly providedTotal: number;
    readonly requiredTotal: number;
    readonly ratioPer1000Sf: number;
    readonly passParking: boolean;
    readonly providedAda: number;
    readonly providedAdaVan: number;
    readonly requiredAda: number;
    readonly requiredAdaVan: number;
    /** General table for one future facility at the zoning target, separate from the spaces drawn. */
    readonly adaAtParkingTarget?: { readonly ada: number; readonly van: number };
    readonly passAda: boolean;
  };
  readonly setbacks: { readonly frontFt: number | null; readonly sideFt: number | null; readonly rearFt: number | null; readonly encroachments: readonly unknown[]; readonly passSetbacks: boolean };
  readonly easements: readonly unknown[];
  readonly passEasements: boolean;
}

/** The zoning controls the summary lists, in print order. */
export const SITE_SUMMARY_CONTROLS = ["far", "impervious", "openSpace", "parking", "ada", "setbacks", "easements"] as const;
export type SiteSummaryControl = (typeof SITE_SUMMARY_CONTROLS)[number];

/** Unit display system for the summary page. Default `"imperial"`. */
export const SITE_SUMMARY_UNITS = ["imperial", "metric"] as const;
export type SiteSummaryUnits = (typeof SITE_SUMMARY_UNITS)[number];

/** Declared unit for an A1–A3 embodied carbon factor. */
export const CARBON_DECLARED_UNITS = ["kg", "m3", "m2"] as const;
export type CarbonDeclaredUnit = (typeof CARBON_DECLARED_UNITS)[number];

/** One material's private embodied carbon factor (A1 to A3), never stored in the model. */
export interface SiteSummaryCarbonFactor {
  /** Positive embodied carbon factor in kgCO2e per declared unit (A1 to A3). */
  readonly kgCO2ePerUnit: number;
  readonly declaredUnit: CarbonDeclaredUnit;
  /** Optional EPD or factor identifier for traceability. */
  readonly factorId?: string;
  /** Optional per-material source citation overriding the factor set's source. */
  readonly source?: string;
  /** Optional bulk density in kg/m³ when `declaredUnit` is `"kg"` and the model material lacks `densityKgPerM3`. */
  readonly densityKgPerM3?: number;
}

/** Caller-supplied private factor set evaluated against `layerTakeoff` in memory only. */
export interface SiteSummaryCarbonFactorSource {
  readonly source: string;
  readonly version?: string;
  /** True only when the factor set has been checked for this project. */
  readonly verified?: boolean;
  /** Material factors keyed by `materialId` (e.g. `"architecture.concrete_slab"`). */
  readonly factors: Readonly<Record<string, SiteSummaryCarbonFactor>>;
}

/** Evaluated A1–A3 embodied carbon read fed into `siteSummary`. */
export interface SiteSummaryCarbonRead {
  readonly source: string;
  readonly version?: string;
  readonly verified?: boolean;
  /** Total A1–A3 embodied carbon across factored layers, kgCO2e. */
  readonly totalKgCO2e: number;
  /** Layer groups factored. Zero means nothing was factored and prints "Not estimated", never 0. */
  readonly factoredLineCount: number;
  readonly totalLineCount: number;
  readonly factoredAreaM2: number;
  readonly totalAreaM2: number;
  readonly notMeasuredElementCount?: number;
  readonly thicknessMismatchCount?: number;
  /** Layered walls, slabs and roofs there before the job, which stay: they add no carbon and are in no other count here. */
  readonly existingElementCount?: number;
  /** Unfactored material names or reasons (excluded, never counted as zero). */
  readonly unfactoredMaterials?: readonly string[];
}

/** One option column (baseline or scenario) shaped like `checks.compareOptions`'s `DesignOptionRow`. */
export interface SiteSummaryOptionRow {
  readonly option: string;
  readonly label: string;
  readonly changedIds: readonly string[];
  readonly skippedIds: readonly string[];
  readonly energy?: {
    readonly siteEuiKbtuPerFt2Yr: number;
    readonly siteEuiKwhPerM2Yr: number;
    readonly annualSiteKwh: number;
    readonly peakCoolingW: number;
    readonly source: string;
  };
  readonly quantities?: readonly { readonly label: string }[];
  readonly cost?: {
    readonly sourceId: string;
    readonly currency: string;
    readonly totalMinor: number;
    readonly deltaMinor: number;
    readonly unpriced: readonly string[];
  };
  /** Optional A1–A3 embodied carbon read for this option (evaluated in memory). A comparison's own total has no areas. */
  readonly carbon?: Omit<SiteSummaryCarbonRead, "factoredAreaM2" | "totalAreaM2">;
  readonly notCompared: readonly { readonly metric: string; readonly reason: string }[];
}

/** Side-by-side options read shaped like `checks.compareOptions`'s `DesignOptionComparison` (up to 3 options beside baseline). */
export interface SiteSummaryOptionsRead {
  readonly basis: { readonly modelId: string; readonly revision: number; readonly overlayDigests: Readonly<Record<string, string>> };
  readonly baseline: SiteSummaryOptionRow;
  readonly rows: readonly SiteSummaryOptionRow[];
  readonly warnings: readonly string[];
}

/** One located room or level bucket shaped like `checks.riskReport`'s `RiskBucket`. */
export interface SiteSummaryRiskBucket {
  readonly key: string;
  readonly levelId: string;
  readonly levelName: string;
  readonly roomId?: string;
  readonly roomName?: string;
  readonly roomNumber?: string;
  readonly area: number | null;
  readonly counts: Readonly<Record<string, number>>;
  readonly total: number;
  readonly density: Readonly<Record<string, number>> | null;
  readonly changed?: number;
}

/** Design risk read shaped like `checks.riskReport`'s `RiskReport`. Counts and densities side by side; no composite score. */
export interface SiteSummaryRiskRead {
  readonly orderBy?: "count" | "density";
  readonly bucket: "room" | "level";
  readonly units: SiteSummaryUnits;
  readonly areaUnit: "sf" | "m²";
  readonly densityPer: "1,000 sf" | "100 m²";
  readonly sources: readonly string[];
  readonly totals: Readonly<Record<string, number>>;
  readonly buckets: readonly SiteSummaryRiskBucket[];
  readonly omittedBuckets: number;
  readonly unlocated: { readonly total: number; readonly counts: Readonly<Record<string, number>> };
  readonly outside: number;
  readonly repeated: number;
  readonly notChecked: number;
  readonly changes?: { readonly label: string; readonly located: number; readonly unlocated: number };
}

/** Only the fields this page consumes. A comparison reports line coverage, not measured areas. */
type ComparisonRow = Omit<SiteSummaryOptionRow, "carbon"> & {
  readonly carbon?: SiteSummaryOptionRow["carbon"] | {
    readonly sourceId: string;
    readonly module: string;
    readonly totalKgCo2e: number;
    readonly coverage: { readonly factoredCount: number; readonly unfactoredCount: number };
    readonly lines: readonly { readonly module: string }[];
    readonly unfactored: readonly string[];
  };
};

/**
 * A comparison from `checks.compareOptions` as the summary prints it. The summary's row is A1 to A3, so a total that
 * takes in any other stage is left out, with a warning. A row that is already in the summary's form stays as it is.
 */
export function siteSummaryOptions(cmp: {
  readonly basis: SiteSummaryOptionsRead["basis"];
  readonly baseline: ComparisonRow;
  readonly rows: readonly ComparisonRow[];
  readonly warnings: readonly string[];
}): SiteSummaryOptionsRead {
  const isA1ToA3 = (module: string): boolean => /^A1\s*[-\u2013]\s*A3$/i.test(module.trim());
  const otherStages = new Set<string>();
  const readRow = (row: ComparisonRow): SiteSummaryOptionRow => {
    const { carbon, ...rest } = row;
    if (!carbon) return rest;
    if (!("totalKgCo2e" in carbon)) return { ...rest, carbon };
    const others = [carbon.module, ...carbon.lines.map((l) => l.module)].filter((m) => !isA1ToA3(m));
    if (others.length > 0) {
      for (const m of others) otherStages.add(m);
      return rest;
    }
    const { factoredCount, unfactoredCount } = carbon.coverage;
    return { ...rest, carbon: { source: carbon.sourceId, totalKgCO2e: carbon.totalKgCo2e, factoredLineCount: factoredCount, totalLineCount: factoredCount + unfactoredCount, unfactoredMaterials: carbon.unfactored } };
  };
  const baseline = readRow(cmp.baseline), rows = cmp.rows.map(readRow);
  const left = otherStages.size > 0 ? [`The comparison's own carbon isn't shown: it covers ${[...otherStages].sort().join(", ")}, and this row is A1 to A3.`] : [];
  return { basis: cmp.basis, baseline, rows, warnings: [...left, ...cmp.warnings] };
}

/** Where a control's limit comes from. Only `verified: true` counts as checked against the code. */
export interface SiteSummarySource {
  readonly source: string;
  readonly verified?: boolean;
}

export interface SiteSummaryInput {
  readonly basis: { readonly modelId: string; readonly revision: number };
  /** The civil site statistics, or null when there is no read. */
  readonly zoning: SiteSummaryZoningRead | null;
  /** Each control's source. A control without one prints as unverified, with the default source. */
  readonly sources?: Partial<Record<SiteSummaryControl, SiteSummarySource>>;
  /** A pro forma worked from the party's own assumptions, or nothing: the cost block then says not set. */
  readonly proForma?: ProFormaReport | null;
  /** Print the cost amounts. Off by default: the rows say "withheld". */
  readonly showAmounts?: boolean;
  /** Evaluated A1–A3 embodied carbon read, or null/undefined: the carbon block then says "Not estimated". */
  readonly carbon?: SiteSummaryCarbonRead | null;
  /** Optional side-by-side design option comparison (1 to 3 options beside baseline). */
  readonly options?: SiteSummaryOptionsRead | null;
  /** Optional design risk read from `checks.riskReport`. Omitted or null: risk block is not included. */
  readonly risk?: SiteSummaryRiskRead | null;
  /** Display unit system (`"imperial"` default, or `"metric"`). */
  readonly units?: SiteSummaryUnits;
}

/**
 * computed: worked from the model and stated inputs. not_set: an input is missing, so there is no figure.
 * unverified: a figure whose source is not checked. withheld: worked but not printed. not_estimated: no read exists.
 */
export type SiteSummaryState = "computed" | "not_set" | "unverified" | "withheld" | "not_estimated";

export interface SiteSummaryRow {
  readonly key: string;
  readonly label: string;
  /** The limit, for a zoning control; null elsewhere. */
  readonly limit: string | null;
  /** The figure as printed, or the state in words when there is none. */
  readonly value: string;
  /** Column values in print order for multi-column blocks (such as `options`). */
  readonly values?: readonly string[];
  /** A zoning control's result against its limit; null when there is no limit or it is not a control. */
  readonly result: "meets" | "does_not_meet" | null;
  readonly source: string;
  readonly state: SiteSummaryState;
}

export type SiteSummaryBlockName = "zoning" | "yield" | "cost" | "carbon" | "options" | "risk";

export interface SiteSummaryBlock {
  readonly name: SiteSummaryBlockName;
  readonly title: string;
  /** Column labels for multi-column blocks (such as `options`). */
  readonly columns?: readonly string[];
  /** not_set if any row is not set, else unverified, withheld or not_estimated if any row is, else computed. */
  readonly state: SiteSummaryState;
  readonly rows: readonly SiteSummaryRow[];
  readonly notes: readonly string[];
}

export interface SiteSummary {
  readonly schema: "site-summary/1";
  readonly units: SiteSummaryUnits;
  readonly basis: { readonly modelId: string; readonly revision: number };
  readonly parcel: { readonly id: string; readonly name: string; readonly district: string } | null;
  readonly blocks: readonly SiteSummaryBlock[];
  /** Printed at the foot of the page: no verdict, the model revision, where the amounts come from. */
  readonly footer: readonly string[];
}

/** Ordered note slot ids owned by a site summary sheet. */
export const SITE_SUMMARY_NOTE_SLOTS = ["title", "scope", "zoning", "yield", "cost", "carbon", "options", "risk", "footer"] as const;
export type SiteSummaryNoteSlot = (typeof SITE_SUMMARY_NOTE_SLOTS)[number];

const MAX_SUMMARY_OPTIONS = 3;
const MAX_RISK_SUMMARY_BUCKETS = 3;
const FT_TO_M = 0.3048;
const SQFT_TO_M2 = FT_TO_M * FT_TO_M;

const DEFAULT_SOURCE: Readonly<Record<SiteSummaryControl, string>> = {
  far: "FAR limit stored on the parcel",
  impervious: "Impervious limit stored on the parcel",
  openSpace: "Open space minimum stored on the parcel",
  parking: "Parking ratio stored on the parcel",
  ada: "2010 ADA 208.2 table, built into the read",
  setbacks: "Setback lines drawn on the parcel",
  easements: "Easements drawn on the parcel",
};

const num = (n: number, digits = 0) => n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const densityNum = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 2 });
const pct = (n: number) => `${num(n, 1)}%`;
const RANK: Readonly<Record<SiteSummaryState, number>> = { computed: 0, withheld: 1, not_estimated: 2, unverified: 3, not_set: 4 };

function blockState(rows: readonly SiteSummaryRow[]): SiteSummaryState {
  let worst: SiteSummaryState = "computed";
  for (const r of rows) if (RANK[r.state] > RANK[worst]) worst = r.state;
  return worst;
}

function formatArea(sqFt: number, units: SiteSummaryUnits): string {
  return units === "metric" ? `${num(sqFt * SQFT_TO_M2, 0)} m²` : `${num(sqFt)} sf`;
}

function formatSetback(side: string, ft: number, units: SiteSummaryUnits): string {
  return units === "metric" ? `${side} ${num(ft * FT_TO_M, 1)} m` : `${side} ${num(ft)} ft`;
}

function formatCarbonTotal(totalKgCO2e: number): string {
  return totalKgCO2e >= 1000 ? `${num(totalKgCO2e / 1000, 1)} tCO2e` : `${num(totalKgCO2e, 0)} kgCO2e`;
}

function formatCarbonIntensity(totalKgCO2e: number, gfaSqFt: number, units: SiteSummaryUnits): string {
  if (units === "metric") {
    const gfaM2 = gfaSqFt * SQFT_TO_M2;
    return `${num(totalKgCO2e / gfaM2, 1)} kgCO2e/m²`;
  }
  return `${num(totalKgCO2e / gfaSqFt, 1)} kgCO2e/ft²`;
}

function carbonSourceLabel(read: Pick<SiteSummaryCarbonRead, "source" | "version">): string {
  const base = read.source.trim();
  const ver = read.version?.trim();
  return ver ? `${base} (${ver})` : base;
}

/**
 * Evaluate A1–A3 embodied carbon from the kernel's `layerTakeoff` and a caller's
 * private material factors. Unfactored, framed/cavity, thickness-mismatched or
 * density-missing layers are excluded and reported in `unfactoredMaterials`,
 * never counted as zero. What was there before the job, and what a phase
 * demolishes, is left out, as in the live design metrics. Nothing is written to
 * the model.
 */
export function evaluateSiteSummaryCarbon(
  model: Pick<ModelState, "elements">,
  input: SiteSummaryCarbonFactorSource,
): SiteSummaryCarbonRead {
  const { takeoff, existingElementCount } = newWorkLayerTakeoff(model.elements);
  let totalKgCO2e = 0;
  let factoredLineCount = 0;
  let factoredAreaM2 = 0;
  let totalAreaM2 = 0;
  const unfactored = new Set<string>();

  for (const line of takeoff.lines) {
    totalAreaM2 += line.areaM2;
    const matLabel = line.material ?? line.materialId;
    const factor = input.factors[line.materialId];
    if (!factor) {
      unfactored.add(matLabel);
      continue;
    }
    if (!Number.isFinite(factor.kgCO2ePerUnit) || factor.kgCO2ePerUnit <= 0) {
      unfactored.add(`${matLabel} (invalid factor)`);
      continue;
    }
    let qty: number | null = null;
    if (factor.declaredUnit === "m2") {
      qty = line.areaM2 > 0 ? line.areaM2 : null;
    } else if (factor.declaredUnit === "m3") {
      qty = line.solidVolumeM3 !== null && line.solidVolumeM3 > 0 ? line.solidVolumeM3 : null;
      if (qty === null) unfactored.add(`${matLabel} (no solid volume)`);
    } else if (factor.declaredUnit === "kg") {
      if (line.solidVolumeM3 === null || !(line.solidVolumeM3 > 0)) {
        unfactored.add(`${matLabel} (no solid volume)`);
      } else {
        const density = factor.densityKgPerM3 ?? materialIn(model.elements, line.materialId)?.densityKgPerM3;
        if (typeof density !== "number" || !Number.isFinite(density) || density <= 0) {
          unfactored.add(`${matLabel} (no density)`);
        } else {
          qty = line.solidVolumeM3 * density;
        }
      }
    }
    if (qty === null || !(qty > 0)) continue;
    totalKgCO2e += qty * factor.kgCO2ePerUnit;
    factoredLineCount += 1;
    factoredAreaM2 += line.areaM2;
  }

  return {
    source: input.source.trim(),
    ...(input.version?.trim() ? { version: input.version.trim() } : {}),
    ...(input.verified === true ? { verified: true } : {}),
    totalKgCO2e,
    factoredLineCount,
    totalLineCount: takeoff.lines.length,
    factoredAreaM2,
    totalAreaM2,
    notMeasuredElementCount: takeoff.notMeasured.length,
    thicknessMismatchCount: takeoff.thicknessMismatch.length,
    ...(existingElementCount > 0 ? { existingElementCount } : {}),
    unfactoredMaterials: [...unfactored].sort(),
  };
}

function control(
  key: SiteSummaryControl,
  label: string,
  limit: string | null,
  value: string,
  pass: boolean | null,
  sources: SiteSummaryInput["sources"],
  areaConflict = false,
): SiteSummaryRow {
  const stated = sources?.[key];
  const source = stated?.source.trim() || (limit === null ? "No limit supplied" : DEFAULT_SOURCE[key]);
  if (areaConflict) {
    return { key, label, limit, value: "Check model areas against parcel", result: null, source, state: limit === null ? "not_set" : "unverified" };
  }
  if (limit === null || pass === null) return { key, label, limit, value, result: null, source, state: "not_set" };
  return { key, label, limit, value, result: pass ? "meets" : "does_not_meet", source, state: stated?.verified === true && stated.source.trim() ? "computed" : "unverified" };
}

function zoningBlock(read: SiteSummaryZoningRead | null, sources: SiteSummaryInput["sources"], units: SiteSummaryUnits): SiteSummaryBlock {
  const basis = read?.controlBasis;
  const title = read?.parcelId ? `Zoning fit: ${read.parcelName} (${basis?.zoningDistrict ?? "district not set"})` : "Zoning fit";
  if (!read || !read.parcelId) {
    return { name: "zoning", title, state: "not_set", rows: [], notes: ["No parcel in the model: draw a parcel zone and state its zoning controls."] };
  }
  // Civil selects a parcel for its limits, but measures buildings and parking
  // across the whole model. Selecting an id does not allocate those quantities.
  if (!basis || basis.parcelCount !== 1 || !basis.hasParcelArea) {
    const reason = basis && basis.parcelCount > 1
      ? "Multiple parcels share the model. Zoning comparisons need quantities assigned to this parcel."
      : "Parcel area or stated control information is unavailable.";
    return { name: "zoning", title, state: "not_set", rows: [], notes: [reason] };
  }
  const { imperviousBreakdown: imp, openSpace: os, parking: pk, setbacks: sb } = read;
  const hasFloors = read.totalGfaSqFt > 0;
  const inParcel = basis.parkingWithinParcel;
  const outside = hasFloors && !basis.floorsWithinParcel;
  const parkingKnown = inParcel && (!outside || basis.parkingRatioPer1000Sf === 0) && basis.parkingRatioPer1000Sf !== null && (hasFloors || basis.parkingRatioPer1000Sf === 0);
  // A missing zoning ratio does not change the number of stalls drawn.
  const adaKnown = inParcel && pk.providedTotal > 0;
  const setbackParts = [["front", sb.frontFt], ["side", sb.sideFt], ["rear", sb.rearFt]].filter((p): p is [string, number] => typeof p[1] === "number");
  const crossing = sb.encroachments.length;
  const rows: SiteSummaryRow[] = [
    control("far", "Floor area ratio", basis.maxFar === null ? null : `max ${num(basis.maxFar, 2)}`,
      hasFloors ? num(read.providedFar, 2) : "No floors drawn", hasFloors ? read.passFar : null, sources, outside),
    control("impervious", "Impervious coverage", basis.maxImperviousPct === null ? null : `max ${pct(basis.maxImperviousPct)}`, pct(imp.imperviousPct), imp.passImpervious, sources, outside || !inParcel || !basis.coverageWithinParcel || basis.imperviousExceedsParcel),
    control("openSpace", "Open space", basis.minOpenSpacePct === null ? null : `min ${pct(basis.minOpenSpacePct)}`, pct(os.openSpacePct), os.passOpenSpace, sources, basis.openSpaceAreaConflict),
    control("parking", "Parking stalls", parkingKnown ? `${num(pk.requiredTotal)} required` : null,
      inParcel ? `${num(pk.providedTotal)} provided` : "Not verified for this parcel", pk.passParking, sources),
    control("ada", "Accessible stalls", adaKnown ? `${num(pk.requiredAda)} (${num(pk.requiredAdaVan)} van) required` : null,
      inParcel ? `${num(pk.providedAda)} (${num(pk.providedAdaVan)} van) provided` : "Not verified for this parcel", pk.passAda, sources),
    control("setbacks", "Setbacks", setbackParts.length ? setbackParts.map(([side, ft]) => formatSetback(side, ft, units)).join(", ") : null,
      !basis.setbacksChecked ? "Not checked" : crossing === 0 ? "no footprint crosses" : `${num(crossing)} footprint${crossing === 1 ? "" : "s"} cross`,
      basis.setbacksChecked ? sb.passSetbacks : null, sources, outside),
    control("easements", "Easements", read.easements.length ? `${num(read.easements.length)} drawn` : null,
      !basis.easementsChecked ? "Not checked" : read.passEasements ? "no footprint overlaps" : "a footprint overlaps",
      basis.easementsChecked ? read.passEasements : null, sources, outside),
  ];
  if (basis.incompleteFloorArea) {
    // ADA reads the parking inventory independently. Keep violations that
    // can already be established from the remaining measurements.
    for (const [index, row] of rows.entries()) {
      if (row.key === "ada" || row.result === "does_not_meet") continue;
      rows[index] = { ...row, result: null, value: "Incomplete building geometry", state: row.limit === null ? "not_set" : "unverified" };
    }
  }
  const notes: string[] = [];
  const missing = rows.filter((r) => r.state === "not_set").map((r) => r.label);
  if (missing.length) notes.push(`Missing limits or geometry for ${missing.join(", ")}.`);
  if (adaKnown) notes.push("Accessible count assumes one general parking facility. Check each lot or garage separately and verify special uses.");
  if (!basis.incompleteFloorArea && parkingKnown && pk.adaAtParkingTarget) {
    const target = pk.adaAtParkingTarget;
    notes.push(`Planning for ${num(pk.requiredTotal)} stalls in one facility would require ${num(target.ada)} accessible stalls including ${num(target.van)} van.`);
  }
  if (outside) notes.push("Floor area extends outside this parcel or has no verified boundary. Check the scope before using floor totals.");
  if (!inParcel) notes.push("A parking bay has no usable outline or extends outside this parcel. Check its location before comparing parking or coverage.");
  if (basis.imperviousExceedsParcel) notes.push(`Impervious areas sum to ${pct(imp.imperviousPct)} of the parcel. Check overlaps and boundaries before comparing coverage.`);
  if (basis.openSpaceAreaConflict) notes.push("Open space cannot be verified from the area totals. Check overlaps and boundaries.");
  const unverified = rows.filter((r) => r.state === "unverified" && r.result !== null).map((r) => r.label);
  if (unverified.length) notes.push(`Not checked against the code: ${unverified.join(", ")}.`);
  return { name: "zoning", title, state: blockState(rows), rows, notes };
}

function yieldBlock(read: SiteSummaryZoningRead | null, pf: ProFormaReport | null, wholeModel: boolean, units: SiteSummaryUnits): SiteSummaryBlock {
  const gfa = read ? read.totalGfaSqFt : 0;
  const rows: SiteSummaryRow[] = [
    read?.controlBasis?.incompleteFloorArea
      ? { key: "gross_area", label: "Gross floor area", limit: null, value: "Incomplete building geometry", result: null, source: "Model floor slabs or room and space areas", state: "unverified" }
      : gfa > 0
      ? { key: "gross_area", label: "Gross floor area", limit: null, value: formatArea(gfa, units), result: null, source: "Model floor slabs or room and space areas", state: "computed" }
      : { key: "gross_area", label: "Gross floor area", limit: null, value: "Not set: no floors drawn", result: null, source: "Model floor slabs or room and space areas", state: "not_set" },
  ];
  if (pf) {
    const unitSources = pf.sources.filter((s) => s.quantity === "units");
    const fromInput = unitSources.some((s) => s.source === "input" || s.source === "input_allocated");
    const fromModel = unitSources.some((s) => s.source === "model");
    rows.push(fromInput || fromModel
      ? {
          key: "units", label: "Dwelling units", limit: null, value: num(pf.total.units), result: null,
          source: fromInput ? "Pro forma: rooms drawn as units, else the party's own assumptions" : "Pro forma: rooms drawn as units", state: "computed",
        }
      : { key: "units", label: "Dwelling units", limit: null, value: "Not set: no units drawn or assumed", result: null, source: "Pro forma unit count", state: "not_set" });
  } else {
    rows.push({ key: "units", label: "Dwelling units", limit: null, value: "Not set: no pro forma given", result: null, source: "Pro forma unit count", state: "not_set" });
  }
  const stalls = read ? read.parking.providedTotal : null;
  rows.push(stalls !== null
    ? { key: "stalls", label: "Parking stalls", limit: null, value: num(stalls), result: null, source: "Parking bays drawn on the site", state: "computed" }
    : { key: "stalls", label: "Parking stalls", limit: null, value: "Not set: no site read", result: null, source: "Parking bays drawn on the site", state: "not_set" });
  return { name: "yield", title: wholeModel ? "Yield (whole model)" : "Yield", state: blockState(rows), rows, notes: [] };
}

function costBlock(
  pf: ProFormaReport | null,
  showAmounts: boolean,
  wholeModel: boolean,
  read: SiteSummaryZoningRead | null,
  units: SiteSummaryUnits,
): SiteSummaryBlock {
  const title = wholeModel ? "Cost (whole model)" : "Cost";
  const source = "Pro forma from the party's own assumptions, not stored in the model";
  const labels = [["tdc", "Total development cost"], ["yield_on_cost", "Yield on cost"], ["residual_land", "Residual land value"]] as const;
  if (!pf) {
    const rows = labels.map(([key, label]): SiteSummaryRow => ({ key, label, limit: null, value: "Not set: no pro forma given", result: null, source, state: "not_set" }));
    return { name: "cost", title, state: "not_set", rows, notes: ["Give the script a pro forma to fill this block."] };
  }
  const t = pf.total;
  const figures: Readonly<Record<(typeof labels)[number][0], string | null>> = {
    tdc: formatMoney(t.totalDevelopmentCost),
    yield_on_cost: t.yieldOnCost === null ? null : `${num(t.yieldOnCost * 100, 2)}%`,
    residual_land: formatMoney(t.residualLandValue),
  };
  const rows = labels.map(([key, label]): SiteSummaryRow => {
    if (!showAmounts) return { key, label, limit: null, value: "Withheld", result: null, source, state: "withheld" };
    const figure = figures[key];
    if (figure === null) return { key, label, limit: null, value: "Not set: total development cost is zero", result: null, source, state: "not_set" };
    return { key, label, limit: null, value: figure, result: null, source, state: "computed" };
  });
  const notes: string[] = [];
  if (!showAmounts) {
    notes.push("Amounts are withheld from the printed page. The script that ran the pro forma holds them.");
  } else if (read && read.totalGfaSqFt > 0 && !read.controlBasis?.incompleteFloorArea && t.totalDevelopmentCost.minor > 0) {
    const denom = units === "metric" ? read.totalGfaSqFt * SQFT_TO_M2 : read.totalGfaSqFt;
    const perUnit = formatMoney({ minor: Math.round(t.totalDevelopmentCost.minor / denom), currency: t.totalDevelopmentCost.currency });
    notes.push(`Cost intensity: ${perUnit}/${units === "metric" ? "m²" : "sf"} gross floor area.`);
  }
  if (pf.warnings.length) notes.push(`The pro forma has ${num(pf.warnings.length)} warning${pf.warnings.length === 1 ? "" : "s"}; see its report.`);
  return { name: "cost", title, state: blockState(rows), rows, notes };
}

function carbonBlock(
  carbon: SiteSummaryCarbonRead | null,
  read: SiteSummaryZoningRead | null,
  units: SiteSummaryUnits,
  wholeModel: boolean,
): SiteSummaryBlock {
  if (!carbon) {
    return {
      name: "carbon", title: "Embodied carbon", state: "not_estimated",
      rows: [{ key: "a1_a3", label: "Embodied carbon, A1 to A3", limit: null, value: "Not estimated", result: null, source: "No embodied-carbon read exists yet", state: "not_estimated" }],
      notes: [],
    };
  }
  const sourceLabel = carbonSourceLabel(carbon) || "Supplied embodied-carbon factors";
  const existing = carbon.existingElementCount ?? 0;
  const existingWords = `${num(existing)} layered element${existing === 1 ? " was" : "s were"} there before the job and ${existing === 1 ? "adds" : "add"} no carbon`;
  // Invariant: when nothing is factored (or total is not positive), print "Not estimated" in words — never a zero.
  if (carbon.factoredLineCount <= 0 || !Number.isFinite(carbon.totalKgCO2e) || !(carbon.totalKgCO2e > 0)) {
    const reason = carbon.totalLineCount === 0
      ? existing > 0 ? `The job builds no layered wall, slab or roof: ${existingWords}.` : "No layered walls, slabs or roofs were measured for embodied carbon."
      : "No supplied factor matched a measurable material layer (missing factor, density or solid volume).";
    return {
      name: "carbon",
      title: "Embodied carbon",
      state: "not_estimated",
      rows: [{ key: "a1_a3", label: "Embodied carbon, A1 to A3", limit: null, value: "Not estimated", result: null, source: sourceLabel, state: "not_estimated" }],
      notes: [`${reason} Unfactored materials are never counted as zero.`],
    };
  }
  const coveragePct = carbon.totalAreaM2 > 0 ? Math.min(100, (carbon.factoredAreaM2 / carbon.totalAreaM2) * 100) : 100;
  const unfactoredPct = Math.max(0, 100 - coveragePct);
  const unfactoredList = carbon.unfactoredMaterials ?? [];
  const notMeasured = carbon.notMeasuredElementCount ?? 0;
  const mismatch = carbon.thicknessMismatchCount ?? 0;
  const hasGaps = carbon.factoredLineCount < carbon.totalLineCount || unfactoredList.length > 0 || notMeasured > 0 || mismatch > 0;
  const dataState: SiteSummaryState = carbon.verified === true && !hasGaps ? "computed" : "unverified";
  const gfa = read ? read.totalGfaSqFt : 0;
  const intensityRow: SiteSummaryRow = read?.controlBasis?.incompleteFloorArea
    ? { key: "a1_a3_intensity", label: "A1 to A3 intensity", limit: null, value: "Incomplete building geometry", result: null, source: sourceLabel, state: "unverified" }
    : gfa > 0
      ? { key: "a1_a3_intensity", label: "A1 to A3 intensity", limit: null, value: formatCarbonIntensity(carbon.totalKgCO2e, gfa, units), result: null, source: sourceLabel, state: dataState }
      : { key: "a1_a3_intensity", label: "A1 to A3 intensity", limit: null, value: "Not set: no floors drawn", result: null, source: sourceLabel, state: "not_set" };
  const coverageValue = `${pct(coveragePct)} of layer area (${pct(unfactoredPct)} unfactored; ${num(carbon.factoredLineCount)} of ${num(carbon.totalLineCount)} layer groups)`;
  const rows: SiteSummaryRow[] = [
    { key: "a1_a3", label: "Embodied carbon, A1 to A3", limit: null, value: formatCarbonTotal(carbon.totalKgCO2e), result: null, source: sourceLabel, state: dataState },
    intensityRow,
    { key: "a1_a3_coverage", label: "Factor coverage", limit: null, value: coverageValue, result: null, source: "Model layer takeoff against supplied factors", state: dataState },
  ];
  const notes: string[] = [];
  if (hasGaps) {
    const sample = unfactoredList.slice(0, 4).join(", ");
    const more = unfactoredList.length > 4 ? ` (+${unfactoredList.length - 4} more)` : "";
    const parts: string[] = [];
    if (sample) parts.push(`unfactored: ${sample}${more}`);
    if (notMeasured > 0) parts.push(`${num(notMeasured)} element${notMeasured === 1 ? "" : "s"} without a layer set`);
    if (mismatch > 0) parts.push(`${num(mismatch)} layer thickness mismatch${mismatch === 1 ? "" : "es"}`);
    notes.push(`Partial coverage (${parts.join("; ")}). Unfactored layers are excluded, never counted as zero.`);
  }
  if (existing > 0) notes.push(`${existingWords}. Intensity is over all the gross floor area, existing included.`);
  if (carbon.verified !== true) notes.push("Factor source is not marked verified for this project.");
  notes.push("Carbon factors stay in the script and are never stored in the model.");
  return {
    name: "carbon",
    title: wholeModel ? "Embodied carbon (whole model)" : "Embodied carbon",
    state: blockState(rows),
    rows,
    notes,
  };
}

function signedMoney(deltaMinor: number, currency: string): string {
  const sign = deltaMinor >= 0 ? "+" : "-";
  return `${sign}${formatMoney({ minor: Math.abs(deltaMinor), currency })}`;
}

function optionsBlock(
  options: SiteSummaryOptionsRead,
  units: SiteSummaryUnits,
  showAmounts: boolean,
): SiteSummaryBlock {
  if (options.rows.length === 0) {
    throw new RangeError("Site summary options comparison needs at least one option beside the baseline.");
  }
  if (options.rows.length > MAX_SUMMARY_OPTIONS) {
    throw new RangeError(`Site summary fits at most ${MAX_SUMMARY_OPTIONS} options side by side alongside the baseline.`);
  }
  const all = [options.baseline, ...options.rows];
  const columns = all.map((r) => r.label);
  const joinValues = (values: readonly string[]) => values.map((v, i) => `${columns[i]}: ${v}`).join(" | ");

  // 1. Site EUI
  const energySources = [...new Set(all.flatMap((r) => (r.energy ? [r.energy.source] : [])))];
  const euiValues = all.map((r) =>
    r.energy ? num(units === "metric" ? r.energy.siteEuiKwhPerM2Yr : r.energy.siteEuiKbtuPerFt2Yr, 1) : "not compared",
  );
  const euiAllCompared = all.every((r) => r.energy !== undefined);
  const euiAnyCompared = all.some((r) => r.energy !== undefined);
  const euiState: SiteSummaryState = euiAllCompared ? "computed" : euiAnyCompared ? "unverified" : "not_set";
  const energySourceText = energySources.length
    ? `thermal.compareScenarios (${energySources.join(", ")})`
    : "thermal.compareScenarios (not compared)";

  // 2. Peak cooling
  const coolingValues = all.map((r) => (r.energy ? num(r.energy.peakCoolingW / 1000, 1) : "not compared"));

  // 3. Quantity changes
  const qtyValues = all.map((r, i) => {
    if (i === 0) return "baseline";
    if (r.quantities === undefined) return "not compared";
    if (r.quantities.length === 0) return `values only (${num(r.changedIds.length)} el.)`;
    return `${num(r.quantities.length)} delta${r.quantities.length === 1 ? "" : "s"} (${num(r.changedIds.length)} el.)`;
  });
  const qtyAllCompared = options.rows.every((r) => r.quantities !== undefined);
  const qtyState: SiteSummaryState = qtyAllCompared ? "computed" : "not_set";

  // 4. First cost (strictly respects showAmounts: never prints amounts when showAmounts is false)
  const anyCost = all.some((r) => r.cost !== undefined);
  let costValues: string[];
  let costState: SiteSummaryState;
  let costSource: string;
  if (!anyCost) {
    costValues = all.map(() => "not compared");
    costState = "not_estimated";
    costSource = "No price book supplied";
  } else if (!showAmounts) {
    costValues = all.map(() => "Withheld");
    costState = "withheld";
    costSource = "Caller price book, not stored in the model";
  } else {
    const costSources = [...new Set(all.flatMap((r) => (r.cost ? [r.cost.sourceId] : [])))];
    costValues = all.map((r, i) => {
      if (!r.cost) return "not compared";
      const total = formatMoney({ minor: r.cost.totalMinor, currency: r.cost.currency });
      return i === 0 ? total : `${total} (${signedMoney(r.cost.deltaMinor, r.cost.currency)})`;
    });
    costState = all.every((r) => r.cost !== undefined) ? "computed" : "unverified";
    costSource = `Caller price book (${costSources.join(", ")}), not stored`;
  }

  // 5. Embodied carbon A1 to A3 per option (never prints zero when unestimated)
  const factoredCarbonRows = all.filter((r) => r.carbon && r.carbon.factoredLineCount > 0 && r.carbon.totalKgCO2e > 0);
  let carbonValues: string[];
  let carbonState: SiteSummaryState;
  let carbonSource: string;
  if (factoredCarbonRows.length === 0) {
    carbonValues = all.map(() => "Not estimated");
    carbonState = "not_estimated";
    carbonSource = "No embodied-carbon read for options";
  } else {
    carbonValues = all.map((r) =>
      r.carbon && r.carbon.factoredLineCount > 0 && r.carbon.totalKgCO2e > 0 ? formatCarbonTotal(r.carbon.totalKgCO2e) : "Not estimated",
    );
    const allComplete = all.every(
      (r) =>
        r.carbon &&
        r.carbon.factoredLineCount > 0 &&
        r.carbon.totalKgCO2e > 0 &&
        r.carbon.verified === true &&
        r.carbon.factoredLineCount >= r.carbon.totalLineCount &&
        (r.carbon.notMeasuredElementCount ?? 0) === 0 &&
        (r.carbon.thicknessMismatchCount ?? 0) === 0 &&
        (r.carbon.unfactoredMaterials?.length ?? 0) === 0,
    );
    carbonState = allComplete ? "computed" : "unverified";
    const sources = [...new Set(factoredCarbonRows.flatMap((r) => (r.carbon ? [carbonSourceLabel(r.carbon)] : [])))];
    carbonSource = sources.join("; ");
  }

  const rows: SiteSummaryRow[] = [
    {
      key: "site_eui",
      label: units === "metric" ? "Site EUI (kWh/m²/yr)" : "Site EUI (kBtu/ft²/yr)",
      limit: null,
      value: joinValues(euiValues),
      values: euiValues,
      result: null,
      source: energySourceText,
      state: euiState,
    },
    {
      key: "peak_cooling",
      label: "Peak cooling (kW)",
      limit: null,
      value: joinValues(coolingValues),
      values: coolingValues,
      result: null,
      source: energySourceText,
      state: euiState,
    },
    {
      key: "quantities",
      label: "Quantity deltas",
      limit: null,
      value: joinValues(qtyValues),
      values: qtyValues,
      result: null,
      source: "Model quantity delta against baseline",
      state: qtyState,
    },
    {
      key: "first_cost",
      label: "First cost",
      limit: null,
      value: joinValues(costValues),
      values: costValues,
      result: null,
      source: costSource,
      state: costState,
    },
    {
      key: "embodied_carbon",
      label: "Embodied carbon, A1 to A3",
      limit: null,
      value: joinValues(carbonValues),
      values: carbonValues,
      result: null,
      source: carbonSource,
      state: carbonState,
    },
  ];

  const notes: string[] = [
    `Same basis: model revision ${options.basis.revision}. No score or verdict; compare columns side by side.`,
  ];
  if (anyCost && !showAmounts) {
    notes.push("Option first-cost amounts are withheld from the printed page.");
  }
  const notComparedReasons = new Set<string>();
  for (const r of all) {
    for (const nc of r.notCompared) {
      if (nc.metric === "carbon" || nc.metric === "maintenance") continue;
      if (nc.metric === "cost" && !anyCost) continue;
      notComparedReasons.add(`${nc.metric}: ${nc.reason}`);
    }
  }
  for (const reason of [...notComparedReasons].slice(0, 2)) notes.push(reason);
  if (options.warnings.length > 0) {
    notes.push(`Option comparison warnings (${num(options.warnings.length)}): ${options.warnings[0]}`);
  }
  return {
    name: "options",
    title: "Options side by side",
    columns,
    state: blockState(rows),
    rows,
    notes,
  };
}

function formatRiskSourceCount(source: string, count: number): string {
  if (source === "clashes") return `${num(count)} clash${count === 1 ? "" : "es"}`;
  if (source === "questions:open") return `${num(count)} open question${count === 1 ? "" : "s"}`;
  if (source.startsWith("ruleset:")) {
    const ruleset = source.slice("ruleset:".length);
    return `${num(count)} lint (${ruleset}) finding${count === 1 ? "" : "s"}`;
  }
  return `${num(count)} ${source}`;
}

function formatRiskCountsBreakdown(sources: readonly string[], counts: Readonly<Record<string, number>>, includeZero: boolean): string {
  const parts: string[] = [];
  for (const source of sources) {
    const n = counts[source] ?? 0;
    if (includeZero || n > 0) parts.push(formatRiskSourceCount(source, n));
  }
  return parts.join(", ");
}

function riskBucketLabel(bucket: SiteSummaryRiskBucket, kind: SiteSummaryRiskRead["bucket"]): string {
  if (bucket.roomId) {
    const room = [bucket.roomNumber, bucket.roomName].filter((s) => typeof s === "string" && s.trim().length > 0).join(" ") || bucket.roomId;
    return `${room} (${bucket.levelName})`;
  }
  return kind === "room" ? `${bucket.levelName} (no room)` : bucket.levelName;
}

function riskBlock(risk: SiteSummaryRiskRead): SiteSummaryBlock {
  if (risk.sources.length === 0) {
    return {
      name: "risk",
      title: "Design risk",
      state: "not_set",
      rows: [],
      notes: ["No risk sources were evaluated."],
    };
  }
  const sourceList = risk.sources.join(", ");
  const riskSource = `checks.riskReport (${sourceList})`;
  const totalFindings = risk.sources.reduce((sum, s) => sum + (risk.totals[s] ?? 0), 0);
  const unlocatedTotal = risk.unlocated.total;
  const locatedTotal = Math.max(0, totalFindings - unlocatedTotal);
  const unlocatedBreakdown = formatRiskCountsBreakdown(risk.sources, risk.unlocated.counts, false);

  const rows: SiteSummaryRow[] = [
    {
      key: "total_findings",
      label: "Total findings",
      limit: null,
      value: `${num(totalFindings)} (${num(locatedTotal)} located, ${num(unlocatedTotal)} unlocated)`,
      result: null,
      source: riskSource,
      state: "computed",
    },
    {
      key: "counts_by_source",
      label: "Counts by source",
      limit: null,
      value: formatRiskCountsBreakdown(risk.sources, risk.totals, true),
      result: null,
      source: riskSource,
      state: "computed",
    },
    {
      key: "unlocated",
      label: "Unlocated findings",
      limit: null,
      value: unlocatedTotal > 0
        ? `${num(unlocatedTotal)} (${unlocatedBreakdown ? `${unlocatedBreakdown}; ` : ""}no room or level)`
        : "0",
      result: null,
      source: "checks.riskReport (unlocated bucket)",
      state: "computed",
    },
  ];

  // Pick highest-density non-empty buckets (counts and density side by side; no blended score).
  const nonEmpty = risk.buckets.filter((b) => b.total > 0);
  const ranked = nonEmpty.sort(compareLocationDensity);
  const limited = risk.omittedBuckets > 0 && risk.orderBy !== "density";

  const shown = ranked.slice(0, MAX_RISK_SUMMARY_BUCKETS);
  if (shown.length === 0) {
    rows.push({
      key: "top_locations",
      label: limited ? "Supplied locations" : "Highest-density locations",
      limit: null,
      value: limited ? "None in supplied rows" : "None (0 located findings)",
      result: null,
      source: `checks.riskReport (${risk.bucket} buckets; ${sourceList})`,
      state: "computed",
    });
  } else {
    shown.forEach((b, i) => {
      const breakdown = formatRiskCountsBreakdown(risk.sources, b.counts, false);
      const countText = `${num(b.total)} finding${b.total === 1 ? "" : "s"}${breakdown ? ` (${breakdown})` : ""}`;
      const densVal = b.density?.total;
      const dens = typeof densVal === "number" && Number.isFinite(densVal) ? densVal : null;
      const densityText = dens !== null
        ? `${densityNum(dens)} / ${risk.densityPer}${b.area !== null ? ` (${num(b.area, 0)} ${risk.areaUnit})` : ""}`
        : "density n/a (no area)";
      const bucketKind = b.roomId ? "room" : "level";
      rows.push({
        key: `bucket_${i + 1}`,
        label: riskBucketLabel(b, risk.bucket),
        limit: null,
        value: `${countText}; ${densityText}`,
        result: null,
        source: `checks.riskReport (${bucketKind} bucket; ${sourceList})`,
        state: "computed",
      });
    });
  }

  const notes: string[] = [
    `Counts and density per ${risk.densityPer} shown side by side; no composite score or ranking verdict.`,
  ];
  const remaining = Math.max(0, nonEmpty.length - shown.length) + Math.max(0, risk.omittedBuckets);
  if (remaining > 0) {
    if (limited) notes.push(`Density compared only within supplied locations (${num(remaining)} more in checks.riskReport).`);
    else notes.push(`Showing ${num(shown.length)} highest-density ${shown.length === 1 ? "location" : "locations"} (${num(remaining)} more in checks.riskReport).`);
  }
  const qualifiers: string[] = [];
  if (risk.notChecked > 0) qualifiers.push(`${num(risk.notChecked)} not-checked rule${risk.notChecked === 1 ? "" : "s"} excluded`);
  if (risk.outside > 0) qualifiers.push(`${num(risk.outside)} finding${risk.outside === 1 ? "" : "s"} outside filter`);
  if (risk.repeated > 0) qualifiers.push(`${num(risk.repeated)} shared finding${risk.repeated === 1 ? "" : "s"} counted once`);
  if (risk.changes) qualifiers.push(`changes (${risk.changes.label}): ${num(risk.changes.located)} located, ${num(risk.changes.unlocated)} unlocated`);
  if (qualifiers.length > 0) notes.push(`${qualifiers.join("; ")}.`);

  return {
    name: "risk",
    title: "Design risk",
    state: blockState(rows),
    rows,
    notes,
  };
}

/** Lines up the summary blocks from reads that already exist. Pure: reads only its input. */
export function siteSummary(input: SiteSummaryInput): SiteSummary {
  const units: SiteSummaryUnits = input.units ?? "imperial";
  const read = input.zoning;
  const pf = input.proForma ?? null;
  const carbon = input.carbon ?? null;
  const options = input.options ?? null;
  const risk = input.risk ?? null;
  const wholeModel = !!read && (read.controlBasis?.parcelCount !== 1 || !read.controlBasis.parkingWithinParcel || !read.controlBasis.floorsWithinParcel);
  const blocks: SiteSummaryBlock[] = [
    zoningBlock(read, input.sources, units),
    yieldBlock(read, pf, wholeModel, units),
    costBlock(pf, input.showAmounts === true, wholeModel, read, units),
    carbonBlock(carbon, read, units, wholeModel),
  ];
  if (options) blocks.push(optionsBlock(options, units, input.showAmounts === true));
  if (risk) blocks.push(riskBlock(risk));
  const footer = [
    "No verdict. Go or no-go is the reader's call: this page lines up the facts.",
    `Figures read at model revision ${input.basis.revision}. Run the script again with refresh: true after a change to update this sheet in place.`,
    "Print Proof (documents.proofSheet) gives this page's print hash; issue for decision through the drawing-set issue flow (purpose: \"decision\").",
  ];
  return {
    schema: "site-summary/1",
    units,
    basis: { modelId: input.basis.modelId, revision: input.basis.revision },
    parcel: read?.parcelId ? { id: read.parcelId, name: read.parcelName, district: read.controlBasis?.zoningDistrict ?? "" } : null,
    blocks,
    footer,
  };
}

const STATE_WORD: Readonly<Record<SiteSummaryState, string>> = {
  computed: "COMPUTED", not_set: "NOT SET", unverified: "UNVERIFIED", withheld: "WITHHELD", not_estimated: "NOT ESTIMATED",
};
const RESULT_WORD = { meets: "meets", does_not_meet: "DOES NOT MEET" } as const;

/** The printed lines of one block: its heading, a column header and one line per row, then its notes. */
export function siteSummaryBlockLines(block: SiteSummaryBlock, index: number): readonly { readonly text: string; readonly bold: boolean }[] {
  if (block.name === "options" && block.columns && block.columns.length > 0) {
    const header = ["METRIC", ...block.columns.map((c) => drawingCaps(c)), "SOURCE", "STATE"].join("   /   ");
    const rowText = (r: SiteSummaryRow) =>
      [r.label, ...(r.values ?? [r.value]), r.source, STATE_WORD[r.state]].join("   /   ");
    return [
      { text: `${index + 1}   ${drawingCaps(block.title)}   [${STATE_WORD[block.state]}]`, bold: true },
      ...(block.rows.length ? [{ text: header, bold: true }, ...block.rows.map((r) => ({ text: rowText(r), bold: false }))] : []),
      ...block.notes.map((n) => ({ text: n, bold: false })),
    ];
  }
  const zoning = block.name === "zoning";
  const header = zoning ? "CONTROL   /   LIMIT   /   PROVIDED   /   RESULT   /   SOURCE   /   STATE" : "FIGURE   /   VALUE   /   SOURCE   /   STATE";
  const rowText = (r: SiteSummaryRow) => zoning
    ? [r.label, r.limit ?? "no limit set", r.value, r.result ? RESULT_WORD[r.result] : "no result", r.source, STATE_WORD[r.state]].join("   /   ")
    : [r.label, r.value, r.source, STATE_WORD[r.state]].join("   /   ");
  return [
    { text: `${index + 1}   ${drawingCaps(block.title)}   [${STATE_WORD[block.state]}]`, bold: true },
    ...(block.rows.length ? [{ text: header, bold: true }, ...block.rows.map((r) => ({ text: rowText(r), bold: false }))] : []),
    ...block.notes.map((n) => ({ text: n, bold: false })),
  ];
}

/** Sheet layout: left edge, text width, first block's top and text sizes, in sheet millimetres. */
const LEFT = 45;
const WIDTH = 700;
const BODY = 3.5;
const GAP = 10;

interface SummaryNoteSpec {
  readonly slot: SiteSummaryNoteSlot;
  readonly at: { readonly x: number; readonly y: number };
  readonly width: number;
  readonly textSize: number;
  readonly paragraphs: { runs: { text: string; bold: boolean }[] }[];
}

type SheetTitleBlockInput = Parameters<typeof sheetDrawingArea>[0];

function buildSummaryNoteSpecs(summary: SiteSummary, titleBlock: SheetTitleBlockInput = {}): readonly SummaryNoteSpec[] {
  const specs: SummaryNoteSpec[] = [];
  const area = sheetDrawingArea(titleBlock);
  let y = 42;
  function note(slot: SiteSummaryNoteSlot, size: number, lines: readonly { readonly text: string; readonly bold: boolean }[]): void {
    if (lines.some((line) => line.text.length > NOTE_LIMITS.maxRunChars)) throw new RangeError("A site summary row is too long. Shorten the text.");
    const paragraphs = lines.map((p) => ({ runs: [{ text: p.text, bold: p.bold }] }));
    const problem = noteContentProblem(paragraphs);
    if (problem) throw new RangeError(problem);
    const { height } = layoutNote(paragraphs, { width: WIDTH, height: null, size });
    if (LEFT < area.min.x || LEFT + WIDTH > area.max.x || y < area.min.y || y + height > area.max.y) {
      throw new RangeError("The site summary does not fit on one sheet. Shorten the parcel name or source citations.");
    }
    specs.push({ slot, at: { x: LEFT, y }, width: WIDTH, textSize: size, paragraphs });
    y += height + GAP;
  }
  const parcel = summary.parcel ? `${drawingCaps(summary.parcel.name)}   /   SITE SUMMARY` : "SITE SUMMARY";
  const unitTag = summary.units === "metric" ? "   (METRIC)" : "";
  note("title", 6, [{ text: `${parcel}${unitTag}`, bold: true }]);
  const hasOptions = summary.blocks.some((b) => b.name === "options");
  const hasRisk = summary.blocks.some((b) => b.name === "risk");
  const scopeItems = hasOptions && hasRisk
    ? "Zoning fit, yield, cost, carbon, options and design risk"
    : hasOptions
      ? "Zoning fit, yield, cost, carbon and options"
      : hasRisk
        ? "Zoning fit, yield, cost, carbon and design risk"
        : "Zoning fit, yield, cost and carbon";
  note("scope", BODY, [{
    text: `${scopeItems} on one page, each figure with its source and state. A block with missing, unverified or withheld inputs says so in words, not with a number.`,
    bold: false,
  }]);
  summary.blocks.forEach((block, i) => note(block.name, BODY, siteSummaryBlockLines(block, i)));
  note("footer", BODY, summary.footer.map((text, i) => ({ text, bold: i === 0 })));
  return specs;
}

/**
 * The text notes that print a summary on a sheet, one per block plus a title and a footer, stacked down the page.
 * `idPrefix` keeps the note ids unique when more than one summary is drawn.
 */
export function siteSummaryNoteCommands(
  summary: SiteSummary,
  sheetId: string,
  idPrefix: string,
  titleBlock: SheetTitleBlockInput = {},
): readonly Command[] {
  return buildSummaryNoteSpecs(summary, titleBlock).map((s) => ({
    type: "create_text_note",
    itemId: `${idPrefix}-${s.slot}`,
    ownerId: sheetId,
    at: s.at,
    width: s.width,
    textSize: s.textSize,
    paragraphs: s.paragraphs,
  }));
}

const SLOT_PATTERN = new RegExp(`^(.+)-(${SITE_SUMMARY_NOTE_SLOTS.join("|")})(?:-r\\d+)?$`);

/**
 * Update an existing site summary sheet in place: edits existing summary notes
 * in place (repositioning when block heights change), creates notes for newly
 * added blocks with unused ids, and deletes removed summary block notes. Any
 * unrelated user notes on the sheet are left untouched. Validates sheet fit
 * before returning any command.
 */
export function siteSummaryRefreshCommands(
  summary: SiteSummary,
  sheetId: string,
  idPrefix: string,
  existingNotes: readonly DrawingItem[],
  occupiedIds: ReadonlySet<string>,
  titleBlock: SheetTitleBlockInput = {},
): readonly Command[] {
  const specs = buildSummaryNoteSpecs(summary, titleBlock);
  const owned = existingNotes.filter((n) => !n.deleted && n.ownerId === sheetId && n.shape === "text");
  // Detect which prefix already owns the summary slots on this sheet (e.g. "g011" on Showcase G-011, or "<sheetId>-summary").
  const prefixCounts = new Map<string, number>();
  for (const n of owned) {
    const match = SLOT_PATTERN.exec(n.id);
    if (match?.[1]) prefixCounts.set(match[1], (prefixCounts.get(match[1]) ?? 0) + 1);
  }
  let detectedPrefix = idPrefix;
  if (!prefixCounts.has(idPrefix)) {
    let bestPrefix: string | null = null;
    let bestCount = 0;
    for (const [prefix, count] of prefixCounts) {
      if (count >= 2 && count > bestCount) {
        bestPrefix = prefix;
        bestCount = count;
      }
    }
    if (bestPrefix) detectedPrefix = bestPrefix;
  }

  const bySlot = new Map<SiteSummaryNoteSlot, DrawingItem>();
  const duplicates: DrawingItem[] = [];
  for (const n of owned) {
    const match = SLOT_PATTERN.exec(n.id);
    if (!match || match[1] !== detectedPrefix) continue;
    const slot = match[2] as SiteSummaryNoteSlot;
    if (bySlot.has(slot)) duplicates.push(n);
    else bySlot.set(slot, n);
  }

  const usedIds = new Set(occupiedIds);
  const freshId = (slot: SiteSummaryNoteSlot): string => {
    const base = `${detectedPrefix}-${slot}`;
    if (!usedIds.has(base)) {
      usedIds.add(base);
      return base;
    }
    for (let n = 2; n < 10_000; n++) {
      const candidate = `${base}-r${n}`;
      if (!usedIds.has(candidate)) {
        usedIds.add(candidate);
        return candidate;
      }
    }
    throw new RangeError(`Could not allocate a fresh note id for slot "${slot}".`);
  };

  const commands: Command[] = [];
  for (const s of specs) {
    const existing = bySlot.get(s.slot);
    if (existing) {
      bySlot.delete(s.slot);
      const sameContent =
        canonicalJson(existing.note?.paragraphs ?? null) === canonicalJson(s.paragraphs) &&
        existing.textSize === s.textSize;
      if (!sameContent) {
        commands.push({
          type: "edit_text_note",
          itemId: existing.id,
          expectedContent: noteContentFingerprint(existing),
          paragraphs: s.paragraphs,
          textSize: s.textSize,
        });
      }
      const pos = existing.points[0];
      const box = existing.note?.box;
      const sameBox =
        pos !== undefined &&
        Math.abs(pos.x - s.at.x) < 0.05 &&
        Math.abs(pos.y - s.at.y) < 0.05 &&
        box !== undefined &&
        Math.abs(box.width - s.width) < 0.05 &&
        box.height === null;
      if (!sameBox) {
        commands.push({
          type: "resize_text_note",
          itemId: existing.id,
          width: s.width,
          height: null,
          at: s.at,
        });
      }
    } else {
      commands.push({
        type: "create_text_note",
        itemId: freshId(s.slot),
        ownerId: sheetId,
        at: s.at,
        width: s.width,
        textSize: s.textSize,
        paragraphs: s.paragraphs,
      });
    }
  }
  for (const removed of [...bySlot.values(), ...duplicates]) {
    commands.push({ type: "delete_text_note", itemId: removed.id });
  }
  return commands;
}
