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
  CABLE_TRAY_NEC392_SHEET_ID,
  CABLE_VOLTAGE_CLASS_LABELS,
  CableTrayNec392InputError,
  cableTrayNec392InputSchema,
  runCableTrayNec392,
  type CableTrayNec392Input,
} from "../calc/cable-tray-nec392";

export { CABLE_TRAY_NEC392_SHEET_ID };

const OPTION_PREFIX = "ct";
const KNOWN_EXTRA_KEYS = new Set(["mark", "useBuiltinFallback"]);

/** Clean printable sheet cell text: never embed pipe (`|`), always single-line. */
function cleanCell(raw: string): string {
  return raw
    .replace(/\|/g, ";")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function fmt(n: number, digits = 2): string {
  return round(n, digits).toFixed(digits);
}

/**
 * Encodes a validated `CableTrayNec392Input` into chunked flat calc-block options
 * (`ct0`, `ct1`, ..., each <= 400 chars per kernel `CALC_OPTION_LENGTH`) plus optional `mark`.
 */
export function cableTrayNec392SheetOptions(
  input: CableTrayNec392Input,
  extra: { readonly mark?: string } = {},
): Readonly<Record<string, string>> {
  const parsed = cableTrayNec392InputSchema.parse(input);
  const out: Record<string, string> = optionPieces(OPTION_PREFIX, JSON.stringify(parsed));
  const mark = extra.mark ?? parsed.mark;
  if (mark !== undefined && mark.trim().length > 0) {
    out.mark = mark.trim();
  }
  return out;
}

/** Decodes chunked calc-block options back to a validated `CableTrayNec392Input`. Refuses unknown keys or corrupted JSON. */
export function cableTrayNec392InputFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly input: CableTrayNec392Input; readonly mark?: string } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_EXTRA_KEYS.has(k) && !/^ct\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `NEC 392 cable tray block does not accept option(s): ${unknown.join(", ")}. Build options with electrical.cableTrayNec392Block or cableTrayNec392SheetOptions.`,
    };
  }
  const encoded = readOptionPieces(opts, OPTION_PREFIX);
  if (encoded === null) {
    return {
      refused: "NEC 392 cable tray block has no input payload (ct0..). Place it with electrical.cableTrayNec392Block or supply cableTrayNec392SheetOptions(input).",
    };
  }
  if (typeof encoded !== "string") return encoded;
  let raw: unknown;
  try {
    raw = JSON.parse(encoded);
  } catch {
    return { refused: "NEC 392 cable tray block payload (ct0..) is not valid JSON." };
  }
  const parsed = cableTrayNec392InputSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `NEC 392 cable tray block inputs are invalid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check inputs"}`,
    };
  }
  const mark =
    typeof opts.mark === "string" && opts.mark.trim().length > 0
      ? opts.mark.trim()
      : parsed.data.mark;
  return { input: parsed.data, ...(mark !== undefined ? { mark } : {}) };
}

/**
 * Builds the live `electrical.cable_tray_nec392` calculation sheet block:
 * - Tray & Design Basis inputs (width, depth, span, cable count, fill, ampacity factor, cable load, NEMA class)
 * - Cable Schedule table (pipe-free cells, single-line headers)
 * - NEC 392 & NEMA VE 1 Compliance Summary
 */
