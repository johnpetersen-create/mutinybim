// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import type {
  CalcSheetBuildRequest,
  CalcSheetInput,
  CalcSheetSpec,
  CalcSheetStep,
  CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { LIGHTNING_NFPA780_SHEET_ID } from "./lightning-nfpa780-id";
import {
  lightningNfpa780InputSchema,
  solveLightningNfpa780,
  type LightningNfpa780Input,
} from "./lightning-nfpa780";

/**
 * Live calculation sheet block for `electrical.lightning_nfpa780`
 * (NFPA 780-2023 Annex L Lightning Risk Assessment & Chapter 4 LPS Sizing),
 * contributed to `CALC_SHEET_POINT`.
 *
 * Validates and solves through the exact same Zod schema and solver as
 * `CALC_POINT` so script and sheet outputs cannot diverge.
 */

export const LIGHTNING_NFPA780_SCALAR_KEYS = [
  "structure_name",
  "basis",
  "length_ft",
  "width_ft",
  "height_ft",
  "flash_density_ng",
  "location_class",
  "location_factor_c1",
  "construction_class",
  "construction_factor_c2",
  "contents_class",
  "contents_factor_c3",
  "occupancy_class",
  "occupancy_factor_c4",
  "consequence_class",
  "consequence_factor_c5",
  "hazardous_contents",
  "lps_provided",
  "system_class",
  "conductor_material",
  "conductor_size_cmil",
  "down_conductors_provided",
  "air_terminal_height_in",
  "perimeter_terminal_spacing_ft",
  "mid_roof_terminal_spacing_ft",
  "edge_setback_ft",
  "spd_provided",
  "potential_equalization_bonded",
] as const;

