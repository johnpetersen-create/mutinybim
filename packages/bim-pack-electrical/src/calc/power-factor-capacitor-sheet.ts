// SPDX-License-Identifier: Apache-2.0
import type {
  CalcSheetBuildRequest,
  CalcSheetInput,
  CalcSheetSpec,
  CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { POWER_FACTOR_CAPACITOR_SHEET_ID } from "./power-factor-capacitor-id";
import {
  powerFactorCapacitorInputSchema,
  solvePowerFactorCapacitor,
  type PowerFactorCapacitorInput,
} from "./power-factor-capacitor";

/**
 * Live calculation sheet block for `electrical.power_factor_capacitor`
 * (IEEE Std 1036-2020 & NEC 2023 Article 460), contributed to `CALC_SHEET_POINT`.
 *
 * Every input is stored directly as flat scalar options on the block, and
 * validated/solved through the exact same Zod schema and pure solver as
 * `CALC_POINT` so script and sheet outputs cannot diverge.
 */

export const POWER_FACTOR_CAPACITOR_OPTION_KEYS = [
  "mark",
  "basis",
  "real_power_kw",
  "existing_pf",
  "target_pf",
  "system_voltage_v",
  "frequency_hz",
  "transformer_kva",
  "transformer_z_pct",
  "short_circuit_mva",
  "available_fault_ka",
  "nonlinear_load_pct",
  "detuning_reactor_pct",
  "provided_kvar",
] as const;

const KNOWN_OPTIONS = new Set<string>([
  ...POWER_FACTOR_CAPACITOR_OPTION_KEYS,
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

/**
 * Build flat `CalcBlockSpec` options for `electrical.power_factor_capacitor`.
 */
export function powerFactorCapacitorSheetOptions(
  inputs: PowerFactorCapacitorInput,
): { readonly options: Record<string, string | number> } | { readonly refused: string } {
  const parsed = powerFactorCapacitorInputSchema.safeParse(inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `Invalid power factor capacitor inputs: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }
  const d = parsed.data;
  const options: Record<string, string | number> = {
    real_power_kw: d.real_power_kw,
    existing_pf: d.existing_pf,
    target_pf: d.target_pf,
    system_voltage_v: d.system_voltage_v,
    frequency_hz: d.frequency_hz,
    transformer_z_pct: d.transformer_z_pct,
    nonlinear_load_pct: d.nonlinear_load_pct,
    detuning_reactor_pct: d.detuning_reactor_pct,
    ...(d.mark !== undefined ? { mark: d.mark } : {}),
    ...(d.basis !== undefined ? { basis: d.basis } : {}),
    ...(d.transformer_kva !== undefined ? { transformer_kva: d.transformer_kva } : {}),
    ...(d.short_circuit_mva !== undefined ? { short_circuit_mva: d.short_circuit_mva } : {}),
    ...(d.available_fault_ka !== undefined ? { available_fault_ka: d.available_fault_ka } : {}),
    ...(d.provided_kvar !== undefined ? { provided_kvar: d.provided_kvar } : {}),
  };
  return { options };
}

/**
 * Parse flat sheet options back into the `electrical.power_factor_capacitor` input shape.
 * Unknown options are refused, never silently dropped.
 */
export function powerFactorCapacitorInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The power factor capacitor block doesn't take ${unknown.join(", ")}: give real_power_kw, existing_pf, target_pf, system_voltage_v, and optional frequency_hz, transformer_kva, transformer_z_pct, short_circuit_mva, available_fault_ka, nonlinear_load_pct, detuning_reactor_pct, provided_kvar, mark, basis.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of POWER_FACTOR_CAPACITOR_OPTION_KEYS) {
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

export function powerFactorCapacitorSheetSpec(
  request: CalcSheetBuildRequest,
): CalcSheetSpec | { readonly refused: string } {
  const read = powerFactorCapacitorInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = powerFactorCapacitorInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The power factor capacitor block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const r = solvePowerFactorCapacitor(parsed.data).detail;
  const titleSuffix = r.mark ? ` - ${r.mark}` : "";

  const inputs: CalcSheetInput[] = [
    typed("real_power_kw", "Real power load P", "kW", r.realPowerKw, `PF ${fmt(r.existingPf, 3)} lagging -> target ${fmt(r.targetPf, 3)} lagging`, 1),
    typed("system_voltage_v", "Nominal 3-phase bus voltage V_LL", "V", r.systemVoltageV, `${r.frequencyHz} Hz three-phase system`, 0),
    typed("required_kvar", "Required reactive power Q_req", "kvar", r.requiredKvar, `Q_1 = ${fmt(r.existingReactiveKvar, 1)} kvar -> Q_target = ${fmt(r.targetReactiveKvar, 1)} kvar`, 1),
    typed("selected_kvar", "Selected net capacitor bank", "kvar", r.selectedKvar, r.selectionMode === "override" ? "Explicit provided_kvar override" : "Standard commercial 3-phase bank size", 1),
    typed("actual_pf", "Corrected power factor PF_actual", "1", r.actualPf, `${r.pfDirection.toUpperCase()} (Q_after = ${fmt(r.remainingReactiveKvar, 1)} kvar)`, 4),
    typed("rated_cap_i", "Rated capacitor line current I_c", "A", r.ratedCapacitorCurrentA, `NEC 460.8(A)/(C) 135% min = ${fmt(r.minConductorAmpacityA, 1)} A`, 2),
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Power Factor Correction & Capacity Release (IEEE Std 1036-2020)",
      headers: ["Parameter", "Before", "After", "Change / Notes"],
      rows: [
        ["Power factor", `${fmt(r.existingPf, 4)} lagging`, `${fmt(r.actualPf, 4)} ${r.pfDirection}`, r.isLeading ? "LEADING OVER-CORRECTION" : r.targetPfMet ? `Meets target >= ${fmt(r.targetPf, 3)}` : `Below target ${fmt(r.targetPf, 3)}`],
        ["Reactive power Q (kvar)", fmt(r.existingReactiveKvar, 1), fmt(r.remainingReactiveKvar, 1), `Bank = ${fmt(r.selectedKvar, 1)} kvar (req ${fmt(r.requiredKvar, 1)} kvar)`],
        ["Apparent power S (kVA)", fmt(r.apparentPowerBeforeKva, 1), fmt(r.apparentPowerAfterKva, 1), `Released ${fmt(r.releasedCapacityKva, 1)} kVA (${fmt(r.releasedCapacityPct, 1)}%)`],
        ["Line current I (A)", fmt(r.lineCurrentBeforeA, 1), fmt(r.lineCurrentAfterA, 1), `Delta I = ${fmt(r.currentReductionA, 1)} A; I^2R loss reduction = ${fmt(r.feederLossReductionPct, 1)}%`],
      ],
    },
    {
      title: "Harmonic Resonance & Detuning Screening (IEEE 1036 / IEEE 519)",
      headers: ["Check", "Value", "Status / Notes"],
      rows: [
        ["Bus short-circuit strength MVA_sc", r.shortCircuitMva !== null ? `${fmt(r.shortCircuitMva, 2)} MVA` : "Not supplied", r.shortCircuitSource === "transformer_kva" && r.transformerKva !== null ? `${fmt(r.transformerKva, 0)} kVA tx at ${fmt(r.transformerZPct, 2)}% Z` : r.shortCircuitSource],
        ["Un-detuned parallel resonance h_r", r.parallelResonanceOrder !== null ? `${fmt(r.parallelResonanceOrder, 2)}h` : "Not evaluated", r.nearestCharacteristicHarmonic !== null && r.nearestHarmonicDelta !== null ? `Nearest characteristic harmonic: ${r.nearestCharacteristicHarmonic}th (delta ${fmt(r.nearestHarmonicDelta, 2)})` : "Supply MVA_sc, kA_sc, or transformer kVA"],
        ["Nonlinear load & detuning reactor", `${fmt(r.nonlinearLoadPct, 1)}% nonlinear / ${fmt(r.detuningReactorPct, 2)}% reactor`, r.detuningRequired ? "FAIL: DETUNING REACTOR REQUIRED" : r.seriesTunedOrder !== null ? `Tuned h_t = ${fmt(r.seriesTunedOrder, 2)}h (${fmt(r.seriesTunedFrequencyHz ?? 0, 1)} Hz)` : "No detuning reactor required"],
        ["Capacitor can voltage rating", `V_cap = ${fmt(r.capacitorVoltageV, 1)} V -> ${r.recommendedCapVoltageV} V cans`, r.detuningReactorPct > 0 ? `Installed nameplate ${fmt(r.installedCanKvar, 1)} kvar for ${fmt(r.selectedKvar, 1)} kvar net` : `Standard ${r.recommendedCapVoltageV} V rated cans`],
        ["Steady-state bus voltage rise", r.busVoltageRisePct !== null ? `${fmt(r.busVoltageRisePct, 2)}%` : "Not evaluated", r.voltageRiseWarning ? "WARNING: > 3.0% (use stepped automatic bank)" : "Within <= 3.0% IEEE 1036 guideline"],
      ],
    },
    {
      title: "NEC 2023 Article 460 Sizing, Protection & Verdict",
      headers: ["Item", "Requirement / Size", "Code Basis"],
      rows: [
        ["Overall status", r.status, r.failedChecks.length > 0 ? `Failed: ${r.failedChecks.join(", ")}` : (r.basis ? cleanText(r.basis) : "All IEEE 1036 & NEC Art. 460 checks satisfied")],
        ["Circuit conductor ampacity", `>= ${fmt(r.minConductorAmpacityA, 1)} A (135% x ${fmt(r.ratedCapacitorCurrentA, 1)} A)`, "NEC 2023 460.8(A)"],
        ["Overcurrent protection (OCPD)", r.standardOcpdA !== null ? `${r.standardOcpdA} A standard (150% advisory: ${r.advisory150OcpdA ?? ">6000"} A)` : `> 6000 A (split feeders)`, "NEC 2023 460.8(B) & 240.6(A) (135%-165% range)"],
        ["Disconnecting means", r.standardDisconnectA !== null ? `${r.standardDisconnectA} A switch (>= ${fmt(r.minDisconnectA, 1)} A)` : `> 6000 A`, "NEC 2023 460.8(C)"],
        ["Stored-energy discharge", `<= ${r.dischargeMaxVoltageV} V within ${r.dischargeMaxTimeMin} min`, `NEC 2023 ${r.dischargeClause}`],
      ],
    },
  ];

  return {
    template: POWER_FACTOR_CAPACITOR_SHEET_ID,
    title: cleanText(`Power Factor Capacitor Bank & Harmonic Screening (IEEE 1036 / NEC 460)${titleSuffix}`),
    inputs,
    lookups: [],
    steps: [],
    checks: [],
    sections,
    citations: [
      { section: "IEEE Std 1036", edition: "2020", note: "Shunt power capacitor application: reactive sizing, capacity release, parallel resonance screening, detuning voltage rise, and bus voltage rise" },
      { section: "IEEE Std 519", edition: "2022", note: "Harmonic control screening against characteristic 3rd, 5th, 7th, 11th, and 13th harmonic orders" },
      { section: "NEC Article 460", edition: "2023", note: "460.8(A) 135% conductors, 460.8(B) & 240.6(A) OCPD, 460.8(C) 135% disconnect, and 460.6(A)/460.28(A) discharge resistor timing" },
    ],
    result: { key: "selected_kvar", label: "Selected net capacitor bank rating (kvar)" },
  };
}

export const POWER_FACTOR_CAPACITOR_SHEET: CalcSheetTemplateRow = {
  id: POWER_FACTOR_CAPACITOR_SHEET_ID,
  label: "Power Factor Capacitor Bank & Harmonic Screening (IEEE 1036 / NEC 460)",
  discipline: "electrical",
  build: (_model, request) => powerFactorCapacitorSheetSpec(request),
  // Every input is stored on the block: no model element edit changes what it prints.
  additionalReads: () => () => false,
};
