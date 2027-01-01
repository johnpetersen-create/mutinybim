// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetStep, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import {
  ASHRAE_90_1_MIN_GPM_PER_HP,
  COOLING_TOWER_CALC_ID,
  TOWER_TYPE_LABELS,
  coolingTowerSizingInputSchema,
  runCoolingTowerSizing,
  type CoolingTowerSizingInput,
} from "./cooling-tower";

/**
 * `mech.cooling_tower_sizing` as a live calculation block on a sheet
 * (`CALC_SHEET_POINT`). Every input is stored flat on the block's `options`
 * and validated through the exact same `coolingTowerSizingInputSchema` and
 * `runCoolingTowerSizing` solver as `CALC_POINT` so script and sheet numbers
 * cannot diverge. All printed text avoids `|` so `BLOCK_TABLE_SEPARATOR`
 * never splits a cell unintentionally.
 */

export const COOLING_TOWER_SHEET_ID = COOLING_TOWER_CALC_ID;

export const COOLING_TOWER_OPTION_KEYS = [
  "chiller_tons",
  "heat_rejection_btuh_per_ton",
  "heat_rejection_btuh",
  "heat_rejection_mbtuh",
  "ewt_f",
  "lwt_f",
  "wet_bulb_f",
  "flow_gpm",
  "cells",
  "redundancy",
  "evap_latent_fraction",
  "drift_rate_pct",
  "cycles_of_concentration",
  "makeup_tds_ppm",
  "max_basin_tds_ppm",
  "peak_hours_per_day",
  "tower_type",
  "fan_hp_total",
  "piping_draindown_gal",
  "basin_volume_gal",
  "basin_surge_minutes",
] as const;

const KNOWN_SHEET_OPTIONS = new Set<string>([...COOLING_TOWER_OPTION_KEYS, "mark", "useBuiltinFallback"]);

/** Sanitize cell/label strings so no `|` can split `BLOCK_TABLE_SEPARATOR` columns and standard fonts render cleanly. */
const safe = (s: string): string => s.replace(/\|/g, "/").replace(/°/g, " deg").replace(/≥/g, ">=").replace(/≤/g, "<=").replace(/§/g, "Sec. ").replace(/×/g, "x").replace(/ε/g, "eff").replace(/·/g, "*").replace(/ {2,}/g, " ").trim();

const fmt = (v: number, places = 2): string => round(v, places).toLocaleString("en-US", { maximumFractionDigits: places });

const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 3): CalcSheetInput => ({
  key,
  label: safe(label),
  unit,
  bind: { from: "typed", value },
  basis: safe(basis),
  maximumFractionDigits,
});

/** Build flat `CalcBlockSpec` options for `mech.cooling_tower_sizing`. */
export function coolingTowerSheetOptions(inputs: CoolingTowerSizingInput, mark?: string): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const key of COOLING_TOWER_OPTION_KEYS) {
    const val = inputs[key];
    if (val !== undefined) out[key] = val;
  }
  if (mark !== undefined && mark.trim() !== "") out.mark = mark.trim();
  return out;
}

/** Parse flat sheet options into the calc's input shape; refuses unknown keys. */
export function coolingTowerInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_SHEET_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The cooling tower sizing block doesn't accept ${unknown.join(", ")}.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of COOLING_TOWER_OPTION_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  return { inputs };
}

