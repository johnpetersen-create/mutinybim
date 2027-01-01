// SPDX-License-Identifier: Apache-2.0
import { round } from "@permitzip/bim-calc";
import {
  optionPieces,
  readOptionPieces,
  type CalcSheetBuildRequest,
  type CalcSheetInput,
  type CalcSheetSpec,
  type CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { LPD_COMPLIANCE_CALC_ID } from "./lpd-compliance-id";
import {
  evaluateLpdCompliance,
  lpdComplianceInputSchema,
  type LpdComplianceInput,
  type LpdComplianceParsedInput,
} from "./lpd-compliance";
import { LPD_EDITION_META } from "./lpd-compliance-tables";

/**
 * `electrical.lpd_compliance` as a live calculation sheet block on a drawing
 * sheet (`CALC_SHEET_POINT`). Stores the compliance payload cleanly across
 * chunked scalar options (`lpd_0`, `lpd_1`, … <= 400 chars each) so multi-space
 * schedules never truncate, and prints a compact, zero-overlap compliance table.
 */

export const LPD_COMPLIANCE_SHEET_ID = LPD_COMPLIANCE_CALC_ID;

const PAYLOAD_PREFIX = "lpd_";
const MAX_PAYLOAD_PIECES = 40;

const printable = (text: string): string =>
  text
    .replace(/…/g, "...")
    .replace(/[–—]/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/²/g, "^2")
    .replace(/≤/g, "<=")
    .replace(/≥/g, ">=")
    .replace(/×/g, "x")
    .replace(/§/g, "Sec. ")
    .replace(/Δ/g, "d");

const fmtNum = (n: number, places: number): string =>
  round(n, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });

const fmtW = (n: number): string =>
  Math.abs(n - Math.round(n)) < 0.005
    ? Math.round(n).toLocaleString("en-US")
    : round(n, 1).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Encode a validated LPD compliance input into flat scalar sheet block options. */
export function lpdComplianceBlockOptions(
  input: LpdComplianceInput,
): Readonly<Record<string, string>> | { readonly refused: string } {
  const parsed = lpdComplianceInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `Invalid LPD compliance input: ${first ? `${first.path.join(".") || "input"}: ${first.message}` : "check inputs"}`,
    };
  }
  const serialized = JSON.stringify(parsed.data);
  const pieces = optionPieces(PAYLOAD_PREFIX, serialized);
  if (Object.keys(pieces).length > MAX_PAYLOAD_PIECES) {
    return {
      refused: `LPD compliance payload requires ${Object.keys(pieces).length} option chunks (max ${MAX_PAYLOAD_PIECES}). Reduce fixture descriptions or space count.`,
    };
  }
  return pieces;
}

/** Decode and validate a sheet block's flat options back into a parsed LPD compliance input. */
export function lpdComplianceInputFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly input: LpdComplianceParsedInput } | { readonly refused: string } {
  const opts = options ?? {};
  const piecePattern = /^lpd_\d+$/;
  const unknown = Object.keys(opts)
    .filter((k) => !piecePattern.test(k) && k !== "useBuiltinFallback")
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The LPD compliance block only accepts encoded ${PAYLOAD_PREFIX}<n> options (via lpdComplianceBlockOptions); unknown key(s): ${unknown.join(", ")}.`,
    };
  }
  const raw = readOptionPieces(opts, PAYLOAD_PREFIX);
  if (raw === null) {
    return {
      refused: `The LPD compliance block is missing its ${PAYLOAD_PREFIX}0 payload. Place it with electrical.lpdComplianceBlock or lpdComplianceBlockOptions.`,
    };
  }
  if (typeof raw !== "string") return raw;
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return { refused: "The LPD compliance block payload is not valid JSON." };
  }
  const parsed = lpdComplianceInputSchema.safeParse(decoded);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `Invalid LPD compliance block options: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check options"}`,
    };
  }
  return { input: parsed.data };
}

