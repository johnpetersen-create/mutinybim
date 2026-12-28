import { z } from "zod";
import {
  elementsOfKind,
  outlineAreaMm2,
  unitSystemOf,
  type BimElement,
  type ModelState,
  type PartInstance,
  type Zone,
} from "@permitzip/bim-kernel";
import { defineCalc, type CalcOutput, type CalcValue, type RuleContext, type RuleDef } from "@permitzip/bim-pack/runtime";
import { CIVIL_PACK_ID } from "./ids";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM, standardPlantCategory } from "./site-layout";
import { isZoneOfCivilClass, pointInPolygon, polygonCentroid, polygonPerimeterFt, zoneOutlineOf } from "./site-zoning";

import { type CivilCitation as Citation } from "./citations";
import { plantSizeText } from "./units-text";
type CalcStep = NonNullable<CalcOutput<unknown>["steps"]>[number];
type CalcIssue = NonNullable<CalcOutput<unknown>["issues"]>[number];
const round = (n: number, d = 2): number => {
  const f = 10 ** d;
  return Math.round(n * f) / f;
};

/**
 * Site Landscaping & Buffer Compliance engine + Plant Schedule data (Issue #318).
 *
 * Tracks plant/tree placements (`civil.plant`) and landscape beds
 * (`civil.landscape_bed`: `interior_parking`, `peripheral_parking`,
 * `street_buffer`, `foundation`) to compute:
 * - Live Plant Schedule grouped by species & install size,
 * - Interior parking lot landscaping % vs. paved parking area,
 * - Peripheral parking / street-buffer tree count per linear foot of abutting perimeter.
 */

const MM_PER_FT = 304.8;
const SQMM_PER_SQFT = MM_PER_FT * MM_PER_FT;

const CITE_LANDSCAPE_ORD: Citation = {
  source: "design_criteria",
  code: "Local Landscaping & Tree Canopy Ordinance",
  edition: null,
  clause: "Interior Parking Lot Area (%) & Peripheral Buffer Tree Spacing",
  text: "Local Landscaping Ordinance — minimum interior parking landscape % (default 10%) and peripheral buffer trees (default 1 tree / 35 LF) (check against the local ordinance)",
};

