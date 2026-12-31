// SPDX-License-Identifier: Apache-2.0
import { coatingQuantities, type CoatingProduct } from "@permitzip/bim-kernel";
import { defineCalc, type RegisteredCalc } from "@permitzip/bim-pack/runtime";
import { measure, qty, to } from "@permitzip/bim-units";
import { z } from "zod";
import { RESIDENTIAL_PACK_ID } from "../ids";
import { round2 } from "../shared";
import { CEILING_FINISHES, INTERIOR_CALC_ID } from "./parameters";


export const DRYWALL_SHEET_SIZES = ["4x8", "4x10", "4x12"] as const;
export type DrywallSheetSize = (typeof DRYWALL_SHEET_SIZES)[number];

export const SHEET_AREA_FT2: Readonly<Record<DrywallSheetSize, number>> = {
  "4x8": 32,
  "4x10": 40,
  "4x12": 48,
};

const M2_PER_FT2 = to(qty("area", 1, "ft2"), "m2");
const M3_PER_GAL = to(qty("volume", 1, "gal"), "m3");

export const drywallAndPaintOrderInput = z.strictObject({
  wall_net_area_ft2: z.number().min(0),
  ceiling_area_ft2: z.number().min(0).default(0),
  ceiling_finish: z.enum(CEILING_FINISHES).default("drywall"),
  ceiling_slope_factor: z.number().min(1).default(1),
  sheet_size: z.enum(DRYWALL_SHEET_SIZES).default("4x8"),
  waste_pct: z.number().min(0).max(50).default(10),
  paint_waste_pct: z.number().min(0).max(50).default(0),
  tape_ft_per_100_ft2: z.number().positive().default(37),
  tape_roll_length_ft: z.number().positive().default(250),
  compound_gal_per_1000_ft2: z.number().positive().default(10),
  compound_pail_gal: z.number().positive().default(4.5),
  paint_coats_primer: z.number().int().min(0).default(1),
  paint_coats_finish: z.number().int().min(0).default(2),
  paint_coverage_ft2_per_gal: z.number().positive().default(350),
  trim_enamel_area_ft2: z.number().min(0).default(0),
  trim_coats_finish: z.number().int().min(0).default(2),
  trim_coverage_ft2_per_gal: z.number().positive().default(350),
  include_ceiling_paint: z.boolean().default(true),
});

export type DrywallAndPaintOrderInput = z.output<typeof drywallAndPaintOrderInput>;

export interface DrywallAndPaintOrderResult {
  readonly wallNetAreaFt2: number;
  readonly ceilingFlatAreaFt2: number;
  readonly ceilingEffectiveAreaFt2: number;
  readonly drywallCeilingAreaFt2: number;
  readonly drywallRawAreaFt2: number;
  readonly drywallOrderAreaFt2: number;
  readonly sheetAreaFt2: number;
  readonly drywallSheets: number;
  readonly tongueAndGrooveRawAreaFt2: number;
  readonly tongueAndGrooveOrderAreaFt2: number;
  readonly tapeLf: number;
  readonly tapeRolls: number;
  readonly compoundGal: number;
  readonly compoundPails: number;
  readonly primerGallonsExact: number;
  readonly primerGallonsOrder: number;
  readonly wallFinishGallonsExact: number;
  readonly wallFinishGallonsOrder: number;
  readonly ceilingFinishGallonsExact: number;
  readonly ceilingFinishGallonsOrder: number;
  readonly trimEnamelGallonsExact: number;
  readonly trimEnamelGallonsOrder: number;
}

const ceilSafe = (n: number): number => (n > 0 ? Math.ceil(n - 1e-9) : 0);

function paintGallons(
  label: string,
  areaFt2: number,
  coats: number,
  coverageFt2PerGal: number,
  wastePct: number,
): { readonly exact: number; readonly order: number } {
  if (areaFt2 <= 0 || coats <= 0) return { exact: 0, order: 0 };
  const product: CoatingProduct = {
    product: label,
    areas: [{ label, area: measure("area", areaFt2 * M2_PER_FT2, "m2") }],
    coats,
    coverage: {
      area: measure("area", coverageFt2PerGal * M2_PER_FT2, "m2"),
      volume: measure("volume", M3_PER_GAL, "m3"),
    },
    waste: measure("ratio", wastePct / 100, "1"),
    containerVolume: measure("volume", M3_PER_GAL, "m3"),
  };
  const [res] = coatingQuantities([product]);
  if (!res) return { exact: 0, order: 0 };
  return {
    exact: to(qty("volume", res.requiredVolume.value, "m3"), "gal"),
    order: res.containers?.count ?? 0,
  };
}