export function coolingTowerSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = coolingTowerInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = coolingTowerSizingInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The cooling tower sizing block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const res = runCoolingTowerSizing(parsed.data);
  const d = res.detail;
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : null;

  const heatBasis =
    d.capacityMode === "chiller_tons"
      ? `${fmt(d.chillerTons ?? 0, 1)} tons x ${fmt(d.heatRejectionBtuhPerTon ?? 15000, 0)} Btu/h-ton`
      : d.capacityMode === "heat_rejection_mbtuh"
        ? `Direct ${fmt(d.heatRejectionMbtuh, 1)} MBH`
        : "Direct Btu/h input";

  const inputs: CalcSheetInput[] = [
    typed("heat_rejection_btuh", "Total heat rejection Q_rej", "Btu/h", d.heatRejectionBtuh, heatBasis, 0),
    typed("ewt_f", "Entering water temp (EWT)", "degF", d.ewtF, "Condenser return to tower", 1),
    typed("lwt_f", "Leaving water temp (LWT)", "degF", d.lwtF, "Tower basin supply to chiller", 1),
    typed("wet_bulb_f", "Ambient design wet-bulb (WB)", "degF", d.wetBulbF, "Entering air wet-bulb", 1),
    typed("evap_latent_fraction", "Evaporation latent share f_evap", "1", d.evapLatentFraction, "ASHRAE Ch. 40 latent fraction", 2),
    typed("drift_rate_pct", "Drift loss rate", "%", d.driftRatePct, "Percent of circulation flow", 4),
    typed("effective_coc", "Effective cycles of concentration", "1", d.effectiveCoc, d.driftLimited ? `Drift-limited (target ${d.targetCoc})` : `Target COC ${d.targetCoc}`, 2),
    typed("design_flow_gpm", "Design circulation flow", "gpm", d.designFlowGpm, d.flowDeviationPct !== null ? `Caller flow (${fmt(d.flowDeviationPct, 1)}% vs thermal)` : "Thermal balance Q / (500 * R)", 1),
    typed("blowdown_gpm", "Blowdown (bleed) loss B", "gpm", d.blowdownGpm, d.driftLimited ? "Clamped to 0 (drift-limited)" : "(E - (C-1)*D) / (C-1)", 3),
  ];

  const steps: CalcSheetStep[] = [
    { key: "range_f", label: "Cooling range R = EWT - LWT", formula: "{ewt_f} - {lwt_f}", unit: "degF" },
    { key: "approach_f", label: "Cooling approach A = LWT - WB", formula: "{lwt_f} - {wet_bulb_f}", unit: "degF" },
    { key: "effectiveness_pct", label: "Thermal effectiveness R / (R + A)", formula: "({range_f} / ({range_f} + {approach_f})) * 100", unit: "%" },
    { key: "thermal_flow_gpm", label: "Thermal flow Q / (500 * R)", formula: "{heat_rejection_btuh} / (500 * {range_f})", unit: "gpm" },
    { key: "evaporation_gpm", label: "Evaporation E = GPM_th * R * f / 1000", formula: "({thermal_flow_gpm} * {range_f} * {evap_latent_fraction}) / 1000", unit: "gpm" },
    { key: "drift_gpm", label: "Drift D = GPM * (drift% / 100)", formula: "{design_flow_gpm} * ({drift_rate_pct} / 100)", unit: "gpm" },
    { key: "makeup_gpm", label: "Total make-up M = E + D + B", formula: "{evaporation_gpm} + {drift_gpm} + {blowdown_gpm}", unit: "gpm" },
  ];

  const cellNote =
    d.redundancy === "n_plus_1"
      ? `${d.dutyCells} duty + ${d.standbyCells} standby (${d.installedCells} installed, N+1)`
      : `${d.dutyCells} duty cell(s), no standby`;

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Thermal Duty and Multi-Cell Summary",
      headers: ["Parameter", "Value", "Unit", "Notes"],
      rows: [
        ["CTI nominal rating", fmt(d.ctiNominalTons, 1), "tons", "Q_rej / 15,000 Btu/h-ton"],
        ["Cell arrangement", String(d.installedCells), "cells", safe(cellNote)],
        ["Flow per duty cell", fmt(d.flowPerCellGpm, 1), "gpm", `Total ${fmt(d.designFlowGpm, 1)} gpm`],
        ["Heat rej per cell", fmt(d.heatRejectionPerCellBtuh / 1000, 1), "MBH", `Total ${fmt(d.heatRejectionMbtuh, 1)} MBH`],
        ["Make-up supply pipe", `${d.recommendedMakeupPipeIn} in`, "Sch 40", `${fmt(d.makeupPipeVelocityFps, 2)} ft/s (<= 5.0 ft/s)`],
      ],
    },
    {
      title: `Water Mass Balance (COC ${fmt(d.effectiveCoc, 2)}, ${d.peakHoursPerDay} h/day peak)`,
      headers: ["Stream", "GPM", "GPH", "Peak gal/day"],
      rows: [
        ["Evaporation (E)", fmt(d.evaporationGpm, 3), fmt(d.evaporationGpm * 60, 1), fmt(d.evaporationGpm * 60 * d.peakHoursPerDay, 0)],
        ["Evap rule-of-thumb", fmt(d.evaporationConservativeGpm, 3), fmt(d.evaporationConservativeGpm * 60, 1), fmt(d.evaporationConservativeGpm * 60 * d.peakHoursPerDay, 0)],
        ["Drift (D)", fmt(d.driftGpm, 4), fmt(d.driftGpm * 60, 2), fmt(d.driftGpm * 60 * d.peakHoursPerDay, 1)],
        ["Blowdown drain (B)", fmt(d.blowdownGpm, 3), fmt(d.blowdownGpm * 60, 1), fmt(d.blowdownGpm * 60 * d.peakHoursPerDay, 0)],
        ["Total make-up (M)", fmt(d.makeupGpm, 3), fmt(d.makeupGph, 1), fmt(d.makeupGpd, 0)],
      ],
    },
    {
      title: "Code, Chemistry and Basin Checks",
      headers: ["Check", "Actual", "Limit", "Status"],
      rows: [
        [
          "Approach (ASHRAE Ch. 40)",
          `${fmt(d.approachF, 1)} degF`,
          ">= 5.0 degF",
          d.approachF >= 5 ? "OK" : "WARN (tight)",
        ],
        [
          "Water chemistry TDS",
          d.basinTdsPpm !== null ? `${fmt(d.basinTdsPpm, 0)} ppm` : "Not given",
          d.maxBasinTdsPpm !== null ? `<= ${fmt(d.maxBasinTdsPpm, 0)} ppm` : "N/C",
          d.waterChemistryPass === null ? "Not checked" : d.waterChemistryPass ? "PASS" : "FAIL",
        ],
        [
          `ASHRAE 90.1 fan (${d.towerType})`,
          d.fanGpmPerHp !== null ? `${fmt(d.fanGpmPerHp, 1)} gpm/hp` : "Not given",
          `>= ${ASHRAE_90_1_MIN_GPM_PER_HP[d.towerType]} gpm/hp`,
          d.fanPowerPass === null ? "Not checked" : d.fanPowerPass ? "PASS" : "FAIL",
        ],
        [
          "Cold-water basin volume",
          d.basinVolumeGal !== null ? `${fmt(d.basinVolumeGal, 0)} gal` : "Not given",
          `>= ${fmt(d.requiredBasinVolumeGal, 0)} gal`,
          d.basinPass === null ? "Not checked" : d.basinPass ? "PASS" : "FAIL",
        ],
      ],
    },
  ];

  const warnings = res.issues.filter((i) => i.severity === "warning");
  const errors = res.issues.filter((i) => i.severity === "error");

  return {
    template: COOLING_TOWER_SHEET_ID,
    title: safe(`Cooling Tower Thermal Duty & Water Balance${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      { section: "ASHRAE Handbook - HVAC Systems & Equipment Ch. 40", note: "Q = 500*GPM*R; E = GPM*R*f_evap/1000; B = max(0, (E - (C-1)*D)/(C-1)); M = E + D + B" },
      { section: "CTI STD-201", note: "Nominal ton = 15,000 Btu/h at 95/85/78 degF (3 gpm/ton)" },
      {
        section: "ASHRAE 90.1-2022 Sec. 6.5.5.3, Table 6.8.1-7",
        note:
          d.fanGpmPerHp !== null
            ? `${TOWER_TYPE_LABELS[d.towerType]}: ${fmt(d.fanGpmPerHp, 2)} gpm/hp vs >= ${d.ashrae901MinGpmPerHp} gpm/hp (${d.fanPowerPass ? "PASS" : "FAIL"})`
            : "Fan HP omitted (not checked)",
      },
      {
        section: "Overall Status",
        note: `${d.passes ? "PASS" : "FAIL"}${errors.length > 0 ? ` (${errors.length} error(s))` : ""}${warnings.length > 0 ? ` (${warnings.length} warning(s))` : ""}`,
      },
      ...errors.map((e, idx) => ({ section: `Error ${idx + 1}`, note: safe(e.message) })),
      ...warnings.map((w, idx) => ({ section: `Note ${idx + 1}`, note: safe(w.message) })),
    ],
    sections,
    result: { key: "makeup_gpm", label: "Total make-up water (GPM)" },
  };
}

export const COOLING_TOWER_SHEET: CalcSheetTemplateRow = {
  id: COOLING_TOWER_SHEET_ID,
  label: "Cooling tower thermal duty, water balance & fan power (ASHRAE Ch. 40 / 90.1)",
  discipline: "mechanical",
  build: (_model, request) => coolingTowerSheetSpec(request),
  // All inputs live on the block options: no model element edit changes its values.
  additionalReads: () => () => false,
};
