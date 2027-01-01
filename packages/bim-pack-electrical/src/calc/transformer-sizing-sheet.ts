// SPDX-License-Identifier: Apache-2.0
import { materialLabel, necEdition, round, sizeLabel, type NecEditionYear } from "@permitzip/bim-calc";
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import {
  TRANSFORMER_SIZING_CALC_ID,
  runTransformerSizing,
  transformerSizingInputSchema,
  type TransformerSizingInput,
} from "./transformer-sizing";

/**
 * `electrical.transformer_sizing` as a live calculation block on a sheet
 * (`CALC_SHEET_POINT`). All sizing inputs live as flat scalar options on the
 * block, so changing any option reprints the full NEC Table 450.3(B) OCPD,
 * Table 310.16 conductor, Table 250.66 GEC, Table 250.102(C)(1) SBJ, and
 * optional infinite-bus fault current calculation.
 */

export const TRANSFORMER_SIZING_SHEET_ID = TRANSFORMER_SIZING_CALC_ID;

export const TRANSFORMER_SIZING_OPTION_KEYS = [
  "kva",
  "phases",
  "primary_voltage_v",
  "secondary_voltage_v",
  "protection_method",
  "conductor_material",
  "insulation_temp_c",
  "primary_continuous_factor",
  "primary_conductor_sets",
  "secondary_conductor_sets",
  "impedance_pct",
  "nec_edition",
  "mark",
  "useBuiltinFallback",
] as const;

const KNOWN_KEYS = new Set<string>(TRANSFORMER_SIZING_OPTION_KEYS);

const printable = (s: string): string =>
  s
    .replace(/√/g, "sqrt")
    .replace(/×/g, "x")
    .replace(/÷/g, "/")
    .replace(/≤/g, "<=")
    .replace(/≥/g, ">=")
    .replace(/→/g, "->")
    .replace(/§/g, "")
    .replace(/[–—]/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'");

export type TransformerSizingBlockOptionValue = string | number | boolean;

/** Flatten typed calc inputs + optional mark & NEC edition into scalar block options. */
export function transformerSizingBlockOptions(
  input: TransformerSizingInput & { readonly nec_edition?: NecEditionYear; readonly mark?: string },
): Readonly<Record<string, TransformerSizingBlockOptionValue>> {
  const out: Record<string, TransformerSizingBlockOptionValue> = {
    kva: input.kva,
    primary_voltage_v: input.primary_voltage_v,
    secondary_voltage_v: input.secondary_voltage_v,
  };
  if (input.phases !== undefined) out.phases = input.phases;
  if (input.protection_method !== undefined) out.protection_method = input.protection_method;
  if (input.conductor_material !== undefined) out.conductor_material = input.conductor_material;
  if (input.insulation_temp_c !== undefined) out.insulation_temp_c = input.insulation_temp_c;
  if (input.primary_continuous_factor !== undefined) out.primary_continuous_factor = input.primary_continuous_factor;
  if (input.primary_conductor_sets !== undefined) out.primary_conductor_sets = input.primary_conductor_sets;
  if (input.secondary_conductor_sets !== undefined) out.secondary_conductor_sets = input.secondary_conductor_sets;
  if (input.impedance_pct !== undefined) out.impedance_pct = input.impedance_pct;
  if (input.nec_edition !== undefined) out.nec_edition = input.nec_edition;
  if (input.mark !== undefined && input.mark.trim().length > 0) out.mark = input.mark.trim();
  return out;
}

/** Validate flat block options into calc inputs and NEC edition. Unknown options are refused, never silently dropped. */
export function transformerSizingInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown>; readonly edition: NecEditionYear; readonly mark: string | null } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_KEYS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The transformer sizing block doesn't take ${unknown.join(", ")}. Supported options: ${TRANSFORMER_SIZING_OPTION_KEYS.filter((k) => k !== "useBuiltinFallback").join(", ")}.`,
    };
  }
  const rawEdition = opts.nec_edition;
  let edition: NecEditionYear = "2023";
  if (rawEdition !== undefined) {
    if (rawEdition !== "2020" && rawEdition !== "2023") {
      return { refused: `nec_edition must be "2020" or "2023", got "${String(rawEdition)}".` };
    }
    edition = rawEdition;
  }
  const rawMark = opts.mark;
  if (rawMark !== undefined && typeof rawMark !== "string") {
    return { refused: "mark must be a string." };
  }
  const mark = typeof rawMark === "string" && rawMark.trim().length > 0 ? rawMark.trim() : null;
  const inputs: Record<string, unknown> = {};
  for (const key of [
    "kva",
    "phases",
    "primary_voltage_v",
    "secondary_voltage_v",
    "protection_method",
    "conductor_material",
    "insulation_temp_c",
    "primary_continuous_factor",
    "primary_conductor_sets",
    "secondary_conductor_sets",
    "impedance_pct",
  ] as const) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  return { inputs, edition, mark };
}