/**
 * Pure drywall, vaulted ceiling, tape/compound, and coating order helper shared
 * by the `residential.drywall_and_paint_order` calc and live room takeoff read.
 * Reuses `@permitzip/bim-kernel` `coatingQuantities` for paint volumes.
 */
export function computeDrywallAndPaintOrder(
  input: DrywallAndPaintOrderInput,
  customSheetAreaFt2?: number,
): DrywallAndPaintOrderResult {
  const ceilingEffectiveAreaFt2 = input.ceiling_area_ft2 * input.ceiling_slope_factor;
  const drywallCeilingAreaFt2 = input.ceiling_finish === "drywall" ? ceilingEffectiveAreaFt2 : 0;
  const tongueAndGrooveRawAreaFt2 = input.ceiling_finish === "tongue_and_groove" ? ceilingEffectiveAreaFt2 : 0;
  const tongueAndGrooveOrderAreaFt2 = tongueAndGrooveRawAreaFt2 * (1 + input.waste_pct / 100);

  const drywallRawAreaFt2 = input.wall_net_area_ft2 + drywallCeilingAreaFt2;
  const drywallOrderAreaFt2 = drywallRawAreaFt2 * (1 + input.waste_pct / 100);
  const sheetAreaFt2 =
    customSheetAreaFt2 !== undefined && customSheetAreaFt2 > 0
      ? customSheetAreaFt2
      : SHEET_AREA_FT2[input.sheet_size];
  const drywallSheets = drywallRawAreaFt2 > 0 ? ceilSafe(drywallOrderAreaFt2 / sheetAreaFt2) : 0;

  const tapeLf = (drywallRawAreaFt2 / 100) * input.tape_ft_per_100_ft2;
  const tapeRolls = ceilSafe(tapeLf / input.tape_roll_length_ft);
  const compoundGal = (drywallRawAreaFt2 / 1000) * input.compound_gal_per_1000_ft2;
  const compoundPails = ceilSafe(compoundGal / input.compound_pail_gal);

  const paintedCeilingFt2 = input.include_ceiling_paint ? drywallCeilingAreaFt2 : 0;
  const primer = paintGallons(
    "Interior primer",
    input.wall_net_area_ft2 + paintedCeilingFt2,
    input.paint_coats_primer,
    input.paint_coverage_ft2_per_gal,
    input.paint_waste_pct,
  );
  const wallFinish = paintGallons(
    "Wall finish paint",
    input.wall_net_area_ft2,
    input.paint_coats_finish,
    input.paint_coverage_ft2_per_gal,
    input.paint_waste_pct,
  );
  const ceilingFinish = paintGallons(
    "Ceiling finish paint",
    paintedCeilingFt2,
    input.paint_coats_finish,
    input.paint_coverage_ft2_per_gal,
    input.paint_waste_pct,
  );
  const trimEnamel = paintGallons(
    "Trim enamel",
    input.trim_enamel_area_ft2,
    input.trim_coats_finish,
    input.trim_coverage_ft2_per_gal,
    input.paint_waste_pct,
  );

  return {
    wallNetAreaFt2: input.wall_net_area_ft2,
    ceilingFlatAreaFt2: input.ceiling_area_ft2,
    ceilingEffectiveAreaFt2,
    drywallCeilingAreaFt2,
    drywallRawAreaFt2,
    drywallOrderAreaFt2,
    sheetAreaFt2,
    drywallSheets,
    tongueAndGrooveRawAreaFt2,
    tongueAndGrooveOrderAreaFt2,
    tapeLf,
    tapeRolls,
    compoundGal,
    compoundPails,
    primerGallonsExact: primer.exact,
    primerGallonsOrder: primer.order,
    wallFinishGallonsExact: wallFinish.exact,
    wallFinishGallonsOrder: wallFinish.order,
    ceilingFinishGallonsExact: ceilingFinish.exact,
    ceilingFinishGallonsOrder: ceilingFinish.order,
    trimEnamelGallonsExact: trimEnamel.exact,
    trimEnamelGallonsOrder: trimEnamel.order,
  };
}

export const DRYWALL_AND_PAINT_EXAMPLE: z.input<typeof drywallAndPaintOrderInput> = {
  wall_net_area_ft2: 480,
  ceiling_area_ft2: 200,
  ceiling_finish: "drywall",
  ceiling_slope_factor: 1,
  sheet_size: "4x8",
  waste_pct: 10,
  paint_waste_pct: 0,
  paint_coats_primer: 1,
  paint_coats_finish: 2,
  paint_coverage_ft2_per_gal: 350,
  trim_enamel_area_ft2: 70,
  trim_coats_finish: 2,
  trim_coverage_ft2_per_gal: 350,
};

