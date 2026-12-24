import { z } from "zod";
import {
  constructionStageIdOf,
  constructionStages,
  elementsOfKind,
  outlineAreaMm2,
  type BimElement,
  type ConstructionStageElement,
  type ModelState,
  type PartInstance,
  type Vec2,
  type Zone,
} from "@permitzip/bim-kernel";
import { defineCalc, type CalcOutput, type CalcValue, type RuleContext, type RuleDef } from "@permitzip/bim-pack/runtime";
import { readFeatureLines, resolveFeatureLinePoints } from "./feature-lines";
import { CIVIL_CLASS, CIVIL_PACK_ID } from "./ids";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "./site-layout";
import { isZoneOfCivilClass, pointInPolygon, polygonCentroid, zoneOutlineOf } from "./site-zoning";

import { type CivilCitation as Citation } from "./citations";
type CalcStep = NonNullable<CalcOutput<unknown>["steps"]>[number];
type CalcIssue = NonNullable<CalcOutput<unknown>["issues"]>[number];
const round = (n: number, d = 2): number => {
  const f = 10 ** d;
  return Math.round(n * f) / f;
};

/**
 * Phased Erosion & Sediment Control (E&SC) engine built directly on the
 * kernel's `construction_stage` records and `constructionStageId` element
 * tagging (Issue #318).
 *
 * Computes phase-filtered live BMP quantity takeoffs (LF silt fence / super
 * silt fence / diversion dike, EA construction entrances & inlet protections,
 * acres of LOD, temporary/permanent seeding & mulching, CY topsoil stockpiles),
 * USDA soils summary table, and E&SC lint checks. Zero money stored in the
 * model — unit costs attach at read time via the reader's cost source.
 */

const MM_PER_FT = 304.8;
const SQMM_PER_SQFT = MM_PER_FT * MM_PER_FT;
const SQFT_PER_ACRE = 43_560;
const CUFT_PER_CY = 27;

const CITE_ESC_MANUAL: Citation = {
  source: "design_criteria",
  code: "State E&SC Handbook / EPA CGP",
  edition: "2022",
  clause: "Minimum Standards (Perimeter Control, Inlet Protection, Stabilization)",
  text: "State E&SC Handbook & EPA Construction General Permit — perimeter sediment controls, storm inlet protection, and phased stabilization (check against the state's current handbook and permit)",
};

const CITE_USDA_SOILS: Citation = {
  source: "method",
  code: "USDA NRCS Web Soil Survey / RUSLE2",
  edition: null,
  clause: "Hydrologic Soil Group (HSG) & Soil Erodibility K-Factor",
  text: "USDA NRCS Soil Survey — HSG A/B/C/D, erodibility K-factor, and seasonal high water table depth",
};

