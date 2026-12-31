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
  ACID_NEUTRALIZATION_SHEET_ID,
  AcidNeutralizationInputError,
  acidNeutralizationInputSchema,
  runAcidNeutralization,
  type AcidNeutralizationInput,
} from "../calc/plumbing/acid-neutralization";

export { ACID_NEUTRALIZATION_SHEET_ID };

const OPTION_PREFIX = "an";
const KNOWN_EXTRA_FIELDS = new Set(["mark", "useBuiltinFallback"]);

/**
 * Encodes a validated `AcidNeutralizationInput` into chunked flat calc-block options
 * (`an0`, `an1`, ..., each <= 400 chars per kernel `CALC_OPTION_LENGTH`) plus optional `mark`.
 */
export function acidNeutralizationSheetOptions(
  input: AcidNeutralizationInput,
  extra: { readonly mark?: string } = {},
): Readonly<Record<string, string>> {
  const parsed = acidNeutralizationInputSchema.parse(input);
  const out: Record<string, string> = optionPieces(OPTION_PREFIX, JSON.stringify(parsed));
  if (extra.mark !== undefined && extra.mark.trim().length > 0) {
    out.mark = extra.mark.trim();
  }
  return out;
}

/** Decodes chunked calc-block options back to a validated `AcidNeutralizationInput`. Refuses unknown options or corrupted JSON. */
export function acidNeutralizationInputFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly input: AcidNeutralizationInput; readonly mark?: string } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_EXTRA_FIELDS.has(k) && !/^an\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `Acid neutralization block does not accept option(s): ${unknown.join(", ")}. Build options with plumbing.acidNeutralizationBlock or acidNeutralizationSheetOptions.`,
    };
  }
  const encoded = readOptionPieces(opts, OPTION_PREFIX);
  if (encoded === null) {
    return {
      refused:
        "Acid neutralization block has no input payload (an0..). Place it with plumbing.acidNeutralizationBlock or supply acidNeutralizationSheetOptions(input).",
    };
  }
  if (typeof encoded !== "string") return encoded;
  let raw: unknown;
  try {
    raw = JSON.parse(encoded);
  } catch {
    return { refused: "Acid neutralization block payload (an0..) is not valid JSON." };
  }
  const parsed = acidNeutralizationInputSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `Acid neutralization block inputs are invalid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check inputs"}`,
    };
  }
  const mark = typeof opts.mark === "string" && opts.mark.trim().length > 0 ? opts.mark.trim() : undefined;
  return { input: parsed.data, ...(mark !== undefined ? { mark } : {}) };
}

function fmt(n: number, digits = 2): string {
  return round(n, digits).toFixed(digits);
}

function okLabel(ok: boolean): string {
  return ok ? "PASS" : "FAIL";
}

/**
 * Builds the live `plumbing.acid_neutralization` calculation sheet block:
 * - Design Basis & Sizing inputs (peak flow, HRT, void ratio, tank volume, limestone charge, effluent pH)
 * - Hydraulic Retention & Basin Sizing Schedule
 * - Limestone Bed Stoichiometry & Recharge Schedule
 * - IPC §803.2 / EPA 40 CFR 403.5 Compliance Checklist
 * All table cells are strictly pipe-free (`;` or `,` separators only).
 */
