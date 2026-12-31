// SPDX-License-Identifier: Apache-2.0
import { optionPieces, readOptionPieces, type CalcSheetBuildRequest, type CalcSheetInput, type CalcSheetSpec, type CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import {
  FIRE_HYDRAULICS_SHEET_ID,
  FIRE_PIPE_SCHEDULE_LABELS,
  FireHydraulicsInputError,
  fireHydraulicsInputSchema,
  runFireHydraulics,
  type FireHydraulicsInput,
  type FireHydraulicsSegmentResult,
} from "../calc/plumbing/fire-hydraulics";

export { FIRE_HYDRAULICS_SHEET_ID };

const OPTION_PREFIX = "fh";
const KNOWN_EXTRA_KEYS = new Set(["mark", "useBuiltinFallback"]);

/**
 * Encodes a validated `FireHydraulicsInput` into chunked flat calc-block options
 * (`fh0`, `fh1`, ..., each <= 400 chars per kernel `CALC_OPTION_LENGTH`) plus optional `mark`.
 */
export function fireHydraulicsSheetOptions(
  input: FireHydraulicsInput,
  extra: { readonly mark?: string } = {},
): Readonly<Record<string, string>> {
  const parsed = fireHydraulicsInputSchema.parse(input);
  const out: Record<string, string> = optionPieces(OPTION_PREFIX, JSON.stringify(parsed));
  if (extra.mark !== undefined && extra.mark.trim().length > 0) {
    out.mark = extra.mark.trim();
  }
  return out;
}

/** Decodes chunked calc-block options back to a validated `FireHydraulicsInput`. Refuses unknown keys or corrupted JSON. */
export function fireHydraulicsInputFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly input: FireHydraulicsInput; readonly mark?: string } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_EXTRA_KEYS.has(k) && !/^fh\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `Fire sprinkler hydraulics block does not accept option(s): ${unknown.join(", ")}. Build options with plumbing.fireHydraulicsBlock or fireHydraulicsSheetOptions.`,
    };
  }
  const encoded = readOptionPieces(opts, OPTION_PREFIX);
  if (encoded === null) {
    return {
      refused: "Fire sprinkler hydraulics block has no input payload (fh0..). Place it with plumbing.fireHydraulicsBlock or supply fireHydraulicsSheetOptions(input).",
    };
  }
  if (typeof encoded !== "string") return encoded;
  let raw: unknown;
  try {
    raw = JSON.parse(encoded);
  } catch {
    return { refused: "Fire sprinkler hydraulics block payload (fh0..) is not valid JSON." };
  }
  const parsed = fireHydraulicsInputSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `Fire sprinkler hydraulics block inputs are invalid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check inputs"}`,
    };
  }
  const mark = typeof opts.mark === "string" && opts.mark.trim().length > 0 ? opts.mark.trim() : undefined;
  return { input: parsed.data, ...(mark !== undefined ? { mark } : {}) };
}

function sizeLabel(seg: FireHydraulicsSegmentResult): string {
  const nom = seg.nominalSizeIn !== null ? `${seg.nominalSizeIn}"` : "custom";
  const sch = seg.pipeSchedule ? ` ${FIRE_PIPE_SCHEDULE_LABELS[seg.pipeSchedule].replace(" (SDR 13.5)", "").replace(" (Cement-Lined)", "")}` : "";
  return `${nom}${sch} (${seg.internalDiameterIn}")`;
}

function fmt(n: number, digits = 2): string {
  return round(n, digits).toFixed(digits);
}

/**
 * Builds the live `plumbing.fire_hydraulics` calculation sheet block:
 * - Design Basis inputs (hazard/density, remote head, branch K-factor, hose allowances, totals)
 * - Branch & Main Segment Schedule (compact table, zero overlap)
 * - Water Supply Margin Summary (demand vs available, margin, utilization, PASS/FAIL)
 */
