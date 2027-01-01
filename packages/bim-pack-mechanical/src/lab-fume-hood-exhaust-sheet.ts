// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import {
  CALC_OPTION_LENGTH,
  optionPieces,
  readOptionPieces,
  type CalcSheetBuildRequest,
  type CalcSheetInput,
  type CalcSheetSpec,
  type CalcSheetStep,
  type CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { LAB_FUME_HOOD_EXHAUST_SHEET_ID } from "./lab-fume-hood-exhaust-id";
import {
  labFumeHoodExhaustInputSchema,
  normalizeHoodGroups,
  solveLabFumeHoodExhaust,
  type LabFumeHoodExhaustInput,
} from "./lab-fume-hood-exhaust";

/**
 * Live calculation sheet block for `mech.lab_fume_hood_exhaust` (ANSI/ASSP Z9.5 /
 * NFPA 45 / ASHRAE Laboratory Design Guide / IMC §510), contributed to
 * `CALC_SHEET_POINT`.
 *
 * All inputs live on the block as flat options (with `hood_groups_json` chunked
 * via kernel `optionPieces` when longer than `CALC_OPTION_LENGTH`) and are
 * validated and solved through the exact same schema and solver as `CALC_POINT`
 * so script and sheet outputs cannot diverge.
 */

export const LAB_FUME_HOOD_EXHAUST_SCALAR_KEYS = [
  "mark",
  "lab_name",
  "basis",
  "diversity_factor",
  "aux_general_exhaust_cfm",
  "lab_area_sf",
  "ceiling_height_ft",
  "min_occupied_ach",
  "min_unoccupied_ach",
  "room_pressure_mode",
  "min_makeup_offset_cfm",
  "custom_offset_pct",
  "supplied_makeup_cfm",
  "header_duct_diameter_in",
  "target_duct_velocity_fpm",
  "stack_height_above_roof_ft",
  "stack_diameter_in",
  "bypass_dilution_air_cfm",
  "design_wind_mph",
  "fan_total_static_pressure_in_wc",
  "fan_efficiency",
  "heating_delta_t_f",
  "cooling_delta_t_f",
  "cooling_enthalpy_delta_btu_lb",
] as const;

