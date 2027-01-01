// SPDX-License-Identifier: Apache-2.0
import {
  CALC_OPTION_LENGTH,
  optionPieces,
  readOptionPieces,
  type CalcSheetBuildRequest,
  type CalcSheetInput,
  type CalcSheetSpec,
  type CalcSheetStep,
  type CalcSheetTableSection,
  type CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import {
  ASHRAE901_FAN_POWER_CALC_ID,
  ASHRAE901_FAN_POWER_INPUTS_NOTE,
  SMALL_SYSTEM_EXEMPT_HP,
  ashrae901FanPowerInputSchema,
  runAshrae901FanPower,
  type Ashrae901FanPowerInput,
  type FanRole,
} from "./ashrae901-fan-power";

/**
 * `mech.ashrae901_fan_power` as a live calculation block on a sheet
 * (`CALC_SHEET_POINT`). Flat block options carry `system_type`,
 * `compliance_option`, `design_supply_cfm`, optional `standard`, `system_name`,
 * `mark`, and JSON-encoded `adjustments_json` / `fans_json` (chunked with
 * kernel `optionPieces` whenever longer than `CALC_OPTION_LENGTH`).
 *
 * Validates and solves through the exact same schema and solver as `CALC_POINT`
 * so script and sheet outputs cannot diverge.
 */

export const ASHRAE901_FAN_POWER_SHEET_ID = ASHRAE901_FAN_POWER_CALC_ID;

const KNOWN_OPTS = new Set<string>([
  "system_name",
  "standard",
  "system_type",
  "compliance_option",
  "design_supply_cfm",
  "adjustments_json",
  "fans_json",
  "mark",
  "useBuiltinFallback",
]);

const PIECE_KEY_RE = /^(?:adjustments_json_|fans_json_)\d+$/;

const fmt = (v: number, places: number) => round(v, places).toLocaleString("en-US", { maximumFractionDigits: places });
/** Sanitize text for print-clean sheet rendering (no pipe delimiters or unsupported glyphs). */
const cell = (s: string): string =>
  s
    .replace(/\s*\|\s*/g, " / ")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/×/g, "x")
    .replace(/η/g, "eta")
    .replace(/§/g, "")
    .replace(/–|—/g, "-")
    .replace(/\s+/g, " ")
    .trim();

const ROLE_LABELS: Readonly<Record<FanRole, string>> = {
  supply: "Supply",
  return: "Return",
  relief: "Relief",
  exhaust: "Exhaust",
  series_fan_powered_box: "Series FPB",
};

function encodeJsonOption(key: string, payload: unknown): Record<string, string> {
  const encoded = JSON.stringify(payload);
  if (encoded.length <= CALC_OPTION_LENGTH) return { [key]: encoded };
  return optionPieces(`${key}_`, encoded);
}

