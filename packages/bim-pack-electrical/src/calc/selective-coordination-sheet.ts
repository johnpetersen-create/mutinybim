// SPDX-License-Identifier: Apache-2.0
import {
  type CalcSheetBuildRequest,
  type CalcSheetInput,
  type CalcSheetSpec,
  type CalcSheetStep,
  type CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { SELECTIVE_COORDINATION_ID } from "./selective-coordination-id";
import {
  SelectiveCoordinationInputError,
  selectiveCoordinationInputSchema,
  solveSelectiveCoordination,
  type SelectiveCoordinationInput,
} from "./selective-coordination";

/**
 * Live calculation sheet block for `electrical.selective_coordination`
 * (NEC 2023 §§700.32, 701.32, 708.54, 517.31(G) and IEEE Std 242 Buff Book
 * OCPD selective coordination), contributed to `CALC_SHEET_POINT`.
 *
 * Self-contained scalar options: validates and solves through the exact same
 * Zod schema and solver as `CALC_POINT` so script and sheet outputs cannot diverge.
 */

export const SELECTIVE_COORDINATION_SCALAR_FIELDS = [
  "system_class",
  "available_fault_ka",
  "system_voltage_v",
  "upstream_device_type",
  "upstream_rating_a",
  "downstream_device_type",
  "downstream_rating_a",
  "upstream_instantaneous_enabled",
  "upstream_instantaneous_pickup_mult",
  "upstream_short_time_pickup_mult",
  "upstream_short_time_delay_s",
  "downstream_instantaneous_pickup_mult",
  "downstream_clearing_time_s",
  "required_cti_s",
  "target_coordination_time_s",
  "upstream_mark",
  "downstream_mark",
  "mark",
  "basis",
] as const;

const KNOWN_OPTIONS = new Set<string>([...SELECTIVE_COORDINATION_SCALAR_FIELDS, "useBuiltinFallback"]);

function roundTo(v: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

function fmt(v: number, digits = 3): string {
  return roundTo(v, digits).toLocaleString("en-US", { maximumFractionDigits: digits });
}

function cleanText(s: string): string {
  return s.replace(/\s+/g, " ").replace(/\|/g, "/").trim();
}

/** Build flat `CalcBlockSpec` options for `electrical.selective_coordination`. */
export function selectiveCoordinationSheetOptions(
  inputs: SelectiveCoordinationInput,
  mark?: string,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {
    system_class: inputs.system_class,
    available_fault_ka: inputs.available_fault_ka,
    upstream_device_type: inputs.upstream_device_type,
    upstream_rating_a: inputs.upstream_rating_a,
    downstream_device_type: inputs.downstream_device_type,
    downstream_rating_a: inputs.downstream_rating_a,
  };
  if (inputs.system_voltage_v !== undefined) out.system_voltage_v = inputs.system_voltage_v;
  if (inputs.upstream_instantaneous_enabled !== undefined) out.upstream_instantaneous_enabled = inputs.upstream_instantaneous_enabled;
  if (inputs.upstream_instantaneous_pickup_mult !== undefined) out.upstream_instantaneous_pickup_mult = inputs.upstream_instantaneous_pickup_mult;
  if (inputs.upstream_short_time_pickup_mult !== undefined) out.upstream_short_time_pickup_mult = inputs.upstream_short_time_pickup_mult;
  if (inputs.upstream_short_time_delay_s !== undefined) out.upstream_short_time_delay_s = inputs.upstream_short_time_delay_s;
  if (inputs.downstream_instantaneous_pickup_mult !== undefined) out.downstream_instantaneous_pickup_mult = inputs.downstream_instantaneous_pickup_mult;
  if (inputs.downstream_clearing_time_s !== undefined) out.downstream_clearing_time_s = inputs.downstream_clearing_time_s;
  if (inputs.required_cti_s !== undefined) out.required_cti_s = inputs.required_cti_s;
  if (inputs.target_coordination_time_s !== undefined) out.target_coordination_time_s = inputs.target_coordination_time_s;
  if (inputs.upstream_mark !== undefined && inputs.upstream_mark.trim().length > 0) out.upstream_mark = inputs.upstream_mark.trim();
  if (inputs.downstream_mark !== undefined && inputs.downstream_mark.trim().length > 0) out.downstream_mark = inputs.downstream_mark.trim();
  const resolvedMark = mark ?? inputs.mark;
  if (resolvedMark !== undefined && resolvedMark.trim().length > 0) out.mark = resolvedMark.trim();
  if (inputs.basis !== undefined && inputs.basis.trim().length > 0) out.basis = inputs.basis.trim();
  return out;
}

/** Parse flat sheet options back into the `electrical.selective_coordination` input shape. Refuses unknown options. */
export function selectiveCoordinationInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The selective coordination block doesn't take ${unknown.join(", ")}: build options with electrical.selectiveCoordinationBlock or pass system_class, available_fault_ka, upstream/downstream device types and ampere ratings.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const field of SELECTIVE_COORDINATION_SCALAR_FIELDS) {
    if (opts[field] !== undefined) inputs[field] = opts[field];
  }
  return { inputs };
}