export function acidNeutralizationSheetSpec(
  request: CalcSheetBuildRequest,
): CalcSheetSpec | { readonly refused: string } {
  const decoded = acidNeutralizationInputFromOptions(request.options);
  if ("refused" in decoded) return decoded;

  let detail: ReturnType<typeof runAcidNeutralization>["detail"];
  try {
    detail = runAcidNeutralization(decoded.input).detail;
  } catch (err) {
    if (err instanceof AcidNeutralizationInputError) return { refused: err.message };
    throw err;
  }

  const { flow, sizing, limestone, compliance } = detail;
  const typed = (
    key: string,
    label: string,
    unit: string,
    value: number,
    basis: string,
    digits = 2,
  ): CalcSheetInput => ({
    key,
    label,
    unit,
    bind: { from: "typed", value },
    basis,
    maximumFractionDigits: digits,
  });

  const modeLabel = sizing.systemMode === "point_of_use" ? "Point-of-use trap" : "Central basin";
  const flowBasis =
    flow.flowSource === "explicit"
      ? `${modeLabel}; explicit peak design flow`
      : `${modeLabel}; ${flow.totalFixtureCount} lab fixtures (${flow.totalDfu} DFU, ${fmt(flow.connectedFlowGpm, 1)} gpm x ${fmt(flow.diversityFactor, 2)} diversity)`;

  const inputs: CalcSheetInput[] = [
    typed("design_flow", "Peak acid waste flow", "gpm", round(flow.designFlowGpm, 3), flowBasis, 2),
    typed(
      "influent_ph",
      "Influent acid waste pH",
      "1",
      round(sizing.influentPh, 2),
      `${sizing.acidStrengthBand} acid band; target min effluent pH ${fmt(sizing.targetMinEffluentPh, 1)}`,
      2,
    ),
    typed(
      "req_hrt",
      "Required contact time (HRT)",
      "min",
      round(sizing.minContactTimeMin, 1),
      sizing.contactTimeSource === "override" ? "Explicit override" : "ASPE Vol. 2 pH-band minimum",
      1,
    ),
    typed(
      "act_hrt",
      "Actual contact time (HRT)",
      "min",
      round(sizing.actualContactTimeMin, 2),
      `At ${fmt(sizing.actualVoidVolumeGal, 1)} gal net liquid void (${okLabel(compliance.contactTimeOk)})`,
      1,
    ),
    typed(
      "req_tank",
      "Required gross basin volume",
      "gal",
      round(sizing.requiredGrossTankGal, 2),
      `Effective void ratio ${fmt(sizing.effectiveVoidRatio, 4)}; ASPE table ${sizing.aspeSinkTableGal} gal`,
      1,
    ),
    typed(
      "eval_tank",
      "Evaluated basin capacity",
      "gal",
      round(sizing.evaluatedTankGal, 1),
      sizing.providedTankGal !== null
        ? `Provided tank (recommended ${sizing.recommendedTankGal !== null ? `${sizing.recommendedTankGal} gal` : ">5,000 gal"})`
        : "Auto-selected standard HDPE basin",
      1,
    ),
    typed(
      "chip_charge",
      "Initial limestone charge",
      "lb",
      round(limestone.initialChargeLb, 1),
      `${fmt(limestone.purityPct, 0)}% CaCO3, ${fmt(limestone.chipSizeIn, 1)} in. chips, ${fmt(limestone.bedVolumeFt3, 1)} ft3`,
      1,
    ),
    typed(
      "annual_lime",
      "Annual limestone consumption",
      "lb",
      round(limestone.annualLimestoneLb, 1),
      `${fmt(flow.dailyAcidWasteGal, 0)} gpd over ${flow.operatingDaysPerYear} days/yr; recharge ${fmt(limestone.rechargeIntervalMonths, 1)} mo`,
      1,
    ),
    typed(
      "effluent_ph",
      "Estimated effluent pH",
      "1",
      round(sizing.estimatedEffluentPh, 2),
      `Project target >= ${fmt(sizing.targetMinEffluentPh, 1)} (${okLabel(compliance.effluentPhOk)})`,
      2,
    ),
  ];

  const sizingRows: readonly (readonly string[])[] = [
    ["Configuration Mode", modeLabel, sizing.systemMode === "point_of_use" ? "Under-sink 1-2 sinks" : "Central HDPE / PP / FRP basin"],
    ["Peak Acid Waste Flow", `${fmt(flow.designFlowGpm, 2)} gpm`, flow.flowSource === "explicit" ? "Explicit input" : `${flow.totalFixtureCount} fixtures, ${flow.totalDfu} DFU`],
    ["Required Net Void Volume", `${fmt(sizing.requiredVoidVolumeGal, 1)} gal`, `${fmt(flow.designFlowGpm, 2)} gpm x ${fmt(sizing.minContactTimeMin, 1)} min`],
    ["Effective Basin Void Ratio", fmt(sizing.effectiveVoidRatio, 4), `Fill ${fmt(sizing.limestoneFillFraction * 100, 0)}%, bed void ${fmt(sizing.limestoneBedVoidFraction * 100, 0)}%`],
    ["Required Gross Basin Volume", `${fmt(sizing.requiredGrossTankGal, 1)} gal`, sizing.governingCriterion === "hrt" ? "HRT governs" : "ASPE sink table governs"],
    ["Recommended Standard Basin", sizing.recommendedTankGal !== null ? `${sizing.recommendedTankGal} gal` : "Custom / Parallel (>5,000 gal)", "Commercial HDPE catalog"],
    ["Evaluated Basin Capacity", `${fmt(sizing.evaluatedTankGal, 1)} gal`, sizing.providedTankGal !== null ? `Provided (${okLabel(compliance.volumeOk)})` : "Auto-selected (PASS)"],
    ["Actual Hydraulic Retention Time", `${fmt(sizing.actualContactTimeMin, 1)} min`, `Min ${fmt(sizing.minContactTimeMin, 1)} min (${okLabel(compliance.contactTimeOk)})`],
  ];

  const limestoneRows: readonly (readonly string[])[] = [
    ["Limestone Bed Fill Volume", `${fmt(limestone.bedVolumeGal, 1)} gal (${fmt(limestone.bedVolumeFt3, 2)} ft3)`],
    ["Initial Limestone Charge Weight", `${fmt(limestone.initialChargeLb, 1)} lb (${fmt(limestone.effectiveCaco3Lb, 1)} lb CaCO3)`],
    ["Chip Specification", `${fmt(limestone.purityPct, 1)}% CaCO3, ${fmt(limestone.chipSizeIn, 1)} in. nominal, ${fmt(limestone.bulkDensityLbPerFt3, 0)} lb/ft3`],
    ["Bed demand basis", limestone.titratableAcidityMgLAsCaCO3 === null ? "Free acid only. Verify by titration." : `${limestone.titratableAcidityMgLAsCaCO3} mg/L as CaCO3 (titrated)`],
    ["Daily Acid Waste Volume", `${fmt(flow.dailyAcidWasteGal, 1)} gpd (${fmt(limestone.dailyHEquivalents, 2)} eq H+/day)`],
    ["Stoichiometric Limestone Consumption", `${fmt(limestone.dailyLimestoneLb, 2)} lb/day; ${fmt(limestone.annualLimestoneLb, 1)} lb/yr`],
    ["Estimated Recharge Interval (30% Depletion)", `${fmt(limestone.rechargeIntervalMonths, 1)} months (inspect annually)`],
  ];

  const complianceRows: readonly (readonly string[])[] = [
    ["Basin Gross Volume Check", `${fmt(sizing.evaluatedTankGal, 1)} vs ${fmt(sizing.requiredGrossTankGal, 1)} gal`, okLabel(compliance.volumeOk)],
    ["Hydraulic Retention Time (HRT)", `${fmt(sizing.actualContactTimeMin, 1)} vs ${fmt(sizing.minContactTimeMin, 1)} min`, okLabel(compliance.contactTimeOk)],
    ["Limestone Purity (>= 90% CaCO3)", `${fmt(limestone.purityPct, 1)}% CaCO3`, okLabel(compliance.limestonePurityOk)],
    ["Acid-Resistant Vent Diameter", `${fmt(compliance.ventDiameterIn, 2)} vs min ${fmt(compliance.minVentDiameterIn, 2)} in.`, okLabel(compliance.ventOk)],
    ["Estimated Effluent Discharge pH", `pH ${fmt(sizing.estimatedEffluentPh, 2)} vs min ${fmt(sizing.targetMinEffluentPh, 2)}`, okLabel(compliance.effluentPhOk)],
    ["pH Monitoring / Sampling Port", compliance.phMonitoringPortRequired ? "Required (central >= 55 gal or pH < 2.0)" : "Recommended grab-sample port", compliance.phMonitoringPortRequired ? "REQUIRED" : "OPTIONAL"],
    ["Sample vs project minimum", compliance.measuredEffluentPh === null ? "No outlet sample" : `pH ${compliance.measuredEffluentPh}`, compliance.sampleMeetsMinimum === null ? "UNKNOWN" : okLabel(compliance.sampleMeetsMinimum)],
    ["Sizing checks", "Verify local discharge acceptance", compliance.status],
  ];

  const sections = [
    {
      title: "Hydraulic Retention & Basin Sizing",
      headers: ["Parameter", "Value", "Basis"],
      rows: sizingRows,
    },
    {
      title: "Limestone Bed Stoichiometry & Recharge",
      headers: ["Parameter", "Value"],
      rows: limestoneRows,
    },
    {
      title: "Code & Discharge Compliance Summary",
      headers: ["Check", "Result", "Status"],
      rows: complianceRows,
    },
    ...(detail.warnings.length > 0
      ? [
          {
            title: "Engineering Notes & Warnings",
            headers: ["#", "Finding"],
            rows: detail.warnings.map((w, idx) => [String(idx + 1), w.replace(/\|/g, ";")]),
          },
        ]
      : []),
  ];

  return {
    template: ACID_NEUTRALIZATION_SHEET_ID,
    title: `IPC 803.2 Acid Waste Neutralization${decoded.mark ? ` - ${decoded.mark}` : ""} (${compliance.status})`,
    inputs,
    lookups: [],
    steps: [
      {
        key: "hrt_margin",
        label: "Retention time margin (HRT_act - HRT_req)",
        formula: "{act_hrt} - {req_hrt}",
        unit: "min",
      },
    ],
    checks: [],
    citations: [
      { section: "IPC §803.2", edition: "2021", note: "Neutralizing device required for corrosive liquids prior to sanitary discharge" },
      { section: "IPC §702.6", edition: "2021", note: "Corrosion-resistant chemical waste/vent piping (borosilicate glass, FRPP, PVDF, high-silicon cast iron)" },
      { section: "ASPE Vol. 2", note: "Lab acid neutralization basin HRT (15/30/60 min), sink table, 1-3 in. >= 90% CaCO3 limestone chips" },
      { section: "EPA 40 CFR 403.5(b)(2)", note: "Below pH 5.0 prohibited unless works specifically designed for it. Check local rules." },
    ],
    sections,
    result: { key: "hrt_margin", label: `Retention time margin (${compliance.status}) [min]` },
  };
}

export const ACID_NEUTRALIZATION_TEMPLATE: CalcSheetTemplateRow = {
  id: ACID_NEUTRALIZATION_SHEET_ID,
  label: "IPC 803.2 acid waste neutralization",
  discipline: "plumbing",
  build: (_model, request) => acidNeutralizationSheetSpec(request),
  // Self-contained inputs stored on the block: no model element edit alters the calculation.
  additionalReads: () => () => false,
};
