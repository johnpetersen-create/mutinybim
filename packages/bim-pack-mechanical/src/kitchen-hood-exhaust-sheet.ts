// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import type {
  CalcSheetBuildRequest,
  CalcSheetInput,
  CalcSheetSpec,
  CalcSheetStep,
  CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { KITCHEN_HOOD_EXHAUST_SHEET_ID } from "./kitchen-hood-exhaust-id";
import {
  kitchenHoodExhaustInputSchema,
  solveKitchenHoodExhaust,
  type KitchenHoodExhaustInput,
  type KitchenHoodExhaustResult,
} from "./kitchen-hood-exhaust";

/**
 * Live calculation sheet block for `mech.kitchen_hood_exhaust` (IMC 2021
 * §506–§508 / NFPA 96 / ASHRAE Applications Ch. 34 commercial kitchen exhaust
 * hood, grease duct sizing, and makeup air balance), contributed to
 * `CALC_SHEET_POINT`.
 *
 * Reads nothing from the model: its flat options carry every scalar hood,
 * grease duct, and makeup air input. Validates and solves through the exact
 * same schema and solver as `CALC_POINT` so script and sheet outputs cannot
 * diverge.
 */

export const KITCHEN_HOOD_EXHAUST_OPTION_KEYS = [
  "hood_name",
  "basis",
  "hood_type",
  "duty_category",
  "hood_length_ft",
  "hood_depth_ft",
  "side_panels",
  "listed_exhaust_cfm_per_ft",
  "provided_exhaust_cfm",
  "provided_duct_width_in",
  "provided_duct_height_in",
  "provided_duct_dia_in",
  "makeup_air_pct",
  "transfer_air_cfm",
  "direct_mua_cfm",
  "kitchen_space_temp_f",
  "mua_supply_temp_f",
  "outdoor_winter_db_f",
  "outdoor_summer_db_f",
] as const;

const KNOWN_OPTIONS = new Set<string>([
  ...KITCHEN_HOOD_EXHAUST_OPTION_KEYS,
  "mark",
  "useBuiltinFallback",
]);

function roundTo(v: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

function fmt(v: number, digits = 2): string {
  return roundTo(v, digits).toLocaleString("en-US", { maximumFractionDigits: digits });
}

function cleanText(s: string): string {
  return s.replace(/\s+/g, " ").replace(/\|/g, "/").trim();
}

/**
 * Build flat `CalcBlockSpec` options for `mech.kitchen_hood_exhaust`.
 */
export function kitchenHoodExhaustSheetOptions(
  inputs: KitchenHoodExhaustInput,
  mark?: string,
): Record<string, string | number | boolean> {
  return {
    hood_type: inputs.hood_type,
    duty_category: inputs.duty_category,
    hood_length_ft: inputs.hood_length_ft,
    hood_depth_ft: inputs.hood_depth_ft,
    ...(inputs.hood_name !== undefined ? { hood_name: inputs.hood_name } : {}),
    ...(inputs.basis !== undefined ? { basis: inputs.basis } : {}),
    ...(inputs.side_panels !== undefined ? { side_panels: inputs.side_panels } : {}),
    ...(inputs.listed_exhaust_cfm_per_ft !== undefined ? { listed_exhaust_cfm_per_ft: inputs.listed_exhaust_cfm_per_ft } : {}),
    ...(inputs.provided_exhaust_cfm !== undefined ? { provided_exhaust_cfm: inputs.provided_exhaust_cfm } : {}),
    ...(inputs.provided_duct_width_in !== undefined ? { provided_duct_width_in: inputs.provided_duct_width_in } : {}),
    ...(inputs.provided_duct_height_in !== undefined ? { provided_duct_height_in: inputs.provided_duct_height_in } : {}),
    ...(inputs.provided_duct_dia_in !== undefined ? { provided_duct_dia_in: inputs.provided_duct_dia_in } : {}),
    ...(inputs.makeup_air_pct !== undefined ? { makeup_air_pct: inputs.makeup_air_pct } : {}),
    ...(inputs.transfer_air_cfm !== undefined ? { transfer_air_cfm: inputs.transfer_air_cfm } : {}),
    ...(inputs.direct_mua_cfm !== undefined ? { direct_mua_cfm: inputs.direct_mua_cfm } : {}),
    ...(inputs.kitchen_space_temp_f !== undefined ? { kitchen_space_temp_f: inputs.kitchen_space_temp_f } : {}),
    ...(inputs.mua_supply_temp_f !== undefined ? { mua_supply_temp_f: inputs.mua_supply_temp_f } : {}),
    ...(inputs.outdoor_winter_db_f !== undefined ? { outdoor_winter_db_f: inputs.outdoor_winter_db_f } : {}),
    ...(inputs.outdoor_summer_db_f !== undefined ? { outdoor_summer_db_f: inputs.outdoor_summer_db_f } : {}),
    ...(mark !== undefined ? { mark } : {}),
  };
}

/**
 * Parse flat sheet options back into the `mech.kitchen_hood_exhaust` input shape.
 * Unknown options are refused, never silently dropped.
 */
export function kitchenHoodExhaustInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The kitchen hood exhaust block doesn't take ${unknown.join(", ")}: give hood_type, duty_category, hood_length_ft, hood_depth_ft, and optional grease duct or makeup air fields.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of KITCHEN_HOOD_EXHAUST_OPTION_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  return { inputs };
}

