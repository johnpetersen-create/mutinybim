// SPDX-License-Identifier: Apache-2.0
import {
  type CalcSheetBuildRequest,
  type CalcSheetInput,
  type CalcSheetSpec,
  type CalcSheetStep,
  type CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { SHEET_PILE_WALL_ID } from "./sheet-pile-wall-id";
import {
  SheetPileInputError,
  sheetPileWallInputSchema,
  solveSheetPileWall,
  type SheetPileWallInput,
} from "./sheet-pile-wall";

/**
 * Live calculation sheet block for `civil.sheet_pile_wall` (USACE EM 1110-2-2504
 * / USS Steel Sheet Piling Design Manual cantilever & anchored free-earth
 * sheet pile wall design), contributed to `CALC_SHEET_POINT`.
 *
 * Self-contained scalar options: validates and solves through the exact same
 * Zod schema and solver as `CALC_POINT` so script and sheet outputs cannot diverge.
 */

export const SHEET_PILE_WALL_SCALAR_KEYS = [
  "wall_type",
  "retained_height_ft",
  "anchor_depth_ft",
  "water_table_depth_ft",
  "dredge_water_depth_ft",
  "surcharge_psf",
  "soil_unit_weight_pcf",
  "saturated_unit_weight_pcf",
  "friction_angle_deg",
  "cohesion_psf",
  "wall_friction_deg",
  "passive_fs",
  "embedment_increase_pct",
  "steel_fy_ksi",
  "allowable_stress_factor",
  "provided_section",
  "provided_sx_in3_per_ft",
  "provided_embedment_ft",
  "mark",
  "basis",
] as const;

const KNOWN_OPTIONS = new Set<string>([...SHEET_PILE_WALL_SCALAR_KEYS, "useBuiltinFallback"]);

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

/** Build flat `CalcBlockSpec` options for `civil.sheet_pile_wall`. */
export function sheetPileWallSheetOptions(
  inputs: SheetPileWallInput,
  mark?: string,
): Record<string, string | number> {
  const out: Record<string, string | number> = {
    wall_type: inputs.wall_type,
    retained_height_ft: inputs.retained_height_ft,
    friction_angle_deg: inputs.friction_angle_deg,
  };
  if (inputs.anchor_depth_ft !== undefined) out.anchor_depth_ft = inputs.anchor_depth_ft;
  if (inputs.water_table_depth_ft !== undefined) out.water_table_depth_ft = inputs.water_table_depth_ft;
  if (inputs.dredge_water_depth_ft !== undefined) out.dredge_water_depth_ft = inputs.dredge_water_depth_ft;
  if (inputs.surcharge_psf !== undefined) out.surcharge_psf = inputs.surcharge_psf;
  if (inputs.soil_unit_weight_pcf !== undefined) out.soil_unit_weight_pcf = inputs.soil_unit_weight_pcf;
  if (inputs.saturated_unit_weight_pcf !== undefined) out.saturated_unit_weight_pcf = inputs.saturated_unit_weight_pcf;
  if (inputs.cohesion_psf !== undefined) out.cohesion_psf = inputs.cohesion_psf;
  if (inputs.wall_friction_deg !== undefined) out.wall_friction_deg = inputs.wall_friction_deg;
  if (inputs.passive_fs !== undefined) out.passive_fs = inputs.passive_fs;
  if (inputs.embedment_increase_pct !== undefined) out.embedment_increase_pct = inputs.embedment_increase_pct;
  if (inputs.steel_fy_ksi !== undefined) out.steel_fy_ksi = inputs.steel_fy_ksi;
  if (inputs.allowable_stress_factor !== undefined) out.allowable_stress_factor = inputs.allowable_stress_factor;
  if (inputs.provided_section !== undefined) out.provided_section = inputs.provided_section;
  if (inputs.provided_sx_in3_per_ft !== undefined) out.provided_sx_in3_per_ft = inputs.provided_sx_in3_per_ft;
  if (inputs.provided_embedment_ft !== undefined) out.provided_embedment_ft = inputs.provided_embedment_ft;
  const resolvedMark = mark ?? inputs.mark;
  if (resolvedMark !== undefined && resolvedMark.trim().length > 0) out.mark = resolvedMark.trim();
  if (inputs.basis !== undefined && inputs.basis.trim().length > 0) out.basis = inputs.basis.trim();
  return out;
}

/** Parse flat sheet options back into the `civil.sheet_pile_wall` input shape. Refuses unknown options. */
export function sheetPileWallInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The sheet pile wall block doesn't take ${unknown.join(", ")}: build options with civil.sheetPileWallBlock or pass wall_type, retained_height_ft, friction_angle_deg, and optional soil/water/steel parameters.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of SHEET_PILE_WALL_SCALAR_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  return { inputs };
}

