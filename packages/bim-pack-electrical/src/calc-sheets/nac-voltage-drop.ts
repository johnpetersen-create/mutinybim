// SPDX-License-Identifier: Apache-2.0
import {
  optionPieces,
  readOptionPieces,
  type CalcSheetBuildRequest,
  type CalcSheetInput,
  type CalcSheetSpec,
  type CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import {
  NAC_VOLTAGE_DROP_SHEET_ID,
  NacVoltageDropInputError,
  nacVoltageDropInputSchema,
  runNacVoltageDrop,
  type NacVoltageDropInput,
} from "../calc/nac-voltage-drop";

export { NAC_VOLTAGE_DROP_SHEET_ID };

const OPTION_PREFIX = "nac";
const KNOWN_EXTRA_KEYS = new Set(["mark", "useBuiltinFallback"]);

/** Sanitize cell text: printable ASCII punctuation and NEVER embed pipe characters (`|`). */
function cleanCell(raw: string): string {
  return raw
    .replace(/\|/g, "/")
    .replace(/[–—]/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/°/g, " deg ")
    .replace(/\s+/g, " ")
    .trim();
}

function fmt(n: number, digits = 2): string {
  return round(n, digits).toFixed(digits);
}

/**
 * Encodes a validated `NacVoltageDropInput` into chunked flat calc-block options
 * (`nac0`, `nac1`, ..., each <= 400 chars per kernel `CALC_OPTION_LENGTH`) plus optional `mark`.
 */
export function nacVoltageDropSheetOptions(
  input: NacVoltageDropInput,
  extra: { readonly mark?: string } = {},
): Readonly<Record<string, string>> {
  const parsed = nacVoltageDropInputSchema.parse(input);
  const out: Record<string, string> = optionPieces(OPTION_PREFIX, JSON.stringify(parsed));
  const mark = extra.mark ?? parsed.mark;
  if (mark !== undefined && mark.trim().length > 0) {
    out.mark = mark.trim();
  }
  return out;
}

/** Decodes chunked calc-block options back to a validated `NacVoltageDropInput`. Refuses unknown keys or corrupted JSON. */
export function nacVoltageDropInputFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly input: NacVoltageDropInput; readonly mark?: string } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_EXTRA_KEYS.has(k) && !/^nac\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `Fire alarm NAC voltage drop block does not accept option(s): ${unknown.join(", ")}. Build options with electrical.nacVoltageDropBlock or nacVoltageDropSheetOptions.`,
    };
  }
  const encoded = readOptionPieces(opts, OPTION_PREFIX);
  if (encoded === null) {
    return {
      refused: "Fire alarm NAC voltage drop block has no input payload (nac0..). Place it with electrical.nacVoltageDropBlock or supply nacVoltageDropSheetOptions(input).",
    };
  }
  if (typeof encoded !== "string") return encoded;
  let raw: unknown;
  try {
    raw = JSON.parse(encoded);
  } catch {
    return { refused: "Fire alarm NAC voltage drop block payload (nac0..) is not valid JSON." };
  }
  const parsed = nacVoltageDropInputSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `Fire alarm NAC voltage drop block inputs are invalid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check inputs"}`,
    };
  }
  const mark =
    typeof opts.mark === "string" && opts.mark.trim().length > 0
      ? opts.mark.trim()
      : parsed.data.mark;
  return { input: parsed.data, ...(mark !== undefined ? { mark } : {}) };
}

/**
 * Builds the live `electrical.nac_voltage_drop` calculation sheet block:
 * - Design Basis & Circuit Summary inputs (class, AWG, battery start, UL min, usable current, battery Ah)
 * - Segment-by-Segment Voltage Drop Schedule (or Lumped End-of-Line Summary)
 * - Compliance & Secondary Battery Sizing Summary (NFPA 72 §10.6.7.2 + UL 864/1971)
 */