export function lpdComplianceSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const decoded = lpdComplianceInputFromOptions(request.options);
  if ("refused" in decoded) return decoded;
  const result = evaluateLpdCompliance(decoded.input);
  const meta = LPD_EDITION_META[result.edition];
  const methodLabel = result.method === "building_area" ? "Building-Area Method" : "Space-by-Space Method";
  const tableLabel = result.method === "building_area" ? meta.buildingAreaTable : meta.spaceBySpaceTable;
  const hasPaf = result.total_paf_credit_w > 0;

  const titlePrefix = result.project_name ? `${printable(result.project_name)} - ` : "";
  const title = `${titlePrefix}LPD Compliance (${meta.label}, ${methodLabel}): ${result.status}`;

  const inputs: CalcSheetInput[] = [
    {
      key: "total_area_sqft",
      label: "Total Lighted Area",
      unit: "ft2",
      bind: { from: "typed", value: round(result.total_area_sqft, 2) },
      maximumFractionDigits: 1,
      basis: `${result.spaces.length} ${result.method === "building_area" ? "building" : "space"}(s), ${meta.label} ${tableLabel}`,
    },
    {
      key: "total_connected_w",
      label: "Total Connected Lighting Power",
      unit: "W",
      bind: { from: "typed", value: round(result.total_connected_w, 2) },
      maximumFractionDigits: 1,
      basis: hasPaf
        ? `Connected before ${fmtW(result.total_paf_credit_w)} W PAF credit (${fmtW(result.total_effective_connected_w)} W effective)`
        : "Connected luminaire input wattage",
    },
    ...(hasPaf
      ? [
          {
            key: "total_paf_credit_w",
            label: "Control PAF Credit",
            unit: "W",
            bind: { from: "typed" as const, value: round(result.total_paf_credit_w, 2) },
            maximumFractionDigits: 1,
            basis: `${meta.label} ${meta.pafTable} explicit control credit`,
          },
          {
            key: "total_effective_connected_w",
            label: "Effective Connected Power",
            unit: "W",
            bind: { from: "typed" as const, value: round(result.total_effective_connected_w, 2) },
            maximumFractionDigits: 1,
            basis: "Connected W minus PAF credit W",
          },
        ]
      : []),
    {
      key: "total_allowed_w",
      label: "Total Allowed Lighting Power",
      unit: "W",
      bind: { from: "typed", value: round(result.total_allowed_w, 2) },
      maximumFractionDigits: 1,
      basis: `${meta.label} ${tableLabel} (${fmtNum(result.overall_allowed_lpd_w_sqft, 3)} W/ft^2 overall)`,
    },
    {
      key: "overall_effective_lpd",
      label: hasPaf ? "Overall Effective LPD" : "Overall Actual LPD",
      unit: "W/ft2",
      bind: { from: "typed", value: round(result.overall_effective_lpd_w_sqft, 3) },
      maximumFractionDigits: 3,
      basis: `${result.status}: ${fmtNum(result.percent_below_code, 1)}% below code (util ${fmtNum(result.utilization, 3)})`,
    },
  ];

  const spaceHeaders = hasPaf
    ? ["Space", "Area (ft^2)", "Allow LPD", "Allow W", "Conn W", "PAF W", "Eff W", "Eff LPD", "Status"]
    : ["Space", "Area (ft^2)", "Allow LPD", "Allow W", "Conn W", "Act LPD", "Margin W", "Status"];

  const spaceRows = result.spaces.map((sp) => {
    const label = sp.id === "building" ? printable(sp.name) : `${printable(sp.id)} ${printable(sp.name)}`;
    const statusText = sp.over_space_budget ? "OVER" : "OK";
    if (hasPaf) {
      return [
        label,
        fmtW(sp.area_sqft),
        fmtNum(sp.allowance_w_sqft, 2),
        fmtW(sp.allowed_w),
        fmtW(sp.connected_w),
        sp.paf_credit_w > 0 ? `-${fmtW(sp.paf_credit_w)}` : "0",
        fmtW(sp.effective_connected_w),
        fmtNum(sp.effective_lpd_w_sqft, 3),
        statusText,
      ];
    }
    const marginStr = sp.delta_w >= 0 ? `+${fmtW(sp.delta_w)}` : fmtW(sp.delta_w);
    return [
      label,
      fmtW(sp.area_sqft),
      fmtNum(sp.allowance_w_sqft, 2),
      fmtW(sp.allowed_w),
      fmtW(sp.connected_w),
      fmtNum(sp.actual_lpd_w_sqft, 3),
      marginStr,
      statusText,
    ];
  });

  const totalsHeaders = ["Code / Method", "Area (ft^2)", "Allow W", "Eff Conn W", "Overall LPD", "Margin W (%)", "Status"];
  const marginPct = `${result.power_margin_w >= 0 ? "+" : ""}${fmtW(result.power_margin_w)} W (${fmtNum(result.percent_below_code, 1)}%)`;
  const totalsRow = [
    `${meta.label} (${result.method === "building_area" ? "Bldg Area" : "Space-by-Space"})`,
    fmtW(result.total_area_sqft),
    fmtW(result.total_allowed_w),
    fmtW(result.total_effective_connected_w),
    `${fmtNum(result.overall_effective_lpd_w_sqft, 3)} / ${fmtNum(result.overall_allowed_lpd_w_sqft, 3)}`,
    marginPct,
    result.status,
  ];

  return {
    template: LPD_COMPLIANCE_SHEET_ID,
    title: printable(title),
    inputs,
    lookups: [],
    steps: [
      {
        key: "power_margin_w",
        label: "Compliance Margin (Allowed - Effective)",
        formula: hasPaf ? "{total_allowed_w} - {total_effective_connected_w}" : "{total_allowed_w} - {total_connected_w}",
        unit: "W",
      },
    ],
    checks: [],
    citations: [
      { section: `${meta.code} ${tableLabel}`, edition: meta.edition, note: `${methodLabel} interior lighting power density allowance` },
      ...(result.method === "space_by_space"
        ? [{ section: `${meta.code} ${printable(meta.tradeOffClause)}`, edition: meta.edition, note: "Space-by-space interior lighting power trade-off rule" }]
        : []),
      ...(hasPaf ? [{ section: `${meta.code} ${meta.pafTable}`, edition: meta.edition, note: "Control Power Adjustment Factors (PAF)" }] : []),
      ...result.warnings.map((w) => ({ section: "Review Note", note: printable(w) })),
    ],
    sections: [
      {
        title: result.method === "building_area" ? "Building Lighting Power Summary" : "Per-Space LPD Schedule",
        headers: spaceHeaders,
        rows: spaceRows,
      },
      {
        title: "Building Compliance Totals",
        headers: totalsHeaders,
        rows: [totalsRow],
      },
    ],
    result: { key: "power_margin_w", label: `Power Margin (${result.status})` },
  };
}

export const LPD_COMPLIANCE_SHEET: CalcSheetTemplateRow = {
  id: LPD_COMPLIANCE_SHEET_ID,
  label: "Interior Lighting Power Density (LPD) compliance (ASHRAE 90.1 / IECC)",
  discipline: "electrical",
  build: (_model, request) => lpdComplianceSheetSpec(request),
  // All compliance inputs are carried directly on the block.
  additionalReads: () => () => false,
};