const KNOWN_OPTIONS = new Set<string>([
  ...LIGHTNING_NFPA780_SCALAR_KEYS,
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

function fmtFreq(v: number): string {
  if (v === 0) return "0";
  if (Math.abs(v) < 0.001) return v.toExponential(3);
  return fmt(v, 5);
}

function cleanText(s: string): string {
  return s.replace(/\s+/g, " ").replace(/\|/g, "/").trim();
}

/**
 * Build flat `CalcBlockSpec` options for `electrical.lightning_nfpa780`.
 */
export function lightningNfpa780SheetOptions(
  inputs: Partial<LightningNfpa780Input>,
  mark?: string,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const key of LIGHTNING_NFPA780_SCALAR_KEYS) {
    const val = inputs[key];
    if (val !== undefined) out[key] = val;
  }
  if (mark !== undefined) out.mark = mark;
  return out;
}

/**
 * Parse flat sheet options back into the `electrical.lightning_nfpa780` input shape.
 * Unknown options are refused, never silently dropped.
 */
export function lightningNfpa780InputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The NFPA 780 lightning risk block doesn't take ${unknown.join(", ")}.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of LIGHTNING_NFPA780_SCALAR_KEYS) {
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

export function lightningNfpa780SheetSpec(
  request: CalcSheetBuildRequest,
  _model?: ModelState,
): CalcSheetSpec | { readonly refused: string } {
  const read = lightningNfpa780InputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = lightningNfpa780InputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The NFPA 780 lightning risk block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const r = solveLightningNfpa780(parsed.data).detail;
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : null;
  const titleSuffix = mark ?? r.structureName;

  const inputs: CalcSheetInput[] = [
    typed("length_ft", "Structure length L", "ft", r.geometry.lengthFt, `Width W = ${fmt(r.geometry.widthFt, 1)} ft, Height H = ${fmt(r.geometry.heightFt, 1)} ft (perimeter ${fmt(r.geometry.perimeterFt, 1)} ft)`, 2),
    typed("ae_ft2", "Equivalent collection area Ae", "ft2", r.geometry.equivalentCollectionAreaFt2, `${fmt(r.geometry.equivalentCollectionAreaM2, 1)} m2 (${r.geometry.equivalentCollectionAreaKm2.toFixed(6)} km2) per NFPA 780 L.3`, 1),
    typed("ng", "Ground flash density Ng", "flashes/(km2.yr)", r.risk.flashDensityNg, `Location factor C1 = ${fmt(r.risk.c1, 2)}${r.risk.locationClass ? ` (${r.risk.locationClass})` : ""}`, 2),
    typed("nd", "Annual strike frequency Nd", "strikes/yr", r.risk.annualStrikeFrequencyNd, `Nd = Ng * Ae(km2) * C1 = ${fmtFreq(r.risk.annualStrikeFrequencyNd)} strikes/yr`, 6),
    typed("nc", "Tolerable frequency Nc", "strikes/yr", r.risk.tolerableFrequencyNc, `C = C2(${r.risk.c2}) * C3(${r.risk.c3}) * C4(${r.risk.c4}) * C5(${r.risk.c5}) = ${fmt(r.risk.environmentCoefficientC, 3)}`, 6),
    typed("risk_ratio", "Lightning risk ratio Nd / Nc", "1", r.risk.riskRatio, r.risk.lpsRequired ? "LPS REQUIRED (Nd > Nc per NFPA 780 Annex L)" : "LPS NOT REQUIRED (Nd <= Nc per NFPA 780 Annex L)", 3),
    typed("min_down_cond", "Minimum down conductors", "ea", r.chapter4.minDownConductors, `${r.chapter4.requiredSystemClass === "class_ii" ? "Class II" : "Class I"} (${r.chapter4.minConductorSizeCmil.toLocaleString("en-US")} cmil ${r.chapter4.conductorMaterial}); Rs = ${r.chapter4.rollingSphereRadiusFt} ft`, 0),
  ];

  const steps: CalcSheetStep[] = [
    { key: "ratio_check", label: "Risk ratio check Nd / Nc", formula: "{nd} / {nc}", unit: "1" },
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Annex L Risk Assessment Summary (NFPA 780-2023)",
      headers: ["Parameter", "Value", "Basis / Clause"],
      rows: [
        ["Overall status", r.status.toUpperCase(), r.basis ? cleanText(r.basis) : "NFPA 780-2023 Annex L & Ch. 4"],
        ["Structure dimensions (L x W x H)", `${fmt(r.geometry.lengthFt, 1)} x ${fmt(r.geometry.widthFt, 1)} x ${fmt(r.geometry.heightFt, 1)} ft`, `Footprint ${fmt(r.geometry.footprintAreaFt2, 0)} ft2; Perimeter ${fmt(r.geometry.perimeterFt, 1)} ft`],
        ["Equivalent collection area Ae", `${fmt(r.geometry.equivalentCollectionAreaFt2, 1)} ft2 (${fmt(r.geometry.equivalentCollectionAreaM2, 1)} m2)`, "NFPA 780 §L.3: LW + 6H(L+W) + 9*pi*H^2"],
        ["Annual strike frequency Nd", `${fmtFreq(r.risk.annualStrikeFrequencyNd)} strikes/yr`, `Ng = ${fmt(r.risk.flashDensityNg, 2)}, C1 = ${fmt(r.risk.c1, 2)} (Table L.4.2)`],
        ["Environment coefficient C", `${fmt(r.risk.environmentCoefficientC, 3)}`, `C2=${r.risk.c2}, C3=${r.risk.c3}, C4=${r.risk.c4}, C5=${r.risk.c5} (Tables L.5.1-L.5.4)`],
        ["Tolerable frequency Nc", `${fmtFreq(r.risk.tolerableFrequencyNc)} strikes/yr`, "NFPA 780 §L.5: 1.5e-3 / C"],
        ["Risk ratio Nd / Nc", `${fmt(r.risk.riskRatio, 3)}`, r.risk.lpsRequired ? "Nd > Nc -> LPS REQUIRED" : "Nd <= Nc -> LPS not required"],
        ["LPS status", r.risk.lpsProvided ? (r.chapter4.compliant ? "PROVIDED & COMPLIANT" : "PROVIDED - NON-COMPLIANT") : (r.risk.lpsRequired ? "NOT PROVIDED (FAIL)" : "NOT PROVIDED (PASS)"), `Required class: ${r.chapter4.requiredSystemClass === "class_ii" ? "Class II" : "Class I"}`],
      ],
    },
    {
      title: "Chapter 4 LPS Sizing, Rolling-Sphere & Compliance Checks",
      headers: ["Check", "Provided", "Required / Limit", "Result", "Clause"],
      rows: [
        ...r.chapter4.checks.map((c) => [
          cleanText(c.label),
          cleanText(c.provided),
          cleanText(c.required),
          r.risk.lpsProvided ? (c.passed ? "PASS" : "FAIL") : "INFO",
          cleanText(c.clause),
        ]),
        [
          "Rolling-sphere striking distance & sag",
          r.chapter4.rollingSphereSagFt !== null && r.chapter4.rollingSphereSagIn !== null
            ? `h_sag = ${fmt(r.chapter4.rollingSphereSagFt, 3)} ft (${fmt(r.chapter4.rollingSphereSagIn, 2)} in) at ${fmt(r.chapter4.sagEvaluationSpacingFt, 1)} ft`
            : "Spacing exceeds 2*Rs",
          `Rs = ${r.chapter4.rollingSphereRadiusFt} ft (${r.chapter4.hazardousContents ? "hazardous" : "standard"})`,
          r.chapter4.rollingSphereSagFt !== null ? "OK" : "FAIL",
          r.chapter4.hazardousContents ? "NFPA 780 §7.3.2" : "NFPA 780 §4.7.3",
        ],
        [
          "Minimum perimeter air terminals",
          `${r.chapter4.minPerimeterTerminals} ea minimum`,
          `Max ${r.chapter4.maxPerimeterTerminalSpacingFt} ft o.c. on ${fmt(r.geometry.perimeterFt, 1)} ft perimeter`,
          "INFO",
          "NFPA 780 §4.8.2.4",
        ],
      ],
    },
    {
      title: "SPD & Potential Equalization Bonding Advisories",
      headers: ["Item", "Status", "NFPA 780 Guidance"],
      rows: [
        ["Service-entrance SPDs (§4.20)", r.advisories.spdProvided === true ? "PROVIDED" : "ADVISORY", cleanText(r.advisories.spdAdvisory)],
        ["Grounding & sideflash bonding (§4.14/§4.18)", r.advisories.potentialEqualizationBonded === true ? "PROVIDED" : "ADVISORY", cleanText(r.advisories.bondingAdvisory)],
      ],
    },
  ];

  return {
    template: LIGHTNING_NFPA780_SHEET_ID,
    title: cleanText(`NFPA 780 Lightning Risk Assessment & LPS Sizing${titleSuffix ? ` - ${titleSuffix}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      { section: "NFPA 780", edition: "2023", note: "Annex L simplified risk assessment (Ae, Nd, Nc, Tables L.4.2 & L.5.1-L.5.4) and Chapter 4 LPS requirements" },
      { section: "NFPA 780 §4.1.1.2 & §4.9.10", edition: "2023", note: "Class I (<=75 ft) vs Class II (>75 ft) main conductor sizes and perimeter down-conductor spacing <=100 ft" },
      { section: "NFPA 780 §4.7.3 & §4.8.2", edition: "2023", note: "Rolling-sphere striking distance (150 ft standard / 100 ft hazardous) and air terminal spacing/setback" },
      { section: "NFPA 780 §4.14, §4.18, §4.20", edition: "2023", note: "Common grounding electrode interconnection, potential equalization bonding, and service-entrance SPDs" },
    ],
    result: { key: "risk_ratio", label: "Lightning risk ratio Nd / Nc" },
  };
}

export const LIGHTNING_NFPA780_SHEET: CalcSheetTemplateRow = {
  id: LIGHTNING_NFPA780_SHEET_ID,
  label: "NFPA 780 Lightning Risk Assessment & LPS Sizing",
  discipline: "electrical",
  build: (model, request) => lightningNfpa780SheetSpec(request, model),
  // All inputs are stored on the block; no model element edit changes what it prints.
  additionalReads: () => () => false,
};