function typed(
  key: string,
  label: string,
  unit: string,
  value: number,
  basis: string,
  maximumFractionDigits = 2,
): CalcSheetInput {
  return {
    key,
    label: cleanText(label),
    unit,
    bind: { from: "typed", value },
    basis: cleanText(basis),
    maximumFractionDigits,
  };
}

const EXHAUST_BASIS: Record<KitchenHoodExhaustResult["exhaust"]["governingBasis"], string> = {
  imc_table_507_12_1: "IMC §507 prescriptive",
  ul_710_listed: "UL 710 listed rate",
  type_ii_area_or_linear: "Type II area or length",
  prescriptive_with_side_panels: "Prescriptive with side panels",
  not_permitted: "Not permitted",
};

export function kitchenHoodExhaustSheetSpec(
  request: CalcSheetBuildRequest,
  _model?: ModelState,
): CalcSheetSpec | { readonly refused: string } {
  const read = kitchenHoodExhaustInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = kitchenHoodExhaustInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The kitchen hood exhaust block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const out = solveKitchenHoodExhaust(parsed.data);
  const r = out.detail;
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : null;
  const titleSuffix = mark ?? r.hoodName;
  const designCfm = r.exhaust.designExhaustCfm ?? 0;
  const exhaustBasis = EXHAUST_BASIS[r.exhaust.governingBasis];
  const pressureState = r.makeupAir.pressureState.replaceAll("_", " ");
  const totalMuaCfm = r.makeupAir.totalMuaCfm ?? 0;
  const directMuaCfm = r.makeupAir.directMuaCfm ?? 0;

  const inputs: CalcSheetInput[] = [
    typed("hood_len", "Hood length L", "ft", r.hood.lengthFt, `${r.hood.hoodTypeLabel}; depth ${fmt(r.hood.depthFt, 2)} ft (area ${fmt(r.hood.areaFt2, 2)} ft2)`, 2),
    typed("design_cfm", "Governing design exhaust Q_exh", "cfm", designCfm, r.hood.permitted ? `Basis: ${exhaustBasis}; required ${r.exhaust.requiredExhaustCfm !== null ? `${fmt(r.exhaust.requiredExhaustCfm, 0)} cfm` : "n/a"}` : "NOT PERMITTED per IMC §507", 0),
    typed("direct_mua", "Direct outdoor makeup air Q_mua", "cfm", directMuaCfm, `Transfer air: ${fmt(r.makeupAir.transferAirCfm, 0)} cfm; target MUA: ${fmt(r.makeupAir.targetMakeupAirPct, 1)}%`, 0),
    typed("total_mua", "Total replacement air (Direct + Transfer)", "cfm", totalMuaCfm, r.makeupAir.totalMuaPct !== null ? `${fmt(r.makeupAir.totalMuaPct, 1)}% of design exhaust (${pressureState})` : "Not evaluated", 0),
    ...(r.greaseDuct.providedVelocityFpm !== null
      ? [typed("duct_vel", "Provided grease duct velocity", "fpm", r.greaseDuct.providedVelocityFpm, `${r.greaseDuct.providedLabel ?? "Duct"} (A = ${fmt(r.greaseDuct.providedAreaFt2 ?? 0, 3)} ft2) -> ${r.greaseDuct.velocityStatus.toUpperCase()}`, 1)]
      : []),
    ...(r.makeupAir.heatingLoadMbh !== null
      ? [typed("mua_heat", "MUA winter tempering heating load", "mbh", r.makeupAir.heatingLoadMbh, `1.08 x ${fmt(directMuaCfm, 0)} cfm x (${fmt(r.makeupAir.muaSupplyTempF, 1)} - ${fmt(r.makeupAir.outdoorWinterDbF ?? 0, 1)} degF)`, 2)]
      : []),
  ];

  const steps: CalcSheetStep[] = [
    { key: "net_neg", label: "Net kitchen negative offset Q_exh - Q_mua_total", formula: "{design_cfm} - {total_mua}", unit: "cfm" },
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Hood & Exhaust Sizing Summary (IMC 2021 §507)",
      headers: ["Parameter", "Value", "Basis / Code"],
      rows: [
        ["Hood type", cleanText(r.hood.hoodTypeLabel), r.hood.isTypeI ? "Type I grease hood (IMC 507.2)" : "Type II condensate/heat hood"],
        ["Cooking duty", cleanText(r.hood.dutyCategoryLabel), r.hood.permitted ? "PERMITTED (IMC §507)" : "NOT PERMITTED (IMC §507)"],
        ["Geometry", `${fmt(r.hood.lengthFt, 2)} ft x ${fmt(r.hood.depthFt, 2)} ft (${fmt(r.hood.areaFt2, 2)} ft2)`, `${r.hood.effectiveSides} side(s); side panels: ${r.hood.sidePanels ? "Yes" : "No"}`],
        ["Prescriptive rate", r.exhaust.prescriptiveRateCfmPerFt !== null ? `${fmt(r.exhaust.prescriptiveRateCfmPerFt, 0)} cfm/ft` : "NOT PERMITTED", r.exhaust.prescriptiveExhaustCfm !== null ? `${fmt(r.exhaust.prescriptiveExhaustCfm, 0)} cfm prescriptive` : "Select permitted hood"],
        ["Required exhaust", r.exhaust.requiredExhaustCfm !== null ? `${fmt(r.exhaust.requiredExhaustCfm, 0)} cfm` : "NOT PERMITTED", exhaustBasis],
        ["Design exhaust", r.exhaust.designExhaustCfm !== null ? `${fmt(r.exhaust.designExhaustCfm, 0)} cfm` : "n/a", `Check: ${r.exhaust.exhaustCheckStatus.toUpperCase()}`],
      ],
    },
    {
      title: "Grease Duct Velocity & Recommended Welded Steel Sizing (IMC 506.3.4 / NFPA 96)",
      headers: ["Duct", "Size", "Area (ft2)", "Velocity (fpm)", "Status / Notes"],
      rows: [
        ...(r.greaseDuct.providedLabel !== null
          ? [["Provided", cleanText(r.greaseDuct.providedLabel), fmt(r.greaseDuct.providedAreaFt2 ?? 0, 3), fmt(r.greaseDuct.providedVelocityFpm ?? 0, 1), r.greaseDuct.velocityStatus.toUpperCase()]]
          : [["Provided", "Not specified", "-", "-", "Using recommended auto-size"]]),
        ...(r.greaseDuct.recommendedRect !== null
          ? [["Recommended Rect", r.greaseDuct.recommendedRect.label, fmt(r.greaseDuct.recommendedRect.areaFt2, 3), fmt(r.greaseDuct.recommendedRect.velocityFpm, 1), `AR ${fmt(r.greaseDuct.recommendedRect.aspectRatio, 2)}; ASHRAE 1,500-2,000 fpm`]]
          : []),
        ...(r.greaseDuct.recommendedRound !== null
          ? [["Recommended Round", r.greaseDuct.recommendedRound.label, fmt(r.greaseDuct.recommendedRound.areaFt2, 3), fmt(r.greaseDuct.recommendedRound.velocityFpm, 1), "Welded 16-ga black steel / 18-ga SS"]]
          : []),
      ],
    },
    {
      title: "Makeup Air Balance, Tempering & Energy Compliance (IMC 508.1 / ASHRAE 90.1)",
      headers: ["Check", "Result", "Basis"],
      rows: [
        ["Overall status", r.status.toUpperCase(), r.basis ? cleanText(r.basis) : "IMC 2021 Ch. 5 / NFPA 96 / ASHRAE Ch. 34"],
        ["Air balance", r.makeupAir.netNegativeCfm !== null ? `${fmt(r.makeupAir.netNegativeCfm, 0)} cfm neg (${fmt(r.makeupAir.netNegativePct ?? 0, 1)}%)` : "n/a", `${pressureState}; target 10-20% negative (80-90% MUA)`],
        ["IMC 508.1.1 tempering", !r.makeupAir.directMuaCfm ? "N/A (no direct MUA)" : r.makeupAir.temperingCompliant ? "PASS (<= 10 degF diff)" : "WARNING (> 10 degF diff)", `Supply ${fmt(r.makeupAir.muaSupplyTempF, 1)} degF vs Kitchen ${fmt(r.makeupAir.kitchenSpaceTempF, 1)} degF (diff ${fmt(r.makeupAir.muaTempDiffF, 1)} degF)`],
        ...(r.makeupAir.heatingLoadMbh !== null
          ? [["Winter MUA heating", `${fmt(r.makeupAir.heatingLoadMbh, 2)} MBH`, `Outdoor winter ${fmt(r.makeupAir.outdoorWinterDbF ?? 0, 1)} degF -> ${fmt(r.makeupAir.muaSupplyTempF, 1)} degF`]]
          : []),
        ...(r.makeupAir.coolingSensibleTons !== null
          ? [["Summer MUA sensible cooling", `${fmt(r.makeupAir.coolingSensibleTons, 2)} tons (${fmt(r.makeupAir.coolingSensibleMbh ?? 0, 1)} MBH)`, `Sensible only: ${fmt(r.makeupAir.outdoorSummerDbF ?? 0, 1)} degF -> ${fmt(r.makeupAir.muaSupplyTempF, 1)} degF`]]
          : []),
        ["ASHRAE 90.1 6.5.7.1 DCKV", r.energy.dckvAdvisory ? "TRIGGERED (> 5,000 cfm)" : "Not triggered (<= 5,000 cfm)", "DCKV / >= 50% transfer air / >= 40% exhaust heat recovery"],
      ],
    },
  ];

  return {
    template: KITCHEN_HOOD_EXHAUST_SHEET_ID,
    title: cleanText(`Commercial Kitchen Hood Exhaust & Makeup Air (IMC 2021 / NFPA 96)${titleSuffix ? ` - ${titleSuffix}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      { section: "IMC 2021", edition: "§506.3.4, §507, §508.1", note: "Prescriptive hood exhaust rates, >= 500 fpm grease duct floor, makeup air balance, and <= 10 degF differential or check HVAC capacity" },
      { section: "NFPA 96", edition: "Standard for Ventilation Control and Fire Protection of Commercial Cooking Operations", note: cleanText(r.greaseDuct.constructionNote) },
      { section: "ASHRAE Applications", edition: "Ch. 34 & ASHRAE 90.1-2022 §6.5.7.1", note: "1,500-2,000 fpm preferred grease duct velocity (<= 2,200 fpm bound), 80-90% MUA balance, and > 5,000 cfm DCKV energy trigger" },
    ],
    result: { key: "design_cfm", label: "Governing design exhaust airflow (cfm)" },
  };
}

export const KITCHEN_HOOD_EXHAUST_SHEET: CalcSheetTemplateRow = {
  id: KITCHEN_HOOD_EXHAUST_SHEET_ID,
  label: "Commercial Kitchen Hood Exhaust & Makeup Air (IMC 2021 / NFPA 96)",
  discipline: "mechanical",
  build: (model, request) => kitchenHoodExhaustSheetSpec(request, model),
  additionalReads: () => () => false,
};