function numVal(values: Readonly<Record<string, unknown>> | undefined, key: string): number | null {
  const v = values?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function strVal(values: Readonly<Record<string, unknown>> | undefined, key: string): string | null {
  const v = values?.[key];
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/** What a plant that states no name or container prints: neither is guessed from its symbol. */
const NOT_GIVEN = "Not given";

export interface PlantScheduleEntry {
  readonly key: string;
  readonly botanicalName: string;
  readonly commonName: string;
  readonly category: string;
  readonly sizeLabel: string;
  readonly caliperIn: number | null;
  readonly heightFt: number | null;
  readonly container: string;
  readonly quantity: number;
  readonly elementIds: readonly string[];
}

export interface LandscapeComplianceOptions {
  /** Minimum interior parking landscape bed area as % of total parking/drive pavement (default 10%). */
  readonly minInteriorPct?: number;
  /** Maximum linear feet of peripheral parking perimeter per tree (default 35 ft/tree). */
  readonly maxPeripheralLfPerTree?: number;
  /** Optional explicit abutting peripheral length in LF (defaults to perimeter of parking bays). */
  readonly peripheralPerimeterLf?: number;
}

export interface LandscapeComplianceResult {
  readonly parkingPavedAreaSqFt: number;
  readonly interiorBedAreaSqFt: number;
  readonly peripheralBedAreaSqFt: number;
  readonly bufferBedAreaSqFt: number;
  readonly totalLandscapeBedSqFt: number;
  readonly interiorPct: number;
  readonly minInteriorPct: number;
  readonly passInteriorArea: boolean;

  readonly peripheralPerimeterLf: number;
  readonly maxPeripheralLfPerTree: number;
  readonly requiredPeripheralTrees: number;
  readonly providedPeripheralTrees: number;
  readonly providedInteriorTrees: number;
  readonly totalTrees: number;
  readonly totalShrubs: number;
  readonly passPeripheralTrees: boolean;

  readonly plantSchedule: readonly PlantScheduleEntry[];
  readonly pass: boolean;
}

function isTreeCategory(category: string): boolean {
  return category === "shade_tree" || category === "ornamental_tree" || category === "evergreen_tree";
}

export function evaluateLandscaping(
  model: Pick<ModelState, "elements"> & { readonly settings?: ModelState["settings"] },
  options: LandscapeComplianceOptions = {},
): LandscapeComplianceResult {
  const zones = [...elementsOfKind(model.elements, "zone")] as Zone[];
  const parts = [...elementsOfKind(model.elements, "part")] as PartInstance[];
  const units = unitSystemOf(model);

  const minInteriorPct = options.minInteriorPct ?? 10;
  const maxPeripheralLfPerTree = options.maxPeripheralLfPerTree ?? 35;

  // Paved parking + parking-lot drive area & parking perimeter
  let parkingPavedAreaSqFt = 0;
  let derivedPerimeterLf = 0;
  for (const z of zones) {
    const out = zoneOutlineOf(z);
    if (!out) continue;
    if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.parkingBay)) {
      parkingPavedAreaSqFt += outlineAreaMm2(out) / SQMM_PER_SQFT;
      derivedPerimeterLf += polygonPerimeterFt(out);
    } else if (isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.pavementArea)) {
      const role = strVal(z.values, SITE_LAYOUT_PARAM.pavementRole);
      if (role === "parking_lot" || role === "drive_aisle") {
        parkingPavedAreaSqFt += outlineAreaMm2(out) / SQMM_PER_SQFT;
      }
    }
  }

  // Landscape beds by role
  const beds: { readonly zone: Zone; readonly role: string; readonly outline: readonly { readonly x: number; readonly y: number }[]; readonly areaSqFt: number }[] = [];
  let interiorBedAreaSqFt = 0;
  let peripheralBedAreaSqFt = 0;
  let bufferBedAreaSqFt = 0;
  let totalLandscapeBedSqFt = 0;

  for (const z of zones) {
    if (!isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.landscapeBed)) continue;
    const out = zoneOutlineOf(z);
    if (!out) continue;
    const sf = outlineAreaMm2(out) / SQMM_PER_SQFT;
    const role = strVal(z.values, SITE_LAYOUT_PARAM.landscapeRole) ?? "general";
    beds.push({ zone: z, role, outline: out, areaSqFt: sf });
    totalLandscapeBedSqFt += sf;
    if (role === "interior_parking") interiorBedAreaSqFt += sf;
    else if (role === "peripheral_parking") peripheralBedAreaSqFt += sf;
    else if (role === "street_buffer") bufferBedAreaSqFt += sf;
  }

  // Plants & Plant Schedule aggregation (recognize both explicit civil.plant class and standard civil plant part types)
  const plantParts = parts.filter((p) => p.classId === SITE_LAYOUT_CLASS.plant || standardPlantCategory(p.typeId) !== null);
  const grouped = new Map<
    string,
    {
      botanicalName: string;
      commonName: string;
      category: string;
      sizeLabel: string;
      caliperIn: number | null;
      heightFt: number | null;
      container: string;
      quantity: number;
      elementIds: string[];
    }
  >();

  let providedInteriorTrees = 0;
  let providedPeripheralTrees = 0;
  let totalTrees = 0;
  let totalShrubs = 0;

  for (const plant of plantParts) {
    const botanicalName = strVal(plant.values, SITE_LAYOUT_PARAM.botanicalName) ?? NOT_GIVEN;
    const commonName = strVal(plant.values, SITE_LAYOUT_PARAM.commonName) ?? (plant.mark?.trim() || NOT_GIVEN);
    const defaultCategory = standardPlantCategory(plant.typeId) ?? "shade_tree";
    const category = strVal(plant.values, SITE_LAYOUT_PARAM.plantCategory) ?? defaultCategory;
    const caliperIn = numVal(plant.values, SITE_LAYOUT_PARAM.plantCaliperIn);
    const heightFt = numVal(plant.values, SITE_LAYOUT_PARAM.plantHeightFt);
    const container = strVal(plant.values, SITE_LAYOUT_PARAM.plantContainer) ?? NOT_GIVEN;
    const qty = Math.max(1, Math.round(numVal(plant.values, SITE_LAYOUT_PARAM.plantQuantity) ?? 1));

    const sizeLabel = plantSizeText(caliperIn, heightFt, container, units);

    const key = `${botanicalName}|${category}|${sizeLabel}|${container}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.quantity += qty;
      existing.elementIds.push(plant.id);
    } else {
      grouped.set(key, {
        botanicalName,
        commonName,
        category,
        sizeLabel,
        caliperIn,
        heightFt,
        container,
        quantity: qty,
        elementIds: [plant.id],
      });
    }

    // Determine role (explicit param first, else containing landscape bed)
    let role = strVal(plant.values, SITE_LAYOUT_PARAM.landscapeRole);
    if (!role) {
      const hostBed = beds.find((b) => pointInPolygon(plant.position, b.outline));
      role = hostBed?.role ?? "general";
    }

    if (isTreeCategory(category)) {
      totalTrees += qty;
      if (role === "interior_parking") providedInteriorTrees += qty;
      else if (role === "peripheral_parking" || role === "street_buffer") providedPeripheralTrees += qty;
    } else {
      totalShrubs += qty;
    }
  }

  const interiorPct = parkingPavedAreaSqFt > 0 ? (interiorBedAreaSqFt / parkingPavedAreaSqFt) * 100 : 100;
  const peripheralPerimeterLf = options.peripheralPerimeterLf ?? derivedPerimeterLf;
  const requiredPeripheralTrees =
    peripheralPerimeterLf > 0 ? Math.ceil(peripheralPerimeterLf / maxPeripheralLfPerTree) : 0;

  const passInteriorArea = parkingPavedAreaSqFt === 0 || interiorPct >= minInteriorPct - 1e-6;
  const passPeripheralTrees = requiredPeripheralTrees === 0 || providedPeripheralTrees >= requiredPeripheralTrees;

  const plantSchedule: PlantScheduleEntry[] = [...grouped.entries()]
    .map(([key, row]) => ({ key, ...row }))
    .sort((a, b) => a.category.localeCompare(b.category) || a.botanicalName.localeCompare(b.botanicalName));

  return {
    parkingPavedAreaSqFt: round(parkingPavedAreaSqFt, 1),
    interiorBedAreaSqFt: round(interiorBedAreaSqFt, 1),
    peripheralBedAreaSqFt: round(peripheralBedAreaSqFt, 1),
    bufferBedAreaSqFt: round(bufferBedAreaSqFt, 1),
    totalLandscapeBedSqFt: round(totalLandscapeBedSqFt, 1),
    interiorPct: round(interiorPct, 1),
    minInteriorPct,
    passInteriorArea,
    peripheralPerimeterLf: round(peripheralPerimeterLf, 1),
    maxPeripheralLfPerTree,
    requiredPeripheralTrees,
    providedPeripheralTrees,
    providedInteriorTrees,
    totalTrees,
    totalShrubs,
    passPeripheralTrees,
    plantSchedule,
    pass: passInteriorArea && passPeripheralTrees,
  };
}

// ── Registered CALC_POINT: civil.landscape_compliance ────────────────────────

export const landscapeComplianceInput = z
  .object({
    minInteriorPct: z.number().finite().min(0).max(100).default(10).describe("Minimum interior parking landscape area % (default 10%)."),
    maxPeripheralLfPerTree: z.number().finite().positive().default(35).describe("Maximum abutting parking perimeter LF per peripheral tree (default 35 ft)."),
    peripheralPerimeterLf: z.number().finite().min(0).optional().describe("Optional explicit abutting parking perimeter length in LF."),
  })
  .strict();

export const LANDSCAPE_COMPLIANCE_CALC = defineCalc({
  id: "civil.landscape_compliance",
  version: "1.0.0",
  domain: "civil",
  title: "Site landscaping & buffer compliance + live plant schedule",
  summary:
    "Computes interior parking landscape area %, peripheral parking / street-buffer tree count vs. abutting perimeter LF, and a live species-grouped Plant Schedule from model landscape beds and plant placements. Preliminary: check it against the local ordinance.",
  codeFamily: null,
  needsModel: true,
  input: landscapeComplianceInput,
  example: { minInteriorPct: 10, maxPeripheralLfPerTree: 35 },
  run: (input, ctx) => {
    if (!ctx.model) throw new Error("civil.landscape_compliance requires an open model");
    const r = evaluateLandscaping(ctx.model, {
      minInteriorPct: input.minInteriorPct,
      maxPeripheralLfPerTree: input.maxPeripheralLfPerTree,
      ...(input.peripheralPerimeterLf !== undefined ? { peripheralPerimeterLf: input.peripheralPerimeterLf } : {}),
    });

    const issues: CalcIssue[] = [];
    if (!r.passInteriorArea) {
      issues.push({
        severity: "warning",
        message: `Interior parking landscaping is ${r.interiorPct}% (${r.interiorBedAreaSqFt} ft² / ${r.parkingPavedAreaSqFt} ft²), below minimum ${r.minInteriorPct}%.`,
        cite: [CITE_LANDSCAPE_ORD],
      });
    }
    if (!r.passPeripheralTrees) {
      issues.push({
        severity: "warning",
        message: `Peripheral/buffer trees provided (${r.providedPeripheralTrees}) is below required (${r.requiredPeripheralTrees} for ${r.peripheralPerimeterLf} LF @ 1/${r.maxPeripheralLfPerTree} LF).`,
        cite: [CITE_LANDSCAPE_ORD],
      });
    }

    const steps: CalcStep[] = [
      {
        label: "Interior parking lot landscaping",
        detail: `${r.interiorBedAreaSqFt.toLocaleString()} ft² interior beds / ${r.parkingPavedAreaSqFt.toLocaleString()} ft² paved parking = ${r.interiorPct}% (min ${r.minInteriorPct}%) — ${r.passInteriorArea ? "PASS" : "CHECK"}.`,
        cite: [CITE_LANDSCAPE_ORD],
      },
      {
        label: "Peripheral parking & buffer trees",
        detail: `${r.providedPeripheralTrees} peripheral/buffer trees provided vs. ${r.requiredPeripheralTrees} required (${r.peripheralPerimeterLf} LF @ 1 tree / ${r.maxPeripheralLfPerTree} LF) — ${r.passPeripheralTrees ? "PASS" : "CHECK"}.`,
        cite: [CITE_LANDSCAPE_ORD],
      },
      {
        label: "Plant Schedule summary",
        detail: `${r.plantSchedule.length} species group(s): ${r.totalTrees} total tree(s), ${r.totalShrubs} shrub(s).`,
        cite: [CITE_LANDSCAPE_ORD],
      },
    ];

    issues.push({
      severity: "info",
      message: "Preliminary: plant hardiness, sight-distance triangles and local tree canopy credits are not checked here.",
      cite: [CITE_LANDSCAPE_ORD],
    });

    const values: CalcValue[] = [
      { key: "interior_landscape_pct", label: "Interior parking landscape %", value: r.interiorPct, unit: "%", cite: [CITE_LANDSCAPE_ORD] },
      { key: "interior_bed_ft2", label: "Interior landscape bed area", value: r.interiorBedAreaSqFt, unit: "ft2", cite: [CITE_LANDSCAPE_ORD] },
      { key: "peripheral_trees_provided", label: "Peripheral/buffer trees provided", value: r.providedPeripheralTrees, unit: "ea", cite: [CITE_LANDSCAPE_ORD] },
      { key: "peripheral_trees_required", label: "Peripheral/buffer trees required", value: r.requiredPeripheralTrees, unit: "ea", cite: [CITE_LANDSCAPE_ORD] },
      { key: "total_trees", label: "Total trees", value: r.totalTrees, unit: "ea", cite: [CITE_LANDSCAPE_ORD] },
      { key: "total_shrubs", label: "Total shrubs", value: r.totalShrubs, unit: "ea", cite: [CITE_LANDSCAPE_ORD] },
      { key: "status", label: "Landscape compliance status", value: r.pass ? "PASS" : "CHECK", unit: null, cite: [CITE_LANDSCAPE_ORD] },
    ];

    return { values, steps, issues, detail: r };
  },
});

// ── Registered LINT_RULE_POINT: Landscape Compliance ─────────────────────────

const LANDSCAPE_CACHE = new WeakMap<ModelState["elements"], LandscapeComplianceResult>();

function cachedLandscaping(model: ModelState): LandscapeComplianceResult {
  const hit = LANDSCAPE_CACHE.get(model.elements);
  if (hit) return hit;
  const res = evaluateLandscaping(model);
  LANDSCAPE_CACHE.set(model.elements, res);
  return res;
}

const LANDSCAPE_READS = ["zone", "part"] as const;

export const LANDSCAPE_LINT_RULES: readonly RuleDef[] = [
  {
    id: "civil.landscape_compliance",
    version: 1,
    pack: CIVIL_PACK_ID,
    severity: "warning",
    title: "Site parking lot landscaping area or peripheral buffer tree count below ordinance minimum",
    scope: "element",
    kinds: ["zone"],
    reads: LANDSCAPE_READS,
    run(ctx: RuleContext, el: BimElement) {
      if (el.kind !== "zone" || !isZoneOfCivilClass(el, SITE_LAYOUT_CLASS.parcel)) return;
      const res = cachedLandscaping(ctx.model);
      // Only fire when parking + at least one landscape bed or plant is authored on the site
      if (res.parkingPavedAreaSqFt <= 0 || (res.totalLandscapeBedSqFt <= 0 && res.totalTrees <= 0)) return;
      if (res.pass) return;
      const reasons: string[] = [];
      if (!res.passInteriorArea) reasons.push(`interior ${res.interiorPct}% < ${res.minInteriorPct}%`);
      if (!res.passPeripheralTrees) reasons.push(`peripheral trees ${res.providedPeripheralTrees}/${res.requiredPeripheralTrees}`);
      const out = zoneOutlineOf(el);
      const c = out ? polygonCentroid(out) : { x: 0, y: 0 };
      ctx.emit({
        rule: "civil.landscape_compliance",
        severity: "warning",
        elementIds: [el.id],
        at: { level: ctx.levelNameOf(el), x_ft: round(c.x / MM_PER_FT, 1), y_ft: round(c.y / MM_PER_FT, 1), z_ft: 0 },
        message: `Landscaping compliance shortfall: ${reasons.join("; ")}.`.slice(0, 160),
        fix: { tool: "bim_run_script", hint: "Add interior_parking landscape beds or peripheral_parking/street_buffer civil.plant trees." },
      });
    },
  },
];