function readJsonOption(
  opts: Readonly<Record<string, unknown>>,
  key: string,
): { readonly present: false } | { readonly present: true; readonly value: unknown } | { readonly refused: string } {
  const prefix = `${key}_`;
  const pieces = readOptionPieces(opts, prefix);
  if (pieces !== null && typeof pieces === "object" && "refused" in pieces) return pieces;
  if (pieces !== null && opts[key] !== undefined) {
    return { refused: `Provide either ${key} or its numbered pieces (${prefix}0, ...), not both.` };
  }
  const raw = pieces ?? (typeof opts[key] === "string" ? opts[key] : null);
  if (raw === null) {
    if (opts[key] !== undefined) return { refused: `${key} must be a JSON string.` };
    return { present: false };
  }
  try {
    return { present: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { refused: `The fan power block's ${key} is not valid JSON.` };
  }
}

/** Build flat `CalcBlockSpec` options for `mech.ashrae901_fan_power`, chunking JSON arrays when longer than `CALC_OPTION_LENGTH`. */
export function ashrae901FanPowerSheetOptions(inputs: Ashrae901FanPowerInput, mark?: string): Record<string, string | number> {
  const out: Record<string, string | number> = {
    ...(inputs.system_name !== undefined ? { system_name: inputs.system_name } : {}),
    ...(inputs.standard !== undefined ? { standard: inputs.standard } : {}),
    system_type: inputs.system_type,
    compliance_option: inputs.compliance_option,
    design_supply_cfm: inputs.design_supply_cfm,
    ...(mark !== undefined ? { mark } : {}),
  };
  if (inputs.pressure_drop_adjustments && inputs.pressure_drop_adjustments.length > 0) {
    Object.assign(out, encodeJsonOption("adjustments_json", inputs.pressure_drop_adjustments));
  }
  if (inputs.fans && inputs.fans.length > 0) {
    Object.assign(out, encodeJsonOption("fans_json", inputs.fans));
  }
  return out;
}

/** Parse flat sheet options into the calc's input shape. Unknown or conflicting options are refused, never dropped. */
export function ashrae901FanPowerInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts).filter((k) => !KNOWN_OPTS.has(k) && !PIECE_KEY_RE.test(k)).sort();
  if (unknown.length > 0) {
    return {
      refused: `The fan power limitation block doesn't take ${unknown.join(", ")}: give system_type, compliance_option, design_supply_cfm, optional standard, system_name, mark, adjustments_json, and fans_json.`,
    };
  }
  const adjRead = readJsonOption(opts, "adjustments_json");
  if ("refused" in adjRead) return adjRead;
  const fansRead = readJsonOption(opts, "fans_json");
  if ("refused" in fansRead) return fansRead;

  const inputs: Record<string, unknown> = {
    ...(opts.system_name !== undefined ? { system_name: opts.system_name } : {}),
    ...(opts.standard !== undefined ? { standard: opts.standard } : {}),
    system_type: opts.system_type,
    compliance_option: opts.compliance_option,
    design_supply_cfm: opts.design_supply_cfm,
    ...(adjRead.present ? { pressure_drop_adjustments: adjRead.value } : {}),
    ...(fansRead.present ? { fans: fansRead.value } : {}),
  };
  return { inputs };
}

