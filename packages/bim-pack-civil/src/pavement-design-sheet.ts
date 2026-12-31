// SPDX-License-Identifier: Apache-2.0
import { optionPieces, readOptionPieces } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import {
  AASHTO_PAVEMENT_CALC_ID,
  PAVEMENT_REVIEW_NOTICE,
  PAVEMENT_SCOPE_NOTE,
  aashtoPavementDesignInput,
  runAashtoPavementDesign,
  type AashtoPavementDesignInput,
} from "./pavement-design";

/**
 * `civil.aashto_pavement_design` as a live calculation sheet block (`CALC_SHEET_POINT`).
 * Flat scalar options plus `optionPieces("layers", JSON.stringify(layers))` for
 * flexible layer tables, decoded through the exact same `aashtoPavementDesignInput`
 * schema and `runAashtoPavementDesign` solver as `ctx.calc`.
 */

export const AASHTO_PAVEMENT_SHEET_ID = AASHTO_PAVEMENT_CALC_ID;

const SCALAR_NUMBER_OPTIONS = [
  "design_esal_w18",
  "initial_aadt",
  "truck_pct",
  "truck_factor",
  "directional_distribution",
  "lane_distribution",
  "annual_growth_rate_pct",
  "design_life_years",
  "reliability_pct",
  "overall_std_dev_s0",
  "initial_serviceability_p0",
  "terminal_serviceability_pt",
  "subgrade_mr_psi",
  "base_mr_psi",
  "subbase_mr_psi",
  "pcc_modulus_rupture_sc_psi",
  "pcc_elastic_modulus_ec_psi",
  "subgrade_k_pci",
  "load_transfer_j",
  "drainage_coeff_cd",
  "slab_thickness_in",
] as const;

const KNOWN_SCALAR_OPTIONS = new Set<string>([
  "mark",
  "pavement_type",
  "useBuiltinFallback",
  ...SCALAR_NUMBER_OPTIONS,
]);

function roundTo(v: number, places: number): number {
  const f = 10 ** places;
  return Math.round(v * f) / f;
}

function fmt(v: number, places = 2): string {
  return roundTo(v, places).toLocaleString("en-US", {
    minimumFractionDigits: places,
    maximumFractionDigits: places,
  });
}

function fmtInt(v: number): string {
  return Math.round(v).toLocaleString("en-US");
}

/** Clean sheet text: printable glyphs and never a pipe character (`|`) in cell text. */
function text(s: string): string {
  return s
    .replace(/\|/g, "/")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/§/g, "");
}

/** Convert typed AASHTO pavement input into flat scalar block options for `documents.placeCalcBlock`. */
export function aashtoPavementSheetOptions(
  input: AashtoPavementDesignInput,
): { readonly options: Record<string, string | number> } | { readonly refused: string } {
  const parsed = aashtoPavementDesignInput.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The pavement design block's inputs aren't valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check them"}`,
    };
  }
  const d = parsed.data;
  const options: Record<string, string | number> = {
    pavement_type: d.pavement_type,
  };
  if (d.mark !== undefined) options.mark = d.mark;
  for (const key of SCALAR_NUMBER_OPTIONS) {
    const val = d[key];
    if (val !== undefined) options[key] = val;
  }
  if (d.layers !== undefined) {
    Object.assign(options, optionPieces("layers", JSON.stringify(d.layers)));
  }
  return { options };
}

/** Rebuild structured `civil.aashto_pavement_design` inputs from flat sheet block options. */
export function aashtoPavementInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_SCALAR_OPTIONS.has(k) && !/^layers\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The AASHTO pavement design block doesn't take ${unknown.join(", ")}.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  if (opts.mark !== undefined) inputs.mark = opts.mark;
  if (opts.pavement_type !== undefined) inputs.pavement_type = opts.pavement_type;
  for (const key of SCALAR_NUMBER_OPTIONS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  const layersRaw = readOptionPieces(opts, "layers");
  if (layersRaw !== null) {
    if (typeof layersRaw !== "string") return { refused: `The pavement block's layers option is invalid: ${layersRaw.refused}` };
    try {
      inputs.layers = JSON.parse(layersRaw);
    } catch {
      return { refused: "The pavement block's layers JSON could not be parsed." };
    }
  }
  return { inputs };
}