function typed(
  key: string,
  label: string,
  unit: string,
  value: number,
  basis: string,
  maximumFractionDigits = 2,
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

export function sheetPileWallSheetSpec(
  request: CalcSheetBuildRequest,
): CalcSheetSpec | { readonly refused: string } {
  const read = sheetPileWallInputsFromOptions(request.options);
  if ("refused" in read) return read;

  const parsed = sheetPileWallInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The sheet pile wall block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  let out: ReturnType<typeof solveSheetPileWall>;
  try {
    out = solveSheetPileWall(parsed.data);
  } catch (err) {
    if (err instanceof SheetPileInputError) return { refused: err.message };
    throw err;
  }

  const r = out.detail;
  const wallLabel = r.wallType === "cantilever" ? "Cantilever" : "Anchored (Free-Earth)";
  const titleSuffix = r.mark ? ` - ${cleanText(r.mark)}` : "";
  const statusTag = r.status.toUpperCase();

  const inputs: CalcSheetInput[] = [
    typed(
      "h_ret",
      "Retained height H",
      "ft",
      r.geometry.retainedHeightFt,
      r.geometry.anchorDepthFt !== null
        ? `${wallLabel}; anchor at l1 = ${fmt(r.geometry.anchorDepthFt, 2)} ft, q = ${fmt(r.geometry.surchargePsf, 0)} psf`
        : `${wallLabel}; surcharge q = ${fmt(r.geometry.surchargePsf, 0)} psf`,
      2,
    ),
    typed(
      "ka",
      `${r.earthPressureTheory} active Ka`,
      "1",
      r.soil.ka,
      `phi' = ${fmt(r.soil.frictionAngleDeg, 1)} deg, delta = ${fmt(r.soil.wallFrictionDeg, 1)} deg, gamma = ${fmt(r.soil.unitWeightPcf, 1)} pcf`,
      4,
    ),
    typed(
      "kp_des",
      "Design passive Kp_design",
      "1",
      r.soil.kpDesign,
      `Unfactored Kp = ${fmt(r.soil.kp, 3)} / FS_p = ${fmt(r.soil.passiveFs, 2)}`,
      4,
    ),
    typed(
      "d_theo",
      "Theoretical embedment D_theo",
      "ft",
      r.embedment.theoreticalEmbedmentFt,
      `L3 = ${fmt(r.embedment.zeroPressureDepthBelowDredgeFt, 2)} ft below dredge line`,
      2,
    ),
    typed(
      "d_des",
      "Design embedment D_design",
      "ft",
      r.embedment.designEmbedmentFt,
      `+${fmt(r.embedment.embedmentIncreasePct, 0)}% USACE/USS increase -> L_total = ${fmt(r.embedment.totalPileLengthFt, 2)} ft`,
      2,
    ),
    typed(
      "m_max",
      "Max bending moment M_max",
      "kip.ft",
      r.forces.maxMomentKipFtPerFt,
      `Per ft of wall; zero shear at z = ${fmt(r.forces.zeroShearDepthFt, 2)} ft from top`,
      2,
    ),
    typed(
      "fb_ksi",
      "Allowable bending stress Fb",
      "ksi",
      r.section.allowableBendingStressKsi,
      `${fmt(r.section.allowableStressFactor, 2)} * Fy (${fmt(r.section.steelFyKsi, 0)} ksi)`,
      2,
    ),
    ...(r.forces.anchorForceKipPerFt !== null
      ? [
          typed(
            "t_anchor",
            "Tieback anchor force T",
            "klf",
            r.forces.anchorForceKipPerFt,
            `Equilibrium T; design tie-rod tension (1.25T) = ${fmt(r.forces.designAnchorForceKipPerFt ?? 0, 2)} klf`,
            2,
          ),
        ]
      : []),
  ];

  const steps: CalcSheetStep[] = [
    { key: "sx_req", label: "Required section modulus Sx = M_max * 12 / Fb (in3/ft)", formula: "({m_max} * 12) / {fb_ksi}", unit: "in3" },
    { key: "l_total", label: "Total sheet pile length L_total = H + D_design", formula: "{h_ret} + {d_des}", unit: "ft" },
  ];

  const sectionLabel =
    r.section.selectedSection ?? (r.section.selectionMode === "provided_sx" ? "Custom Sx" : "NONE (exceeds PZ40)");

  const summaryRows: (readonly string[])[] = [
    ["Wall System & Basis", `${wallLabel}${r.basis ? ` | ${cleanText(r.basis)}` : ""}`],
    [
      "Groundwater / Seepage",
      r.geometry.waterTableDepthFt === null
        ? "Dry soil profile"
        : r.piping.applicable
          ? `Retained GWT ${fmt(r.geometry.waterTableDepthFt, 1)} ft, Dredge ${fmt(r.geometry.dredgeWaterDepthFt ?? 0, 1)} ft (delta_h = ${fmt(r.piping.differentialHeadFt, 1)} ft, FS_piping = ${fmt(r.piping.safetyFactor ?? 0, 2)})`
          : `Balanced GWT at ${fmt(r.geometry.waterTableDepthFt, 1)} ft (gamma' = ${fmt(r.soil.submergedUnitWeightPcf, 1)} pcf)`,
    ],
    [
      "Embedment Check",
      r.embedment.providedEmbedmentFt !== null
        ? `Provided ${fmt(r.embedment.providedEmbedmentFt, 2)} ft vs Req ${fmt(r.embedment.designEmbedmentFt, 2)} ft (Util ${fmt(r.embedment.embedmentUtilization * 100, 1)}%) - ${r.embedment.embedmentPass ? "PASS" : "FAIL"}`
        : `Specify D_design = ${fmt(r.embedment.designEmbedmentFt, 2)} ft (L_total = ${fmt(r.embedment.totalPileLengthFt, 2)} ft)`,
    ],
    [
      "Steel Sheet Pile Section",
      r.section.providedSxIn3PerFt !== null
        ? `${sectionLabel} (Sx = ${fmt(r.section.providedSxIn3PerFt, 1)} in3/ft${r.section.sectionWeightPsf !== null ? `, ${fmt(r.section.sectionWeightPsf, 1)} psf` : ""}) vs Req ${fmt(r.section.requiredSxIn3PerFt, 2)} in3/ft`
        : `${sectionLabel} vs Req ${fmt(r.section.requiredSxIn3PerFt, 2)} in3/ft`,
    ],
    [
      "Flexural Utilization",
      r.section.bendingUtilization !== null
        ? `${fmt(r.section.bendingUtilization * 100, 1)}% (${r.section.bendingPass ? "PASS" : "FAIL"})`
        : "EXCEEDS CATALOG (FAIL)",
    ],
    ...(r.forces.anchorForceKipPerFt !== null
      ? [
          [
            "Tieback Anchor Tension",
            `T = ${fmt(r.forces.anchorForceKipPerFt, 2)} klf (Design 1.25T = ${fmt(r.forces.designAnchorForceKipPerFt ?? 0, 2)} klf at l1 = ${fmt(r.geometry.anchorDepthFt ?? 0, 1)} ft)`,
          ] as const,
        ]
      : []),
    ["Overall Wall Status", statusTag],
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Net Lateral Pressure Profile (Active + Hydrostatic - Factored Passive)",
      headers: ["Depth (ft)", "Station", "pa (psf)", "u_net (psf)", "pp (psf)", "p_net (psf)"],
      rows: r.pressureProfile.map((pt) => [
        fmt(pt.depthFt, 2),
        cleanText(pt.label),
        fmt(pt.activeEarthPsf, 1),
        fmt(pt.netWaterPsf, 1),
        fmt(pt.passiveEarthPsf, 1),
        fmt(pt.netPressurePsf, 1),
      ]),
    },
    {
      title: "Design Summary & Section Verification",
      headers: ["Parameter", "Result"],
      rows: summaryRows,
    },
    ...(out.issues.length > 0
      ? [
          {
            title: "Findings & Advisories",
            headers: ["Severity", "Note"],
            rows: out.issues.map((iss) => [iss.severity.toUpperCase(), cleanText(iss.message)]),
          },
        ]
      : []),
  ];

  return {
    template: SHEET_PILE_WALL_ID,
    title: cleanText(`Sheet Pile Wall Design (USACE EM 1110-2-2504)${titleSuffix} [${statusTag}]`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      { section: "USACE EM 1110-2-2504", edition: "1994", note: "Ch. 3 & Ch. 5: cantilever & anchored free-earth support equilibrium, factored passive resistance, and Fb = 0.65 Fy" },
      { section: "USS Steel Sheet Piling Design Manual", edition: "1984", note: "Net lateral pressure diagram, embedment increase, tie-rod design allowance (1.25T), and PZ/PZC section moduli" },
      ...(r.forces.roweReductionNote
        ? [{ section: "Rowe (1952) Moment Reduction", note: "Unreduced free-earth moment shown conservatively; optional moment reduction for flexible anchored walls in sand depends on pile flexibility EI." }]
        : []),
      { section: "Scope", note: "Single homogeneous soil stratum with optional groundwater and differential hydrostatic head; verify global slope stability, anchorage deadman/tieback capacity, and seepage flow net." },
    ],
    result: { key: "sx_req", label: `Required Sx (${sectionLabel}, ${statusTag}) [in3/ft]` },
  };
}

export const SHEET_PILE_WALL_SHEET: CalcSheetTemplateRow = {
  id: SHEET_PILE_WALL_ID,
  label: "Sheet pile wall design (USACE EM 1110-2-2504)",
  discipline: "civil",
  build: (_model, request) => sheetPileWallSheetSpec(request),
  // Self-contained scalar inputs stored on the block: no model element edit changes its values.
  additionalReads: () => () => false,
};