export function ashrae901FanPowerSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = ashrae901FanPowerInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = ashrae901FanPowerInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The fan power limitation block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const r = runAshrae901FanPower(parsed.data).detail;
  const stdLabel = r.standard === "iecc_2021" ? "IECC 2021 C403.8.1" : "ASHRAE 90.1-2022 6.5.3.1";
  const t1Label = r.standard === "iecc_2021" ? "Table C403.8.1(1)" : "Table 6.5.3.1-1";
  const t2Label = r.standard === "iecc_2021" ? "Table C403.8.1(2)" : "Table 6.5.3.1-2";
  const optLabel = r.complianceOption === "option1_nameplate_hp" ? "Option 1 (Motor Nameplate HP)" : "Option 2 (Fan System BHP)";
  const sysTypeLabel = r.systemType === "constant_volume" ? "Constant Volume (CV)" : "Variable Volume (VAV)";
  const markRaw = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : r.systemName;
  const unitWord = r.complianceOption === "option1_nameplate_hp" ? "HP" : "BHP";

  const inputs: CalcSheetInput[] = [
    {
      key: "design_supply_cfm",
      label: "Design supply airflow CFM_S",
      unit: "cfm",
      bind: { from: "typed", value: r.designSupplyCfm },
      basis: `${sysTypeLabel}, ${optLabel}`,
      maximumFractionDigits: 1,
    },
    {
      key: "base_factor",
      label: `Base allowance factor (${t1Label})`,
      unit: "1",
      bind: { from: "typed", value: r.baseFactor },
      basis: `${stdLabel} ${t1Label} (${unitWord}/CFM)`,
      maximumFractionDigits: 5,
    },
    {
      key: "adjustment_a_bhp",
      label: `Pressure drop adjustment A (${t2Label})`,
      unit: "hp",
      bind: { from: "typed", value: r.appliedAdjustmentABhp },
      basis:
        r.complianceOption === "option2_bhp"
          ? `${r.adjustments.length} item(s): sum(PD x CFM_D / 4131)`
          : "Not applied under Option 1 (Nameplate HP)",
      maximumFractionDigits: 3,
    },
    ...(r.actualHp !== null
      ? [
          {
            key: "actual_hp",
            label: `Actual fan system ${unitWord}`,
            unit: "hp",
            bind: { from: "typed" as const, value: r.actualHp },
            basis: `${r.fans.length} fan(s) in system`,
            maximumFractionDigits: 3,
          },
        ]
      : []),
    ...(r.totalElectricalKw !== null
      ? [
          {
            key: "total_kw_e",
            label: "Total electrical input power kW_e",
            unit: "kW",
            bind: { from: "typed" as const, value: r.totalElectricalKw },
            basis: r.wPerCfm !== null ? `Specific fan power = ${fmt(r.wPerCfm, 3)} W/CFM` : "Sum of per-fan kW_e",
            maximumFractionDigits: 3,
          },
        ]
      : []),
  ];

  const steps: CalcSheetStep[] = [
    {
      key: "base_allowable_hp",
      label: `Base allowable ${unitWord} (CFM_S x factor)`,
      formula: "{design_supply_cfm} * {base_factor}",
      unit: "hp",
    },
    {
      key: "allowable_hp",
      label: `Total allowable fan system ${unitWord}`,
      formula: "{base_allowable_hp} + {adjustment_a_bhp}",
      unit: "hp",
    },
    ...(r.actualHp !== null
      ? [
          {
            key: "margin_hp",
            label: `Power margin (allowable - actual ${unitWord})`,
            formula: "{allowable_hp} - {actual_hp}",
            unit: "hp",
          },
          {
            key: "utilization_pct",
            label: "Fan power utilization (% of limit)",
            formula: "({actual_hp} / {allowable_hp}) * 100",
            unit: "%",
          },
        ]
      : []),
  ];

  const sections: CalcSheetTableSection[] = [];

  if (r.adjustments.length > 0) {
    sections.push({
      title: `Pressure drop adjustments (${t2Label}, A = sum(PD x CFM_D / 4131))`,
      headers: ["Item", "PD (in. w.g.)", "CFM_D", "Credit A (BHP)", "Basis"],
      rows: [
        ...r.adjustments.map((adj) => [
          cell(adj.label),
          `${adj.effectivePdInWg >= 0 ? "+" : ""}${fmt(adj.effectivePdInWg, 3)}`,
          fmt(adj.cfmD, 0),
          `${adj.adjustmentBhp >= 0 ? "+" : ""}${fmt(adj.adjustmentBhp, 3)}`,
          cell(adj.basis),
        ]),
        [
          "Net Adjustment A",
          "",
          "",
          `${r.computedAdjustmentABhp >= 0 ? "+" : ""}${fmt(r.computedAdjustmentABhp, 3)}`,
          r.complianceOption === "option2_bhp" ? "Applied to Option 2 BHP limit" : "Not applied under Option 1",
        ],
      ],
    });
  }

  if (r.fans.length > 0) {
    sections.push({
      title: "Fan system power schedule (BHP and electrical input kW_e)",
      headers: ["Fan", "Role", "CFM", "SP (in. w.g.)", "BHP", "Nameplate HP", "eta_m / eta_vfd", "kW_e"],
      rows: [
        ...r.fans.map((f) => [
          cell(f.name),
          ROLE_LABELS[f.role],
          fmt(f.airflowCfm, 0),
          f.totalStaticPressureInWg !== null ? fmt(f.totalStaticPressureInWg, 2) : "-",
          f.bhp !== null ? fmt(f.bhp, 2) : "-",
          f.nameplateHp !== null ? fmt(f.nameplateHp, 2) : "-",
          f.motorEfficiency !== null ? `${fmt(f.motorEfficiency, 3)} / ${fmt(f.vfdEfficiency, 2)}` : "-",
          f.electricalKw !== null ? fmt(f.electricalKw, 2) : "-",
        ]),
        [
          "System Total",
          `${r.fans.length} fan(s)`,
          fmt(r.designSupplyCfm, 0),
          "",
          r.totalBhp !== null ? fmt(r.totalBhp, 2) : "-",
          r.totalNameplateHp !== null ? fmt(r.totalNameplateHp, 2) : "-",
          r.wPerCfm !== null ? `${fmt(r.wPerCfm, 3)} W/CFM` : "-",
          r.totalElectricalKw !== null ? fmt(r.totalElectricalKw, 2) : "-",
        ],
      ],
    });
  }

  const verdictLine =
    r.status === "PASS" && r.actualHp !== null && r.utilization !== null && r.marginHp !== null
      ? `PASS: ${fmt(r.actualHp, 2)} ${unitWord} <= ${fmt(r.allowableHp, 2)} ${unitWord} (${fmt(r.utilization * 100, 1)}% utilized, margin +${fmt(r.marginHp, 2)} ${unitWord})`
      : r.status === "FAIL" && r.actualHp !== null && r.utilization !== null && r.marginHp !== null
        ? `FAIL: ${fmt(r.actualHp, 2)} ${unitWord} > ${fmt(r.allowableHp, 2)} ${unitWord} (${fmt(r.utilization * 100, 1)}% utilized, over by ${fmt(Math.abs(r.marginHp), 2)} ${unitWord})`
        : `NOT CHECKED: Allowable ${fmt(r.allowableHp, 2)} ${unitWord} (no fans supplied)`;

  return {
    template: ASHRAE901_FAN_POWER_SHEET_ID,
    title: cell(`Fan system power limitation (${stdLabel})${markRaw ? ` - ${markRaw}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      {
        section: `${stdLabel}, ${t1Label}`,
        edition: r.standard === "iecc_2021" ? "2021" : "2022",
        note: cell(`${sysTypeLabel}, ${optLabel}: allowable = ${fmt(r.allowableHp, 3)} ${unitWord}`),
      },
      {
        section: `${stdLabel}, ${t2Label}`,
        edition: r.standard === "iecc_2021" ? "2021" : "2022",
        note: cell(`Pressure drop adjustment A = sum(PD x CFM_D / 4131) = ${fmt(r.appliedAdjustmentABhp, 3)} bhp`),
      },
      ...(r.smallSystemExempt === true
        ? [
            {
              section: "Small-system threshold",
              note: `Total fan nameplate (${fmt(r.totalNameplateHp ?? 0, 2)} hp) <= ${SMALL_SYSTEM_EXEMPT_HP} hp exemption threshold`,
            },
          ]
        : []),
      { section: "Compliance verdict", note: cell(verdictLine) },
      { section: "Basis", note: cell(ASHRAE901_FAN_POWER_INPUTS_NOTE) },
    ],
    sections,
    result:
      r.actualHp !== null
        ? { key: "utilization_pct", label: `Fan power utilization (% of ${fmt(r.allowableHp, 2)} ${unitWord} limit)` }
        : { key: "allowable_hp", label: `Allowable fan system ${unitWord}` },
  };
}

export const ASHRAE901_FAN_POWER_SHEET: CalcSheetTemplateRow = {
  id: ASHRAE901_FAN_POWER_SHEET_ID,
  label: "Fan system power limitation (ASHRAE 90.1-2022 6.5.3.1 / IECC 2021 C403.8.1)",
  discipline: "mechanical",
  build: (_model, request) => ashrae901FanPowerSheetSpec(request),
  additionalReads: () => () => false,
};
