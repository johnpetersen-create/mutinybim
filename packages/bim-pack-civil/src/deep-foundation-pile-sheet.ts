// SPDX-License-Identifier: Apache-2.0
import { type ModelState } from "@permitzip/bim-kernel";
import {
  CALC_OPTION_LENGTH,
  optionPieces,
  readOptionPieces,
  type CalcSheetBuildRequest,
  type CalcSheetInput,
  type CalcSheetSpec,
  type CalcSheetStep,
  type CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { DEEP_FOUNDATION_PILE_SHEET_ID } from "./deep-foundation-pile-id";
import {
  deepFoundationPileInputSchema,
  solveDeepFoundationPile,
  type DeepFoundationPileInput,
} from "./deep-foundation-pile";

/**
 * Live calculation sheet block for `civil.deep_foundation_pile` (FHWA GEC-10 /
 * GEC-12 & AASHTO LRFD drilled shaft and driven pile axial capacity),
 * contributed to `CALC_SHEET_POINT`.
 *
 * Self-contained: its flat options carry foundation parameters, demands,
 * optional group fields, and `layers_json` (or chunked `layers_json_0`, ... via
 * kernel `optionPieces`). Validates and solves through the exact same schema
 * and solver as `CALC_POINT` so script and sheet outputs cannot diverge.
 */

export const DEEP_FOUNDATION_PILE_SCALAR_KEYS = [
  "foundation_name",
  "basis",
  "foundation_type",
  "diameter_or_width_in",
  "embedment_ft",
  "groundwater_depth_ft",
  "top_exclusion_ft",
  "design_method",
  "factored_compression_kips",
  "factored_uplift_kips",
  "structural_limit_kips",
  "fs_compression",
  "fs_uplift",
  "group_rows",
  "group_cols",
  "group_spacing_diameters",
] as const;

const KNOWN_OPTIONS = new Set<string>([
  ...DEEP_FOUNDATION_PILE_SCALAR_KEYS,
  "layers_json",
  "mark",
  "useBuiltinFallback",
]);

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

function foundationTypeLabel(t: DeepFoundationPileInput["foundation_type"]): string {
  switch (t) {
    case "drilled_shaft":
      return "Drilled Shaft (Circular Concrete)";
    case "driven_pipe_closed":
      return "Driven Closed-End Pipe Pile";
    case "driven_concrete_square":
      return "Driven Square Precast Concrete Pile";
    case "driven_h_pile":
      return "Driven Steel H-Pile";
  }
}

/**
 * Build flat `CalcBlockSpec` options for `civil.deep_foundation_pile`, chunking
 * `layers_json` when longer than `CALC_OPTION_LENGTH`.
 */
export function deepFoundationPileSheetOptions(
  inputs: DeepFoundationPileInput,
  mark?: string,
): Record<string, string | number> {
  const out: Record<string, string | number> = {
    foundation_type: inputs.foundation_type,
    diameter_or_width_in: inputs.diameter_or_width_in,
    embedment_ft: inputs.embedment_ft,
    factored_compression_kips: inputs.factored_compression_kips,
    ...(inputs.foundation_name !== undefined ? { foundation_name: inputs.foundation_name } : {}),
    ...(inputs.basis !== undefined ? { basis: inputs.basis } : {}),
    ...(inputs.groundwater_depth_ft !== undefined ? { groundwater_depth_ft: inputs.groundwater_depth_ft } : {}),
    ...(inputs.top_exclusion_ft !== undefined ? { top_exclusion_ft: inputs.top_exclusion_ft } : {}),
    ...(inputs.design_method !== undefined ? { design_method: inputs.design_method } : {}),
    ...(inputs.factored_uplift_kips !== undefined ? { factored_uplift_kips: inputs.factored_uplift_kips } : {}),
    ...(inputs.structural_limit_kips !== undefined ? { structural_limit_kips: inputs.structural_limit_kips } : {}),
    ...(inputs.fs_compression !== undefined ? { fs_compression: inputs.fs_compression } : {}),
    ...(inputs.fs_uplift !== undefined ? { fs_uplift: inputs.fs_uplift } : {}),
    ...(inputs.group
      ? {
          group_rows: inputs.group.rows,
          group_cols: inputs.group.cols,
          group_spacing_diameters: inputs.group.spacing_diameters,
        }
      : {}),
    ...(mark !== undefined ? { mark } : {}),
  };
  const encoded = JSON.stringify(inputs.layers);
  if (encoded.length <= CALC_OPTION_LENGTH) out.layers_json = encoded;
  else Object.assign(out, optionPieces("layers_json_", encoded));
  return out;
}

/**
 * Parse flat sheet options back into the `civil.deep_foundation_pile` input shape.
 * Unknown or conflicting options are refused, never silently dropped.
 */
export function deepFoundationPileInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k) && !/^layers_json_\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The deep foundation pile block doesn't take ${unknown.join(", ")}: give foundation_type, diameter_or_width_in, embedment_ft, factored_compression_kips, optional demand/group fields, and layers_json (or layers_json_0, ...).`,
    };
  }
  const pieces = readOptionPieces(opts, "layers_json_");
  if (pieces !== null && typeof pieces === "object" && "refused" in pieces) return pieces;
  if (pieces !== null && opts.layers_json !== undefined) {
    return { refused: "Provide either layers_json or its numbered pieces (layers_json_0, ...), not both." };
  }
  const rawLayers = pieces ?? (typeof opts.layers_json === "string" ? opts.layers_json : null);
  if (rawLayers === null) {
    return { refused: "The deep foundation pile block requires layers_json (or layers_json_0, ...)." };
  }
  let layers: unknown;
  try {
    layers = JSON.parse(rawLayers);
  } catch {
    return { refused: "The deep foundation pile block's layers_json is not valid JSON." };
  }

  const inputs: Record<string, unknown> = { layers };
  const directKeys = [
    "foundation_name",
    "basis",
    "foundation_type",
    "diameter_or_width_in",
    "embedment_ft",
    "groundwater_depth_ft",
    "top_exclusion_ft",
    "design_method",
    "factored_compression_kips",
    "factored_uplift_kips",
    "structural_limit_kips",
    "fs_compression",
    "fs_uplift",
  ] as const;
  for (const key of directKeys) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }

  const hasAnyGroup =
    opts.group_rows !== undefined ||
    opts.group_cols !== undefined ||
    opts.group_spacing_diameters !== undefined;
  if (hasAnyGroup) {
    if (
      opts.group_rows === undefined ||
      opts.group_cols === undefined ||
      opts.group_spacing_diameters === undefined
    ) {
      return {
        refused: "Pile group options require all three of group_rows, group_cols, and group_spacing_diameters.",
      };
    }
    inputs.group = {
      rows: opts.group_rows,
      cols: opts.group_cols,
      spacing_diameters: opts.group_spacing_diameters,
    };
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

export function deepFoundationPileSheetSpec(
  request: CalcSheetBuildRequest,
  _model?: ModelState,
): CalcSheetSpec | { readonly refused: string } {
  const read = deepFoundationPileInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = deepFoundationPileInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The deep foundation pile block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const r = solveDeepFoundationPile(parsed.data).detail;
  const mark =
    typeof request.options?.mark === "string" && request.options.mark.trim()
      ? request.options.mark.trim()
      : null;
  const titleSuffix = mark ?? r.foundationName;

  const inputs: CalcSheetInput[] = [
    typed(
      "width_in",
      `${foundationTypeLabel(r.foundationType)} width/diameter B`,
      "in",
      r.geometry.diameterOrWidthIn,
      `B = ${fmt(r.geometry.widthFt, 2)} ft, P = ${fmt(r.geometry.perimeterFt, 2)} ft, Ap = ${fmt(r.geometry.tipAreaFt2, 2)} ft2`,
      1,
    ),
    typed(
      "embedment_ft",
      "Embedment depth L",
      "ft",
      r.geometry.embedmentFt,
      `L/B = ${fmt(r.geometry.slendernessLOverB, 2)}; GWT = ${r.geometry.groundwaterDepthFt !== null ? `${fmt(r.geometry.groundwaterDepthFt, 1)} ft` : "below tip"}; top excl = ${fmt(r.geometry.topExclusionFt, 1)} ft`,
      1,
    ),
    typed(
      "sigma_tip",
      "Effective overburden stress at tip sigma'_v(L)",
      "ksf",
      r.tip.sigmaVTipKsf,
      `Bearing stratum: ${cleanText(r.tip.bearingLayerName)} (${r.tip.soilType.replace("_", " ")})`,
      3,
    ),
    typed(
      "nominal_side",
      "Single nominal positive side resistance R_s",
      "kip",
      r.single.nominalPositiveSideKips,
      r.single.unfactoredDowndragKips > 0
        ? `Unfactored downdrag Dn = ${fmt(r.single.unfactoredDowndragKips, 1)} kip (factored = ${fmt(r.single.factoredDowndragKips, 1)} kip)`
        : "No negative skin friction (downdrag) layers",
      2,
    ),
    typed(
      "nominal_tip",
      "Single nominal tip bearing resistance R_p",
      "kip",
      r.tip.nominalTipKips,
      `qp = ${fmt(r.tip.unitTipKsf, 2)} ksf (${cleanText(r.tip.methodNote)})`,
      2,
    ),
    typed(
      "design_comp",
      `${r.group ? `Group (${r.group.rows}x${r.group.cols}) ` : "Single "}${r.designMethod} compression capacity`,
      "kip",
      r.checks.designCompressionKips,
      r.group
        ? `Governing: ${r.group.governingMode} (eta_CL = ${fmt(r.group.converseLabarreEfficiency, 3)}, block = ${fmt(r.group.blockDesignCompressionKips, 1)} kip)`
        : r.single.structuralCapGoverns
          ? `Structural limit (${fmt(r.single.structuralLimitKips ?? 0, 1)} kip) governs over geotechnical (${fmt(r.single.geoDesignCompressionKips, 1)} kip)`
          : `${r.designMethod} geotechnical capacity governs`,
      2,
    ),
    typed(
      "eff_demand",
      `Effective ${r.designMethod} compression demand`,
      "kip",
      r.checks.effectiveCompressionDemandKips,
      `Applied ${fmt(r.checks.demandCompressionKips, 1)} kip${r.checks.effectiveCompressionDemandKips > r.checks.demandCompressionKips ? ` + ${fmt(r.checks.effectiveCompressionDemandKips - r.checks.demandCompressionKips, 1)} kip factored downdrag` : ""}`,
      2,
    ),
  ];

  const steps: CalcSheetStep[] = [
    {
      key: "nominal_total",
      label: "Single nominal axial compression Rn = Rs + Rp",
      formula: "{nominal_side} + {nominal_tip}",
      unit: "kip",
    },
    {
      key: "comp_util",
      label: "Compression utilization ratio u_comp = Demand / Capacity",
      formula: "{eff_demand} / {design_comp}",
      unit: "1",
    },
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Subsurface Effective Stress & Side Resistance Profile",
      headers: [
        "Depth (ft)",
        "Stratum",
        "GWT",
        "sigma'_mid (ksf)",
        "Coeff",
        "fs (ksf)",
        "Rs nom (kip)",
        "Role / Mode",
      ],
      rows: r.segments.map((s) => [
        `${fmt(s.zTopFt, 1)}-${fmt(s.zBottomFt, 1)}`,
        cleanText(s.layerName),
        s.submerged ? "Sub" : "Dry",
        fmt(s.sigmaVMidKsf, 3),
        `${s.coeffLabel}=${fmt(s.coeffValue, 3)}`,
        fmt(s.unitSideKsf, 2),
        fmt(s.nominalSideKips, 1),
        s.downdrag ? "DOWNDRAG (-)" : s.excludedReason ? "EXCLUDED" : "Positive (+)",
      ]),
    },
    {
      title: "Axial Resistance, Group Check & Governing Verdict",
      headers: ["Check / Metric", "Result", "Basis"],
      rows: [
        [
          "Axial status",
          `${r.status.toUpperCase()} (${r.governingMode}, u = ${fmt(r.governingUtilization, 3)})`,
          r.basis ? cleanText(r.basis) : `FHWA GEC-10/12 & ${r.designMethod} axial design`,
        ],
        ...(r.tip.belowTipReview ? [["Below tip", "REVIEW", cleanText(r.tip.belowTipReview)]] : []),
        [
          `Single ${r.designMethod} compression`,
          `${fmt(r.single.designCompressionKips, 1)} kip`,
          `Nominal Rs = ${fmt(r.single.nominalPositiveSideKips, 1)} + Rp = ${fmt(r.single.nominalTipKips, 1)} = ${fmt(r.single.nominalCompressionKips, 1)} kip`,
        ],
        [
          `Single ${r.designMethod} uplift`,
          `${fmt(r.single.designUpliftKips, 1)} kip`,
          `Positive side resistance + buoyant self-weight (${fmt(r.geometry.buoyantSelfWeightKips, 1)} kip)`,
        ],
        ...(r.group
          ? [
              [
                `Pile group (${r.group.rows}x${r.group.cols} @ ${fmt(r.group.spacingDiameters, 1)}D)`,
                `${fmt(r.group.designCompressionKips, 1)} kip (${r.group.governingMode})`,
                `Converse-Labarre eta_CL = ${fmt(r.group.converseLabarreEfficiency, 3)} (${fmt(r.group.efficiencyDesignCompressionKips, 1)} kip) vs Block ${fmt(r.group.blockWidthFt, 1)}x${fmt(r.group.blockLengthFt, 1)} ft (${fmt(r.group.blockDesignCompressionKips, 1)} kip)`,
              ],
            ]
          : []),
        [
          "Compression check",
          `${r.checks.compressionPass ? "PASS" : "FAIL"} (u = ${fmt(r.checks.compressionUtilization, 3)})`,
          `${fmt(r.checks.effectiveCompressionDemandKips, 1)} kip demand vs ${fmt(r.checks.designCompressionKips, 1)} kip capacity`,
        ],
        ...(r.checks.demandUpliftKips !== null && r.checks.upliftUtilization !== null
          ? [
              [
                "Uplift check",
                `${r.checks.upliftPass ? "PASS" : "FAIL"} (u = ${fmt(r.checks.upliftUtilization, 3)})`,
                `${fmt(r.checks.demandUpliftKips, 1)} kip demand vs ${fmt(r.checks.designUpliftKips, 1)} kip capacity`,
              ],
            ]
          : []),
      ],
    },
  ];

  return {
    template: DEEP_FOUNDATION_PILE_SHEET_ID,
    title: cleanText(
      `Deep Foundation Axial Capacity (FHWA GEC-10/12 & ${r.designMethod})${titleSuffix ? ` - ${titleSuffix}` : ""}`,
    ),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      {
        section: "FHWA GEC-10 (2010) / GEC-12 (2016)",
        note: "Drilled shaft O'Neill & Reese alpha/beta & Horvath-Kenney rock socket methods; driven pile API/Tomlinson alpha, Burland beta, and Meyerhof/Vesic end bearing.",
      },
      {
        section: "AASHTO LRFD (9th ed.) §10.5.5.2 & §10.7–10.8",
        note: "Component resistance factors (Tables 10.5.5.2.3-1 & 10.5.5.2.4-1), downdrag load factors (Table 3.4.1-2), Converse-Labarre efficiency, and Terzaghi-Peck block check.",
      },
      {
        section: "Engineering review notice",
        note: "Static axial resistance only. Check punch-through below the bearing layer, settlement, lateral p-y response, drivability (WEAP), and liquefaction with a licensed geotechnical engineer.",
      },
    ],
    result: { key: "comp_util", label: "Compression utilization ratio" },
  };
}

export const DEEP_FOUNDATION_PILE_SHEET: CalcSheetTemplateRow = {
  id: DEEP_FOUNDATION_PILE_SHEET_ID,
  label: "Deep Foundation Axial Capacity (FHWA GEC-10/12)",
  discipline: "civil",
  build: (model, request) => deepFoundationPileSheetSpec(request, model),
  additionalReads: () => () => false,
};
