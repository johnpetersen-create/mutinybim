// SPDX-License-Identifier: Apache-2.0
import { round } from "@permitzip/bim-calc";
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetStep, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { CHILLER_PLANT_CALC_ID } from "./chiller-plant-id";
import {
  CHILLER_PLANT_BASIS_NOTE,
  CHILLER_TYPE_LABELS,
  chillerPlantInputSchema,
  runChillerPlant,
  type ChillerPlantInput,
} from "./chiller-plant";

/**
 * `mech.chiller_plant` as a live calculation block on a sheet (`CALC_SHEET_POINT`).
 * Flat scalar options map 1:1 onto `chillerPlantInputSchema`, validating and
 * solving through the exact same schema and `runChillerPlant` solver as
 * `CALC_POINT` so script and sheet outputs cannot diverge.
 */

export const CHILLER_PLANT_SHEET_ID = CHILLER_PLANT_CALC_ID;

const NUMERIC_KEYS = [
  "design_cooling_tons",
  "design_cooling_mbh",
  "diversity_factor",
  "chiller_count",
  "per_chiller_tons",
  "full_load_kw_per_ton",
  "iplv_kw_per_ton",
  "full_load_eer",
  "iplv_eer",
  "kw_per_ton_100",
  "kw_per_ton_75",
  "kw_per_ton_50",
  "kw_per_ton_25",
  "eer_100",
  "eer_75",
  "eer_50",
  "eer_25",
  "chw_supply_f",
  "chw_return_f",
  "glycol_pct",
  "cw_entering_f",
  "cw_leaving_f",
  "ambient_db_f",
  "power_factor",
  "voltage_v",
] as const;

const STRING_KEYS = ["redundancy", "chiller_type", "compliance_path"] as const;

const KNOWN_SHEET_OPTIONS = new Set<string>([...NUMERIC_KEYS, ...STRING_KEYS, "mark", "useBuiltinFallback"]);

const sanitizeText = (s: string): string =>
  s
    .replace(/\|/g, "/")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/°/g, " deg ")
    .replace(/Δ/g, "d")
    .replace(/×/g, "x")
    .replace(/—/g, "-")
    .replace(/\s{2,}/g, " ")
    .trim();

const fmt = (v: number, places: number): string => round(v, places).toLocaleString("en-US", { maximumFractionDigits: places });

const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 4): CalcSheetInput => ({
  key,
  label: sanitizeText(label),
  unit,
  bind: { from: "typed", value },
  basis: sanitizeText(basis),
  maximumFractionDigits,
});

/** Convert a chiller plant input into flat `CalcBlockSpec` options for `mech.chiller_plant`. */
export function chillerPlantSheetOptions(inputs: ChillerPlantInput, mark?: string): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const key of NUMERIC_KEYS) {
    const v = inputs[key];
    if (typeof v === "number" && Number.isFinite(v)) out[key] = v;
  }
  for (const key of STRING_KEYS) {
    const v = inputs[key];
    if (typeof v === "string" && v.length > 0) out[key] = v;
  }
  if (typeof mark === "string" && mark.trim().length > 0) out.mark = sanitizeText(mark);
  return out;
}

/** Parse flat sheet options into the calc's input shape; refuses unknown keys. */
export function chillerPlantInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_SHEET_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The chiller plant block doesn't accept ${unknown.join(", ")}. Pass valid mech.chiller_plant inputs (and optional mark).`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of NUMERIC_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  for (const key of STRING_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  return { inputs };
}

