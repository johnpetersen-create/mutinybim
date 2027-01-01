// SPDX-License-Identifier: Apache-2.0
import { optionPieces, readOptionPieces, type CalcSheetBuildRequest, type CalcSheetInput, type CalcSheetSpec, type CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { unitSystemOf, nominalDnText, stockSizeText } from "@permitzip/bim-kernel";
import { convert } from "@permitzip/bim-units";
import { round } from "@permitzip/bim-calc";
import {
  FIRE_HYDRAULICS_SHEET_ID,
  FIRE_PIPE_SCHEDULE_LABELS,
  FIRE_SHORT_BRANCHES_LISTED,
  FireHydraulicsInputError,
  fireHeadShortfallText,
  fireReportUnits,
  fireHydraulicsInputSchema,
  runFireHydraulics,
  type FireHydraulicsInput,
  type FireHydraulicsShortAddedBranch,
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

function sizeLabel(seg: FireHydraulicsSegmentResult, metric: boolean): string {
  const nom = seg.nominalSizeIn !== null ? metric ? nominalDnText(convert(seg.nominalSizeIn, "in", "mm")) : `${seg.nominalSizeIn}"` : "custom";
  const sch = seg.pipeSchedule ? ` ${FIRE_PIPE_SCHEDULE_LABELS[seg.pipeSchedule].replace(" (SDR 13.5)", "").replace(" (Cement-Lined)", "")}` : "";
  const bore = stockSizeText(convert(seg.internalDiameterIn, "in", "mm"), metric ? "metric" : "imperial");
  return `${nom}${sch} (${bore})`;
}

function fmt(n: number, digits = 2): string {
  return round(n, digits).toFixed(digits);
}

/** "XM + branch 2: 3 heads, most short H1 (13.50 of 19.60 gpm)". The Warnings table lists every head. */
function shortBranchText(b: FireHydraulicsShortAddedBranch, minOperatingPsi: number, u: ReturnType<typeof fireReportUnits>): string {
  const share = (h: (typeof b.heads)[number]): number => Math.min(h.dischargeGpm / h.requiredDensityFlowGpm, h.pressurePsi / minOperatingPsi);
  const worst = b.heads.reduce((a, h) => (share(h) < share(a) ? h : a));
  return `${b.segment}: ${b.heads.length > 1 ? `${b.heads.length} heads, most short ` : ""}${worst.id} (${fireHeadShortfallText(worst, minOperatingPsi, u)})`;
}

/**
 * Builds the live `plumbing.fire_hydraulics` calculation sheet block:
 * - Design Basis inputs (hazard/density, remote head, branch K-factor, hose allowances, totals)
 * - Branch & Main Segment Schedule (compact table, zero overlap)
 * - Water Supply Margin Summary (demand vs available, margin, utilization, short heads, overall PASS/FAIL)
 */
export function fireHydraulicsSheetSpec(request: CalcSheetBuildRequest, metric = false): CalcSheetSpec | { readonly refused: string } {
  const decoded = fireHydraulicsInputFromOptions(request.options);
  if ("refused" in decoded) return decoded;

  const u = fireReportUnits(metric);
  let detail: ReturnType<typeof runFireHydraulics>["detail"];
  try {
    detail = runFireHydraulics(decoded.input, u).detail;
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

  const areas = [...new Set(detail.heads.map(h => h.coverageAreaSqft))];
  const coverage = areas.length > 2 ? "varied coverage" : areas.map(n => metric ? fmt(convert(n, "ft2", "m2"), 2) : n).join(" / ") + (metric ? " m2" : " ft2");
  const inputs: CalcSheetInput[] = [
    typed("density", "Design density", metric ? "mm/min" : "1", metric ? convert(db.designDensityGpmSqft, "gpm/ft2", "mm/min") : db.designDensityGpmSqft, `${db.hazardLabel}, ${db.systemType} system${metric ? "" : " (gpm/ft2)"}, ${coverage}`, 3),
    typed(
      "remote_p",
      `Remote head ${rh.id} pressure`,
      u.pressure,
      round(u.p(rh.pressurePsi), 3),
      rh.floorGoverned
        ? `NFPA 13 28.2.4.11 min ${round(u.p(db.minOperatingPsi), 3)} ${u.pressure} floor governs; Q=${fmt(u.q(rh.flowGpm), 2)} ${u.flow}`
        : `Density governs (Q=${fmt(u.q(rh.flowGpm), 2)} ${u.flow}, K=${detail.heads[0] ? fmt(u.k(detail.heads[0].kFactor), 3) : "unknown"}${metric ? " L/min/bar^0.5" : ""})`,
      2,
    ),
    typed(
      "branch_q",
      "Remote branch flow",
      u.flow,
      round(u.q(bs.branchFlowGpm), 2),
      `${bs.headCount} heads, P_cm=${fmt(u.p(bs.crossMainPressurePsi), 2)} ${u.pressure}, K_branch=${fmt(u.k(bs.branchKFactor), 3)}${metric ? " L/min/bar^0.5" : ""}, ${bs.activeBranchLines} active line(s)`,
      2,
    ),
    typed(
      "hose_q",
      "Hose allowances",
      u.flow,
      round(u.q(db.insideHoseGpm + db.outsideHoseGpm), 1),
      `Inside ${fmt(u.q(db.insideHoseGpm), 0)} ${u.flow} + outside ${fmt(u.q(db.outsideHoseGpm), 0)} ${u.flow}`,
      1,
    ),
    typed("friction", "Total pipe & fitting friction", u.pressure, round(u.p(totals.totalFrictionLossPsi), 3), "NFPA 13 28.2.2.1 Hazen-Williams + Table 28.2.3.1.1 / 28.2.3.2.1", 2),
    typed("elevation", "Static elevation head", u.pressure, round(u.p(totals.totalElevationPsi), 3), metric ? `${fmt(u.p(0.433) / u.l(1), 3)} kPa/m (positive = head above supply)` : "0.433 psi/ft (positive = head above supply)", 2),
    typed(
      "device",
      "Device / backflow fixed loss",
      u.pressure,
      round(u.p(totals.totalDeviceLossPsi), 3),
      totals.totalDeviceLossPsi > 0 ? "Explicit entered device/backflow loss" : "None entered",
      2,
    ),
    typed("demand_p", "Total demand pressure at POC", u.pressure, round(u.p(supply.demandPsi), 3), `At Q_total = ${fmt(u.q(supply.totalFlowGpm), 1)} ${u.flow} (sprinkler+inside ${fmt(u.q(supply.sprinklerAndInsideFlowGpm), 1)} ${u.flow})`, 2),
    typed("avail_p", "Available supply pressure", u.pressure, round(u.p(supply.availablePsi), 3), `${supply.source}${supply.extrapolated ? " [EXTRAPOLATED]" : ""}`, 2),
    typed(
      "max_vel",
      "Peak pipe velocity",
      u.velocity,
      round(u.v(totals.maxVelocityFps), 2),
      totals.maxVelocitySegment ? `In ${totals.maxVelocitySegment}` : "Peak across all segments",
      2,
    ),
  ];

  const allSegments = [...detail.branchSegments, ...detail.mainSegments];
  const segmentRows = allSegments.map((seg) => [
    seg.name,
    sizeLabel(seg, metric),
    String(seg.cFactor),
    fmt(u.q(seg.flowGpm), 1),
    `${fmt(u.l(seg.lengthFt), 1)} + ${fmt(u.l(seg.fittingEquivalentLengthFt), 1)}`,
    fmt(u.p(seg.frictionPsiPerFt) / u.l(1), 4),
    fmt(u.p(seg.frictionLossPsi), 2),
    fmt(u.p(seg.elevationLossPsi), 2),
    fmt(u.v(seg.velocityFps), 1),
  ]);

  const unlisted = detail.shortAddedBranches.length - FIRE_SHORT_BRANCHES_LISTED;
  const shortHeads = [
    ...detail.heads.filter((h) => !h.densityMet).map((h) => `${h.id} (${fireHeadShortfallText(h, db.minOperatingPsi, u)})`),
    ...detail.shortAddedBranches.slice(0, FIRE_SHORT_BRANCHES_LISTED).map((b) => shortBranchText(b, db.minOperatingPsi, u)),
    ...(unlisted > 0 ? [`and ${unlisted} more main ${unlisted === 1 ? "segment" : "segments"}`] : []),
  ];

  const supplyRows: readonly (readonly string[])[] = [
    ["Sprinkler + Inside Hose Flow", `${fmt(u.q(supply.sprinklerAndInsideFlowGpm), 2)} ${u.flow}`],
    ["Outside Hose Allowance", `${fmt(u.q(supply.outsideHoseGpm), 1)} ${u.flow}`],
    ["Total Combined Demand Flow", `${fmt(u.q(supply.totalFlowGpm), 2)} ${u.flow}`],
    ["Required Demand Pressure at POC", `${fmt(u.p(supply.demandPsi), 2)} ${u.pressure}`],
    ["Available Supply Pressure at Q_total", `${fmt(u.p(supply.availablePsi), 2)} ${u.pressure}`],
    ["Pressure Margin (Available - Demand)", `${supply.marginPsi >= 0 ? "+" : ""}${fmt(u.p(supply.marginPsi), 2)} ${u.pressure} (req >= ${fmt(u.p(supply.safetyMarginPsi), 1)} ${u.pressure})`],
    ["Supply Utilization (Demand / Available)", supply.utilization === null ? "N/A (exceeds Q_max)" : `${fmt(supply.utilization * 100, 1)}%`],
    ["Heads Short of Water", shortHeads.join(", ") || "None"],
    ["Hydraulic Status", detail.status],
  ];

  const sections = [
    {
      title: "Branch & Main Segment Schedule",
      headers: metric ? ["Segment", "Size / ID", "C", "Q (L/min)", "L + Le (m)", "p (kPa/m)", "dPf (kPa)", "dPe (kPa)", "Vel (m/s)"] : ["Segment", "Size / ID", "C", "Q (gpm)", "L + Le (ft)", "p (psi/ft)", "dPf (psi)", "dPe (psi)", "Vel (fps)"],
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

  const marginKey = metric ? "margin_kpa" : "margin_psi";
  return {
    template: FIRE_HYDRAULICS_SHEET_ID,
    title: `NFPA 13 Fire Sprinkler Hydraulics${decoded.mark ? ` - ${decoded.mark}` : ""} (${detail.status})`,
    inputs,
    lookups: [],
    steps: [
      { key: marginKey, label: "Pressure margin (P_avail - P_demand)", formula: "{avail_p} - {demand_p}", unit: u.pressure },
    ],
    checks: [],
    citations: [
      { section: "NFPA 13 28.2.2.1", edition: "2022", note: metric ? "Hazen-Williams, US equation evaluated in gpm and inches, pressure loss shown in kPa/m, supply curve N^1.85" : "Hazen-Williams p = 4.52 Q^1.85 / (C^1.85 d^4.87) psi/ft and supply curve N^1.85" },
      { section: "NFPA 13 Tables 28.2.3.1.1 & 28.2.3.2.1", edition: "2022", note: "Fitting equivalent lengths (C=120 base) with (C/120)^1.85 adjustment" },
      { section: "NFPA 13 28.2.4 & 28.2.4.11", edition: "2022", note: "Branch flows solved at each junction pressure with the specified minimum head pressure" },
      { section: "Scope", note: "Tree / remote-branch hydraulic demand; looped or gridded Hardy-Cross networks are out of scope." },
    ],
    sections,
    result: { key: marginKey, label: `Pressure margin (${detail.status}) [${u.pressure}]` },
  };
}

export const FIRE_HYDRAULICS_TEMPLATE: CalcSheetTemplateRow = {
  id: FIRE_HYDRAULICS_SHEET_ID,
  label: "NFPA 13 fire sprinkler hydraulics",
  discipline: "plumbing",
  build: (model, request) => fireHydraulicsSheetSpec(request, unitSystemOf(model) === "metric"),
  // Self-contained inputs stored on the block: no model element edit alters the calculation.
  additionalReads: () => () => false,
};