export function nacVoltageDropSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const decoded = nacVoltageDropInputFromOptions(request.options);
  if ("refused" in decoded) return decoded;

  let detail: ReturnType<typeof runNacVoltageDrop>["detail"];
  try {
    detail = runNacVoltageDrop(decoded.input).detail;
  } catch (err) {
    if (err instanceof NacVoltageDropInputError) return { refused: err.message };
    throw err;
  }

  const typed = (
    key: string,
    label: string,
    unit: string,
    value: number,
    basis: string,
    digits = 2,
  ): CalcSheetInput => ({
    key,
    label: cleanCell(label),
    unit,
    bind: { from: "typed", value },
    basis: cleanCell(basis),
    maximumFractionDigits: digits,
  });

  const classLabel = detail.circuitClass === "class_a" ? "Class A Return Loop" : "Class B Radial (EOLR)";
  const methodLabel = detail.method === "point_to_point" ? "Point-to-Point Segments" : "Lumped End-of-Line";

  // Strictly alphabetical snake_case keys with ZERO digits (secret-scan hygiene).
  const inputs: CalcSheetInput[] = [
    typed(
      "battery_start_v",
      "Discharged battery start voltage",
      "V",
      round(detail.panelBatteryMinV, 2),
      `${fmt(detail.panelNominalV, 1)} V nominal; UL 864 minimum ${fmt(detail.minApplianceOperatingV, 1)} V at EOL`,
      2,
    ),
    typed(
      "conductor_r",
      `Copper DC resistance (${detail.wireAwg} AWG)`,
      "ohm/kft",
      round(detail.resistanceOhmPerKft, 3),
      `NEC Ch. 9 Table 8 at ${fmt(detail.ambientTempC, 0)} deg C; ${classLabel}, ${methodLabel}`,
      3,
    ),
    typed(
      "effective_run_ft",
      "Effective fault run length",
      "ft",
      round(detail.effectiveFaultLoopFt, 1),
      detail.returnLegFt !== null
        ? `Outgoing ${fmt(detail.totalRunFt, 1)} ft + return ${fmt(detail.returnLegFt, 1)} ft (${detail.governingFeedDirection})`
        : `One-way path ${fmt(detail.totalRunFt, 1)} ft`,
      1,
    ),
    typed(
      "alarm_current_a",
      "Total NAC alarm current",
      "A",
      round(detail.totalAlarmCurrentA, 3),
      `Rating ${fmt(detail.panelNacRatingA, 2)} A; usable limit ${fmt(detail.usableCircuitLimitA, 2)} A (${fmt(detail.spareCurrentMarginPct, 0)}% spare)`,
      3,
    ),
    typed(
      "voltage_drop_v",
      "Worst-case voltage drop",
      "V",
      round(detail.worstCaseVdV, 2),
      `${fmt(detail.voltageDropPct, 2)}% of ${fmt(detail.panelNominalV, 1)} V nominal (limit <= ${fmt(detail.maxVdPct, 1)}%)`,
      2,
    ),
    typed(
      "min_operating_v",
      "UL minimum appliance voltage",
      "V",
      round(detail.minApplianceOperatingV, 2),
      `Recommended min wire: ${detail.recommendedWireAwg ? `${detail.recommendedWireAwg} AWG Cu` : "Split NAC / Booster"}`,
      2,
    ),
    typed(
      "required_battery_ah",
      "Required secondary battery capacity",
      "Ah",
      round(detail.battery.requiredBatteryAh, 2),
      `${fmt(detail.battery.standbyHours, 0)} hr standby (${fmt(detail.battery.standbyAh, 2)} Ah) + ${fmt(detail.battery.alarmMinutes, 0)} min alarm (${fmt(detail.battery.alarmAh, 2)} Ah) x ${fmt(detail.battery.batterySafetyFactor, 2)}`,
      2,
    ),
  ];

  const segmentRows = detail.segments.map((seg) => [
    cleanCell(seg.label),
    fmt(seg.distanceFt, 1),
    detail.method === "point_to_point" ? String(seg.applianceCount) : "-",
    fmt(seg.localCurrentA, 2),
    fmt(seg.cumulativeCurrentA, 2),
    fmt(seg.segmentVdV, 2),
    fmt(seg.cumulativeVdV, 2),
    fmt(seg.nodeVoltageV, 2),
    seg.nodeVoltageOk ? "OK" : "FAIL",
  ]);

  const complianceRows: readonly (readonly string[])[] = [
    ["Circuit Class and Method", cleanCell(`${classLabel}; ${methodLabel}`)],
    ["Selected Conductor", cleanCell(`${detail.wireAwg} AWG Cu (${fmt(detail.resistanceOhmPerKft, 3)} ohm/kft at ${fmt(detail.ambientTempC, 0)} deg C)`)],
    ["Recommended Minimum Wire", detail.recommendedWireAwg ? `${detail.recommendedWireAwg} AWG Cu` : "Split NAC or add booster"],
    ["Worst-Case Voltage Drop", `${fmt(detail.worstCaseVdV, 2)} V (${fmt(detail.voltageDropPct, 2)}% of ${fmt(detail.panelNominalV, 1)} V)`],
    ["End-of-Line Appliance Voltage", `${fmt(detail.eolVoltageV, 2)} V vs ${fmt(detail.minApplianceOperatingV, 1)} V min (${detail.compliance.eolVoltageOk ? "PASS" : "FAIL"})`],
    [
      "Circuit Current and Spare Reserve",
      `${fmt(detail.totalAlarmCurrentA, 2)} A / ${fmt(detail.usableCircuitLimitA, 2)} A usable (${fmt(detail.circuitUtilizationPct, 1)}% of ${fmt(detail.panelNacRatingA, 1)} A; ${detail.compliance.spareMarginOk ? "PASS" : "FAIL"})`,
    ],
    [
      "Secondary Battery (NFPA 72 10.6.7.2)",
      cleanCell(
        `Req ${fmt(detail.battery.requiredBatteryAh, 2)} Ah; Standard ${detail.battery.selectedBatteryAh !== null ? `${detail.battery.selectedBatteryAh} Ah pair` : ">100 Ah"}${detail.battery.providedBatteryAh !== null ? `; Provided ${fmt(detail.battery.providedBatteryAh, 1)} Ah` : ""} (${detail.compliance.batteryCapacityOk ? "PASS" : "FAIL"})`,
      ),
    ],
    ["Overall NAC Status", detail.status],
  ];

  const sections = [
    {
      title: detail.method === "point_to_point" ? "Segment Voltage Drop Schedule" : "Lumped End-of-Line Voltage Drop",
      headers: ["Segment", "Dist (ft)", "Qty", "Local (A)", "Cum (A)", "dV (V)", "Cum dV (V)", "Node (V)", "Check"],
      rows: segmentRows,
    },
    {
      title: "Compliance and Secondary Battery Summary",
      headers: ["Check", "Result"],
      rows: complianceRows,
    },
    ...(detail.failedChecks.length > 0
      ? [
          {
            title: "Non-Compliance Findings",
            headers: ["Item", "Finding"],
            rows: detail.failedChecks.map((f, idx) => [String(idx + 1), cleanCell(f)]),
          },
        ]
      : []),
  ];

  const markSuffix = decoded.mark ? ` - ${cleanCell(decoded.mark)}` : "";

  return {
    template: NAC_VOLTAGE_DROP_SHEET_ID,
    title: cleanCell(`NFPA 72 Fire Alarm NAC Voltage Drop${markSuffix} (${detail.status})`),
    inputs,
    lookups: [],
    steps: [
      {
        key: "eol_voltage_v",
        label: "End-of-line appliance voltage (V_batt - dV)",
        formula: "{battery_start_v} - {voltage_drop_v}",
        unit: "V",
      },
      {
        key: "eol_margin_v",
        label: "End-of-line margin above UL minimum (V_eol - V_min)",
        formula: "{eol_voltage_v} - {min_operating_v}",
        unit: "V",
      },
    ],
    checks: [],
    citations: [
      { section: "NFPA 72 10.6.7.2", edition: "2022", note: "Secondary power supply 24 hr standby + 5/15 min alarm + 20% aging factor" },
      { section: "NFPA 72 12.3 & 18.4/18.5", edition: "2022", note: "Class A single open-fault loop & Class B notification appliance circuit operation" },
      { section: "UL 864 / UL 464 / UL 1971", edition: "10th Ed", note: "24 VDC regulated 16.0-33.0 V window from 20.4 V discharged battery" },
      { section: "NEC Chapter 9 Table 8", edition: "2023", note: "Uncoated copper DC conductor resistance at 75 deg C with Note 2 temperature adjustment" },
    ],
    sections,
    result: { key: "eol_voltage_v", label: `End-of-line voltage (${detail.status}) [V]` },
  };
}

export const NAC_VOLTAGE_DROP_SHEET: CalcSheetTemplateRow = {
  id: NAC_VOLTAGE_DROP_SHEET_ID,
  label: "NFPA 72 fire alarm NAC voltage drop",
  discipline: "electrical",
  build: (_model, request) => nacVoltageDropSheetSpec(request),
  additionalReads: () => () => false,
};