export const DRYWALL_AND_PAINT_ORDER_CALC: RegisteredCalc = defineCalc({
  id: INTERIOR_CALC_ID,
  version: "1.0.0",
  domain: RESIDENTIAL_PACK_ID,
  title: "Drywall, tape, joint compound & interior paint order",
  summary:
    "Turns net wall area, flat or sloped ceiling area, sheet size (4x8, 4x10, 4x12), waste allowance, and stated coating coverage into drywall sheets, tape rolls, compound pails, primer gallons, and finish paint gallons. Default tape, compound, and coverage rates are screening assumptions; verify product data sheets for permit/bid work.",
  codeFamily: null,
  needsModel: false,
  input: drywallAndPaintOrderInput,
  example: DRYWALL_AND_PAINT_EXAMPLE,
  run(raw) {
    const input = drywallAndPaintOrderInput.parse(raw);
    const out = computeDrywallAndPaintOrder(input);
    const methodCite = {
      source: "method" as const,
      code: "MutinyBIM residential interiors",
      edition: null,
      clause: "drywall & coating order",
      detail: "Sheet counts with explicit waste %; paint volumes computed via @permitzip/bim-kernel coatingQuantities. Default tape/compound/coverage values are editable screening assumptions.",
      text: "Drywall sheets, joint consumables, and coatingQuantities-backed paint gallons",
    };

    return {
      values: [
        { key: "drywall_area", label: "Net drywall area", value: round2(out.drywallRawAreaFt2), unit: "ft2" as const, cite: [methodCite] },
        { key: "drywall_sheets", label: `Drywall sheets (${input.sheet_size})`, value: out.drywallSheets, unit: "ea" as const, cite: [methodCite] },
        { key: "tg_ceiling_order_area", label: "T&G ceiling order area", value: round2(out.tongueAndGrooveOrderAreaFt2), unit: "ft2" as const, cite: [methodCite] },
        { key: "tape_rolls", label: "Joint tape rolls", value: out.tapeRolls, unit: "ea" as const, cite: [methodCite] },
        { key: "compound_pails", label: "Joint compound pails", value: out.compoundPails, unit: "ea" as const, cite: [methodCite] },
        { key: "primer_gal", label: "Primer gallons (order)", value: out.primerGallonsOrder, unit: "gal" as const, cite: [methodCite] },
        { key: "wall_paint_gal", label: "Wall finish paint gallons (order)", value: out.wallFinishGallonsOrder, unit: "gal" as const, cite: [methodCite] },
        { key: "ceiling_paint_gal", label: "Ceiling finish paint gallons (order)", value: out.ceilingFinishGallonsOrder, unit: "gal" as const, cite: [methodCite] },
        { key: "trim_enamel_gal", label: "Trim enamel gallons (order)", value: out.trimEnamelGallonsOrder, unit: "gal" as const, cite: [methodCite] },
      ],
      steps: [
        {
          label: "Surface areas",
          detail: `Walls ${round2(out.wallNetAreaFt2)} ft²; ceiling flat ${round2(out.ceilingFlatAreaFt2)} ft² × slope ${input.ceiling_slope_factor.toFixed(4)} = ${round2(out.ceilingEffectiveAreaFt2)} ft² (${input.ceiling_finish}).`,
          cite: [methodCite],
        },
        {
          label: "Drywall & finishing",
          detail: `${round2(out.drywallRawAreaFt2)} ft² raw × ${1 + input.waste_pct / 100} waste = ${round2(out.drywallOrderAreaFt2)} ft² → ${out.drywallSheets} sheets (${input.sheet_size}); ${round2(out.tapeLf)} ft tape (${out.tapeRolls} rolls); ${round2(out.compoundGal)} gal compound (${out.compoundPails} pails).`,
          cite: [methodCite],
        },
        {
          label: "Paint & primer",
          detail: `Primer ${out.primerGallonsExact.toFixed(2)} gal (${out.primerGallonsOrder} ordered); wall finish ${out.wallFinishGallonsExact.toFixed(2)} gal (${out.wallFinishGallonsOrder} ordered); ceiling finish ${out.ceilingFinishGallonsExact.toFixed(2)} gal (${out.ceilingFinishGallonsOrder} ordered); trim enamel ${out.trimEnamelGallonsExact.toFixed(2)} gal (${out.trimEnamelGallonsOrder} ordered).`,
          cite: [methodCite],
        },
      ],
      issues: [],
      detail: out,
    };
  },
});

export const INTERIOR_CALCS: readonly RegisteredCalc[] = [DRYWALL_AND_PAINT_ORDER_CALC];