export function transformerSizingSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = transformerSizingInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = transformerSizingInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The transformer sizing block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const nec = necEdition(read.edition);
  const out = runTransformerSizing(nec, parsed.data);
  const r = out.detail;
  const matLbl = materialLabel(r.conductorMaterial);
  const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 2): CalcSheetInput => ({
    key,
    label: printable(label),
    unit,
    bind: { from: "typed", value },
    basis: printable(basis),
    maximumFractionDigits,
  });

  const inputs: CalcSheetInput[] = [
    typed("kva", "Transformer rating", "kVA", r.kva, `${r.phases}-phase, NEC ${nec.edition} Table 450.3(B)`),
    typed("primary_voltage_v", "Primary voltage", "V", r.primaryVoltageV, "Line-to-line nominal (<= 1000 V)", 0),
    typed("secondary_voltage_v", "Secondary voltage", "V", r.secondaryVoltageV, "Line-to-line nominal (<= 1000 V)", 0),
    typed("primary_fla_a", "Primary full-load current", "A", round(r.primaryFlaA, 2), r.phases === 3 ? "kVA x 1000 / (sqrt(3) x V_pri)" : "kVA x 1000 / V_pri", 2),
    typed("secondary_fla_a", "Secondary full-load current", "A", round(r.secondaryFlaA, 2), r.phases === 3 ? "kVA x 1000 / (sqrt(3) x V_sec)" : "kVA x 1000 / V_sec", 2),
    ...(r.maxPrimaryOcpdA !== null
      ? [typed("max_primary_ocpd_a", "Max primary OCPD", "A", r.maxPrimaryOcpdA, `${r.primaryOcpdPct}% ceiling = ${round(r.primaryOcpdCeilingA, 2)} A (Table 450.3(B))`, 0)]
      : []),
    ...(r.recommendedMinPrimaryOcpdA !== null
      ? [typed("recommended_min_primary_ocpd_a", "Recommended min primary OCPD", "A", r.recommendedMinPrimaryOcpdA, "125% inrush allowance (240.6(A))", 0)]
      : []),
    ...(r.maxSecondaryOcpdA !== null
      ? [typed("max_secondary_ocpd_a", "Max secondary OCPD", "A", r.maxSecondaryOcpdA, `${r.secondaryOcpdPct}% ceiling = ${round(r.secondaryOcpdCeilingA ?? 0, 2)} A (Table 450.3(B))`, 0)]
      : []),
    ...(r.secondaryFaultCurrentA !== null && r.impedancePct !== null
      ? [typed("secondary_fault_current_a", "Bolted secondary fault current (inf. bus)", "A", Math.round(r.secondaryFaultCurrentA), `I_FLA,sec / (${r.impedancePct}% / 100), upper-bound estimate`, 0)]
      : []),
  ];

  const ocpdRows: (readonly string[])[] = [
    [
      "Primary",
      `${round(r.primaryFlaA, 2)} A`,
      `${r.primaryOcpdPct}% (${round(r.primaryOcpdCeilingA, 2)} A)`,
      r.maxPrimaryOcpdA !== null ? `${r.maxPrimaryOcpdA} A${r.maxPrimaryOcpdFuseOnly ? " (fuse)" : ""}` : "Fractional fuse",
      r.protectionMethod === "primary_and_secondary"
        ? `Rec. min ${r.recommendedMinPrimaryOcpdA ?? "-"} A (125%); no round-up above 250%`
        : r.primaryOcpdNote1Applied
          ? "Note 1 next higher standard rating"
          : "Strict ceiling (no round-up)",
    ],
    [
      "Secondary",
      `${round(r.secondaryFlaA, 2)} A`,
      r.secondaryOcpdPct !== null ? `${r.secondaryOcpdPct}% (${round(r.secondaryOcpdCeilingA ?? 0, 2)} A)` : "N/A (primary-only)",
      r.maxSecondaryOcpdA !== null ? `${r.maxSecondaryOcpdA} A${r.maxSecondaryOcpdFuseOnly ? " (fuse)" : ""}` : "Not required by 450.3(B)",
      r.protectionMethod === "primary_only"
        ? "Verify 240.21(C)(1) secondary conductor protection"
        : r.secondaryOcpdNote1Applied
          ? "Note 1 next higher standard rating"
          : "Strict ceiling (no round-up)",
    ],
  ];

  const conductorRows: (readonly string[])[] = [
    [
      "Primary phase",
      `${round(r.primaryRequiredAmpacityA, 2)} A (${r.primaryContinuousFactor}x FLA)`,
      r.primaryConductor ? `${r.primaryConductor.sets > 1 ? `${r.primaryConductor.sets} sets ` : ""}${r.primaryConductor.label} ${matLbl}` : "NONE (increase sets)",
      r.primaryConductor ? `${r.primaryConductor.totalAmpacityA} A (${r.insulationTempC} C)` : "-",
      `Table 310.16, 240.4`,
    ],
    [
      "Secondary phase",
      `${round(r.secondaryRequiredAmpacityA, 2)} A${r.secondaryConductorSets > 1 ? ` (${r.secondaryConductorSets} sets)` : ""}`,
      r.secondaryConductor ? `${r.secondaryConductorSets > 1 ? `${r.secondaryConductorSets} sets ` : ""}${r.secondaryConductor.label} ${matLbl}` : "NONE (increase sets)",
      r.secondaryConductor ? `${r.secondaryConductor.totalAmpacityA} A (${r.insulationTempC} C)` : "-",
      "Table 310.16, 240.21(C)",
    ],
    [
      "GEC",
      r.derivedPhaseAreaCmil !== null ? `${Math.round(r.derivedPhaseAreaCmil).toLocaleString("en-US")} cmil eq.` : "-",
      r.gec?.size ? `${sizeLabel(r.gec.size)} ${matLbl}` : "-",
      r.gec?.capped ? "Table 250.66 cap" : "Table 250.66",
      "NEC Table 250.66",
    ],
    [
      "SBJ",
      r.derivedPhaseAreaCmil !== null ? `${Math.round(r.derivedPhaseAreaCmil).toLocaleString("en-US")} cmil eq.` : "-",
      r.sbj?.size ? `${sizeLabel(r.sbj.size)} ${matLbl}` : r.sbj?.requiredCmil ? `${Math.round(r.sbj.requiredCmil).toLocaleString("en-US")} cmil req.` : "-",
      r.sbj?.usedPercentRule ? `12.5% = ${Math.round(r.sbj.requiredCmil ?? 0).toLocaleString("en-US")} cmil` : "Table 250.102(C)(1)",
      "NEC Table 250.102(C)(1)",
    ],
  ];

  const faultAndNotesRows: (readonly string[])[] = [
    [
      "Bolted secondary fault current",
      r.secondaryFaultCurrentA !== null && r.impedancePct !== null
        ? `${Math.round(r.secondaryFaultCurrentA).toLocaleString("en-US")} A (${round(r.secondaryFaultCurrentA / 1000, 2)} kA) at %Z = ${r.impedancePct}% - upper-bound infinite primary bus estimate`
        : "Not checked (impedance_pct not supplied)",
    ],
    ...out.issues.map((iss) => [iss.severity.toUpperCase(), printable(iss.message)]),
  ];

  const result =
    r.maxSecondaryOcpdA !== null
      ? { key: "max_secondary_ocpd_a", label: "Maximum secondary OCPD" }
      : r.maxPrimaryOcpdA !== null
        ? { key: "max_primary_ocpd_a", label: "Maximum primary OCPD" }
        : { key: "primary_fla_a", label: "Primary full-load current" };

  return {
    template: TRANSFORMER_SIZING_SHEET_ID,
    title: printable(
      `Transformer OCPD & Conductor Sizing (NEC ${nec.edition} 450.3(B))${read.mark ? ` - ${read.mark}` : ""}: ${r.kva} kVA ${r.phases}ph ${r.primaryVoltageV}V/${r.secondaryVoltageV}V`,
    ),
    inputs,
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      { section: `NEC ${nec.edition} Table 450.3(B)`, edition: nec.edition, note: "Maximum overcurrent protection for transformers 1000 V nominal or less" },
      { section: `NEC ${nec.edition} 240.6(A), 240.4, 240.21(C)`, edition: nec.edition, note: "Standard OCPD ratings, conductor protection, and transformer secondary conductor rules" },
      { section: `NEC ${nec.edition} Table 310.16, 110.14(C), 310.10(G)`, edition: nec.edition, note: `${r.conductorMaterial} ${r.insulationTempC} C conductor ampacities and parallel conductor minimum 1/0 AWG` },
      { section: `NEC ${nec.edition} Table 250.66 & Table 250.102(C)(1)`, edition: nec.edition, note: "Separately derived system GEC and System Bonding Jumper (including 12.5% Note 1 rule)" },
    ],
    sections: [
      {
        title: "Overcurrent Protection (NEC Table 450.3(B))",
        headers: ["Side", "FLA", "Table Limit", "Max OCPD", "Basis"],
        rows: ocpdRows,
      },
      {
        title: "Conductors, GEC & SBJ",
        headers: ["Circuit", "Requirement", "Size", "Ampacity / Rule", "Clause"],
        rows: conductorRows,
      },
      {
        title: "Fault Current & Notes",
        headers: ["Item", "Detail"],
        rows: faultAndNotesRows,
      },
    ],
    result,
  };
}

export const TRANSFORMER_SIZING_SHEET: CalcSheetTemplateRow = {
  id: TRANSFORMER_SIZING_SHEET_ID,
  label: "Transformer OCPD, conductor, GEC & SBJ sizing (NEC 450.3(B))",
  discipline: "electrical",
  build: (_model, request) => transformerSizingSheetSpec(request),
  // All inputs live on the block: no model element edit changes what it prints.
  additionalReads: () => () => false,
};