function numVal(values: Readonly<Record<string, unknown>> | undefined, key: string): number | null {
  const v = values?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function strVal(values: Readonly<Record<string, unknown>> | undefined, key: string): string | null {
  const v = values?.[key];
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function polylineLengthFt(pts: readonly Vec2[], closed: boolean): number {
  if (pts.length < 2) return 0;
  let sumMm = 0;
  for (let i = 1; i < pts.length; i++) {
    sumMm += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  }
  if (closed && pts.length >= 3) {
    sumMm += Math.hypot(pts[0]!.x - pts[pts.length - 1]!.x, pts[0]!.y - pts[pts.length - 1]!.y);
  }
  return sumMm / MM_PER_FT;
}

export interface EscQuantityRow {
  readonly code: string;
  readonly practice: string;
  readonly unit: "LF" | "EA" | "AC" | "FT2" | "CY";
  readonly quantity: number;
  readonly stageIds: readonly string[];
  readonly elementIds: readonly string[];
}

export interface EscSoilRow {
  readonly elementId: string;
  readonly sourceName: string;
  readonly soilSeries: string;
  readonly hsg: string;
  readonly kFactor: number | null;
  readonly waterTableDepthFt: number | null;
  readonly areaAcres: number;
}

export interface EscInletCheck {
  readonly inletId: string;
  readonly inletName: string;
  readonly lodId: string;
  readonly protected: boolean;
  readonly nearestProtectionId: string | null;
  readonly nearestProtectionDistFt: number | null;
}

export interface EscEvaluationOptions {
  /** Optional `construction_stage` record id or stage name to filter E&SC elements (e.g. Phase 1 vs Phase 2). */
  readonly stageId?: string;
  /** Minimum disturbed area (ft²) requiring perimeter sediment controls (default 5,000 ft²). */
  readonly perimeterThresholdSqFt?: number;
  /** Maximum distance (ft) from a storm inlet center to consider an inlet protection BMP covering it (default 4 ft). */
  readonly inletProtectionRadiusFt?: number;
}

export interface EscEvaluationResult {
  readonly stageFilter: string | null;
  readonly stages: readonly { readonly id: string; readonly name: string; readonly order: number }[];
  readonly lodAreaSqFt: number;
  readonly lodAreaAcres: number;
  readonly siltFenceLf: number;
  readonly superSiltFenceLf: number;
  readonly diversionDikeLf: number;
  readonly constructionEntrancesEa: number;
  readonly inletProtectionsEa: number;
  readonly stockpileVolumeCy: number;
  readonly temporarySeedingAcres: number;
  readonly permanentSeedingAcres: number;
  readonly mulchingAcres: number;
  readonly rows: readonly EscQuantityRow[];
  readonly soils: readonly EscSoilRow[];
  readonly inletChecks: readonly EscInletCheck[];
  readonly missingInletProtections: readonly EscInletCheck[];
  readonly perimeterControlDeficit: boolean;
  readonly pass: boolean;
}

function stageMatches(
  el: BimElement & { readonly values?: Readonly<Record<string, unknown>> },
  stageFilter: string | null,
  stagesById: ReadonlyMap<string, ConstructionStageElement>,
  explicitStageId?: string,
): boolean {
  if (!stageFilter) return true;
  const norm = stageFilter.trim().toLowerCase();
  const stageId = explicitStageId ?? constructionStageIdOf(el);
  if (stageId) {
    if (stageId.toLowerCase() === norm) return true;
    const st = stagesById.get(stageId);
    if (st && st.stage.name.trim().toLowerCase() === norm) return true;
    if (st && st.stage.name.toLowerCase().includes(norm)) return true;
  }
  const fallback = strVal(el.values, SITE_LAYOUT_PARAM.escPhaseLabel);
  if (fallback && fallback.toLowerCase().includes(norm)) return true;
  return false;
}

export function evaluateEscPlan(
  model: Pick<ModelState, "elements">,
  options: EscEvaluationOptions = {},
): EscEvaluationResult {
  const stages = constructionStages(model.elements);
  const stagesById = new Map(stages.map((s) => [s.id, s] as const));
  const stageFilter = options.stageId?.trim() || null;

  const zones = [...elementsOfKind(model.elements, "zone")] as Zone[];
  const parts = [...elementsOfKind(model.elements, "part")] as PartInstance[];
  const featureLines = readFeatureLines(model.elements).featureLines;

  const lodZones = zones.filter(
    (z) => isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.escLod) && stageMatches(z, stageFilter, stagesById),
  );
  const allLodZones = zones.filter((z) => isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.escLod));
  const stockpileZones = zones.filter(
    (z) => isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.escStockpile) && stageMatches(z, stageFilter, stagesById),
  );
  const seedingZones = zones.filter(
    (z) => isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.escSeedingZone) && stageMatches(z, stageFilter, stagesById),
  );

  // Linear E&SC controls stored as civil.feature_line records
  let siltFenceLf = 0;
  const sfIds: string[] = [];
  const sfStages = new Set<string>();
  let superSiltFenceLf = 0;
  const ssfIds: string[] = [];
  const ssfStages = new Set<string>();
  let diversionDikeLf = 0;
  const ddIds: string[] = [];
  const ddStages = new Set<string>();

  for (const fl of featureLines) {
    if (fl.role !== "silt_fence" && fl.role !== "super_silt_fence" && fl.role !== "diversion_dike") continue;
    const rawEl = model.elements[fl.id];
    if (!rawEl || !stageMatches(rawEl as BimElement & { values?: Readonly<Record<string, unknown>> }, stageFilter, stagesById, fl.stageId)) {
      continue;
    }
    const pts = resolveFeatureLinePoints(fl, model.elements).map((p) => ({ x: p.xMm, y: p.yMm }));
    const lenFt = polylineLengthFt(pts, fl.closed);
    const stId = fl.stageId ?? constructionStageIdOf(rawEl);
    if (fl.role === "silt_fence") {
      siltFenceLf += lenFt;
      sfIds.push(fl.id);
      if (stId) sfStages.add(stId);
    } else if (fl.role === "super_silt_fence") {
      superSiltFenceLf += lenFt;
      ssfIds.push(fl.id);
      if (stId) ssfStages.add(stId);
    } else {
      diversionDikeLf += lenFt;
      ddIds.push(fl.id);
      if (stId) ddStages.add(stId);
    }
  }

  // Point BMPs (CE, IP)
  const ceParts = parts.filter(
    (p) => (p.classId === SITE_LAYOUT_CLASS.escConstructionEntrance || p.typeId === "civil-esc-ce") && stageMatches(p, stageFilter, stagesById),
  );
  const ipParts = parts.filter(
    (p) => (p.classId === SITE_LAYOUT_CLASS.escInletProtection || p.typeId === "civil-esc-ip") && stageMatches(p, stageFilter, stagesById),
  );
  const allIpParts = parts.filter((p) => p.classId === SITE_LAYOUT_CLASS.escInletProtection || p.typeId === "civil-esc-ip");

  // LOD area
  let lodAreaSqFt = 0;
  const lodIds: string[] = [];
  const lodStages = new Set<string>();
  for (const z of lodZones) {
    const out = zoneOutlineOf(z);
    if (!out) continue;
    lodAreaSqFt += outlineAreaMm2(out) / SQMM_PER_SQFT;
    lodIds.push(z.id);
    const stId = constructionStageIdOf(z);
    if (stId) lodStages.add(stId);
  }
  const lodAreaAcres = lodAreaSqFt / SQFT_PER_ACRE;

  // Stockpile volume (CY)
  let stockpileVolumeCy = 0;
  const spIds: string[] = [];
  const spStages = new Set<string>();
  for (const z of stockpileZones) {
    const out = zoneOutlineOf(z);
    if (!out) continue;
    const areaSqFt = outlineAreaMm2(out) / SQMM_PER_SQFT;
    const avgHeightFt = numVal(z.values, SITE_LAYOUT_PARAM.stockpileHeightFt) ?? 4.0;
    // Truncated pyramid/mound shape factor 0.65
    stockpileVolumeCy += (areaSqFt * avgHeightFt * 0.65) / CUFT_PER_CY;
    spIds.push(z.id);
    const stId = constructionStageIdOf(z);
    if (stId) spStages.add(stId);
  }

  // Seeding & mulching zones
  let tempSeedSqFt = 0;
  const tsIds: string[] = [];
  const tsStages = new Set<string>();
  let permSeedSqFt = 0;
  const psIds: string[] = [];
  const psStages = new Set<string>();
  let mulchSqFt = 0;
  const muIds: string[] = [];
  const muStages = new Set<string>();

  for (const z of seedingZones) {
    const out = zoneOutlineOf(z);
    if (!out) continue;
    const sf = outlineAreaMm2(out) / SQMM_PER_SQFT;
    const kind = strVal(z.values, SITE_LAYOUT_PARAM.seedingType) ?? "temporary_seeding";
    const stId = constructionStageIdOf(z);
    if (kind === "permanent_seeding") {
      permSeedSqFt += sf;
      psIds.push(z.id);
      if (stId) psStages.add(stId);
    } else if (kind === "mulching" || kind === "erosion_matting") {
      mulchSqFt += sf;
      muIds.push(z.id);
      if (stId) muStages.add(stId);
    } else {
      tempSeedSqFt += sf;
      tsIds.push(z.id);
      if (stId) tsStages.add(stId);
    }
  }

  // Soils summary table (from LOD and Parcel zones carrying USDA soil metadata)
  const soils: EscSoilRow[] = [];
  for (const z of zones) {
    if (!isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.escLod) && !isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.parcel)) continue;
    const series = strVal(z.values, SITE_LAYOUT_PARAM.soilSeries);
    const hsg = strVal(z.values, SITE_LAYOUT_PARAM.soilHsg);
    if (!series && !hsg) continue;
    const out = zoneOutlineOf(z);
    const areaAc = out ? outlineAreaMm2(out) / SQMM_PER_SQFT / SQFT_PER_ACRE : 0;
    soils.push({
      elementId: z.id,
      sourceName: z.name || z.id,
      soilSeries: series ?? "Site Soil Unit",
      hsg: hsg ?? "B",
      kFactor: numVal(z.values, SITE_LAYOUT_PARAM.soilKFactor),
      waterTableDepthFt: numVal(z.values, SITE_LAYOUT_PARAM.waterTableDepthFt),
      areaAcres: round(areaAc, 3),
    });
  }

  // Storm inlets inside LOD checked for inlet protection
  const radiusMm = (options.inletProtectionRadiusFt ?? 4.0) * MM_PER_FT;
  const stormInlets = parts.filter((p) => p.classId === CIVIL_CLASS.stormInlet);
  const activeLods = lodZones.length > 0 ? lodZones : allLodZones;
  const activeIps = stageFilter ? ipParts : allIpParts;
  const inletChecks: EscInletCheck[] = [];

  for (const inlet of stormInlets) {
    const containingLod = activeLods.find((z) => {
      const out = zoneOutlineOf(z);
      return out ? pointInPolygon(inlet.position, out) : false;
    });
    if (!containingLod) continue;
    let bestId: string | null = null;
    let bestDistMm = Infinity;
    for (const ip of activeIps) {
      const d = Math.hypot(ip.position.x - inlet.position.x, ip.position.y - inlet.position.y);
      if (d < bestDistMm) {
        bestDistMm = d;
        bestId = ip.id;
      }
    }
    inletChecks.push({
      inletId: inlet.id,
      inletName: inlet.mark || inlet.id,
      lodId: containingLod.id,
      protected: bestId !== null && bestDistMm <= radiusMm,
      nearestProtectionId: bestId,
      nearestProtectionDistFt: bestId !== null ? round(bestDistMm / MM_PER_FT, 2) : null,
    });
  }
  const missingInletProtections = inletChecks.filter((c) => !c.protected);

  const thresholdSqFt = options.perimeterThresholdSqFt ?? 5_000;
  const totalPerimeterLf = siltFenceLf + superSiltFenceLf + diversionDikeLf;
  const perimeterControlDeficit = lodAreaSqFt > thresholdSqFt && totalPerimeterLf <= 0;

  const allRows: readonly EscQuantityRow[] = [
    { code: "LOD", practice: "Limit of Disturbance (Clearing & Grading)", unit: "AC", quantity: round(lodAreaAcres, 3), stageIds: [...lodStages], elementIds: lodIds },
    { code: "SF", practice: "Silt Fence", unit: "LF", quantity: round(siltFenceLf, 1), stageIds: [...sfStages], elementIds: sfIds },
    { code: "SSF", practice: "Super Silt Fence (Chain-Link Backed)", unit: "LF", quantity: round(superSiltFenceLf, 1), stageIds: [...ssfStages], elementIds: ssfIds },
    { code: "DD", practice: "Temporary Diversion Dike", unit: "LF", quantity: round(diversionDikeLf, 1), stageIds: [...ddStages], elementIds: ddIds },
    { code: "CE", practice: "Stabilized Stone Construction Entrance", unit: "EA", quantity: ceParts.length, stageIds: [...new Set(ceParts.map((p) => constructionStageIdOf(p)).filter((s): s is string => !!s))], elementIds: ceParts.map((p) => p.id) },
    { code: "IP", practice: "Storm Drain Inlet Protection", unit: "EA", quantity: ipParts.length, stageIds: [...new Set(ipParts.map((p) => constructionStageIdOf(p)).filter((s): s is string => !!s))], elementIds: ipParts.map((p) => p.id) },
    { code: "TS-SP", practice: "Topsoil Stockpile", unit: "CY", quantity: round(stockpileVolumeCy, 1), stageIds: [...spStages], elementIds: spIds },
    { code: "TS", practice: "Temporary Seeding", unit: "AC", quantity: round(tempSeedSqFt / SQFT_PER_ACRE, 3), stageIds: [...tsStages], elementIds: tsIds },
    { code: "PS", practice: "Permanent Seeding & Topsoiling", unit: "AC", quantity: round(permSeedSqFt / SQFT_PER_ACRE, 3), stageIds: [...psStages], elementIds: psIds },
    { code: "MU", practice: "Mulching / Erosion Control Matting", unit: "AC", quantity: round(mulchSqFt / SQFT_PER_ACRE, 3), stageIds: [...muStages], elementIds: muIds },
  ];
  const rows: EscQuantityRow[] = allRows.filter((r) => r.quantity > 0 || r.code === "LOD" || r.code === "SF" || r.code === "CE" || r.code === "IP");

  const pass = missingInletProtections.length === 0 && !perimeterControlDeficit;

  return {
    stageFilter,
    stages: stages.map((s) => ({ id: s.id, name: s.stage.name, order: s.stage.order })),
    lodAreaSqFt: round(lodAreaSqFt, 1),
    lodAreaAcres: round(lodAreaAcres, 4),
    siltFenceLf: round(siltFenceLf, 1),
    superSiltFenceLf: round(superSiltFenceLf, 1),
    diversionDikeLf: round(diversionDikeLf, 1),
    constructionEntrancesEa: ceParts.length,
    inletProtectionsEa: ipParts.length,
    stockpileVolumeCy: round(stockpileVolumeCy, 1),
    temporarySeedingAcres: round(tempSeedSqFt / SQFT_PER_ACRE, 4),
    permanentSeedingAcres: round(permSeedSqFt / SQFT_PER_ACRE, 4),
    mulchingAcres: round(mulchSqFt / SQFT_PER_ACRE, 4),
    rows,
    soils,
    inletChecks,
    missingInletProtections,
    perimeterControlDeficit,
    pass,
  };
}