function typed(
  key: string,
  label: string,
  unit: string,
  value: number,
  basis: string,
  maximumFractionDigits = 3,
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

function modeText(mode: "time_margin" | "fuse_i2t_ratio" | "below_code_floor"): string {
  switch (mode) {
    case "time_margin":
      return "CTI Margin";
    case "fuse_i2t_ratio":
      return "Fuse I2t Ratio";
    case "below_code_floor":
      return "Below Floor";
  }
}

export function selectiveCoordinationSheetSpec(
  request: CalcSheetBuildRequest,
): CalcSheetSpec | { readonly refused: string } {
  const read = selectiveCoordinationInputsFromOptions(request.options);
  if ("refused" in read) return read;

  const parsed = selectiveCoordinationInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The selective coordination block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  let out: ReturnType<typeof solveSelectiveCoordination>;
  try {
    out = solveSelectiveCoordination(parsed.data);
  } catch (err) {
    if (err instanceof SelectiveCoordinationInputError) return { refused: err.message };
    throw err;
  }

  const r = out.detail;
  const statusTag = r.status.toUpperCase();
  const titleSuffix = r.mark ? ` - ${cleanText(r.mark)}` : "";
  const bolted = r.faultLevels[r.faultLevels.length - 1];
  if (!bolted) return { refused: "No fault level evaluation rows were produced." };

  const upDesc = `${r.upstream.mark ? `${cleanText(r.upstream.mark)} - ` : ""}${r.upstream.deviceLabel}`;
  const dnDesc = `${r.downstream.mark ? `${cleanText(r.downstream.mark)} - ` : ""}${r.downstream.deviceLabel}`;

  const inputs: CalcSheetInput[] = [
    typed("up_rating_a", "Upstream OCPD rating I_n_up", "A", r.upstream.ratingA, upDesc, 0),
    typed("dn_rating_a", "Downstream OCPD rating I_n_dn", "A", r.downstream.ratingA, dnDesc, 0),
    typed(
      "fault_ka",
      "Available bolted fault I_sc",
      "kA",
      r.availableFaultKa,
      `${r.systemVoltageV} V; ${r.systemClassLabel}`,
      2,
    ),
    typed("req_ratio", "Required ampere ratio R_min", "1", r.ratio.required, r.ratio.basis, 2),
    typed("req_cti_s", "Required CTI", "s", r.requiredCtiS, "IEEE Std 242 coordinating time interval", 3),
    typed("code_floor_s", "Code time floor", "s", r.codeFloorTimeS, r.systemClassLabel, 2),
    typed(
      "up_time_s",
      "Upstream min time at I_sc",
      "s",
      bolted.upstreamTimeS,
      r.upstream.shortTimeDelayS !== null && !r.upstream.instantaneousEnabled
        ? `Short-time delay (${fmt(r.upstream.shortTimeDelayS, 2)} s, Inst OFF)`
        : r.upstream.instantaneousPickupKa !== null
          ? `Inst pickup ${fmt(r.upstream.instantaneousPickupKa, 2)} kA (${fmt(r.upstream.instantaneousPickupMult ?? 0, 1)}x)`
          : `Fuse min melt at ${fmt(bolted.upstreamMultiple, 1)}x I_n_up`,
      4,
    ),
    typed(
      "dn_time_s",
      "Downstream clear time at I_sc",
      "s",
      bolted.downstreamTimeS,
      r.downstream.clearingTimeOverrideS !== null
        ? `Specified clearing time (${fmt(r.downstream.clearingTimeOverrideS, 3)} s)`
        : `Generic clear curve at ${fmt(bolted.downstreamMultiple, 1)}x I_n_dn`,
      4,
    ),
  ];

  const steps: CalcSheetStep[] = [
    { key: "amp_ratio", label: "Ampere rating ratio R = I_n_up / I_n_dn", formula: "{up_rating_a} / {dn_rating_a}", unit: "1" },
    { key: "clear_margin", label: "Bolted-fault clearing margin delta_t = t_up - t_dn", formula: "{up_time_s} - {dn_time_s}", unit: "s" },
  ];

  const instSummary = !r.instantaneous.applicable
    ? r.pairCategory === "fuse_to_fuse"
      ? "N/A (Fuse pair - governed by I2t ratio)"
      : `NO OVERLAP (Inst OFF; ST delay ${fmt(r.upstream.shortTimeDelayS ?? 0, 2)} s)`
    : r.instantaneous.overlap
      ? r.instantaneous.overlapExemptBelowFloor
        ? `OVERLAP BELOW ${fmt(r.codeFloorTimeS, 2)} s FLOOR (Pickup ${fmt(r.upstream.instantaneousPickupKa ?? 0, 2)} kA; EXEMPT)`
        : `OVERLAP FAIL (Pickup ${fmt(r.upstream.instantaneousPickupKa ?? 0, 2)} kA <= ${fmt(r.availableFaultKa, 2)} kA)`
      : `NO OVERLAP (Pickup ${fmt(r.upstream.instantaneousPickupKa ?? 0, 2)} kA > ${fmt(r.availableFaultKa, 2)} kA)`;

  const summaryRows: (readonly string[])[] = [
    ["System & Basis", cleanText(`${r.systemClassLabel}${r.basis ? `; ${r.basis}` : ""}`)],
    ["Upstream OCPD", cleanText(`${r.upstream.ratingA} A ${upDesc}`)],
    ["Downstream OCPD", cleanText(`${r.downstream.ratingA} A ${dnDesc}`)],
    [
      "Ampere Ratio Check",
      `${fmt(r.ratio.actual, 2)}:1 vs ${fmt(r.ratio.required, 2)}:1 min - ${r.ratio.pass ? "PASS" : "FAIL"}`,
    ],
    ["Instantaneous Overlap", cleanText(instSummary)],
    [
      "Min Clearing Margin",
      `${fmt(r.minClearingMarginS, 4)} s vs ${fmt(r.requiredCtiS, 3)} s CTI (${r.marginCompliant ? "PASS" : "FAIL"})`,
    ],
    ["Overall Status", statusTag],
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Time-Current Clearing Margin Profile",
      headers: ["Fault Level", "I_f,kA", "t_up,s", "t_dn,s", "dt,s", "Basis", "Result"],
      rows: r.faultLevels.map((f) => [
        cleanText(f.label),
        fmt(f.currentKa, 2),
        fmt(f.upstreamTimeS, 4),
        fmt(f.downstreamTimeS, 4),
        fmt(f.marginS, 4),
        modeText(f.mode),
        f.pass ? "PASS" : "FAIL",
      ]),
    },
    {
      title: "Selective Coordination Summary",
      headers: ["Parameter", "Result"],
      rows: summaryRows,
    },
    {
      title: "Recommended Actions & Advisories",
      headers: ["Type", "Action / Note"],
      rows: [
        ...out.issues.map((iss) => [iss.severity.toUpperCase(), cleanText(iss.message)] as const),
        ...r.recommendations.map((rec) => ["ACTION", cleanText(rec)] as const),
      ],
    },
  ];

  return {
    template: SELECTIVE_COORDINATION_ID,
    title: cleanText(`OCPD Selective Coordination Study${titleSuffix} [${statusTag}]`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      { section: "NEC 2023 §§700.32, 701.32, 708.54", edition: "2023", note: "Full-range selective coordination (0.01 s floor) for emergency, legally required standby, and COPS" },
      { section: "NEC 2023 §517.31(G)", edition: "2023", note: "Health care essential electrical system coordination for fault durations extending beyond 0.10 s" },
      { section: "IEEE Std 242 (Buff Book)", edition: "2001", note: "Generic fuse selectivity ratios (2:1 J/RK1/L, 4:1 RK5), breaker instantaneous pickup overlap, and CTI margins" },
      { section: "Scope", note: "Generic NEC/IEEE 242 screening model; verify final submittal manufacturer TCC curves, short-time withstand, and AIC ratings." },
    ],
    result: { key: "clear_margin", label: `Bolted-Fault Clearing Margin (${statusTag})` },
  };
}

export const SELECTIVE_COORDINATION_SHEET: CalcSheetTemplateRow = {
  id: SELECTIVE_COORDINATION_ID,
  label: "OCPD selective coordination study (NEC 700/701/708/517, IEEE 242)",
  discipline: "electrical",
  build: (_model, request) => selectiveCoordinationSheetSpec(request),
  // Self-contained scalar inputs stored on the block: no model element edit changes its values.
  additionalReads: () => () => false,
};