export function fireHydraulicsSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const decoded = fireHydraulicsInputFromOptions(request.options);
  if ("refused" in decoded) return decoded;

  let detail: ReturnType<typeof runFireHydraulics>["detail"];
  try {
    detail = runFireHydraulics(decoded.input).detail;
  } catch (err) {
    if (err instanceof FireHydraulicsInputError) return { refused: err.message };
    throw err;
  }

  const { designBasis: db, remoteHead: rh, branchSummary: bs, totals, supply } = detail;
  const typed = (key: string, label: string, unit: string, value: number, basis: string, digits = 3): CalcSheetInput => ({
    key,
    label,
    unit,
    bind: { from: "typed", value },
    basis,
    maximumFractionDigits: digits,
  });

  const inputs: CalcSheetInput[] = [
    typed("density", "Design density", "1", db.designDensityGpmSqft, `${db.hazardLabel}, ${db.systemType} system (gpm/ft2)`, 3),
    typed(
      "remote_p",
      `Remote head ${rh.id} pressure`,
      "psi",
      round(rh.pressurePsi, 3),
      rh.floorGoverned
        ? `NFPA 13 28.2.4.11 min ${db.minOperatingPsi} psi floor governs; Q=${fmt(rh.flowGpm, 2)} gpm`
        : `Density governs (Q=${fmt(rh.flowGpm, 2)} gpm, K=${detail.heads[0]?.kFactor})`,
      2,
    ),
    typed(
      "branch_q",
      "Remote branch flow",
      "gpm",
      round(bs.branchFlowGpm, 2),
      `${bs.headCount} heads, P_cm=${fmt(bs.crossMainPressurePsi, 2)} psi, K_branch=${fmt(bs.branchKFactor, 3)}, ${bs.activeBranchLines} active line(s)`,
      2,
    ),
    typed(
      "hose_q",
      "Hose allowances",
      "gpm",
      round(db.insideHoseGpm + db.outsideHoseGpm, 1),
      `Inside ${fmt(db.insideHoseGpm, 0)} gpm + outside ${fmt(db.outsideHoseGpm, 0)} gpm`,
      1,
    ),
    typed("friction", "Total pipe & fitting friction", "psi", round(totals.totalFrictionLossPsi, 3), "NFPA 13 28.2.2.1 Hazen-Williams + Table 28.2.3.1.1 / 28.2.3.2.1", 2),
    typed("elevation", "Static elevation head", "psi", round(totals.totalElevationPsi, 3), "0.433 psi/ft (positive = head above supply)", 2),
    typed(
      "device",
      "Device / backflow fixed loss",
      "psi",
      round(totals.totalDeviceLossPsi, 3),
      totals.totalDeviceLossPsi > 0 ? "Explicit entered device/backflow loss" : "None entered",
      2,
    ),
    typed("demand_p", "Total demand pressure at POC", "psi", round(supply.demandPsi, 3), `At Q_total = ${fmt(supply.totalFlowGpm, 1)} gpm (sprinkler+inside ${fmt(supply.sprinklerAndInsideFlowGpm, 1)} gpm)`, 2),
    typed("avail_p", "Available supply pressure", "psi", round(supply.availablePsi, 3), `${supply.source}${supply.extrapolated ? " [EXTRAPOLATED]" : ""}`, 2),
    typed(
      "max_vel",
      "Peak pipe velocity",
      "ft/s",
      round(totals.maxVelocityFps, 2),
      totals.maxVelocitySegment ? `In ${totals.maxVelocitySegment}` : "Peak across all segments",
      2,
    ),
  ];

  const allSegments = [...detail.branchSegments, ...detail.mainSegments];
  const segmentRows = allSegments.map((seg) => [
    seg.name,
    sizeLabel(seg),
    String(seg.cFactor),
    fmt(seg.flowGpm, 1),
    `${fmt(seg.lengthFt, 1)} + ${fmt(seg.fittingEquivalentLengthFt, 1)}`,
    fmt(seg.frictionPsiPerFt, 4),
    fmt(seg.frictionLossPsi, 2),
    fmt(seg.elevationLossPsi, 2),
    fmt(seg.velocityFps, 1),
  ]);

  const supplyRows: readonly (readonly string[])[] = [
    ["Sprinkler + Inside Hose Flow", `${fmt(supply.sprinklerAndInsideFlowGpm, 2)} gpm`],
    ["Outside Hose Allowance", `${fmt(supply.outsideHoseGpm, 1)} gpm`],
    ["Total Combined Demand Flow", `${fmt(supply.totalFlowGpm, 2)} gpm`],
    ["Required Demand Pressure at POC", `${fmt(supply.demandPsi, 2)} psi`],
    ["Available Supply Pressure at Q_total", `${fmt(supply.availablePsi, 2)} psi`],
    ["Pressure Margin (Available - Demand)", `${supply.marginPsi >= 0 ? "+" : ""}${fmt(supply.marginPsi, 2)} psi (req >= ${fmt(supply.safetyMarginPsi, 1)} psi)`],
    ["Supply Utilization (Demand / Available)", supply.utilization === null ? "N/A (exceeds Q_max)" : `${fmt(supply.utilization * 100, 1)}%`],
    ["Hydraulic Status", supply.status],
  ];

  const sections = [
    {
      title: "Branch & Main Segment Schedule",
      headers: ["Segment", "Size / ID", "C", "Q (gpm)", "L + Le (ft)", "p (psi/ft)", "dPf (psi)", "dPe (psi)", "Vel (fps)"],
      rows: segmentRows,
    },
    {
      title: "Water Supply Margin Summary",
      headers: ["Parameter", "Value"],
      rows: supplyRows,
    },
    ...(detail.warnings.length > 0
      ? [
          {
            title: "Warnings",
            headers: ["#", "Finding"],
            rows: detail.warnings.map((w, idx) => [String(idx + 1), w]),
          },
        ]
      : []),
  ];

  return {
    template: FIRE_HYDRAULICS_SHEET_ID,
    title: `NFPA 13 Fire Sprinkler Hydraulics${decoded.mark ? ` - ${decoded.mark}` : ""} (${supply.status})`,
    inputs,
    lookups: [],
    steps: [
      { key: "margin_psi", label: "Pressure margin (P_avail - P_demand)", formula: "{avail_p} - {demand_p}", unit: "psi" },
    ],
    checks: [],
    citations: [
      { section: "NFPA 13 28.2.2.1", edition: "2022", note: "Hazen-Williams p = 4.52 Q^1.85 / (C^1.85 d^4.87) psi/ft and supply curve N^1.85" },
      { section: "NFPA 13 Tables 28.2.3.1.1 & 28.2.3.2.1", edition: "2022", note: "Fitting equivalent lengths (C=120 base) with (C/120)^1.85 adjustment" },
      { section: "NFPA 13 28.2.4 & 28.2.4.11", edition: "2022", note: "Remote branch K-factor balancing with 7.0 psi minimum head pressure floor" },
      { section: "Scope", note: "Tree / remote-branch hydraulic demand; looped or gridded Hardy-Cross networks are out of scope." },
    ],
    sections,
    result: { key: "margin_psi", label: `Pressure margin (${supply.status}) [psi]` },
  };
}

export const FIRE_HYDRAULICS_TEMPLATE: CalcSheetTemplateRow = {
  id: FIRE_HYDRAULICS_SHEET_ID,
  label: "NFPA 13 fire sprinkler hydraulics",
  discipline: "plumbing",
  build: (_model, request) => fireHydraulicsSheetSpec(request),
  // Self-contained inputs stored on the block: no model element edit alters the calculation.
  additionalReads: () => () => false,
};