export function cableTrayNec392SheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const decoded = cableTrayNec392InputFromOptions(request.options);
  if ("refused" in decoded) return decoded;

  let detail: ReturnType<typeof runCableTrayNec392>["detail"];
  try {
    detail = runCableTrayNec392(decoded.input).detail;
  } catch (err) {
    if (err instanceof CableTrayNec392InputError) return { refused: err.message };
    throw err;
  }

  const { fill, ampacity, voltageSeparation, structural, compliance } = detail;
  const typed = (key: string, label: string, unit: string, value: number, basis: string, digits = 2): CalcSheetInput => ({
    key,
    label: cleanCell(label),
    unit,
    bind: { from: "typed", value },
    basis: cleanCell(basis),
    maximumFractionDigits: digits,
  });

  // All CalcSheetInput and CalcSheetStep keys are strictly alphabetical snake_case with ZERO digits.
  const inputs: CalcSheetInput[] = [
    typed(
      "tray_w",
      "Tray inside width",
      "in",
      detail.trayWidthIn,
      `${detail.trayTypeLabel} tray${detail.trayWidthAutoSized ? " (auto-sized)" : ""}; depth ${detail.trayDepthIn} in`,
      1,
    ),
    typed(
      "span_ft",
      "Support span",
      "ft",
      structural.supportSpanFt,
      structural.requiredNemaLoadClass
        ? `NEMA VE 1 Class ${structural.requiredNemaLoadClass} (${structural.requiredWorkingLoadLbPerFt} lb/ft working, SF 1.5)`
        : "Exceeds standard NEMA VE 1 class",
      1,
    ),
    typed(
      "cable_cnt",
      "Total cables",
      "1",
      detail.totalCableCount,
      `${detail.cables.length} cable type(s); ${fill.ruleClause}`,
      0,
    ),
    typed(
      "fill_pct",
      "Tray fill utilization",
      "pct",
      round(fill.fillUtilizationPct, 2),
      fill.formulaSummary,
      2,
    ),
    typed(
      "spare_req",
      "Target future spare",
      "pct",
      detail.futureSparePct,
      `Design max fill ${fmt(100 - detail.futureSparePct, 1)}% of NEC allowable`,
      1,
    ),
    typed(
      "amp_factor",
      "Ampacity adjustment factor",
      "1",
      ampacity.adjustmentFactor,
      `${ampacity.clause}; base ${ampacity.baseFactor}${ampacity.coveredUnventilated ? " x 0.95 solid cover" : ""}`,
      4,
    ),
    typed(
      "cable_wt",
      "Installed cable weight",
      "plf",
      round(structural.totalCableWeightLbPerFt, 2),
      structural.specifiedNemaLoadClass
        ? `Checked vs specified NEMA ${structural.specifiedNemaLoadClass} (${structural.specifiedWorkingLoadLbPerFt} lb/ft)`
        : structural.requiredNemaLoadClass
          ? `Requires NEMA ${structural.requiredNemaLoadClass} (${structural.requiredWorkingLoadLbPerFt} lb/ft)`
          : "Exceeds 100 lb/ft NEMA Class C",
      2,
    ),
    ...(detail.recommendedTrayWidthIn !== null
      ? [
          typed(
            "rec_width",
            "Recommended tray width",
            "in",
            detail.recommendedTrayWidthIn,
            `Smallest standard width meeting NEC fill + ${detail.futureSparePct}% spare`,
            0,
          ),
        ]
      : []),
  ];

  const cableRows = detail.cables.map((c) => [
    cleanCell(c.label),
    cleanCell(c.categoryLabel),
    cleanCell(CABLE_VOLTAGE_CLASS_LABELS[c.voltageClass]),
    String(c.count),
    fmt(c.outerDiameterIn, 2),
    fmt(c.totalDiameterIn, 2),
    fmt(c.totalAreaIn2, 3),
    fmt(c.totalWeightLbPerFt, 2),
  ]);

  const complianceRows: readonly (readonly string[])[] = [
    [
      "NEC 392.22 Cable Fill",
      cleanCell(fill.formulaSummary),
      `${fmt(fill.fillUtilizationPct, 2)}% (limit 100%)`,
      compliance.fillOk ? "PASS" : "FAIL",
    ],
    [
      "Future Spare Capacity",
      `Available ${fmt(fill.spareCapacityPct, 2)}% vs target ${fmt(detail.futureSparePct, 1)}%`,
      detail.recommendedTrayWidthIn !== null ? `Rec. width ${detail.recommendedTrayWidthIn} in` : "Split trays",
      compliance.spareCapacityOk ? "PASS" : "FAIL",
    ],
    [
      "NEC 392.20 Voltage Separation",
      cleanCell(voltageSeparation.advisory),
      voltageSeparation.barrierRequired ? "Barrier required" : "None required",
      compliance.voltageSeparationOk ? "PASS" : "FAIL",
    ],
    [
      "NEC 392.80 Ampacity Factor",
      cleanCell(ampacity.basis),
      `${fmt(ampacity.adjustmentFactor, 4)} (${ampacity.coveredUnventilated ? "covered" : "uncovered"})`,
      "INFO",
    ],
    [
      "NEMA VE 1 Structural Load",
      `${fmt(structural.totalCableWeightLbPerFt, 2)} lb/ft at ${fmt(structural.supportSpanFt, 1)} ft span`,
      structural.requiredNemaLoadClass
        ? `Class ${structural.requiredNemaLoadClass} (${structural.requiredWorkingLoadLbPerFt} lb/ft)`
        : "Exceeds 20C / 100 lb/ft",
      compliance.structuralLoadOk ? "PASS" : "FAIL",
    ],
    [
      "Overall Tray Status",
      cleanCell(`${detail.trayWidthIn} in x ${detail.trayDepthIn} in ${detail.trayTypeLabel} Tray`),
      cleanCell(detail.mark ?? "Cable Tray"),
      detail.status,
    ],
  ];

  const sections = [
    {
      title: "Cable Schedule",
      headers: ["Cable", "NEC Category", "Voltage", "Qty", "OD (in)", "Sum D (in)", "Area (in2)", "Wt (lb/ft)"],
      rows: cableRows,
    },
    {
      title: "NEC 392 & NEMA VE 1 Compliance Summary",
      headers: ["Check", "Basis / Detail", "Result / Rating", "Status"],
      rows: complianceRows,
    },
    ...(detail.warnings.length > 0
      ? [
          {
            title: "Advisories & Warnings",
            headers: ["#", "Finding"],
            rows: detail.warnings.map((w, idx) => [String(idx + 1), cleanCell(w)]),
          },
        ]
      : []),
  ];

  const headingMark = decoded.mark ? ` - ${cleanCell(decoded.mark)}` : "";

  return {
    template: CABLE_TRAY_NEC392_SHEET_ID,
    title: cleanCell(`NEC 392 Cable Tray Fill${headingMark} (${detail.status})`),
    inputs,
    lookups: [],
    steps: [
      { key: "spare_avail", label: "Available spare capacity (100 - fill)", formula: "100 - {fill_pct}", unit: "pct" },
    ],
    checks: [],
    citations: [
      { section: "NFPA 70 (NEC) Table 392.22(A) & (B)", edition: "2023", note: "Multiconductor and single-conductor cable tray fill limits including Col 2 / Col 4 formulas" },
      { section: "NFPA 70 (NEC) 392.20(A)-(B)", edition: "2023", note: "Solid fixed barrier requirements when mixing voltage classes in a common cable tray" },
      { section: "NFPA 70 (NEC) 392.80(A)(1)-(2)", edition: "2023", note: "Cable tray ampacity adjustment factors including 0.95 solid unventilated cover derating" },
      { section: "NEMA VE 1 / VE 2", edition: "2017", note: "Metal cable tray working load classes (8A-20C: 50/75/100 lb/ft, 1.5 destruction safety factor)" },
    ],
    sections,
    result: { key: "spare_avail", label: cleanCell(`Available spare capacity (${detail.status}; NEMA ${structural.requiredNemaLoadClass ?? "N/A"}) [%]`) },
  };
}

export const CABLE_TRAY_NEC392_TEMPLATE: CalcSheetTemplateRow = {
  id: CABLE_TRAY_NEC392_SHEET_ID,
  label: "NEC 392 cable tray fill & NEMA VE 1 load class",
  discipline: "electrical",
  build: (_model, request) => cableTrayNec392SheetSpec(request),
  // Self-contained inputs stored on the block: no model element edit alters the calculation.
  additionalReads: () => () => false,
};
