// SPDX-License-Identifier: Apache-2.0
import {
  type CalcSheetBuildRequest,
  type CalcSheetInput,
  type CalcSheetSpec,
  type CalcSheetStep,
  type CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { GRAVITY_SEWER_ID } from "./gravity-sewer-id";
import {
  GravitySewerInputError,
  gravitySewerInputSchema,
  solveGravitySewer,
  type GravitySewerInput,
} from "./gravity-sewer";

/**
 * Live calculation sheet block for `civil.gravity_sewer` (Ten States Standards
 * Ch. 30 & ASCE MOP 60 / WEF FD-5 sanitary gravity sewer sizing and partial-flow
 * hydraulics), contributed to `CALC_SHEET_POINT`.
 *
 * Self-contained scalar options: validates and solves through the exact same
 * Zod schema and solver as `CALC_POINT` so script and sheet outputs never diverge.
 */

export const GRAVITY_SEWER_SCALAR_FIELDS = [
  "design_population",
  "per_capita_flow_gpcd",
  "average_daily_flow_gpd",
  "infiltration_inflow_gpd",
  "peaking_factor",
  "peak_design_flow_cfs",
  "peak_design_flow_gpm",
  "peak_design_flow_mgd",
  "pipe_diameter_in",
  "slope_ft_per_ft",
  "manning_n",
  "max_depth_ratio",
  "min_velocity_fps",
  "max_velocity_fps",
  "min_tractive_force_psf",
  "upstream_invert_ft",
  "downstream_invert_ft",
  "run_length_ft",
  "cover_depth_ft",
  "min_cover_ft",
  "drop_height_ft",
  "mark",
  "basis",
] as const;

const KNOWN_OPTIONS = new Set<string>([...GRAVITY_SEWER_SCALAR_FIELDS, "useBuiltinFallback"]);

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

/** Build flat `CalcBlockSpec` options for `civil.gravity_sewer`. */
export function gravitySewerSheetOptions(
  inputs: GravitySewerInput,
  mark?: string,
): Record<string, string | number> {
  const out: Record<string, string | number> = {
    pipe_diameter_in: inputs.pipe_diameter_in,
  };
  if (inputs.design_population !== undefined) out.design_population = inputs.design_population;
  if (inputs.per_capita_flow_gpcd !== undefined) out.per_capita_flow_gpcd = inputs.per_capita_flow_gpcd;
  if (inputs.average_daily_flow_gpd !== undefined) out.average_daily_flow_gpd = inputs.average_daily_flow_gpd;
  if (inputs.infiltration_inflow_gpd !== undefined) out.infiltration_inflow_gpd = inputs.infiltration_inflow_gpd;
  if (inputs.peaking_factor !== undefined) out.peaking_factor = inputs.peaking_factor;
  if (inputs.peak_design_flow_cfs !== undefined) out.peak_design_flow_cfs = inputs.peak_design_flow_cfs;
  if (inputs.peak_design_flow_gpm !== undefined) out.peak_design_flow_gpm = inputs.peak_design_flow_gpm;
  if (inputs.peak_design_flow_mgd !== undefined) out.peak_design_flow_mgd = inputs.peak_design_flow_mgd;
  if (inputs.slope_ft_per_ft !== undefined) out.slope_ft_per_ft = inputs.slope_ft_per_ft;
  if (inputs.manning_n !== undefined) out.manning_n = inputs.manning_n;
  if (inputs.max_depth_ratio !== undefined) out.max_depth_ratio = inputs.max_depth_ratio;
  if (inputs.min_velocity_fps !== undefined) out.min_velocity_fps = inputs.min_velocity_fps;
  if (inputs.max_velocity_fps !== undefined) out.max_velocity_fps = inputs.max_velocity_fps;
  if (inputs.min_tractive_force_psf !== undefined) out.min_tractive_force_psf = inputs.min_tractive_force_psf;
  if (inputs.upstream_invert_ft !== undefined) out.upstream_invert_ft = inputs.upstream_invert_ft;
  if (inputs.downstream_invert_ft !== undefined) out.downstream_invert_ft = inputs.downstream_invert_ft;
  if (inputs.run_length_ft !== undefined) out.run_length_ft = inputs.run_length_ft;
  if (inputs.cover_depth_ft !== undefined) out.cover_depth_ft = inputs.cover_depth_ft;
  if (inputs.min_cover_ft !== undefined) out.min_cover_ft = inputs.min_cover_ft;
  if (inputs.drop_height_ft !== undefined) out.drop_height_ft = inputs.drop_height_ft;
  const resolvedMark = mark ?? inputs.mark;
  if (resolvedMark !== undefined && resolvedMark.trim().length > 0) out.mark = resolvedMark.trim();
  if (inputs.basis !== undefined && inputs.basis.trim().length > 0) out.basis = inputs.basis.trim();
  return out;
}

/** Parse flat sheet options back into the `civil.gravity_sewer` input shape. Refuses unknown options. */
export function gravitySewerInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The gravity sewer block doesn't take ${unknown.join(", ")}: build options with civil.gravitySewerBlock or pass pipe_diameter_in, slope_ft_per_ft, flow fields, and optional invert/cover/drop parameters.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const field of GRAVITY_SEWER_SCALAR_FIELDS) {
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

export function gravitySewerSheetSpec(
  request: CalcSheetBuildRequest,
): CalcSheetSpec | { readonly refused: string } {
  const read = gravitySewerInputsFromOptions(request.options);
  if ("refused" in read) return read;

  const parsed = gravitySewerInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The gravity sewer block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  let out: ReturnType<typeof solveGravitySewer>;
  try {
    out = solveGravitySewer(parsed.data);
  } catch (err) {
    if (err instanceof GravitySewerInputError) return { refused: err.message };
    throw err;
  }

  const r = out.detail;
  const titleSuffix = r.mark ? ` - ${cleanText(r.mark)}` : "";
  const statusTag = r.status.toUpperCase();

  const flowBasis =
    r.flow.mode === "direct_peak"
      ? `Direct peak ${fmt(r.flow.peakDesignFlowGpm, 1)} gpm (${fmt(r.flow.peakDesignFlowMgd, 3)} MGD)`
      : `ADF ${fmt(r.flow.averageDailyFlowGpd ?? 0, 0)} gpd x PF ${fmt(r.flow.peakingFactor ?? 1, 3)}${r.flow.infiltrationInflowGpd > 0 ? ` + I/I ${fmt(r.flow.infiltrationInflowGpd, 0)} gpd` : ""} (${fmt(r.flow.peakDesignFlowGpm, 1)} gpm)`;

  const inputs: CalcSheetInput[] = [
    typed(
      "pipe_diam",
      "Nominal pipe diameter D",
      "in",
      r.pipe.diameterIn,
      `Manning n = ${fmt(r.pipe.manningN, 3)}; Ten States min 8 in (${r.checks.minDiameterOk ? "PASS" : "FAIL"})`,
      1,
    ),
    typed(
      "slope_pct",
      "Longitudinal slope S",
      "%",
      r.pipe.slopePct,
      `${fmt(r.pipe.slopeFtPerFt, 5)} ft/ft vs Ten States min ${fmt(r.pipe.minSlopePct, 3)}% (${r.checks.minSlopeOk ? "PASS" : "FAIL"})`,
      3,
    ),
    typed("peak_flow", "Peak design flow Q_peak", "cfs", r.flow.peakDesignFlowCfs, flowBasis, 4),
    typed(
      "full_cap",
      "Full-pipe capacity Q_full",
      "cfs",
      r.hydraulics.fullCapacityCfs,
      `${fmt(r.hydraulics.fullCapacityGpm, 1)} gpm at V_full = ${fmt(r.hydraulics.fullVelocityFps, 2)} ft/s`,
      4,
    ),
    typed(
      "depth_ratio",
      "Partial-flow depth ratio d/D",
      "1",
      r.hydraulics.depthRatio,
      `theta = ${fmt(r.hydraulics.centralAngleRad, 3)} rad vs max ${fmt(r.hydraulics.maxDepthRatio, 2)} (${r.checks.capacityOk ? "PASS" : "FAIL"})`,
      4,
    ),
    typed(
      "peak_vel",
      "Peak partial-flow velocity V",
      "ft/s",
      r.hydraulics.peakVelocityFps,
      `Range [${fmt(r.checks.minVelocityFps, 1)}, ${fmt(r.checks.maxVelocityFps, 1)}] ft/s; Fr = ${fmt(r.hydraulics.froudeNumber, 2)} (${r.hydraulics.flowRegime})`,
      2,
    ),
    typed(
      "tractive_tau",
      "Boundary shear / tractive force",
      "psf",
      r.hydraulics.tractiveForcePsf,
      `gamma_w * R * S vs ${fmt(r.hydraulics.minTractiveForcePsf, 3)} psf min (${r.checks.tractiveForceOk ? "PASS" : "FAIL"})`,
      4,
    ),
  ];

  const steps: CalcSheetStep[] = [
    {
      key: "normal_depth",
      label: "Partial-flow normal depth d = (d/D) * D",
      formula: "{depth_ratio} * {pipe_diam}",
      unit: "in",
    },
    {
      key: "flow_ratio",
      label: "Capacity utilization Q_peak / Q_full",
      formula: "{peak_flow} / {full_cap}",
      unit: "1",
    },
  ];

  const complianceRows: (readonly string[])[] = [
    [
      "Public Sewer Min Size",
      `${fmt(r.pipe.diameterIn, 1)} in`,
      ">= 8.0 in (Ten States §33.1)",
      r.checks.minDiameterOk ? "PASS" : "FAIL",
    ],
    [
      "Minimum Slope",
      `${fmt(r.pipe.slopePct, 3)}%`,
      `>= ${fmt(r.pipe.minSlopePct, 3)}% (Ten States §33.41)`,
      r.checks.minSlopeOk ? "PASS" : "FAIL",
    ],
    [
      "Capacity & Depth Ratio",
      r.hydraulics.surcharged
        ? `SURCHARGED (${fmt(r.hydraulics.capacityUtilization * 100, 1)}% Q_full)`
        : `d/D = ${fmt(r.hydraulics.depthRatio, 3)} (d = ${fmt(r.hydraulics.normalDepthIn, 2)} in)`,
      `<= ${fmt(r.hydraulics.maxDepthRatio, 2)} (ASCE MOP 60)`,
      r.checks.capacityOk ? "PASS" : "FAIL",
    ],
    [
      "Self-Cleansing Velocity",
      `V_full = ${fmt(r.hydraulics.fullVelocityFps, 2)} / V_peak = ${fmt(r.hydraulics.peakVelocityFps, 2)} ft/s`,
      `>= ${fmt(r.checks.minVelocityFps, 2)} ft/s (Ten States §33.41)`,
      r.checks.minVelocityOk ? "PASS" : "FAIL",
    ],
    [
      "Max Velocity Limit",
      `${fmt(r.hydraulics.peakVelocityFps, 2)} ft/s (Fr = ${fmt(r.hydraulics.froudeNumber, 2)})`,
      `<= ${fmt(r.checks.maxVelocityFps, 1)} ft/s (Ten States §33.42)`,
      r.checks.maxVelocityOk ? "PASS" : "FAIL",
    ],
    [
      "Tractive Force (Scour)",
      `${fmt(r.hydraulics.tractiveForcePsf, 4)} psf (R = ${fmt(r.hydraulics.hydraulicRadiusFt, 3)} ft)`,
      `>= ${fmt(r.hydraulics.minTractiveForcePsf, 3)} psf (ASCE MOP 60)`,
      r.checks.tractiveForceOk ? "PASS" : "FAIL",
    ],
    ...(r.profile.coverDepthFt !== null
      ? [
          [
            "Minimum Soil Cover",
            `${fmt(r.profile.coverDepthFt, 2)} ft`,
            `>= ${fmt(r.profile.minCoverFt, 2)} ft (Ten States §33.5)`,
            r.checks.coverOk ? "PASS" : "FAIL",
          ] as const,
        ]
      : []),
    ...(r.profile.dropHeightFt !== null
      ? [
          [
            "Manhole Invert Drop",
            `${fmt(r.profile.dropHeightFt, 2)} ft`,
            "Drop pipe >= 2.0 ft (Ten States §34.2)",
            r.profile.dropManholeRequired ? "DROP REQ" : "OK",
          ] as const,
        ]
      : []),
  ];

  const summaryRows: (readonly string[])[] = [
    ["Reach & Design Basis", cleanText(`${r.mark ?? "Gravity Sewer"}${r.basis ? ` - ${r.basis}` : ""}`)],
    ["Flow Basis", cleanText(flowBasis)],
    [
      "Full vs Partial Flow",
      `Q_full = ${fmt(r.hydraulics.fullCapacityCfs, 3)} cfs (${fmt(r.hydraulics.fullCapacityGpm, 1)} gpm) vs Q_peak = ${fmt(r.flow.peakDesignFlowCfs, 3)} cfs (${fmt(r.flow.peakDesignFlowGpm, 1)} gpm)`,
    ],
    ...(r.profile.upstreamInvertFt !== null && r.profile.downstreamInvertFt !== null
      ? [
          [
            "Invert Profile",
            `Up ${fmt(r.profile.upstreamInvertFt, 2)} ft -> Down ${fmt(r.profile.downstreamInvertFt, 2)} ft${r.profile.runLengthFt !== null ? ` over ${fmt(r.profile.runLengthFt, 1)} ft (fall ${fmt(r.profile.fallFt ?? 0, 2)} ft)` : ""}`,
          ] as const,
        ]
      : []),
    [
      "Recommended Min Size",
      r.pipe.recommendedDiameterIn !== null
        ? `${fmt(r.pipe.recommendedDiameterIn, 0)} in nominal standard pipe`
        : "EXCEEDS 72 IN STANDARD CATALOG",
    ],
    ["Overall Reach Status", statusTag],
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Ten States & ASCE MOP 60 Compliance Checks",
      headers: ["Criterion", "Computed", "Limit", "Status"],
      rows: complianceRows,
    },
    {
      title: "Hydraulic & Profile Summary",
      headers: ["Parameter", "Result"],
      rows: summaryRows,
    },
    ...(out.issues.length > 0
      ? [
          {
            title: "Findings & Design Advisories",
            headers: ["Severity", "Note"],
            rows: out.issues.map((iss) => [iss.severity.toUpperCase(), cleanText(iss.message)]),
          },
        ]
      : []),
  ];

  return {
    template: GRAVITY_SEWER_ID,
    title: cleanText(`Sanitary Gravity Sewer Sizing (Ten States / ASCE MOP 60)${titleSuffix} [${statusTag}]`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      {
        section: "Ten States Standards Ch. 30 & §11.243",
        edition: "2014",
        note: "Harmon peaking factor, min 8 in public sewer, min slopes (n = 0.013), >= 2.0 ft/s self-cleansing, <= 15.0 ft/s max velocity, cover, and >= 2.0 ft drop manhole",
      },
      {
        section: "ASCE MOP 60 / WEF FD-5 Ch. 5",
        edition: "2nd ed.",
        note: "Exact circular partial-flow Manning hydraulics from central angle theta, max d/D (0.75 <= 15 in / 0.80 > 15 in), Froude regime, and tractive force tau >= 0.04 psf",
      },
      {
        section: "Scope",
        note: "Steady uniform circular open-channel gravity flow per reach; verify local utility standards, downstream backwater/HGL, and structural trench bedding.",
      },
    ],
    result: {
      key: "normal_depth",
      label: `Normal Depth d (d/D = ${fmt(r.hydraulics.depthRatio, 3)}, ${statusTag}) [in]`,
    },
  };
}

export const GRAVITY_SEWER_SHEET: CalcSheetTemplateRow = {
  id: GRAVITY_SEWER_ID,
  label: "Sanitary gravity sewer sizing (Ten States / ASCE MOP 60)",
  discipline: "civil",
  build: (_model, request) => gravitySewerSheetSpec(request),
  // Self-contained scalar inputs stored on the block: no model element edit changes its values.
  additionalReads: () => () => false,
};
