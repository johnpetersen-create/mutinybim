/**
 * @jest-environment node
 *
 * Tests for `electrical.lightning_nfpa780` (NFPA 780-2023 Annex L Lightning
 * Protection System risk assessment & Chapter 4 rolling-sphere, air terminal,
 * and down-conductor sizing), its 4 hand-worked reference cases, and its live
 * calculation sheet block.
 */
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  FT2_TO_M2,
  LIGHTNING_NFPA780_CALC_ID,
  LIGHTNING_NFPA780_REFERENCES,
  LIGHTNING_NFPA780_SHEET,
  LIGHTNING_NFPA780_SHEET_ID,
  lightningNfpa780InputSchema,
  lightningNfpa780InputsFromOptions,
  lightningNfpa780SheetOptions,
  lightningNfpa780SheetSpec,
  solveLightningNfpa780,
  type LightningNfpa780Input,
  type LightningNfpa780Result,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const EMPTY_MODEL: ModelState = {
  modelId: "test-lightning-nfpa780",
  revision: 0 as ModelState["revision"],
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

function runCalc(inputs: unknown) {
  return registry.run({ calc: LIGHTNING_NFPA780_CALC_ID, inputs });
}

describe("electrical.lightning_nfpa780 registration and 4 hand-worked reference cases", () => {
  it("registers the calc and all 4 pinned 1.0.0 reference cases in the global registry", () => {
    const reg = registry.get(LIGHTNING_NFPA780_CALC_ID);
    expect(reg).toBeDefined();
    expect(reg?.info.version).toBe("1.0.0");
    expect(reg?.info.domain).toBe("electrical");
    expect(reg?.info.needsModel).toBe(false);
    expect(reg?.references).toHaveLength(4);
    expect(LIGHTNING_NFPA780_REFERENCES).toHaveLength(4);
    for (const ref of LIGHTNING_NFPA780_REFERENCES) {
      const check = runReferenceCase(registry, ref);
      expect(check.ok).toBe(true);
      if (check.ok) expect(check.mismatches).toEqual([]);
    }
  });

  it("Case 1: low-risk suburban steel-frame warehouse passes without LPS (Nd <= Nc)", () => {
    const res = runCalc(LIGHTNING_NFPA780_REFERENCES[0]!.inputs);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as LightningNfpa780Result;
    expect(d.status).toBe("pass");
    expect(d.risk.lpsRequired).toBe(false);
    expect(d.risk.lpsProvided).toBe(false);
    expect(d.risk.riskRatio).toBeLessThan(1);
    expect(d.geometry.equivalentCollectionAreaM2).toBeCloseTo(d.geometry.equivalentCollectionAreaFt2 * FT2_TO_M2, 1);
    expect(res.run.issues).toHaveLength(0);
  });

  it("Case 2 vs Case 3: high-risk Florida healthcare facility fails without LPS and passes with compliant Class I LPS", () => {
    const withoutLps = runCalc(LIGHTNING_NFPA780_REFERENCES[1]!.inputs);
    const withLps = runCalc(LIGHTNING_NFPA780_REFERENCES[2]!.inputs);
    expect(withoutLps.ok).toBe(true);
    expect(withLps.ok).toBe(true);
    if (!withoutLps.ok || !withLps.ok) return;

    const d2 = withoutLps.run.detail as LightningNfpa780Result;
    const d3 = withLps.run.detail as LightningNfpa780Result;

    expect(d2.status).toBe("fail");
    expect(d2.risk.lpsRequired).toBe(true);
    expect(d2.risk.riskRatio).toBeCloseTo(3256.19, 1);
    expect(withoutLps.run.issues.some((i) => i.severity === "error" && i.message.includes("Lightning Protection System required"))).toBe(true);

    expect(d3.status).toBe("pass");
    expect(d3.risk.lpsRequired).toBe(true);
    expect(d3.chapter4.compliant).toBe(true);
    expect(d3.chapter4.requiredSystemClass).toBe("class_i");
    expect(d3.chapter4.rollingSphereSagFt).toBeCloseTo(0.3337, 4);
    expect(d3.chapter4.rollingSphereSagIn).toBeCloseTo(4.004, 2);
    expect(d3.chapter4.minDownConductors).toBe(7);
    expect(d3.chapter4.actualAvgDownConductorSpacingFt).toBe(80);
    expect(withLps.run.issues).toHaveLength(0);
  });

  it("Case 4: tall building (H = 120 ft > 75 ft) enforces Class II, 115,000 cmil Cu, and 5 down conductors", () => {
    const res = runCalc(LIGHTNING_NFPA780_REFERENCES[3]!.inputs);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as LightningNfpa780Result;
    expect(d.status).toBe("fail");
    expect(d.chapter4.requiredSystemClass).toBe("class_ii");
    expect(d.chapter4.selectedSystemClass).toBe("class_i");
    expect(d.chapter4.minConductorSizeCmil).toBe(115_000);
    expect(d.chapter4.minDownConductors).toBe(5);
    expect(d.chapter4.compliant).toBe(false);
    const failedKeys = d.chapter4.checks.filter((c) => !c.passed).map((c) => c.key).sort();
    expect(failedKeys).toEqual(["conductor_size", "down_conductors", "system_class"]);
    expect(res.run.issues.filter((i) => i.severity === "error")).toHaveLength(3);
  });
});

describe("Chapter 4 rules, hazardous Rs, aluminum sizing, advisories, and strict refusals", () => {
  const baseCompliant: LightningNfpa780Input = lightningNfpa780InputSchema.parse({
    length_ft: 120,
    width_ft: 80,
    height_ft: 30,
    flash_density_ng: 8,
    location_class: "isolated",
    construction_class: "reinforced_concrete",
    contents_class: "standard",
    occupancy_class: "normally_occupied",
    consequence_class: "continuity_required",
    lps_provided: true,
    system_class: "class_i",
    conductor_material: "aluminum",
    conductor_size_cmil: 98_600,
    down_conductors_provided: 4,
    air_terminal_height_in: 12,
    perimeter_terminal_spacing_ft: 20,
    mid_roof_terminal_spacing_ft: 50,
    edge_setback_ft: 2,
    spd_provided: true,
    potential_equalization_bonded: true,
  });

  it("supports aluminum Class I (98,600 cmil) and Class II (192,000 cmil) and hazardous 100 ft rolling sphere", () => {
    const classIAl = solveLightningNfpa780(baseCompliant);
    expect(classIAl.detail.status).toBe("pass");
    expect(classIAl.detail.chapter4.minConductorSizeCmil).toBe(98_600);

    const tallAlHaz = solveLightningNfpa780(
      lightningNfpa780InputSchema.parse({
        ...baseCompliant,
        height_ft: 90,
        hazardous_contents: true,
        system_class: "class_ii",
        conductor_size_cmil: 192_000,
        perimeter_terminal_spacing_ft: 20,
      }),
    );
    expect(tallAlHaz.detail.status).toBe("pass");
    expect(tallAlHaz.detail.chapter4.requiredSystemClass).toBe("class_ii");
    expect(tallAlHaz.detail.chapter4.minConductorSizeCmil).toBe(192_000);
    expect(tallAlHaz.detail.chapter4.rollingSphereRadiusFt).toBe(100);
    // Rs = 100 ft, s = 20 ft -> sag = 100 - sqrt(10000 - 100) = 0.50126 ft
    expect(tallAlHaz.detail.chapter4.rollingSphereSagFt).toBeCloseTo(0.5013, 4);
  });

  it("flags air terminal height < 10 in, perimeter > 20 ft (12 in tip), mid-roof > 50 ft, edge setback > 2 ft, and omitted down-conductors", () => {
    const bad = solveLightningNfpa780(
      lightningNfpa780InputSchema.parse({
        ...baseCompliant,
        air_terminal_height_in: 8,
        perimeter_terminal_spacing_ft: 24,
        mid_roof_terminal_spacing_ft: 60,
        edge_setback_ft: 3,
        down_conductors_provided: undefined,
        spd_provided: false,
        potential_equalization_bonded: false,
      }),
    );
    expect(bad.detail.status).toBe("fail");
    const failed = bad.detail.chapter4.checks.filter((c) => !c.passed).map((c) => c.key).sort();
    expect(failed).toEqual([
      "air_terminal_height",
      "down_conductors",
      "edge_setback",
      "mid_roof_terminal_spacing",
      "perimeter_terminal_spacing",
    ]);
    expect(bad.issues.filter((i) => i.severity === "warning")).toHaveLength(2);
  });

  it("refuses missing or conflicting coefficients and invalid geometry", () => {
    expect(
      lightningNfpa780InputSchema.safeParse({
        length_ft: 100,
        width_ft: 60,
        height_ft: 20,
        flash_density_ng: 2,
        // missing C1..C5
      }).success,
    ).toBe(false);

    expect(
      lightningNfpa780InputSchema.safeParse({
        ...baseCompliant,
        location_class: "hilltop",
        location_factor_c1: 0.5, // conflicts with hilltop = 2.0
      }).success,
    ).toBe(false);

    expect(
      lightningNfpa780InputSchema.safeParse({
        ...baseCompliant,
        height_ft: 0,
      }).success,
    ).toBe(false);
  });
});

describe("live calculation sheet block (CALC_SHEET_POINT: electrical.lightning_nfpa780)", () => {
  it("is registered on CALC_SHEET_POINT and evaluates & renders identically to CALC_POINT", () => {
    const tpl = calcSheetTemplate(LIGHTNING_NFPA780_SHEET_ID);
    expect(tpl).toBeDefined();
    expect(tpl?.id).toBe(LIGHTNING_NFPA780_SHEET.id);
    expect(tpl?.discipline).toBe("electrical");

    const parsed = lightningNfpa780InputSchema.parse(LIGHTNING_NFPA780_REFERENCES[2]!.inputs);
    const opts = lightningNfpa780SheetOptions(parsed, "PAVILION-1");
    const spec = lightningNfpa780SheetSpec({ options: opts }, EMPTY_MODEL);
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;

    expect(spec.title).toContain("PAVILION-1");
    expect(spec.sections?.length).toBe(3);
    const evaluated = evaluateCalcSheet({ elements: EMPTY_MODEL.elements }, spec, { tables: { table: () => null }, limits: {} });
    expect("refused" in evaluated).toBe(false);
    if ("refused" in evaluated) return;
    const rendered = renderCalcSheet(spec, evaluated);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("PASS");
    expect(rendered.text).toContain("PAVILION-1");
    expect(evaluated.values.risk_ratio).toBeCloseTo(3256.19, 1);
  });

  it("refuses unknown sheet block options", () => {
    const bad = lightningNfpa780InputsFromOptions({ length_ft: 100, bogus_option: 1 });
    expect("refused" in bad).toBe(true);
    if ("refused" in bad) expect(bad.refused).toContain("bogus_option");
  });
});