// ── Registered CALC_POINT: civil.esc_quantities ──────────────────────────────

export const escQuantitiesInput = z
  .object({
    stageId: z.string().min(1).max(120).optional().describe("Optional construction_stage id or name filter (e.g. Phase 1 vs Phase 2)."),
    perimeterThresholdSqFt: z.number().finite().positive().default(5000).describe("Disturbed area threshold (ft²) requiring perimeter sediment control (default 5,000 ft²)."),
    inletProtectionRadiusFt: z.number().finite().positive().default(4).describe("Max radius (ft) matching an inlet protection part to a storm inlet (default 4 ft)."),
  })
  .strict();

export const ESC_QUANTITIES_CALC = defineCalc({
  id: "civil.esc_quantities",
  version: "1.0.0",
  domain: "civil",
  title: "Phased Erosion & Sediment Control (E&SC) quantity takeoff & soils summary",
  summary:
    "Computes phase-filtered E&SC BMP quantities (LOD acres, silt fence/diversion dike LF, construction entrances, inlet protections, topsoil stockpile CY, temporary/permanent seeding & mulch acres), USDA soils summary, and inlet/perimeter compliance checks from construction_stage-tagged model elements. Preliminary: check it against the state's handbook and permit.",
  codeFamily: null,
  needsModel: true,
  input: escQuantitiesInput,
  example: { perimeterThresholdSqFt: 5000 },
  run: (input, ctx) => {
    if (!ctx.model) throw new Error("civil.esc_quantities requires an open model");
    const r = evaluateEscPlan(ctx.model, {
      ...(input.stageId !== undefined ? { stageId: input.stageId } : {}),
      perimeterThresholdSqFt: input.perimeterThresholdSqFt,
      inletProtectionRadiusFt: input.inletProtectionRadiusFt,
    });

    const issues: CalcIssue[] = [];
    if (r.perimeterControlDeficit) {
      issues.push({
        severity: "error",
        message: `Disturbed area (${r.lodAreaSqFt.toLocaleString()} ft²) exceeds ${input.perimeterThresholdSqFt.toLocaleString()} ft² threshold with no perimeter silt fence or diversion dike.`,
        cite: [CITE_ESC_MANUAL],
      });
    }
    for (const miss of r.missingInletProtections) {
      issues.push({
        severity: "error",
        message: `Storm inlet ${miss.inletName} inside LOD ${miss.lodId} has no inlet protection (IP) within ${input.inletProtectionRadiusFt} ft.`,
        cite: [CITE_ESC_MANUAL],
      });
    }

    const steps: CalcStep[] = [
      {
        label: "Phased LOD & perimeter sediment controls",
        detail: `Stage filter: ${r.stageFilter ?? "All stages"} — LOD ${r.lodAreaAcres.toFixed(3)} ac (${r.lodAreaSqFt.toLocaleString()} ft²), SF ${r.siltFenceLf} LF, SSF ${r.superSiltFenceLf} LF, DD ${r.diversionDikeLf} LF, CE ${r.constructionEntrancesEa} EA, IP ${r.inletProtectionsEa} EA.`,
        cite: [CITE_ESC_MANUAL],
      },
      {
        label: "Stabilization & topsoil management",
        detail: `Topsoil stockpile ${r.stockpileVolumeCy} CY; Temp. seeding ${r.temporarySeedingAcres.toFixed(3)} ac; Perm. seeding ${r.permanentSeedingAcres.toFixed(3)} ac; Mulch ${r.mulchingAcres.toFixed(3)} ac.`,
        cite: [CITE_ESC_MANUAL],
      },
      {
        label: "USDA soils summary",
        detail:
          r.soils.length > 0
            ? r.soils.map((s) => `${s.soilSeries} (HSG ${s.hsg}, K=${s.kFactor ?? "—"}, WT=${s.waterTableDepthFt ?? "—"} ft)`).join("; ")
            : "No USDA soil attributes recorded on LOD/parcel zones.",
        cite: [CITE_USDA_SOILS],
      },
    ];

    issues.push({
      severity: "info",
      message: "Preliminary: check the E&SC sequence, BMP sizing and permit thresholds against the state's handbook and permit. Unit prices are excluded from the model and attach at read time.",
      cite: [CITE_ESC_MANUAL, CITE_USDA_SOILS],
    });

    const values: CalcValue[] = [
      { key: "lod_acres", label: "Limit of Disturbance (LOD)", value: r.lodAreaAcres, unit: "acre", cite: [CITE_ESC_MANUAL] },
      { key: "silt_fence_lf", label: "Silt fence (SF)", value: r.siltFenceLf, unit: "ft", cite: [CITE_ESC_MANUAL] },
      { key: "super_silt_fence_lf", label: "Super silt fence (SSF)", value: r.superSiltFenceLf, unit: "ft", cite: [CITE_ESC_MANUAL] },
      { key: "diversion_dike_lf", label: "Diversion dike (DD)", value: r.diversionDikeLf, unit: "ft", cite: [CITE_ESC_MANUAL] },
      { key: "construction_entrances_ea", label: "Construction entrances (CE)", value: r.constructionEntrancesEa, unit: "ea", cite: [CITE_ESC_MANUAL] },
      { key: "inlet_protections_ea", label: "Inlet protections (IP)", value: r.inletProtectionsEa, unit: "ea", cite: [CITE_ESC_MANUAL] },
      { key: "stockpile_cy", label: "Topsoil stockpile (CY)", value: r.stockpileVolumeCy, unit: "yd3", cite: [CITE_ESC_MANUAL] },
      { key: "temp_seeding_acres", label: "Temporary seeding (TS)", value: r.temporarySeedingAcres, unit: "acre", cite: [CITE_ESC_MANUAL] },
      { key: "perm_seeding_acres", label: "Permanent seeding (PS)", value: r.permanentSeedingAcres, unit: "acre", cite: [CITE_ESC_MANUAL] },
      { key: "status", label: "E&SC compliance status", value: r.pass ? "PASS" : "CHECK", unit: null, cite: [CITE_ESC_MANUAL] },
    ];

    return { values, steps, issues, detail: r };
  },
});

