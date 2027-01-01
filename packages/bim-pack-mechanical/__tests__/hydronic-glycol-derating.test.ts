// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 */
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import {
  HYDRONIC_GLYCOL_CALC_ID,
  HYDRONIC_GLYCOL_DERATING_CALC,
  HYDRONIC_GLYCOL_REFERENCES,
  HYDRONIC_GLYCOL_SHEET,
  HYDRONIC_GLYCOL_SHEET_ID,
  glycolPropertiesAt,
  hydronicGlycolInputsFromOptions,
  hydronicGlycolSheetOptions,
  resolveConcentrationPct,
  type HydronicGlycolDeratingResult,
} from "../src/calc/hydronic-glycol";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

function emptyModel(): ModelState {
  return {
    modelId: "glycol-test",
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("mech.hydronic_glycol_derating — ASHRAE Ch. 31 & Ch. 13/23", () => {
  it("runs all 4 pinned synthetic reference cases cleanly through the registry", () => {
    expect(HYDRONIC_GLYCOL_REFERENCES).toHaveLength(4);
    for (const ref of HYDRONIC_GLYCOL_REFERENCES) {
      const res = runReferenceCase(registry, ref);
      if (!res.ok) throw new Error(res.reason);
      expect(res.mismatches).toEqual([]);
    }
  });

  it("reduces to pure water baseline at 0% concentration (flow_ratio ~ 1, head_factor = 1, coil_capacity_factor = 1)", () => {
    const r = registry.run({
      calc: HYDRONIC_GLYCOL_CALC_ID,
      inputs: {
        glycol_type: "propylene",
        concentration_pct: 0,
        mean_fluid_temp_f: 60,
        load_mbh: 500,
        delta_t_f: 10,
        base_water_head_ft: 40,
        pump_efficiency: 0.72,
        application: "chilled_water",
      },
    });
    if (!r.ok) throw new Error(r.reason);
    const d = r.run.detail as HydronicGlycolDeratingResult;
    expect(d.freezePointF).toBe(32);
    expect(d.burstPointF).toBe(32);
    expect(d.sg).toBeCloseTo(1.0, 4);
    expect(d.coilCapacityFactor).toBe(1);
    expect(d.headFactor).toBe(1);
    expect(d.etaCorrection).toBe(1);
    expect(d.lowInhibitorWarning).toBe(false);
    expect(d.status).toBe("PASS");
  });

  it("converts concentration_basis = weight to volume accurately for both ethylene and propylene glycol", () => {
    const eg = resolveConcentrationPct("ethylene", 40, "weight");
    // 40% wt EG -> ~37.41% vol (since pure EG SG = 1.1155 > 1)
    expect(eg.volPct).toBeCloseTo(37.41, 1);
    expect(eg.wtPct).toBe(40);

    const pg = resolveConcentrationPct("propylene", 30, "weight");
    // 30% wt PG -> ~29.22% vol (since pure PG SG = 1.038 > 1)
    expect(pg.volPct).toBeCloseTo(29.22, 1);
    expect(pg.wtPct).toBe(30);

    const r = registry.run({
      calc: HYDRONIC_GLYCOL_CALC_ID,
      inputs: {
        glycol_type: "ethylene",
        concentration_pct: 40,
        concentration_basis: "weight",
        mean_fluid_temp_f: 140,
        load_btuh: 600_000,
        delta_t_f: 20,
        application: "heating_water",
      },
    });
    if (!r.ok) throw new Error(r.reason);
    const d = r.run.detail as HydronicGlycolDeratingResult;
    expect(d.concentrationWtPct).toBeCloseTo(40, 2);
    expect(d.concentrationVolPct).toBeCloseTo(37.41, 1);
    expect(d.status).toBe("PASS");
  });

  it("distinguishes freeze protection from burst protection and respects safety_margin_f", () => {
    // 30% PG has freeze = 8°F, burst = -15°F. At min_ambient = 0°F:
    // - protection_mode "freeze" => FAIL
    // - protection_mode "burst" => WARN (burst protected only)
    const freezeMode = registry.run({
      calc: HYDRONIC_GLYCOL_CALC_ID,
      inputs: {
        glycol_type: "propylene",
        concentration_pct: 30,
        mean_fluid_temp_f: 45,
        load_mbh: 500,
        delta_t_f: 10,
        min_ambient_f: 0,
        protection_mode: "freeze",
      },
    });
    if (!freezeMode.ok) throw new Error(freezeMode.reason);
    expect((freezeMode.run.detail as HydronicGlycolDeratingResult).status).toBe("FAIL");
    expect((freezeMode.run.detail as HydronicGlycolDeratingResult).freezeCheckStatus).toBe("fail");

    const burstMode = registry.run({
      calc: HYDRONIC_GLYCOL_CALC_ID,
      inputs: {
        glycol_type: "propylene",
        concentration_pct: 30,
        mean_fluid_temp_f: 45,
        load_mbh: 500,
        delta_t_f: 10,
        min_ambient_f: 0,
        protection_mode: "burst",
      },
    });
    if (!burstMode.ok) throw new Error(burstMode.reason);
    expect((burstMode.run.detail as HydronicGlycolDeratingResult).status).toBe("WARN");
    expect((burstMode.run.detail as HydronicGlycolDeratingResult).freezeCheckStatus).toBe("warn");

    // Safety margin warning: 30% PG freeze=8°F, min_ambient=12°F, safety_margin_f=5°F (limit 7°F)
    const marginWarn = registry.run({
      calc: HYDRONIC_GLYCOL_CALC_ID,
      inputs: {
        glycol_type: "propylene",
        concentration_pct: 30,
        mean_fluid_temp_f: 45,
        load_mbh: 500,
        delta_t_f: 10,
        min_ambient_f: 12,
        safety_margin_f: 5,
      },
    });
    if (!marginWarn.ok) throw new Error(marginWarn.reason);
    expect((marginWarn.run.detail as HydronicGlycolDeratingResult).status).toBe("WARN");
    expect((marginWarn.run.detail as HydronicGlycolDeratingResult).freezeCheckStatus).toBe("warn");
  });

  it("warns on low inhibitor (<25% vol), high concentration (>55% vol), and toxic EG in snowmelt", () => {
    const lowConc = registry.run({
      calc: HYDRONIC_GLYCOL_CALC_ID,
      inputs: {
        glycol_type: "ethylene",
        concentration_pct: 15,
        mean_fluid_temp_f: 50,
        load_mbh: 400,
        delta_t_f: 10,
      },
    });
    if (!lowConc.ok) throw new Error(lowConc.reason);
    const lowDetail = lowConc.run.detail as HydronicGlycolDeratingResult;
    expect(lowDetail.lowInhibitorWarning).toBe(true);
    expect(lowDetail.status).toBe("WARN");

    const highConc = registry.run({
      calc: HYDRONIC_GLYCOL_CALC_ID,
      inputs: {
        glycol_type: "ethylene",
        concentration_pct: 58,
        mean_fluid_temp_f: 80,
        load_mbh: 400,
        delta_t_f: 20,
        application: "snowmelt",
      },
    });
    if (!highConc.ok) throw new Error(highConc.reason);
    const highDetail = highConc.run.detail as HydronicGlycolDeratingResult;
    expect(highDetail.highConcentrationWarning).toBe(true);
    expect(highDetail.status).toBe("WARN");
    expect(highDetail.warnings.some((w) => /toxic/i.test(w))).toBe(true);
  });

  it("fails when mean_fluid_temp_f or cold_start_temp_f is at or below freeze point", () => {
    const frozenOp = registry.run({
      calc: HYDRONIC_GLYCOL_CALC_ID,
      inputs: {
        glycol_type: "propylene",
        concentration_pct: 25, // freeze = 14°F
        mean_fluid_temp_f: 10,
        load_mbh: 300,
        delta_t_f: 10,
      },
    });
    if (!frozenOp.ok) throw new Error(frozenOp.reason);
    const d = frozenOp.run.detail as HydronicGlycolDeratingResult;
    expect(d.operatingAboveFreeze).toBe(false);
    expect(d.status).toBe("FAIL");
    expect(d.failedChecks).toContain("operating_temp_above_freeze");
  });

  it("returns null for head/BHP/charge/cold-start outputs when optional inputs are omitted", () => {
    const r = registry.run({
      calc: HYDRONIC_GLYCOL_CALC_ID,
      inputs: {
        glycol_type: "ethylene",
        concentration_pct: 35,
        mean_fluid_temp_f: 120,
        load_btuh: 400_000,
        delta_t_f: 20,
      },
    });
    if (!r.ok) throw new Error(r.reason);
    const d = r.run.detail as HydronicGlycolDeratingResult;
    expect(d.glycolHeadFt).toBeNull();
    expect(d.bhpWater).toBeNull();
    expect(d.bhpGlycol).toBeNull();
    expect(d.coldStart).toBeNull();
    expect(d.charge).toBeNull();
    expect(d.headFactor).toBeGreaterThan(1);
    expect(d.bhpRatio).toBeGreaterThan(1);
  });

  it("refuses out-of-range concentrations, missing load, and conflicting load_btuh/load_mbh", () => {
    const tooHigh = registry.run({
      calc: HYDRONIC_GLYCOL_CALC_ID,
      inputs: { glycol_type: "propylene", concentration_pct: 65, mean_fluid_temp_f: 50, load_mbh: 100, delta_t_f: 10 },
    });
    expect(tooHigh.ok).toBe(false);

    const noLoad = registry.run({
      calc: HYDRONIC_GLYCOL_CALC_ID,
      inputs: { glycol_type: "propylene", concentration_pct: 30, mean_fluid_temp_f: 50, delta_t_f: 10 },
    });
    expect(noLoad.ok).toBe(false);

    const conflictLoad = registry.run({
      calc: HYDRONIC_GLYCOL_CALC_ID,
      inputs: {
        glycol_type: "propylene",
        concentration_pct: 30,
        mean_fluid_temp_f: 50,
        load_btuh: 500_000,
        load_mbh: 600,
        delta_t_f: 10,
      },
    });
    expect(conflictLoad.ok).toBe(false);
  });

  it("monotonicity check: viscosity decreases with temperature and increases with concentration", () => {
    const pg30_40 = glycolPropertiesAt("propylene", 30, 40);
    const pg30_100 = glycolPropertiesAt("propylene", 30, 100);
    const pg50_40 = glycolPropertiesAt("propylene", 50, 40);
    const eg30_40 = glycolPropertiesAt("ethylene", 30, 40);
    expect(pg30_40.muCp).toBeGreaterThan(pg30_100.muCp);
    expect(pg50_40.muCp).toBeGreaterThan(pg30_40.muCp);
    expect(pg30_40.muCp).toBeGreaterThan(eg30_40.muCp);
  });

  it("builds a live calculation sheet block (HYDRONIC_GLYCOL_SHEET) and refuses unknown options", () => {
    const built = hydronicGlycolSheetOptions({
      mark: "CHW-1",
      glycol_type: "propylene",
      concentration_pct: 30,
      mean_fluid_temp_f: 45,
      load_mbh: 1200,
      delta_t_f: 12,
      base_water_head_ft: 60,
      pump_efficiency: 0.72,
      min_ambient_f: 15,
      system_volume_gal: 1000,
      application: "chilled_water",
    });
    if ("refused" in built) throw new Error(built.refused);

    const spec = HYDRONIC_GLYCOL_SHEET.build(emptyModel(), {
      options: built.options,
    });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.template).toBe(HYDRONIC_GLYCOL_SHEET_ID);
    expect(spec.title).toContain("CHW-1");
    expect(spec.sections).toHaveLength(3);
    expect(spec.result?.label).toContain("PASS");

    const bad = hydronicGlycolInputsFromOptions({ ...built.options, bogus_key: 42 });
    expect("refused" in bad && bad.refused).toMatch(/bogus_key/);
  });

  it("has a valid calc definition with version 1.0.0 and zero pressure drop phrasing", () => {
    expect(HYDRONIC_GLYCOL_DERATING_CALC.info.id).toBe("mech.hydronic_glycol_derating");
    expect(HYDRONIC_GLYCOL_DERATING_CALC.info.version).toBe("1.0.0");
    expect(HYDRONIC_GLYCOL_DERATING_CALC.info.title.toLowerCase()).not.toContain("pressure drop");
    expect(HYDRONIC_GLYCOL_DERATING_CALC.info.summary.toLowerCase()).not.toContain("pressure drop");
  });
});