export function aashtoPavementSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = aashtoPavementInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = aashtoPavementDesignInput.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The AASHTO pavement design block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const r = runAashtoPavementDesign(parsed.data).detail;
  const mark = r.mark;

  const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 4): CalcSheetInput => ({
    key,
    label: text(label),
    unit,
    bind: { from: "typed", value },
    basis: text(basis),
    maximumFractionDigits,
  });

  const trafficBasis =
    r.traffic.mode === "direct_esal"
      ? "Direct design 18-kip ESALs"
      : `AADT0 ${fmtInt(r.traffic.initialAadt ?? 0)}, ${r.traffic.truckPct}% trucks, TF ${r.traffic.truckFactor}, g ${r.traffic.annualGrowthRatePct}%, ${r.traffic.designLifeYears} yr (Gf = ${fmt(r.traffic.growthFactor ?? 0, 3)})`;

  if (r.pavementType === "flexible" && r.flexible) {
    const f = r.flexible;
    const inputs: CalcSheetInput[] = [
      typed("w18", "Design traffic W18", "1", Math.round(r.traffic.designEsalW18), trafficBasis, 0),
      typed("zr", "Normal deviate ZR", "1", roundTo(r.zr, 4), `Reliability R = ${r.reliabilityPct}%, S0 = ${fmt(r.s0, 2)}`, 4),
      typed("dpsi", "Serviceability loss DeltaPSI", "1", roundTo(r.deltaPsi, 2), `p0 = ${fmt(r.p0, 2)}, pt = ${fmt(r.pt, 2)}`, 2),
      typed("mr", "Subgrade resilient modulus MR", "psi", f.subgradeMrPsi, f.baseMrPsi !== null ? `Base MR = ${fmtInt(f.baseMrPsi)} psi` : "Subgrade soil", 0),
      typed("sn_req", "Required structural number SN_req", "1", roundTo(f.snRequired, 3), "AASHTO 1993 Part II 3.1 exact root", 3),
      typed("sn_prov", "Provided structural number SN_prov", "1", roundTo(f.snProvided, 3), f.layersSupplied ? `${f.layers.length} proposed layer(s), total ${fmt(f.totalThicknessIn, 2)} in` : "Auto-recommended 2-layer section", 3),
    ];

    const layerRows: string[][] = f.layers.map((l) => [
      text(l.name),
      l.role.toUpperCase(),
      `${fmt(l.thicknessIn, 2)} in`,
      fmt(l.layerCoeffA, 3),
      fmt(l.drainageCoeffM, 2),
      fmt(l.snContribution, 3),
    ]);
    layerRows.push([
      "TOTAL PAVEMENT SECTION",
      "-",
      `${fmt(f.totalThicknessIn, 2)} in`,
      "-",
      "-",
      fmt(f.snProvided, 3),
    ]);

    const checkRows: string[][] = [
      [
        "Overall structural number",
        `SN_prov = ${fmt(f.snProvided, 3)}`,
        `SN_req = ${fmt(f.snRequired, 3)} (margin ${f.snMargin >= 0 ? "+" : ""}${fmt(f.snMargin, 3)})`,
        fmt(f.snUtilization, 3),
        f.overallSnOk ? "PASS" : "FAIL",
      ],
      [
        "Min HMA surface (Table 3.1)",
        `D1 = ${fmt(f.surfaceThicknessIn, 2)} in`,
        `min ${fmt(f.minSurfaceThicknessIn, 1)} in (${f.minThicknessTier})`,
        fmt(f.minSurfaceThicknessIn / Math.max(f.surfaceThicknessIn, 1e-6), 3),
        f.minSurfaceOk ? "PASS" : "FAIL",
      ],
      [
        "Min aggregate base (Table 3.1)",
        f.baseThicknessIn > 0 ? `D2 = ${fmt(f.baseThicknessIn, 2)} in` : "Full-depth / no base",
        `min ${fmt(f.minBaseThicknessIn, 1)} in (${f.minThicknessTier})`,
        f.baseThicknessIn > 0 ? fmt(f.minBaseThicknessIn / f.baseThicknessIn, 3) : "n/a",
        f.minBaseOk ? "PASS" : "FAIL",
      ],
    ];
    if (f.sn1RequiredOverBase !== null && f.baseProtectionOk !== null) {
      checkRows.push([
        "Base protection (SN1 >= SN1,req)",
        `SN1 = ${fmt(f.snSurfaceProvided, 3)}`,
        `SN1,req = ${fmt(f.sn1RequiredOverBase, 3)} (base MR ${fmtInt(f.baseMrPsi ?? 0)} psi)`,
        fmt(f.sn1RequiredOverBase / Math.max(f.snSurfaceProvided, 1e-6), 3),
        f.baseProtectionOk ? "PASS" : "FAIL",
      ]);
    }
    if (f.sn2RequiredOverSubbase !== null && f.subbaseProtectionOk !== null) {
      const sn12 = f.snSurfaceProvided + f.snBaseProvided;
      checkRows.push([
        "Subbase protection (SN1+2 >= SN2,req)",
        `SN1+SN2 = ${fmt(sn12, 3)}`,
        `SN2,req = ${fmt(f.sn2RequiredOverSubbase, 3)} (subbase MR ${fmtInt(f.subbaseMrPsi ?? 0)} psi)`,
        fmt(f.sn2RequiredOverSubbase / Math.max(sn12, 1e-6), 3),
        f.subbaseProtectionOk ? "PASS" : "FAIL",
      ]);
    }

    const summaryRows: string[][] = [
      [
        text(mark ?? "Flexible HMA"),
        `W18 = ${fmtInt(r.traffic.designEsalW18)} (Cap ${fmtInt(f.capacityW18)})`,
        `Rec HMA >= ${fmt(f.recommendedSurfaceIn, 1)} in${f.recommendedBaseIn !== null ? ` / Base >= ${fmt(f.recommendedBaseIn, 1)} in` : ""}`,
        r.failedChecks.length === 0 ? "All AASHTO 1993 flexible checks satisfied" : `Failed: ${r.failedChecks.join(", ")}`,
        r.status,
      ],
    ];

    return {
      template: AASHTO_PAVEMENT_SHEET_ID,
      title: text(`AASHTO 1993 flexible pavement design${mark ? ` - ${mark}` : ""}`),
      inputs,
      lookups: [],
      steps: [
        { key: "sn_util", label: "Structural utilization SN_req / SN_prov", formula: "{sn_req} / {sn_prov}", unit: "1" },
        { key: "sn_margin", label: "Structural number margin SN_prov - SN_req", formula: "{sn_prov} - {sn_req}", unit: "1" },
      ],
      checks: [],
      citations: [
        { section: "AASHTO 1993 Part II 3.1", edition: "1993", note: text("Flexible pavement structural number equation and layered SN = sum(a_i * D_i * m_i)") },
        { section: "AASHTO 1993 Part II 3.1.2 Table 3.1", edition: "1993", note: text("Layer protection (base/subbase MR) and minimum HMA / aggregate base thicknesses by ESAL tier") },
        { section: "Basis", note: text(PAVEMENT_REVIEW_NOTICE) },
        { section: "Not checked here", note: text(PAVEMENT_SCOPE_NOTE) },
      ],
      sections: [
        {
          title: "Flexible pavement layer schedule",
          headers: ["Layer", "Role", "Thickness", "Coeff a_i", "Drainage m_i", "SN_i"],
          rows: layerRows.map((row) => row.map(text)),
        },
        {
          title: "AASHTO 1993 flexible checks",
          headers: ["Check", "Provided", "Required / Limit", "Ratio", "Status"],
          rows: checkRows.map((row) => row.map(text)),
        },
        {
          title: "Governing pavement summary",
          headers: ["Mark", "Traffic / Capacity", "Recommended Section", "Summary", "Status"],
          rows: summaryRows.map((row) => row.map(text)),
        },
      ],
      result: { key: "sn_util", label: `Governing status: ${r.status} (SN_req / SN_prov)` },
    };
  }

  // Rigid (JPCP) sheet block
  const g = r.rigid;
  if (!g) return { refused: "Rigid pavement details are unavailable." };
  const inputs: CalcSheetInput[] = [
    typed("w18", "Design traffic W18", "1", Math.round(r.traffic.designEsalW18), trafficBasis, 0),
    typed("zr", "Normal deviate ZR", "1", roundTo(r.zr, 4), `Reliability R = ${r.reliabilityPct}%, S0 = ${fmt(r.s0, 2)}`, 4),
    typed("dpsi", "Serviceability loss DeltaPSI", "1", roundTo(r.deltaPsi, 2), `p0 = ${fmt(r.p0, 2)}, pt = ${fmt(r.pt, 2)}`, 2),
    typed("sc", "PCC modulus of rupture S'c", "psi", g.pccModulusRuptureScPsi, `Ec = ${fmtInt(g.pccElasticModulusEcPsi)} psi`, 0),
    typed("k_pci", "Subgrade reaction k (pci)", "1", g.subgradeKPci, `J = ${fmt(g.loadTransferJ, 2)}, Cd = ${fmt(g.drainageCoeffCd, 2)}`, 1),
    typed("d_req", "Required PCC slab D_req", "in", roundTo(g.dRequiredIn, 3), "AASHTO 1993 Part II 3.2 exact root", 3),
    typed("d_prov", "Evaluated PCC slab D", "in", roundTo(g.dEvaluatedIn, 2), g.slabThicknessSupplied ? "Proposed slab thickness" : "Rounded up to 0.5-in increment", 2),
  ];

  const rigidCheckRows: string[][] = [
    [
      "PCC slab thickness",
      `D = ${fmt(g.dEvaluatedIn, 2)} in`,
      `D_req = ${fmt(g.dRequiredIn, 3)} in (rec ${fmt(g.dRecommendedIn, 1)} in)`,
      fmt(g.thicknessUtilization, 3),
      g.slabThicknessOk ? "PASS" : "FAIL",
    ],
    [
      "ESAL traffic capacity",
      `W18 = ${fmtInt(r.traffic.designEsalW18)}`,
      `W18,cap = ${fmtInt(g.capacityW18)} ESALs`,
      fmt(g.esalDemandCapacityRatio, 3),
      g.esalDemandCapacityRatio <= 1 + 1e-4 ? "PASS" : "FAIL",
    ],
    [
      "JPCP max joint spacing",
      `L_max = ${fmt(g.maxJointSpacingFt, 2)} ft`,
      "min(24 * D / 12, 15.0 ft)",
      "-",
      "INFO",
    ],
    [
      "Transverse dowel bars",
      g.dowelBarsRecommended
        ? `${fmt(g.recommendedDowelDiameterIn ?? 1.0, 3)} in x ${g.recommendedDowelLengthIn} in @ ${g.recommendedDowelSpacingIn} in o.c.`
        : "Optional (aggregate interlock)",
      text(g.dowelBarReason),
      "-",
      g.dowelBarsRecommended ? "REC" : "OPT",
    ],
  ];

  const summaryRows: string[][] = [
    [
      text(mark ?? "Rigid JPCP"),
      `D = ${fmt(g.dEvaluatedIn, 2)} in (D_req ${fmt(g.dRequiredIn, 2)} in)`,
      `Joints <= ${fmt(g.maxJointSpacingFt, 1)} ft; ${g.dowelBarsRecommended ? "Doweled" : "Undoweled OK"}`,
      r.failedChecks.length === 0 ? "All AASHTO 1993 rigid JPCP checks satisfied" : `Failed: ${r.failedChecks.join(", ")}`,
      r.status,
    ],
  ];

  return {
    template: AASHTO_PAVEMENT_SHEET_ID,
    title: text(`AASHTO 1993 rigid JPCP pavement design${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "d_util", label: "Thickness utilization D_req / D", formula: "{d_req} / {d_prov}", unit: "1" },
      { key: "d_margin", label: "Slab thickness margin D - D_req", formula: "{d_prov} - {d_req}", unit: "in" },
    ],
    checks: [],
    citations: [
      { section: "AASHTO 1993 Part II 3.2", edition: "1993", note: text("Rigid pavement (JPCP) slab thickness equation") },
      { section: "AASHTO 1993 / FHWA T 5040.30", edition: "1993", note: text("JPCP joint spacing <= min(24*D, 15 ft) and dowel bar triggers") },
      { section: "Basis", note: text(PAVEMENT_REVIEW_NOTICE) },
      { section: "Not checked here", note: text(PAVEMENT_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "AASHTO 1993 rigid JPCP checks & detailing",
        headers: ["Check", "Evaluated / Guidance", "Required / Basis", "Ratio", "Status"],
        rows: rigidCheckRows.map((row) => row.map(text)),
      },
      {
        title: "Governing pavement summary",
        headers: ["Mark", "PCC Slab Thickness", "Joints & Dowels", "Summary", "Status"],
        rows: summaryRows.map((row) => row.map(text)),
      },
    ],
    result: { key: "d_util", label: `Governing status: ${r.status} (D_req / D)` },
  };
}

export const AASHTO_PAVEMENT_SHEET: CalcSheetTemplateRow = {
  id: AASHTO_PAVEMENT_SHEET_ID,
  label: "AASHTO 1993 pavement thickness design",
  discipline: "civil",
  build: (_model, request) => aashtoPavementSheetSpec(request),
  additionalReads: () => () => false,
};