// ── Registered LINT_RULE_POINT: E&SC Compliance ──────────────────────────────

const ESC_CACHE = new WeakMap<ModelState["elements"], EscEvaluationResult>();

function cachedEsc(model: ModelState): EscEvaluationResult {
  const hit = ESC_CACHE.get(model.elements);
  if (hit) return hit;
  const res = evaluateEscPlan(model);
  ESC_CACHE.set(model.elements, res);
  return res;
}

const ESC_READS = ["zone", "part", "civil.feature_line", "construction_stage"] as const;

export const ESC_LINT_RULES: readonly RuleDef[] = [
  {
    id: "civil.esc_inlet_protection_missing",
    version: 1,
    pack: CIVIL_PACK_ID,
    severity: "error",
    title: "Storm inlet inside Limit of Disturbance (LOD) lacks inlet protection (IP)",
    scope: "element",
    kinds: ["part"],
    reads: ESC_READS,
    run(ctx: RuleContext, el: BimElement) {
      if (el.kind !== "part" || el.classId !== CIVIL_CLASS.stormInlet) return;
      const res = cachedEsc(ctx.model);
      const miss = res.missingInletProtections.find((m) => m.inletId === el.id);
      if (!miss) return;
      ctx.emit({
        rule: "civil.esc_inlet_protection_missing",
        severity: "error",
        elementIds: [el.id, miss.lodId],
        at: { level: ctx.levelNameOf(el), x_ft: round(el.position.x / MM_PER_FT, 1), y_ft: round(el.position.y / MM_PER_FT, 1), z_ft: 0 },
        message: `Storm inlet ${miss.inletName} sits inside LOD ${miss.lodId} with no inlet protection (IP) BMP placed.`.slice(0, 160),
        fix: { tool: "bim_run_script", hint: "Place a civil.esc_inlet_protection BMP part at the storm inlet coordinates in Phase 1." },
      });
    },
  },
  {
    id: "civil.esc_perimeter_control_missing",
    version: 1,
    pack: CIVIL_PACK_ID,
    severity: "error",
    title: "Disturbed area (LOD) exceeds threshold with no perimeter sediment control",
    scope: "element",
    kinds: ["zone"],
    reads: ESC_READS,
    run(ctx: RuleContext, el: BimElement) {
      if (el.kind !== "zone" || !isZoneOfCivilClass(el, SITE_LAYOUT_CLASS.escLod)) return;
      const res = cachedEsc(ctx.model);
      if (!res.perimeterControlDeficit) return;
      const out = zoneOutlineOf(el);
      const c = out ? polygonCentroid(out) : { x: 0, y: 0 };
      ctx.emit({
        rule: "civil.esc_perimeter_control_missing",
        severity: "error",
        elementIds: [el.id],
        at: { level: ctx.levelNameOf(el), x_ft: round(c.x / MM_PER_FT, 1), y_ft: round(c.y / MM_PER_FT, 1), z_ft: 0 },
        message: `LOD "${el.name}" (${res.lodAreaSqFt.toLocaleString()} ft²) has no perimeter silt fence (SF/SSF) or diversion dike (DD).`.slice(0, 160),
        fix: { tool: "bim_run_script", hint: "Add a civil.feature_line with role 'silt_fence', 'super_silt_fence', or 'diversion_dike' along downgradient LOD." },
      });
    },
  },
];