export function chillerPlantSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = chillerPlantInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = chillerPlantInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The chiller plant block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }

  const { detail: r, issues } = runChillerPlant(parsed.data);
  const rawMark = typeof request.options?.mark === "string" ? sanitizeText(request.options.mark) : "";
  const isAirCooled = r.chillerType === "air_cooled_with_condenser";
  const pathLabel = r.compliancePath === "path_a" ? "Path A" : "Path B";

  const inputs: CalcSheetInput[] = [
    typed("net_tons", "Net design cooling load", "tons", r.netDesignTons, `Gross ${fmt(r.grossDesignTons, 1)} tons x diversity ${fmt(r.diversityFactor, 2)}`, 2),
    typed("total_chillers", "Installed chillers", "ea", r.totalChillers, `${r.redundancy}: ${r.activeChillers} active + ${r.standbyChillers} standby`, 0),
    typed("per_chiller_tons", "Nominal capacity per chiller", "tons", r.perChillerTons, `ASHRAE 90.1 bracket: ${r.limit.capacityBracket}`, 2),
    typed("fl_kw_per_ton", "Full-load efficiency", "kW/ton", r.fullLoadKwPerTon, `${fmt(r.fullLoadEer, 2)} EER / COP ${fmt(r.fullLoadCop, 2)}`, 4),
    typed("iplv_kw_per_ton", `${r.ratingBasis} efficiency`, "kW/ton", r.iplvKwPerTon, `${fmt(r.iplvEer, 2)} EER / COP ${fmt(r.iplvCop, 2)}`, 4),
    typed("chw_delta_t_f", "CHW temperature rise", "F", r.chwDeltaTF, `${fmt(r.chwSupplyF, 1)} / ${fmt(r.chwReturnF, 1)} F, ${fmt(r.glycol.glycolPct, 1)}% PG (factor ${fmt(r.glycol.fluidFactor, 1)})`, 2),
    ...(r.cwDeltaTF !== null && r.cwEnteringF !== null && r.cwLeavingF !== null
      ? [typed("cw_delta_t_f", "CW temperature rise", "F", r.cwDeltaTF, `${fmt(r.cwEnteringF, 1)} / ${fmt(r.cwLeavingF, 1)} F condenser water`, 2)]
      : []),
  ];

  const steps: CalcSheetStep[] = [
    { key: "installed_tons", label: "Total installed capacity (N x per-chiller tons)", formula: "{total_chillers} * {per_chiller_tons}", unit: "tons" },
    { key: "peak_kw", label: "Peak plant demand at net design load (net_tons x FL kW/ton)", formula: "{net_tons} * {fl_kw_per_ton}", unit: "kW" },
    { key: "plant_chw_gpm", label: "Plant design CHW flow", formula: `({net_tons} * 12000) / (${round(r.glycol.fluidFactor, 4)} * {chw_delta_t_f})`, unit: "gpm" },
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Plant Capacity and Redundancy (ASHRAE Ch. 43)",
      headers: ["Parameter", "Per Chiller", "Plant Total", "Notes"],
      rows: [
        ["Design Cooling Load", `${fmt(r.perChillerTons, 1)} tons`, `${fmt(r.netDesignTons, 1)} tons`, `${fmt(r.netDesignMbh, 1)} MBH net (div ${fmt(r.diversityFactor, 2)})`],
        ["Installed / Firm (N-1)", `${r.activeChillers} act / ${r.standbyChillers} stby`, `${fmt(r.installedCapacityTons, 1)} / ${fmt(r.firmCapacityTons, 1)} tons`, `Firm ratio ${fmt(r.firmCapacityRatio * 100, 1)}% (${r.redundancy})`],
        ["Peak Electrical Demand", `${fmt(r.perChillerKw, 1)} kW`, `${fmt(r.peakKw, 1)} kW`, r.peakKva !== null ? `${fmt(r.peakKva, 1)} kVA${r.peakAmps3Ph !== null ? ` / ${fmt(r.peakAmps3Ph, 1)} A @ ${r.voltageV}V` : ""}` : "PF / voltage not given"],
      ],
    },
    {
      title: `ASHRAE 90.1-2022 Table 6.8.1-3 Efficiency (${CHILLER_TYPE_LABELS[r.chillerType]}, ${r.limit.capacityBracket}, ${pathLabel})`,
      headers: ["Metric", "Actual", "90.1-2022 Limit", "EER / COP", "Status"],
      rows: [
        [
          "Full-Load (100%)",
          r.limit.metric === "eer" ? `${fmt(r.fullLoadEer, 3)} EER` : `${fmt(r.fullLoadKwPerTon, 4)} kW/ton`,
          r.limit.metric === "eer" ? `>= ${r.limit.flLimit.toFixed(3)} EER` : `<= ${r.limit.flLimit.toFixed(3)} kW/ton`,
          `${fmt(r.fullLoadEer, 2)} / ${fmt(r.fullLoadCop, 2)}`,
          r.flPasses ? "PASS" : "FAIL",
        ],
        [
          `Part-Load (${r.ratingBasis})`,
          r.limit.metric === "eer" ? `${fmt(r.iplvEer, 3)} EER` : `${fmt(r.iplvKwPerTon, 4)} kW/ton`,
          r.limit.metric === "eer" ? `>= ${r.limit.iplvLimit.toFixed(3)} EER` : `<= ${r.limit.iplvLimit.toFixed(3)} kW/ton`,
          `${fmt(r.iplvEer, 2)} / ${fmt(r.iplvCop, 2)}`,
          r.iplvPasses ? "PASS" : "FAIL",
        ],
      ],
    },
    {
      title: "Evaporator (CHW) and Condenser (CW) Hydronics",
      headers: ["Loop", "Temperatures", "Unit Rate", "Per Chiller", "Plant Design"],
      rows: [
        [
          r.glycol.glycolPct > 0 ? `CHW (${fmt(r.glycol.glycolPct, 0)}% PG)` : "CHW (Water)",
          `${fmt(r.chwSupplyF, 1)} / ${fmt(r.chwReturnF, 1)} F (dT ${fmt(r.chwDeltaTF, 1)} F)`,
          `${fmt(r.chwGpmPerTon, 3)} gpm/ton`,
          `${fmt(r.perChillerChwGpm, 1)} gpm`,
          `${fmt(r.plantChwGpm, 1)} gpm`,
        ],
        isAirCooled || r.cwEnteringF === null || r.cwLeavingF === null || r.cwDeltaTF === null || r.cwGpmPerTon === null || r.perChillerCwGpm === null || r.plantCwGpm === null
          ? [
              "Condenser (Air)",
              `Ambient ${fmt(r.ambientDbF ?? 95, 1)} F DB`,
              `${fmt(r.heatRejBtuhPerTon, 0)} BTU/h/ton`,
              `${fmt(r.perChillerHeatRejMbh, 1)} MBH`,
              `${fmt(r.plantHeatRejMbh, 1)} MBH`,
            ]
          : [
              "CW (Water)",
              `${fmt(r.cwEnteringF, 1)} / ${fmt(r.cwLeavingF, 1)} F (dT ${fmt(r.cwDeltaTF, 1)} F)`,
              `${fmt(r.cwGpmPerTon, 3)} gpm/ton`,
              `${fmt(r.perChillerCwGpm, 1)} gpm`,
              `${fmt(r.plantCwGpm, 1)} gpm (${fmt(r.plantHeatRejMbh, 0)} MBH)`,
            ],
      ],
    },
  ];

  const warnings = issues.filter((i) => i.severity !== "info").map((i) => sanitizeText(i.message));
  return {
    template: CHILLER_PLANT_SHEET_ID,
    title: sanitizeText(`Commercial Chiller Plant Sizing & 90.1-2022 Compliance${rawMark ? ` - ${rawMark}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      { section: "ASHRAE 90.1-2022 Table 6.8.1-3", edition: "2022", note: sanitizeText(`${CHILLER_TYPE_LABELS[r.chillerType]} (${r.limit.capacityBracket}, ${pathLabel}): Overall ${r.passes ? "PASS" : "FAIL"}`) },
      { section: "AHRI 550/590", note: sanitizeText(`Part-load basis: ${r.ratingBasis} (0.01/0.42/0.45/0.12 weights)`) },
      { section: "Basis", note: sanitizeText(CHILLER_PLANT_BASIS_NOTE) },
      ...(warnings.length > 0 ? [{ section: "Alerts", note: warnings.join("; ") }] : []),
    ],
    sections,
    result: { key: "peak_kw", label: "Peak plant demand at net design load (kW)" },
  };
}

export const CHILLER_PLANT_SHEET: CalcSheetTemplateRow = {
  id: CHILLER_PLANT_SHEET_ID,
  label: "Commercial chiller plant sizing & 90.1-2022 compliance",
  discipline: "mechanical",
  build: (_model, request) => chillerPlantSheetSpec(request),
  additionalReads: () => () => false,
};
