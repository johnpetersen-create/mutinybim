// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry, necEdition, runReferenceCase } from "@permitzip/bim-calc";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { calcSheetTemplate, placeCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  TRANSFORMER_SIZING_CALC_ID,
  TRANSFORMER_SIZING_REFERENCES,
  TRANSFORMER_SIZING_SHEET,
  TRANSFORMER_SIZING_SHEET_ID,
  sizeGroundingElectrodeConductor,
  sizeSystemBondingJumper,
  transformerSizingBlockOptions,
  transformerSizingInputsFromOptions,
  transformerSizingSheetSpec,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();
const emptyModel: ModelState = { modelId: "xfmr-test", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function valueMap(run: { readonly values: readonly { readonly key: string; readonly value: unknown }[] }): Record<string, unknown> {
  return Object.fromEntries(run.values.map((v) => [v.key, v.value]));
}

describe("electrical.transformer_sizing reference cases", () => {
  it("passes all 4 hand-worked reference cases through the registry", () => {
    expect(TRANSFORMER_SIZING_REFERENCES).toHaveLength(4);
    expect(TRANSFORMER_SIZING_REFERENCES.some((c) => c.edge === true)).toBe(true);
    for (const ref of TRANSFORMER_SIZING_REFERENCES) {
      const res = runReferenceCase(registry, ref);
      if (!res.ok) throw new Error(res.reason);
      expect(res.mismatches).toEqual([]);
    }
  });
});

describe("NEC Table 450.3(B) current thresholds & rounding rules", () => {
  it("primary_only < 2 A uses 300% strict ceiling without rounding up", () => {
    // 0.5 kVA 1-phase 480 V -> 120 V: I_pri = 1.0417 A (< 2 A), 300% = 3.125 A -> strictly down to 3 A fuse
    const res = registry.run({
      calc: TRANSFORMER_SIZING_CALC_ID,
      necEdition: "2023",
      inputs: { kva: 0.5, phases: 1, primary_voltage_v: 480, secondary_voltage_v: 120, protection_method: "primary_only" },
    });
    if (!res.ok) throw new Error(res.reason);
    const v = valueMap(res.run);
    expect(v.primary_fla_a).toBeCloseTo(1.04, 2);
    expect(v.primary_ocpd_pct).toBe(300);
    expect(v.primary_ocpd_ceiling_a).toBeCloseTo(3.13, 2);
    expect(v.max_primary_ocpd_a).toBe(3);
    expect(v.max_secondary_ocpd_a).toBeNull();
    expect(res.run.issues.some((i) => i.severity === "info" && i.message.includes("standard fuse rating"))).toBe(true);
    expect(res.run.issues.some((i) => i.severity === "warning" && i.message.includes("240.21(C)(1)"))).toBe(true);
  });

  it("primary_only 2..9 A uses 167% strict ceiling (never rounds up to next standard rating)", () => {
    // 2 kVA 1-phase 480 V -> 120 V: I_pri = 4.17 A, 167% = 6.96 A -> 6 A (NOT 10 A)
    const res = registry.run({
      calc: TRANSFORMER_SIZING_CALC_ID,
      necEdition: "2023",
      inputs: { kva: 2, phases: 1, primary_voltage_v: 480, secondary_voltage_v: 120, protection_method: "primary_only" },
    });
    if (!res.ok) throw new Error(res.reason);
    const v = valueMap(res.run);
    expect(v.primary_ocpd_pct).toBe(167);
    expect(v.max_primary_ocpd_a).toBe(6);
  });

  it("primary_only >= 9 A uses 125% with Note 1 next-size-up, and stays exact when 125% matches a standard rating", () => {
    // 45 kVA 3-phase 480 V -> 208 V: 125% = 67.66 A -> Note 1 next std up = 70 A + 240.21(C)(1) 4-wire warning
    const r45 = registry.run({
      calc: TRANSFORMER_SIZING_CALC_ID,
      necEdition: "2023",
      inputs: { kva: 45, phases: 3, primary_voltage_v: 480, secondary_voltage_v: 208, protection_method: "primary_only" },
    });
    if (!r45.ok) throw new Error(r45.reason);
    expect(valueMap(r45.run).max_primary_ocpd_a).toBe(70);
    expect(r45.run.issues.some((i) => i.severity === "warning" && i.message.includes("3-phase 4-wire"))).toBe(true);

    // Exact match: 1-phase 19.2 kVA at 240 V -> I_pri = 80 A, 125% = 100 A exact -> 100 A (NOT 110 A)
    const rExact = registry.run({
      calc: TRANSFORMER_SIZING_CALC_ID,
      necEdition: "2023",
      inputs: { kva: 19.2, phases: 1, primary_voltage_v: 240, secondary_voltage_v: 120, protection_method: "primary_only" },
    });
    if (!rExact.ok) throw new Error(rExact.reason);
    expect(valueMap(rExact.run).max_primary_ocpd_a).toBe(100);
  });

  it("primary_and_secondary strictly rounds primary 250% DOWN, handles secondary < 9 A (167% down) and >= 9 A (125% Note 1 up)", () => {
    // 75 kVA 480->208 3ph: 250% pri = 225.53 A -> 225 A (NOT 250 A); 125% sec = 260.22 A -> 300 A (Note 1 up)
    const r75 = registry.run({
      calc: TRANSFORMER_SIZING_CALC_ID,
      necEdition: "2023",
      inputs: { kva: 75, phases: 3, primary_voltage_v: 480, secondary_voltage_v: 208, protection_method: "primary_and_secondary" },
    });
    if (!r75.ok) throw new Error(r75.reason);
    const v75 = valueMap(r75.run);
    expect(v75.max_primary_ocpd_a).toBe(225);
    expect(v75.recommended_min_primary_ocpd_a).toBe(125);
    expect(v75.max_secondary_ocpd_a).toBe(300);

    // Secondary < 9 A: 1.5 kVA 1ph 480->240: I_pri = 3.125 A (250% = 7.81 A -> 6 A), I_sec = 6.25 A (< 9 A, 167% = 10.44 A -> 10 A strictly down)
    const rSmall = registry.run({
      calc: TRANSFORMER_SIZING_CALC_ID,
      necEdition: "2023",
      inputs: { kva: 1.5, phases: 1, primary_voltage_v: 480, secondary_voltage_v: 240, protection_method: "primary_and_secondary" },
    });
    if (!rSmall.ok) throw new Error(rSmall.reason);
    const vSmall = valueMap(rSmall.run);
    expect(vSmall.max_primary_ocpd_a).toBe(6);
    expect(vSmall.recommended_min_primary_ocpd_a).toBe(6);
    expect(vSmall.secondary_ocpd_pct).toBe(167);
    expect(vSmall.max_secondary_ocpd_a).toBe(10);
  });

  it("handles sub-1 A ceiling cleanly without inventing an OCPD rating", () => {
    const res = registry.run({
      calc: TRANSFORMER_SIZING_CALC_ID,
      necEdition: "2023",
      inputs: { kva: 0.1, phases: 1, primary_voltage_v: 480, secondary_voltage_v: 120, protection_method: "primary_only" },
    });
    if (!res.ok) throw new Error(res.reason);
    expect(valueMap(res.run).max_primary_ocpd_a).toBeNull();
    expect(res.run.issues.some((i) => i.severity === "error" && i.message.includes("outside NEC 240.6(A)"))).toBe(true);
  });
});

describe("conductors, aluminum, parallel sets, GEC/SBJ 12.5% rule, and fault current", () => {
  it("sizes aluminum conductors, GEC cap (250 kcmil Al), and SBJ 12.5% rule above 1750 kcmil Al", () => {
    // 500 kVA 3ph 480->208 Al 75C: I_pri = 601.41 A (2 sets), I_sec = 1387.86 A, max sec OCPD = 2000 A (125% = 1734.8 A -> 2000 A)
    // 6 parallel secondary sets: 2000 / 6 = 333.33 A/set -> 600 kcmil Al (340 A/set, 2040 A total)
    // Derived phase area = 6 * 600,000 = 3,600,000 cmil (> 1,750,000 Al):
    // GEC capped at 250 kcmil Al; SBJ = 12.5% * 3,600,000 = 450,000 cmil -> 500 kcmil Al
    const res = registry.run({
      calc: TRANSFORMER_SIZING_CALC_ID,
      necEdition: "2023",
      inputs: {
        kva: 500,
        phases: 3,
        primary_voltage_v: 480,
        secondary_voltage_v: 208,
        conductor_material: "aluminum",
        insulation_temp_c: 75,
        primary_conductor_sets: 2,
        secondary_conductor_sets: 6,
      },
    });
    if (!res.ok) throw new Error(res.reason);
    const v = valueMap(res.run);
    expect(v.max_secondary_ocpd_a).toBe(2000);
    expect(v.secondary_conductor).toBe("600 kcmil");
    expect(v.derived_phase_area_cmil).toBe(3_600_000);
    expect(v.gec_size).toBe("250 kcmil");
    expect(v.sbj_size).toBe("500 kcmil");
    // Omitted %Z -> null + Not checked issue
    expect(v.secondary_fault_current_a).toBeNull();
    expect(res.run.issues.some((i) => i.message.includes("Not checked"))).toBe(true);
  });

  it("enforces NEC 310.10(G) 1/0 AWG minimum for parallel secondary sets", () => {
    // 45 kVA 480->208 with 2 parallel secondary sets: 125% I_sec = 156.13 A -> 175 A OCPD -> 87.5 A/set,
    // which would fit #3 Cu (100 A), but parallel sets must be >= #1/0 Cu!
    const res = registry.run({
      calc: TRANSFORMER_SIZING_CALC_ID,
      necEdition: "2023",
      inputs: { kva: 45, phases: 3, primary_voltage_v: 480, secondary_voltage_v: 208, secondary_conductor_sets: 2 },
    });
    if (!res.ok) throw new Error(res.reason);
    expect(valueMap(res.run).secondary_conductor).toBe("#1/0");
  });

  it("supports explicit primary_continuous_factor = 1.0 and warns on 90°C terminations", () => {
    const res = registry.run({
      calc: TRANSFORMER_SIZING_CALC_ID,
      necEdition: "2023",
      inputs: {
        kva: 75,
        phases: 3,
        primary_voltage_v: 480,
        secondary_voltage_v: 208,
        insulation_temp_c: 90,
        primary_continuous_factor: 1.0,
      },
    });
    if (!res.ok) throw new Error(res.reason);
    const v = valueMap(res.run);
    expect(v.primary_required_ampacity_a).toBeCloseTo(90.21, 2);
    expect(res.run.issues.some((i) => i.severity === "warning" && i.message.includes("110.14(C)"))).toBe(true);
    expect(res.run.issues.some((i) => i.severity === "info" && i.message.includes("non-continuous"))).toBe(true);
  });

  it("matches Table 250.66 and Table 250.102(C)(1) boundaries for Cu and Al", () => {
    const nec = necEdition("2023");
    expect(sizeGroundingElectrodeConductor(nec, 66_360, "copper").size).toBe("8");
    expect(sizeGroundingElectrodeConductor(nec, 105_600, "copper").size).toBe("6");
    expect(sizeGroundingElectrodeConductor(nec, 167_800, "copper").size).toBe("4");
    expect(sizeGroundingElectrodeConductor(nec, 350_000, "copper").size).toBe("2");
    expect(sizeGroundingElectrodeConductor(nec, 600_000, "copper").size).toBe("1/0");
    expect(sizeGroundingElectrodeConductor(nec, 1_100_000, "copper").size).toBe("2/0");
    expect(sizeGroundingElectrodeConductor(nec, 1_800_000, "copper")).toMatchObject({ size: "3/0", capped: true });
    expect(sizeSystemBondingJumper(nec, 1_800_000, "copper")).toMatchObject({ size: "250", usedPercentRule: true, requiredCmil: 225_000 });
    expect(sizeGroundingElectrodeConductor(nec, 2_000_000, "aluminum")).toMatchObject({ size: "250", capped: true });
    expect(sizeSystemBondingJumper(nec, 2_000_000, "aluminum")).toMatchObject({ size: "250", usedPercentRule: true, requiredCmil: 250_000 });
  });
});

describe("fail-closed validation", () => {
  it("refuses voltages > 1000 V, non-positive kVA, invalid phases/material/temp, and unknown fields", () => {
    const badInputs: readonly Record<string, unknown>[] = [
      { kva: 0, primary_voltage_v: 480, secondary_voltage_v: 208 },
      { kva: -45, primary_voltage_v: 480, secondary_voltage_v: 208 },
      { kva: 500, primary_voltage_v: 4160, secondary_voltage_v: 480 },
      { kva: 500, primary_voltage_v: 480, secondary_voltage_v: 1200 },
      { kva: 75, phases: 2, primary_voltage_v: 480, secondary_voltage_v: 208 },
      { kva: 75, primary_voltage_v: 480, secondary_voltage_v: 208, conductor_material: "silver" },
      { kva: 75, primary_voltage_v: 480, secondary_voltage_v: 208, insulation_temp_c: 85 },
      { kva: 75, primary_voltage_v: 480, secondary_voltage_v: 208, unknown_key: 1 },
    ];
    for (const inputs of badInputs) {
      const res = registry.run({ calc: TRANSFORMER_SIZING_CALC_ID, necEdition: "2023", inputs });
      expect(res.ok).toBe(false);
    }
  });
});

describe("live calculation sheet block (CALC_SHEET_POINT)", () => {
  it("registers electrical.transformer_sizing at CALC_SHEET_POINT and builds a full live sheet", () => {
    expect(calcSheetTemplate(TRANSFORMER_SIZING_SHEET_ID)?.id).toBe(TRANSFORMER_SIZING_SHEET.id);
    const options = transformerSizingBlockOptions({
      mark: "T-1",
      kva: 300,
      phases: 3,
      primary_voltage_v: 480,
      secondary_voltage_v: 208,
      secondary_conductor_sets: 3,
      impedance_pct: 4.5,
      nec_edition: "2023",
    });
    const placed = placeCalcSheet(emptyModel, TRANSFORMER_SIZING_SHEET_ID, { options }, { tables: { table: () => null }, limits: {} });
    expect("refused" in placed).toBe(false);
    if ("refused" in placed) throw new Error(placed.refused);
    expect(placed.spec.title).toContain("T-1");
    expect(placed.evaluation.values[placed.spec.result.key]).toBe(1200);
    expect(placed.evaluation.missing).toEqual([]);
    expect(placed.spec.sections?.map((s) => s.title)).toEqual([
      "Overcurrent Protection (NEC Table 450.3(B))",
      "Conductors, GEC & SBJ",
      "Fault Current & Notes",
    ]);
    expect(JSON.stringify(placed.spec.sections)).toContain("250 kcmil Cu");
    expect(JSON.stringify(placed.spec.sections)).toContain("18,505 A");
  });

  it("refuses unknown options or out-of-scope voltage on the sheet block", () => {
    expect(transformerSizingInputsFromOptions({ kva: 75, primary_voltage_v: 480, secondary_voltage_v: 208, typo: 1 })).toEqual({
      refused: expect.stringContaining("typo"),
    });
    expect(
      transformerSizingSheetSpec({
        options: { kva: 75, primary_voltage_v: 13800, secondary_voltage_v: 480 },
      }),
    ).toEqual({ refused: expect.stringContaining("1000 V") });
  });
});