const KNOWN_OPTIONS = new Set<string>([
  ...LAB_FUME_HOOD_EXHAUST_SCALAR_KEYS,
  "hood_groups_json",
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
 * Build flat `CalcBlockSpec` options for `mech.lab_fume_hood_exhaust`, chunking
 * `hood_groups_json` when longer than `CALC_OPTION_LENGTH`.
 */
export function labFumeHoodExhaustSheetOptions(
  inputs: LabFumeHoodExhaustInput,
): Record<string, string | number> {
  const parsed = labFumeHoodExhaustInputSchema.parse(inputs);
  const groups = normalizeHoodGroups(parsed);
  const out: Record<string, string | number> = {
    lab_area_sf: parsed.lab_area_sf,
    ...(parsed.mark !== undefined ? { mark: parsed.mark } : {}),
    ...(parsed.lab_name !== undefined ? { lab_name: parsed.lab_name } : {}),
    ...(parsed.basis !== undefined ? { basis: parsed.basis } : {}),
    ...(parsed.diversity_factor !== undefined ? { diversity_factor: parsed.diversity_factor } : {}),
    ...(parsed.aux_general_exhaust_cfm !== undefined ? { aux_general_exhaust_cfm: parsed.aux_general_exhaust_cfm } : {}),
    ...(parsed.ceiling_height_ft !== undefined ? { ceiling_height_ft: parsed.ceiling_height_ft } : {}),
    ...(parsed.min_occupied_ach !== undefined ? { min_occupied_ach: parsed.min_occupied_ach } : {}),
    ...(parsed.min_unoccupied_ach !== undefined ? { min_unoccupied_ach: parsed.min_unoccupied_ach } : {}),
    ...(parsed.room_pressure_mode !== undefined ? { room_pressure_mode: parsed.room_pressure_mode } : {}),
    ...(parsed.min_makeup_offset_cfm !== undefined ? { min_makeup_offset_cfm: parsed.min_makeup_offset_cfm } : {}),
    ...(parsed.custom_offset_pct !== undefined ? { custom_offset_pct: parsed.custom_offset_pct } : {}),
    ...(parsed.supplied_makeup_cfm !== undefined ? { supplied_makeup_cfm: parsed.supplied_makeup_cfm } : {}),
    ...(parsed.header_duct_diameter_in !== undefined ? { header_duct_diameter_in: parsed.header_duct_diameter_in } : {}),
    ...(parsed.target_duct_velocity_fpm !== undefined ? { target_duct_velocity_fpm: parsed.target_duct_velocity_fpm } : {}),
    ...(parsed.stack_height_above_roof_ft !== undefined ? { stack_height_above_roof_ft: parsed.stack_height_above_roof_ft } : {}),
    ...(parsed.stack_diameter_in !== undefined ? { stack_diameter_in: parsed.stack_diameter_in } : {}),
    ...(parsed.bypass_dilution_air_cfm !== undefined ? { bypass_dilution_air_cfm: parsed.bypass_dilution_air_cfm } : {}),
    ...(parsed.design_wind_mph !== undefined ? { design_wind_mph: parsed.design_wind_mph } : {}),
    ...(parsed.fan_total_static_pressure_in_wc !== undefined
      ? { fan_total_static_pressure_in_wc: parsed.fan_total_static_pressure_in_wc }
      : {}),
    ...(parsed.fan_efficiency !== undefined ? { fan_efficiency: parsed.fan_efficiency } : {}),
    ...(parsed.heating_delta_t_f !== undefined ? { heating_delta_t_f: parsed.heating_delta_t_f } : {}),
    ...(parsed.cooling_delta_t_f !== undefined ? { cooling_delta_t_f: parsed.cooling_delta_t_f } : {}),
    ...(parsed.cooling_enthalpy_delta_btu_lb !== undefined
      ? { cooling_enthalpy_delta_btu_lb: parsed.cooling_enthalpy_delta_btu_lb }
      : {}),
  };
  const encoded = JSON.stringify(groups);
  if (encoded.length <= CALC_OPTION_LENGTH) out.hood_groups_json = encoded;
  else Object.assign(out, optionPieces("hood_groups_json_", encoded));
  return out;
}

/**
 * Parse flat sheet options back into the `mech.lab_fume_hood_exhaust` input shape.
 * Unknown or conflicting options are refused, never silently dropped.
 */
export function labFumeHoodExhaustInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k) && !/^hood_groups_json_\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The lab fume hood exhaust block doesn't take ${unknown.join(", ")}: give lab_area_sf, hood_groups_json (or hood_groups_json_0, ...), and optional room/duct/stack/fan fields.`,
    };
  }
  const pieces = readOptionPieces(opts, "hood_groups_json_");
  if (pieces !== null && typeof pieces === "object" && "refused" in pieces) return pieces;
  if (pieces !== null && opts.hood_groups_json !== undefined) {
    return { refused: "Provide either hood_groups_json or its numbered pieces (hood_groups_json_0, ...), not both." };
  }
  const rawGroups = pieces ?? (typeof opts.hood_groups_json === "string" ? opts.hood_groups_json : null);
  if (rawGroups === null) {
    return { refused: "The lab fume hood exhaust block requires hood_groups_json (or hood_groups_json_0, ...)." };
  }
  let hoodGroups: unknown;
  try {
    hoodGroups = JSON.parse(rawGroups);
  } catch {
    return { refused: "The lab fume hood exhaust block's hood_groups_json is not valid JSON." };
  }
  const inputs: Record<string, unknown> = { hood_groups: hoodGroups };
  for (const scalarName of LAB_FUME_HOOD_EXHAUST_SCALAR_KEYS) {
    if (opts[scalarName] !== undefined) inputs[scalarName] = opts[scalarName];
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

export function labFumeHoodExhaustSheetSpec(
  request: CalcSheetBuildRequest,
  _model?: ModelState,
): CalcSheetSpec | { readonly refused: string } {
  const read = labFumeHoodExhaustInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = labFumeHoodExhaustInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The lab fume hood exhaust block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const r = solveLabFumeHoodExhaust(parsed.data).detail;
  const titleSuffix = r.mark ?? r.labName;

  // All keys strictly alphabetical snake_case with ZERO digits.
  const inputs: CalcSheetInput[] = [
    typed(
      "peak_hood_cfm",
      "Peak undiversified fume hood exhaust",
      "cfm",
      roundTo(r.exhaustDemand.totalPeakHoodCfm, 1),
      `${r.exhaustDemand.totalHoodCount} hood(s) across ${r.hoodGroups.length} group(s); standby min ${fmt(r.exhaustDemand.minimumHoodExhaustCfm, 1)} cfm`,
      1,
    ),
    typed(
      "diversity_ratio",
      "VAV simultaneous sash diversity factor",
      "1",
      roundTo(r.exhaustDemand.diversityFactor, 3),
      r.exhaustDemand.diversityDefaulted ? "Default sash diversity factor" : "Specified sash diversity factor",
      2,
    ),
    typed(
      "occupied_exhaust_cfm",
      "Governing occupied room exhaust",
      "cfm",
      roundTo(r.roomBalance.occupiedExhaustCfm, 1),
      `Driver: ${r.roomBalance.governingExhaustDriver === "fume_hoods" ? "Fume hoods" : "Room ACH"} (${fmt(r.roomBalance.actualOccupiedAch, 2)} ACH occupied; ${fmt(r.roomBalance.actualUnoccupiedAch, 2)} ACH unoccupied)`,
      1,
    ),
    typed(
      "exhaust_offset_cfm",
      "Negative pressurization exhaust offset",
      "cfm",
      roundTo(r.roomBalance.actualOffsetCfm, 1),
      `Mode: ${r.roomBalance.roomPressureMode} (${fmt(r.roomBalance.actualOffsetPct, 1)}% negative to corridor; req >= ${fmt(r.roomBalance.requiredOffsetCfm, 1)} cfm)`,
      1,
    ),
    typed(
      "stack_design_cfm",
      "Rooftop exhaust stack discharge airflow",
      "cfm",
      roundTo(r.ductAndStack.stackDesignCfm, 1),
      `${fmt(r.ductAndStack.stackDiameterIn, 1)} in nozzle at ${fmt(r.ductAndStack.stackHeightAboveRoofFt, 1)} ft height; bypass dilution ${fmt(r.ductAndStack.bypassDilutionAirCfm, 0)} cfm`,
      1,
    ),
    typed(
      "stack_exit_fpm",
      "Rooftop stack exit velocity (design)",
      "ft/min",
      roundTo(r.ductAndStack.stackExitVelocityFpm, 1),
      `Turndown ${fmt(r.ductAndStack.stackTurndownExitVelocityFpm, 1)} fpm; Briggs plume rise ${fmt(r.ductAndStack.plumeRiseFt, 2)} ft -> H_eff ${fmt(r.ductAndStack.effectiveStackHeightFt, 2)} ft`,
      1,
    ),
    typed(
      "fan_brake_hp",
      "Exhaust fan brake horsepower (BHP)",
      "HP",
      roundTo(r.fanPower.fanBhp, 2),
      `TSP ${fmt(r.fanPower.fanTotalStaticPressureInWc, 1)} in. w.c., eta ${fmt(r.fanPower.fanEfficiency * 100, 0)}% -> ${fmt(r.fanPower.fanMotorHp, 1)} HP NEMA motor (N+1 advised)`,
      2,
    ),
  ];

  const steps: CalcSheetStep[] = [
    {
      key: "diversified_hood_cfm",
      label: "Diversified fume hood exhaust = Peak * Diversity",
      formula: "{peak_hood_cfm} * {diversity_ratio}",
      unit: "cfm",
    },
    {
      key: "conditioned_makeup_cfm",
      label: "Conditioned supply makeup air = Exhaust - Negative offset",
      formula: "{occupied_exhaust_cfm} - {exhaust_offset_cfm}",
      unit: "cfm",
    },
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Fume Hood Groups & Face Velocity Sizing (ANSI/ASSP Z9.5)",
      headers: ["Group", "Type", "Qty", "Width (ft)", "Sash (in)", "Face (fpm)", "Design (cfm/ea)", "Standby (cfm/ea)", "Peak (cfm)"],
      rows: r.hoodGroups.map((g) => [
        cleanText(g.label),
        cleanText(g.hoodType),
        String(g.hoodCount),
        `${fmt(g.nominalWidthFt, 1)} (${fmt(g.clearSashWidthFt, 2)} clr)`,
        `${fmt(g.designSashHeightIn, 1)} / ${fmt(g.minSashHeightIn, 1)}`,
        fmt(g.faceVelocityFpm, 0),
        fmt(g.designPerHoodCfm, 1),
        fmt(g.minStandbyPerHoodCfm, 1),
        fmt(g.groupPeakCfm, 1),
      ]),
    },
    {
      title: "Room Ventilation, Negative Pressurization & Makeup Air Balance",
      headers: ["Parameter", "Design Value", "Basis"],
      rows: [
        [
          "Lab floor area and volume",
          `${fmt(r.roomBalance.labAreaSf, 0)} sf; ${fmt(r.roomBalance.labVolumeCf, 0)} cf`,
          `Ceiling height ${fmt(r.roomBalance.ceilingHeightFt, 1)} ft`,
        ],
        [
          "Occupied room exhaust and ACH",
          `${fmt(r.roomBalance.occupiedExhaustCfm, 1)} cfm (${fmt(r.roomBalance.actualOccupiedAch, 2)} ACH)`,
          `Min ${fmt(r.roomBalance.minOccupiedAch, 1)} ACH (${fmt(r.roomBalance.minOccupiedAchCfm, 1)} cfm); driver: ${r.roomBalance.governingExhaustDriver}`,
        ],
        [
          "Unoccupied setback exhaust and ACH",
          `${fmt(r.roomBalance.unoccupiedExhaustCfm, 1)} cfm (${fmt(r.roomBalance.actualUnoccupiedAch, 2)} ACH)`,
          `Min ${fmt(r.roomBalance.minUnoccupiedAch, 1)} ACH (${fmt(r.roomBalance.minUnoccupiedAchCfm, 1)} cfm); aux ${fmt(r.exhaustDemand.auxGeneralExhaustCfm, 0)} cfm`,
        ],
        [
          "Conditioned makeup supply and offset",
          `${fmt(r.roomBalance.supplyMakeupCfm, 1)} cfm supply (-${fmt(r.roomBalance.actualOffsetCfm, 1)} cfm)`,
          `${r.roomBalance.roomPressureMode} (${fmt(r.roomBalance.actualOffsetPct, 1)}% negative); ${r.roomBalance.supplyAutoBalanced ? "auto-balanced" : "explicit supply audit"}`,
        ],
        ...(r.roomBalance.heatingMbh !== null || r.roomBalance.coolingTons !== null
          ? [
              [
                "Makeup air conditioning loads",
                `${r.roomBalance.heatingMbh !== null ? `${fmt(r.roomBalance.heatingMbh, 2)} MBH heating` : "n/a"}; ${r.roomBalance.coolingTons !== null ? `${fmt(r.roomBalance.coolingTons, 2)} tons cooling` : "n/a"}`,
                `${r.roomBalance.heatingDeltaTF !== null ? `winter dT ${fmt(r.roomBalance.heatingDeltaTF, 1)} degF` : "no winter dT"}; ${r.roomBalance.coolingEnthalpyDeltaBtuLb !== null ? `summer dh ${fmt(r.roomBalance.coolingEnthalpyDeltaBtuLb, 1)} Btu/lb` : r.roomBalance.coolingDeltaTF !== null ? `summer dT ${fmt(r.roomBalance.coolingDeltaTF, 1)} degF` : "no summer dT"}`,
              ],
            ]
          : []),
      ],
    },
    {
      title: "Hazardous Duct, Rooftop Stack Plume & Compliance Summary",
      headers: ["Check / Parameter", "Result", "Criterion & Detail"],
      rows: [
        [
          "Overall compliance verdict",
          r.status.toUpperCase(),
          r.overallPass ? "All ANSI Z9.5, NFPA 45, and IMC 510 checks pass" : `Failed: ${r.failedChecks.join(", ")}`,
        ],
        [
          "Fume hood face velocity",
          r.compliance.faceVelocityOk ? "PASS" : "FAIL",
          "ANSI Z9.5 band 60-120 fpm; hard turbulence ceiling <= 150 fpm",
        ],
        [
          "Room ACH & negative pressurization",
          r.compliance.minAchOk && r.compliance.negativePressureOk ? "PASS" : "FAIL",
          `Occ ${fmt(r.roomBalance.actualOccupiedAch, 2)} ACH >= ${fmt(r.roomBalance.minOccupiedAch, 1)}; offset ${fmt(r.roomBalance.actualOffsetCfm, 1)} cfm >= ${fmt(r.roomBalance.requiredOffsetCfm, 1)} cfm`,
        ],
        [
          "Main exhaust header duct",
          r.compliance.ductTransportVelocityOk ? "PASS" : "FAIL",
          `${fmt(r.ductAndStack.headerDuctDiameterIn, 0)} in (${r.ductAndStack.headerDuctAutoSized ? "auto" : "spec"}) at ${fmt(r.ductAndStack.headerDuctVelocityFpm, 0)} fpm design (${fmt(r.ductAndStack.headerDuctTurndownVelocityFpm, 0)} fpm turndown; IMC 510 >= 1000 fpm)`,
        ],
        [
          "Rooftop stack height & exit velocity",
          r.compliance.stackHeightOk && r.compliance.stackExitVelocityOk ? "PASS" : "FAIL",
          `H = ${fmt(r.ductAndStack.stackHeightAboveRoofFt, 1)} ft (>= 10 ft); V_exit = ${fmt(r.ductAndStack.stackExitVelocityFpm, 0)} fpm (>= 3000 fpm); turndown ${fmt(r.ductAndStack.stackTurndownExitVelocityFpm, 0)} fpm`,
        ],
        [
          "Briggs plume rise & effective height",
          `${fmt(r.ductAndStack.effectiveStackHeightFt, 2)} ft H_eff`,
          `Plume rise ${fmt(r.ductAndStack.plumeRiseFt, 2)} ft at ${fmt(r.ductAndStack.designWindMph, 0)} mph wind (${fmt(r.ductAndStack.windVelocityFpm, 0)} fpm); bypass dilution ${fmt(r.ductAndStack.bypassDilutionAirCfm, 0)} cfm`,
        ],
        [
          "Exhaust fan power & redundancy",
          `${fmt(r.fanPower.fanBhp, 2)} BHP (${fmt(r.fanPower.fanMotorHp, 1)} HP motor)`,
          `TSP ${fmt(r.fanPower.fanTotalStaticPressureInWc, 1)} in. w.c., eta ${fmt(r.fanPower.fanEfficiency * 100, 0)}%; N+1 redundant fan advised`,
        ],
      ],
    },
  ];

  return {
    template: LAB_FUME_HOOD_EXHAUST_SHEET_ID,
    title: cleanText(`Lab Fume Hood Exhaust & Stack Plume (ANSI Z9.5 / NFPA 45)${titleSuffix ? ` - ${titleSuffix}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      {
        section: "ANSI/ASSP Z9.5",
        edition: "2022",
        note: "Laboratory ventilation: face velocity 60-120 fpm (<= 150 fpm max), 25 cfm/sf min hood exhaust, 6/4 ACH baseline, negative room offset, >= 10 ft stack height, >= 3,000 fpm stack exit velocity",
      },
      {
        section: "NFPA 45",
        edition: "2024",
        note: "Fire protection for laboratories using chemicals: dedicated 100% single-pass hazardous exhaust, >= 10 ft roof discharge, N+1 exhaust fan redundancy advisory",
      },
      {
        section: "ASHRAE Lab Design Guide & IMC §510",
        edition: "2nd Ed. / Ch. 24",
        note: "VAV sash diversity, 1,500-2,000 fpm header duct target (>= 1,000 fpm min), and Briggs momentum plume rise",
      },
    ],
    result: { key: "occupied_exhaust_cfm", label: "Governing occupied room exhaust (cfm)" },
  };
}

export const LAB_FUME_HOOD_EXHAUST_SHEET: CalcSheetTemplateRow = {
  id: LAB_FUME_HOOD_EXHAUST_SHEET_ID,
  label: "Lab Fume Hood Exhaust & Stack Plume (ANSI Z9.5 / NFPA 45)",
  discipline: "mechanical",
  build: (model, request) => labFumeHoodExhaustSheetSpec(request, model),
  // All inputs live on the block options: no model element edit changes what it prints.
  additionalReads: () => () => false,
};
