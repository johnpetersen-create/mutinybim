// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Tests for `electrical.solar_pv_nec690` (NEC 2023 Articles 690 & 705)
 * calculation engine, reference cases, validation refusals, and live sheet block.
 */
import { builtinCalcRegistry, canonicalJson, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { calcSheetRowProblems, calcSheetTemplates } from "@permitzip/bim-kernel/calc-sheets";
import {
  SOLAR_PV_CALC_ID,
  SOLAR_PV_CALC_VERSION,
  SOLAR_PV_NEC690_REFERENCES,
  SOLAR_PV_NEC690_SHEET,
  SOLAR_PV_SHEET_ID,
  solarPvInputsFromOptions,
  solarPvNec690SheetSpec,
  solarPvSheetOptions,
  type SolarPvInput,
  type SolarPvResult,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const BASE_COMMERCIAL: SolarPvInput = {
  mark: "PV-1",
  module_pmax_w: 450,
  module_voc_v: 49.5,
  module_vmp_v: 41.5,
  module_isc_a: 11.4,
  module_imp_a: 10.85,
  voc_temp_coeff_pct_per_c: -0.27,
  vmp_temp_coeff_pct_per_c: -0.35,
  module_max_series_fuse_a: 20,
  min_ambient_temp_c: -10,
  max_ambient_temp_c: 38,
  cell_temp_rise_c: 30,
  inverter_max_dc_v: 1000,
  mppt_min_v: 250,
  mppt_max_v: 850,
  inverter_ac_kw: 50,
  inverter_ac_voltage_v: 480,
  inverter_phases: 3,
  inverter_count: 1,
  modules_per_string: 16,
  parallel_strings_per_inverter: 8,
  panel_busbar_rating_a: 400,
  main_breaker_rating_a: 400,
  interconnection_method: "120_pct_opposite_end",
};

function runCalc(inputs: Record<string, unknown>) {
  return registry.run({ calc: SOLAR_PV_CALC_ID, inputs });
}

describe("electrical.solar_pv_nec690 calculation", () => {
  it("is registered in the builtin calc registry with 4 passing hand-worked reference cases", () => {
    const plugin = registry.get(SOLAR_PV_CALC_ID);
    expect(plugin).not.toBeNull();
    expect(plugin?.info.version).toBe(SOLAR_PV_CALC_VERSION);
    expect(plugin?.info.domain).toBe("electrical");
    expect(SOLAR_PV_NEC690_REFERENCES).toHaveLength(4);
    for (const ref of SOLAR_PV_NEC690_REFERENCES) {
      const result = runReferenceCase(registry, ref);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.mismatches).toEqual([]);
    }
  });

  it("is deterministic across input key ordering", () => {
    const a = runCalc(BASE_COMMERCIAL);
    const b = runCalc(Object.fromEntries(Object.entries(BASE_COMMERCIAL).reverse()));
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.run.runKey).toBe(b.run.runKey);
    expect(canonicalJson(a.run)).toBe(canonicalJson(b.run));
  });

  it("verifies cold Voc ceiling, MPPT window, DC/AC circuits, and exact 120% busbar boundary PASS", () => {
    const r = runCalc(BASE_COMMERCIAL);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const d = r.run.detail as SolarPvResult;
    expect(d.status).toBe("PASS");
    expect(d.failedChecks).toEqual([]);
    expect(d.vocColdV).toBeCloseTo(54.1778, 3);
    expect(d.stringVocMaxV).toBeCloseTo(866.84, 2);
    expect(d.maxModulesPerString).toBe(18);
    expect(d.cellTempHotC).toBe(68);
    expect(d.vmpHotV).toBeCloseTo(35.2543, 3);
    expect(d.stringVmpHotV).toBeCloseTo(564.07, 2);
    expect(d.minModulesPerString).toBe(8);
    expect(d.stringVmpColdV).toBeCloseTo(745.34, 2);
    expect(d.totalModules).toBe(128);
    expect(d.dcCapacityKw).toBeCloseTo(57.6, 2);
    expect(d.acCapacityKw).toBe(50);
    expect(d.dcAcRatio).toBeCloseTo(1.152, 3);
    expect(d.stringMaxCurrentA).toBeCloseTo(14.25, 2);
    expect(d.stringMinAmpacityA).toBeCloseTo(17.813, 2);
    expect(d.stringOcpdA).toBe(20);
    expect(d.stringFusingRequired).toBe(true);
    expect(d.stringFuseOk).toBe(true);
    expect(d.combinedDcMaxCurrentA).toBeCloseTo(114, 2);
    expect(d.combinedDcMinAmpacityA).toBeCloseTo(142.5, 2);
    expect(d.combinedDcOcpdA).toBe(150);
    expect(d.inverterAcOutputA).toBeCloseTo(60.141, 2);
    expect(d.pvAcMinAmpacityA).toBeCloseTo(75.176, 2);
    expect(d.pvAcOcpdA).toBe(80);
    expect(d.busbarLimitA).toBe(480);
    expect(d.combinedOcpdA).toBe(480);
    expect(d.maxPvBreakerA).toBe(80);
    expect(d.busbarUtilization).toBeCloseTo(1.0, 3);
    expect(d.interconnectionStatus).toBe("PASS");
    expect(r.run.issues).toEqual([]);
  });

  it("flags cold Voc overvoltage and cold Vmp MPPT max violation when too many modules are in series", () => {
    const r = runCalc({ ...BASE_COMMERCIAL, modules_per_string: 19 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const d = r.run.detail as SolarPvResult;
    expect(d.status).toBe("FAIL");
    expect(d.stringVocOk).toBe(false);
    expect(d.stringMpptMaxOk).toBe(false);
    expect(d.failedChecks).toEqual(expect.arrayContaining(["string_max_voc", "string_mppt_max"]));
    expect(d.maxModulesPerString).toBe(18);
  });

  it("flags hot-cell MPPT under-voltage when too few modules are in series", () => {
    const r = runCalc({ ...BASE_COMMERCIAL, modules_per_string: 7 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const d = r.run.detail as SolarPvResult;
    expect(d.status).toBe("FAIL");
    expect(d.stringMpptMinOk).toBe(false);
    expect(d.failedChecks).toContain("string_mppt_min");
    expect(d.minModulesPerString).toBe(8);
  });

  it("emits non-failing clipping warning when ILR > 1.35 and under-utilization warning when ILR < 1.0", () => {
    const highIlr = runCalc({ ...BASE_COMMERCIAL, parallel_strings_per_inverter: 10 });
    expect(highIlr.ok).toBe(true);
    if (highIlr.ok) {
      const d = highIlr.run.detail as SolarPvResult;
      expect(d.dcAcRatio).toBeCloseTo(1.44, 2);
      expect(d.status).toBe("PASS");
      expect(highIlr.run.issues.some((i) => i.severity === "warning" && /clipping/i.test(i.message))).toBe(true);
    }

    const lowIlr = runCalc({ ...BASE_COMMERCIAL, parallel_strings_per_inverter: 6 });
    expect(lowIlr.ok).toBe(true);
    if (lowIlr.ok) {
      const d = lowIlr.run.detail as SolarPvResult;
      expect(d.dcAcRatio).toBeCloseTo(0.864, 3);
      expect(d.status).toBe("PASS");
      expect(lowIlr.run.issues.some((i) => i.severity === "warning" && /under-utilized/i.test(i.message))).toBe(true);
    }
  });

  it("requires string fusing at 3+ parallel strings and passes 2 strings without series fuse failure", () => {
    const twoStrings = runCalc({
      ...BASE_COMMERCIAL,
      parallel_strings_per_inverter: 2,
      module_isc_a: 13.5,
      module_imp_a: 12.8,
      module_max_series_fuse_a: 20,
    });
    expect(twoStrings.ok).toBe(true);
    if (twoStrings.ok) {
      const d = twoStrings.run.detail as SolarPvResult;
      expect(d.stringFusingRequired).toBe(false);
      expect(d.stringFuseOk).toBe(true);
      expect(d.stringOcpdA).toBe(25);
    }

    const threeStrings = runCalc({
      ...BASE_COMMERCIAL,
      parallel_strings_per_inverter: 3,
      module_isc_a: 13.5,
      module_imp_a: 12.8,
      module_max_series_fuse_a: 20,
    });
    expect(threeStrings.ok).toBe(true);
    if (threeStrings.ok) {
      const d = threeStrings.run.detail as SolarPvResult;
      expect(d.stringFusingRequired).toBe(true);
      expect(d.stringFuseOk).toBe(false);
      expect(d.failedChecks).toContain("string_max_series_fuse");
    }
  });

  it("evaluates 120% opposite-end, sum-of-breakers, supply-side tap, and omitted interconnection cleanly", () => {
    const fail120 = runCalc({ ...BASE_COMMERCIAL, panel_busbar_rating_a: 400, main_breaker_rating_a: 400, inverter_ac_kw: 60 });
    expect(fail120.ok).toBe(true);
    if (fail120.ok) {
      const d = fail120.run.detail as SolarPvResult;
      expect(d.pvAcOcpdA).toBe(100);
      expect(d.maxPvBreakerA).toBe(80);
      expect(d.interconnectionStatus).toBe("FAIL");
      expect(d.failedChecks).toContain("busbar_interconnection");
    }

    const passSum = runCalc({
      ...BASE_COMMERCIAL,
      interconnection_method: "sum_of_breakers",
      panel_busbar_rating_a: 400,
      main_breaker_rating_a: 300,
    });
    expect(passSum.ok).toBe(true);
    if (passSum.ok) {
      const d = passSum.run.detail as SolarPvResult;
      expect(d.busbarLimitA).toBe(400);
      expect(d.combinedOcpdA).toBe(380);
      expect(d.maxPvBreakerA).toBe(100);
      expect(d.interconnectionStatus).toBe("PASS");
    }

    const failSum = runCalc({
      ...BASE_COMMERCIAL,
      interconnection_method: "sum_of_breakers",
      panel_busbar_rating_a: 400,
      main_breaker_rating_a: 350,
    });
    expect(failSum.ok).toBe(true);
    if (failSum.ok) {
      const d = failSum.run.detail as SolarPvResult;
      expect(d.interconnectionStatus).toBe("FAIL");
      expect(d.maxPvBreakerA).toBe(50);
    }

    const { panel_busbar_rating_a: _b, main_breaker_rating_a: _m, interconnection_method: _im, ...noInter } = BASE_COMMERCIAL;
    const omitted = runCalc(noInter);
    expect(omitted.ok).toBe(true);
    if (omitted.ok) {
      const d = omitted.run.detail as SolarPvResult;
      expect(d.interconnectionMethod).toBeNull();
      expect(d.interconnectionStatus).toBe("NOT_EVALUATED");
      expect(d.busbarLimitA).toBeNull();
      expect(d.status).toBe("PASS");
    }

    const tapNoService = runCalc({ ...noInter, interconnection_method: "supply_side_tap" });
    expect(tapNoService.ok).toBe(true);
    if (tapNoService.ok) {
      const d = tapNoService.run.detail as SolarPvResult;
      expect(d.interconnectionStatus).toBe("PASS");
      expect(tapNoService.run.issues.some((i) => i.severity === "info" && /705\.11/.test(i.message))).toBe(true);
    }

    const tapOverService = runCalc({ ...noInter, interconnection_method: "supply_side_tap", service_rating_a: 60 });
    expect(tapOverService.ok).toBe(true);
    if (tapOverService.ok) {
      const d = tapOverService.run.detail as SolarPvResult;
      expect(d.interconnectionStatus).toBe("FAIL");
      expect(d.failedChecks).toContain("busbar_interconnection");
    }
  });

  it("refuses physically invalid or incomplete inputs in plain words", () => {
    expect(runCalc({ ...BASE_COMMERCIAL, module_vmp_v: 50 }).ok).toBe(false);
    expect(runCalc({ ...BASE_COMMERCIAL, module_imp_a: 12 }).ok).toBe(false);
    expect(runCalc({ ...BASE_COMMERCIAL, max_ambient_temp_c: -10 }).ok).toBe(false);
    expect(runCalc({ ...BASE_COMMERCIAL, mppt_min_v: 900 }).ok).toBe(false);
    expect(runCalc({ ...BASE_COMMERCIAL, mppt_max_v: 1100 }).ok).toBe(false);
    expect(runCalc({ ...BASE_COMMERCIAL, voc_temp_coeff_pct_per_c: 0.27 }).ok).toBe(false);
    expect(runCalc({ ...BASE_COMMERCIAL, main_breaker_rating_a: 500 }).ok).toBe(false);
    expect(runCalc({ ...BASE_COMMERCIAL, unknown_field: 1 }).ok).toBe(false);

    const { interconnection_method: _im, ...missingMethod } = BASE_COMMERCIAL;
    expect(runCalc(missingMethod).ok).toBe(false);

    const { main_breaker_rating_a: _m, ...missingMain } = BASE_COMMERCIAL;
    expect(runCalc(missingMain).ok).toBe(false);

    expect(runCalc({ ...BASE_COMMERCIAL, service_rating_a: 400 }).ok).toBe(false);
  });
});

describe("electrical.solar_pv_nec690 live calculation sheet block", () => {
  const emptyModel: ModelState = {
    modelId: "pv-sheet-test",
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };

  it("registers under electrical in calcSheetTemplates and passes row conformance", () => {
    expect(calcSheetRowProblems([SOLAR_PV_NEC690_SHEET])).toEqual([]);
    const found = calcSheetTemplates().find((t) => t.id === SOLAR_PV_SHEET_ID);
    expect(found).toBeDefined();
    expect(found?.discipline).toBe("electrical");
  });

  it("round-trips typed inputs through flat block options and builds a complete CalcSheetSpec", () => {
    const built = solarPvSheetOptions(BASE_COMMERCIAL);
    expect("options" in built).toBe(true);
    if (!("options" in built)) return;

    const restored = solarPvInputsFromOptions(built.options);
    expect("inputs" in restored).toBe(true);

    const spec = solarPvNec690SheetSpec({ options: built.options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;
    expect(spec.template).toBe(SOLAR_PV_SHEET_ID);
    expect(spec.title).toContain("PV-1");
    expect(spec.sections).toHaveLength(4);
    expect(spec.result.label).toContain("PASS");

    const fromTemplate = SOLAR_PV_NEC690_SHEET.build(emptyModel, { options: built.options });
    expect("refused" in fromTemplate).toBe(false);
  });

  it("refuses unknown or incomplete block options in plain words", () => {
    const badKey = solarPvNec690SheetSpec({ options: { bogus_key: 1 } });
    expect("refused" in badKey && badKey.refused).toMatch(/bogus_key/);

    const missing = solarPvNec690SheetSpec({ options: { mark: "PV-1" } });
    expect("refused" in missing && missing.refused).toMatch(/options aren't complete/);
  });
});
