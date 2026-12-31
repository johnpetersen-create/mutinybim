/**
 * @jest-environment node
 *
 * Tests for `mech.condensation_risk` (ISO 13788 / ASHRAE Fundamentals Ch. 25
 * Glaser steady-state interstitial condensation & dew-point profile calculator),
 * its 4 hand-worked reference cases, and its live calculation sheet block.
 */
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { CALC_OPTION_LENGTH, calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  CONDENSATION_RISK_CALC_ID,
  CONDENSATION_RISK_REFERENCES,
  CONDENSATION_RISK_SHEET,
  CONDENSATION_RISK_SHEET_ID,
  VAPOR_PERMEABILITY_STILL_AIR_KG_M_S_PA,
  condensationRiskInputSchema,
  condensationRiskInputsFromOptions,
  condensationRiskSheetOptions,
  condensationRiskSheetSpec,
  solveCondensationRisk,
  type CondensationRiskInput,
  type CondensationRiskResult,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const EMPTY_MODEL: ModelState = {
  modelId: "test-condensation",
  revision: 0 as ModelState["revision"],
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

function runCalc(inputs: unknown) {
  return registry.run({ calc: CONDENSATION_RISK_CALC_ID, inputs });
}

describe("mech.condensation_risk registration and 4 hand-worked reference cases", () => {
  it("registers the calc and all 4 pinned 1.0.0 reference cases in the global registry", () => {
    const reg = registry.get(CONDENSATION_RISK_CALC_ID);
    expect(reg).toBeDefined();
    expect(reg?.info.version).toBe("1.0.0");
    expect(reg?.info.domain).toBe("mechanical");
    expect(reg?.info.needsModel).toBe(false);
    expect(reg?.references).toHaveLength(4);
    expect(CONDENSATION_RISK_REFERENCES).toHaveLength(4);
    for (const ref of CONDENSATION_RISK_REFERENCES) {
      const check = runReferenceCase(registry, ref);
      expect(check.ok).toBe(true);
      if (check.ok) expect(check.mismatches).toEqual([]);
    }
  });

  it("Case 1 vs Case 2: adding warm-side sd = 50 m vapor retarder eliminates interstitial condensation", () => {
    const withoutVr = runCalc(CONDENSATION_RISK_REFERENCES[0]!.inputs);
    const withVr = runCalc(CONDENSATION_RISK_REFERENCES[1]!.inputs);
    expect(withoutVr.ok).toBe(true);
    expect(withVr.ok).toBe(true);
    if (!withoutVr.ok || !withVr.ok) return;

    const d1 = withoutVr.run.detail as CondensationRiskResult;
    const d2 = withVr.run.detail as CondensationRiskResult;

    expect(d1.status).toBe("condensation_risk");
    expect(d1.vapor.interstitialCondensation).toBe(true);
    expect(d1.condensationPlanes).toHaveLength(1);
    expect(d1.condensationPlanes[0]?.label).toBe("Mineral wool insulation / OSB exterior sheathing");
    expect(d1.condensationPlanes[0]?.tempC).toBeCloseTo(-9.08, 2);
    expect(d1.condensationPlanes[0]?.condensationRateGM2Day).toBeCloseTo(61.764, 2);
    expect(d1.vapor.accumulatedMoistureGM2).toBeCloseTo(3705.9, 0);
    expect(withoutVr.run.issues.some((i) => i.severity === "error" && i.message.includes("WUFI"))).toBe(true);

    expect(d2.status).toBe("pass");
    expect(d2.vapor.interstitialCondensation).toBe(false);
    expect(d2.condensationPlanes).toHaveLength(0);
    expect(d2.vapor.totalCondensationRateGM2Day).toBe(0);
    for (const iface of d2.interfaces) {
      expect(iface.vaporPressurePa).toBeLessThan(iface.satPressurePa);
      expect(iface.condensationActive).toBe(false);
    }
  });

  it("Case 3: uninsulated masonry triggers interior surface mold risk (RH_si >= 80%) and exact f_Rsi", () => {
    const res = runCalc(CONDENSATION_RISK_REFERENCES[2]!.inputs);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as CondensationRiskResult;
    expect(d.status).toBe("mold_risk");
    expect(d.surface.moldRisk).toBe(true);
    expect(d.surface.surfaceCondensation).toBe(false);
    expect(d.vapor.interstitialCondensation).toBe(false);
    expect(d.surface.temperatureFactorFRsi).toBeCloseTo(0.69749, 4);
    expect(d.surface.interiorSurfaceTempC).toBeCloseTo(10.925, 2);
    expect(d.surface.interiorSurfaceRhPct).toBeCloseTo(89.53, 1);
    expect(res.run.issues.some((i) => i.severity === "warning" && i.message.includes("mold risk"))).toBe(true);
  });

  it("Case 4: hot-humid cooling climate reverse inward vapor drive condenses behind vinyl wall covering", () => {
    const res = runCalc(CONDENSATION_RISK_REFERENCES[3]!.inputs);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as CondensationRiskResult;
    expect(d.status).toBe("condensation_risk");
    expect(d.boundary.vaporDriveDirection).toBe("inward");
    expect(d.boundary.exteriorVaporPressurePa).toBeGreaterThan(d.boundary.interiorVaporPressurePa);
    expect(d.vapor.interstitialCondensation).toBe(true);
    expect(d.condensationPlanes).toHaveLength(2);
    expect(d.condensationPlanes[0]?.label).toBe("Vinyl wall covering / Gypsum board");
    expect(d.condensationPlanes[1]?.label).toBe("Gypsum board / Mineral wool insulation");
    expect(d.vapor.totalCondensationRateGM2Day).toBeCloseTo(53.465, 2);
    // Physical invariant: vapor pressure never exceeds p_sat at any interface
    for (const iface of d.interfaces) {
      expect(iface.vaporPressurePa).toBeLessThanOrEqual(iface.satPressurePa + 1e-9);
    }
  });
});

describe("Glaser lower convex hull, multi-plane condensation, and physical edge cases", () => {
  it("computes exact two-plane condensation in winter via lower convex hull", () => {
    // Two insulation zones separated by a medium-sd mid sheathing and capped by
    // a tighter exterior sheathing so both interface 2 (inner wool / mid sheathing)
    // and interface 4 (outer wool / exterior OSB) lie strictly on the lower hull.
    const res = runCalc({
      assembly_name: "Multi-plane winter condensation test",
      interior_temp_c: 22,
      interior_rh_pct: 65,
      exterior_temp_c: -15,
      exterior_rh_pct: 85,
      layers: [
        { name: "Gypsum board", thickness_mm: 12.5, thermal_conductivity_w_mk: 0.25, mu: 8, source: "ISO 10456" },
        { name: "Inner mineral wool", thickness_mm: 100, thermal_conductivity_w_mk: 0.035, mu: 1, source: "ISO 10456" },
        { name: "Mid sheathing", thickness_mm: 10, thermal_conductivity_w_mk: 0.20, sd_m: 0.8, source: "Test mid layer" },
        { name: "Outer mineral wool", thickness_mm: 60, thermal_conductivity_w_mk: 0.035, mu: 1, source: "ISO 10456" },
        { name: "Exterior vapor-tight sheathing", thickness_mm: 15, thermal_conductivity_w_mk: 0.13, sd_m: 2.0, source: "Test membrane" },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as CondensationRiskResult;
    expect(d.condensationPlanes.length).toBe(2);
    expect(d.condensationPlanes.map((p) => p.interfaceIndex)).toEqual([2, 4]);

    // Verify exact Glaser flux balance at each active plane using δ₀
    const i0 = d.interfaces[0]!;
    const i2 = d.interfaces[2]!;
    const i4 = d.interfaces[4]!;
    const i5 = d.interfaces[5]!;
    const expectedG2 =
      VAPOR_PERMEABILITY_STILL_AIR_KG_M_S_PA *
      ((i0.vaporPressurePa - i2.satPressurePa) / (i2.cumulativeSdM - i0.cumulativeSdM) -
        (i2.satPressurePa - i4.satPressurePa) / (i4.cumulativeSdM - i2.cumulativeSdM));
    const expectedG4 =
      VAPOR_PERMEABILITY_STILL_AIR_KG_M_S_PA *
      ((i2.satPressurePa - i4.satPressurePa) / (i4.cumulativeSdM - i2.cumulativeSdM) -
        (i4.satPressurePa - i5.vaporPressurePa) / (i5.cumulativeSdM - i4.cumulativeSdM));
    expect(d.condensationPlanes[0]!.condensationRateKgM2S).toBeCloseTo(expectedG2, 12);
    expect(d.condensationPlanes[1]!.condensationRateKgM2S).toBeCloseTo(expectedG4, 12);
    expect(d.vapor.totalCondensationRateKgM2S).toBeCloseTo(expectedG2 + expectedG4, 12);

    // Every interface must satisfy p <= p_sat
    for (const iface of d.interfaces) {
      expect(iface.vaporPressurePa).toBeLessThanOrEqual(iface.satPressurePa + 1e-9);
    }
  });

  it("flags interior surface condensation when T_si falls below interior dew point (φ_si >= 100%)", () => {
    const res = runCalc({
      assembly_name: "Thin uninsulated concrete wall in severe cold",
      interior_temp_c: 20,
      interior_rh_pct: 60,
      exterior_temp_c: -15,
      exterior_rh_pct: 80,
      layers: [
        { name: "Reinforced concrete", thickness_mm: 150, thermal_conductivity_w_mk: 2.3, mu: 100, source: "ISO 10456 Table 3" },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as CondensationRiskResult;
    expect(d.surface.surfaceCondensation).toBe(true);
    expect(d.surface.moldRisk).toBe(true);
    expect(d.surface.interiorSurfaceRhPct).toBeGreaterThanOrEqual(100);
    expect(d.status).toBe("condensation_risk");
    expect(res.run.issues.some((i) => i.severity === "error" && i.message.includes("Interior surface condensation"))).toBe(true);
  });

  it("handles equal interior and exterior temperatures cleanly (f_Rsi = null, q = 0)", () => {
    const res = runCalc({
      interior_temp_c: 20,
      interior_rh_pct: 60,
      exterior_temp_c: 20,
      exterior_rh_pct: 40,
      layers: [
        { name: "Gypsum board", thickness_mm: 12.5, r_value_m2k_w: 0.05, mu: 8, source: "ISO 10456" },
        { name: "Insulation", thickness_mm: 100, r_value_m2k_w: 2.8, mu: 1, source: "ISO 10456" },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as CondensationRiskResult;
    expect(d.surface.temperatureFactorFRsi).toBeNull();
    expect(d.thermal.heatFluxWM2).toBe(0);
    expect(d.status).toBe("pass");
    expect(d.interfaces.every((f) => Math.abs(f.tempC - 20) < 1e-9)).toBe(true);
  });

  it("handles 0% RH dry-air boundary and an internal zero-sd cavity layer without NaN or division by zero", () => {
    const res = runCalc({
      interior_temp_c: 20,
      interior_rh_pct: 0,
      exterior_temp_c: -10,
      exterior_rh_pct: 0,
      layers: [
        { name: "Interior board", thickness_mm: 12.5, thermal_conductivity_w_mk: 0.25, mu: 8, source: "ISO 10456" },
        { name: "Air cavity", thickness_mm: 40, r_value_m2k_w: 0.18, sd_m: 0, source: "ISO 6946 Table 2" },
        { name: "Exterior brick", thickness_mm: 100, thermal_conductivity_w_mk: 0.77, mu: 10, source: "ISO 10456" },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as CondensationRiskResult;
    expect(d.boundary.interiorDewPointC).toBeNull();
    expect(d.boundary.exteriorDewPointC).toBeNull();
    expect(d.boundary.vaporDriveDirection).toBe("balanced");
    expect(d.status).toBe("pass");
    expect(d.interfaces.every((f) => Number.isFinite(f.vaporPressurePa) && f.vaporPressurePa === 0)).toBe(true);
  });

  it("records an info note when a layer omits its material property source", () => {
    const res = runCalc({
      interior_temp_c: 20,
      interior_rh_pct: 40,
      exterior_temp_c: 5,
      exterior_rh_pct: 70,
      layers: [{ name: "Unsourced wall layer", thickness_mm: 150, thermal_conductivity_w_mk: 0.1, mu: 5 }],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.run.detail as CondensationRiskResult;
    expect(d.layers[0]?.sourceStated).toBe(false);
    expect(res.run.issues.some((i) => i.severity === "info" && i.message.includes("source not stated"))).toBe(true);
  });
});

describe("fail-closed input validation", () => {
  const validLayer = {
    name: "Gypsum",
    thickness_mm: 12.5,
    thermal_conductivity_w_mk: 0.25,
    mu: 8,
    source: "ISO 10456",
  };
  const base: CondensationRiskInput = {
    interior_temp_c: 20,
    interior_rh_pct: 50,
    exterior_temp_c: -10,
    exterior_rh_pct: 80,
    layers: [validLayer],
  };

  it.each([
    ["interior RH < 0", { ...base, interior_rh_pct: -1 }],
    ["interior RH > 100", { ...base, interior_rh_pct: 100.1 }],
    ["exterior RH < 0", { ...base, exterior_rh_pct: -0.5 }],
    ["exterior RH > 100", { ...base, exterior_rh_pct: 120 }],
    ["empty layers", { ...base, layers: [] }],
    ["non-positive thickness", { ...base, layers: [{ ...validLayer, thickness_mm: 0 }] }],
    ["negative thickness", { ...base, layers: [{ ...validLayer, thickness_mm: -12 }] }],
    ["non-positive conductivity", { ...base, layers: [{ ...validLayer, thermal_conductivity_w_mk: 0 }] }],
    ["non-positive R-value", { ...base, layers: [{ name: "X", thickness_mm: 10, r_value_m2k_w: -0.1, mu: 5 }] }],
    ["neither conductivity nor R-value", { ...base, layers: [{ name: "X", thickness_mm: 10, mu: 5 }] }],
    ["conflicting conductivity and R-value", { ...base, layers: [{ ...validLayer, r_value_m2k_w: 2.0 }] }],
    ["neither mu nor sd_m", { ...base, layers: [{ name: "X", thickness_mm: 10, thermal_conductivity_w_mk: 0.25 }] }],
    ["mu < 1", { ...base, layers: [{ ...validLayer, mu: 0.5 }] }],
    ["sd_m < 0", { ...base, layers: [{ name: "X", thickness_mm: 10, thermal_conductivity_w_mk: 0.25, sd_m: -1 }] }],
    ["conflicting mu and sd_m", { ...base, layers: [{ ...validLayer, sd_m: 50 }] }],
    ["zero total Sd", { ...base, layers: [{ name: "Open", thickness_mm: 50, r_value_m2k_w: 0.5, sd_m: 0 }] }],
    ["non-positive R_si", { ...base, r_si_m2k_w: 0 }],
    ["non-positive R_se", { ...base, r_se_m2k_w: -0.04 }],
    ["negative sd_si", { ...base, sd_si_m: -0.1 }],
    ["non-positive duration", { ...base, condensation_duration_hours: 0 }],
    ["unknown top-level key", { ...base, bogus: 123 }],
    ["unknown layer key", { ...base, layers: [{ ...validLayer, extra: true }] }],
  ])("refuses %s", (_label, badInput) => {
    const res = runCalc(badInput);
    expect(res.ok).toBe(false);
  });
});

describe("live calculation sheet block (CALC_SHEET_POINT mech.condensation_risk)", () => {
  it("registers at CALC_SHEET_POINT and matches solveCondensationRisk outputs", () => {
    const template = calcSheetTemplate(CONDENSATION_RISK_SHEET_ID);
    expect(template).not.toBeNull();
    expect(template?.id).toBe(CONDENSATION_RISK_SHEET.id);
    expect(template?.discipline).toBe("mechanical");

    const refInput = CONDENSATION_RISK_REFERENCES[0]!.inputs as CondensationRiskInput;
    const options = condensationRiskSheetOptions(refInput, "W-1");
    // 3 layers with source strings exceeds CALC_OPTION_LENGTH (400), exercising chunking!
    expect(JSON.stringify(refInput.layers).length).toBeGreaterThan(CALC_OPTION_LENGTH);
    expect(options.layers_json).toBeUndefined();
    expect(typeof options.layers_json_0).toBe("string");

    const spec = condensationRiskSheetSpec({ options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;

    const evaluated = evaluateCalcSheet({ elements: EMPTY_MODEL.elements }, spec, { tables: { table: () => null }, limits: {} });
    expect("refused" in evaluated).toBe(false);
    if ("refused" in evaluated) return;
    const rendered = renderCalcSheet(spec, evaluated);

    const parsed = condensationRiskInputSchema.parse(refInput);
    const direct = solveCondensationRisk(parsed).detail;

    expect(evaluated.values.total_r).toBeCloseTo(direct.thermal.totalRM2KW, 6);
    expect(evaluated.values.u_value).toBeCloseTo(direct.thermal.uValueWM2K, 6);
    expect(evaluated.values.heat_flux).toBeCloseTo(direct.thermal.heatFluxWM2, 5);
    expect(evaluated.values.cond_rate).toBeCloseTo(direct.vapor.totalCondensationRateGM2Day, 6);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("GLASER CONDENSATION & DEW-POINT PROFILE (ISO 13788) - W-1");
    expect(rendered.text).toContain("Section: Assembly Layers (Interior to Exterior)");
    expect(rendered.text).toContain("Section: Glaser Interface Temperature & Vapor Pressure Profile (ISO 13788)");
    expect(rendered.text).toContain("Section: Hygrothermal Risk Verdict & Accumulation Summary");
    expect(rendered.text).toContain("CONDENSATION_RISK");
    expect(rendered.text).toContain("ISO 13788 (2012)");
    expect(rendered.text).toContain("WUFI / EN 15026");
  });

  it("refuses unknown options, conflicting layers_json + chunks, and malformed JSON", () => {
    expect("refused" in condensationRiskInputsFromOptions({ unknown_opt: 1, layers_json: "[]" })).toBe(true);
    expect(
      "refused" in
        condensationRiskInputsFromOptions({
          layers_json: "[]",
          layers_json_0: "[]",
        }),
    ).toBe(true);
    expect("refused" in condensationRiskInputsFromOptions({ layers_json: "{not-json" })).toBe(true);
    expect("refused" in condensationRiskSheetSpec({ options: { interior_temp_c: 20 } })).toBe(true);
  });
});
