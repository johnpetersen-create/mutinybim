/**
 * @jest-environment node
 *
 * Tests for `plumbing.expansion_tank_sizing` (IPC 2021 §607.3, ASHRAE Handbook—HVAC
 * Systems and Equipment Ch. 13, ASHRAE Fundamentals IAPWS-95 water & Ch. 31 glycol,
 * ASME BPVC Section VIII relief-valve margin) and its live `CALC_SHEET_POINT` block.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  EXPANSION_TANK_SIZING_CALC_ID,
  EXPANSION_TANK_SIZING_REFERENCES,
  EXPANSION_TANK_SIZING_SHEET_ID,
  EXPANSION_TANK_SIZING_TEMPLATE,
  atmosphericPressurePsia,
  expansionTankSizingSheetOptions,
  expansionTankSizingSheetSpec,
  hydronicFluidDensityLbFt3,
  hydronicFluidSpecificVolumeFt3Lb,
  saturatedWaterDensityLbFt3,
  type ExpansionTankSizingResult,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

describe("plumbing.expansion_tank_sizing thermodynamics", () => {
  it("matches ASHRAE Fundamentals saturated liquid water specific volume within < 0.05% from 32 F to 250 F", () => {
    // Published ASHRAE Fundamentals saturated liquid water specific volume v_f (ft^3/lb)
    const ashraeTable: readonly (readonly [number, number])[] = [
      [32, 0.016022],
      [40, 0.016020],
      [50, 0.016024],
      [60, 0.016035],
      [100, 0.016131],
      [140, 0.016293],
      [180, 0.016508],
      [200, 0.016634],
      [212, 0.016715],
      [240, 0.016921],
      [250, 0.017001],
    ];
    for (const [tempF, expectedV] of ashraeTable) {
      const actualV = hydronicFluidSpecificVolumeFt3Lb(tempF, "water", 0);
      const relErr = Math.abs(actualV - expectedV) / expectedV;
      expect(relErr).toBeLessThan(0.0005); // < 0.05%
    }
    expect(saturatedWaterDensityLbFt3(40)).toBeGreaterThan(saturatedWaterDensityLbFt3(32));
    expect(saturatedWaterDensityLbFt3(40)).toBeGreaterThan(saturatedWaterDensityLbFt3(50));
  });

  it("models higher thermal expansion for propylene and ethylene glycol monotonically across 0..50%", () => {
    const waterGrowth = hydronicFluidDensityLbFt3(42, "water", 0) / hydronicFluidDensityLbFt3(95, "water", 0) - 1;
    for (const fluid of ["propylene_glycol", "ethylene_glycol"] as const) {
      let prev = waterGrowth;
      for (const pct of [10, 20, 30, 40, 50]) {
        const growth = hydronicFluidDensityLbFt3(42, fluid, pct) / hydronicFluidDensityLbFt3(95, fluid, pct) - 1;
        expect(growth).toBeGreaterThan(prev);
        prev = growth;
      }
    }
    // 30% PG chilled water expands more than 2x pure water from 42 F to 95 F.
    const pg30 = hydronicFluidDensityLbFt3(42, "propylene_glycol", 30) / hydronicFluidDensityLbFt3(95, "propylene_glycol", 30) - 1;
    expect(pg30 / waterGrowth).toBeGreaterThan(2.0);
  });

  it("adjusts barometric pressure with elevation per ASHRAE Fundamentals Ch. 1", () => {
    expect(atmosphericPressurePsia(0)).toBeCloseTo(14.696, 3);
    expect(atmosphericPressurePsia(5280)).toBeCloseTo(12.10, 2);
    expect(atmosphericPressurePsia(10000)).toBeLessThan(atmosphericPressurePsia(5280));
  });
});

describe("plumbing.expansion_tank_sizing reference cases & core behavior", () => {
  it("runs all 4 pinned hand-worked reference cases with zero mismatches", () => {
    expect(EXPANSION_TANK_SIZING_REFERENCES).toHaveLength(4);
    for (const ref of EXPANSION_TANK_SIZING_REFERENCES) {
      expect(ref.version).toBe("1.0.0");
      const out = runReferenceCase(registry, ref);
      if (!out.ok) throw new Error(out.reason);
      expect(out.mismatches).toEqual([]);
    }
  });

  it("computes p_fill_psig from static_height_ft + min_top_psig in hydronic_closed when omitted", () => {
    const res = registry.run({
      calc: EXPANSION_TANK_SIZING_CALC_ID,
      inputs: {
        system_mode: "hydronic_closed",
        system_volume_gal: 1000,
        fluid: "ethylene_glycol",
        glycol_pct: 30,
        t_min_f: 45,
        t_max_f: 180,
        pipe_material: "steel",
        static_height_ft: 50,
        min_top_psig: 5,
        p_max_psig: 60,
        relief_valve_psig: 75,
        safety_factor_pct: 10,
      },
    });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as ExpansionTankSizingResult;
    expect(d.fillPressureComputedFromStatic).toBe(true);
    expect(d.staticHeadPass).toBe(true);
    // 50 ft * ~64.6 lb/ft^3 / 144 + 5 ~= 27.43 psig
    expect(d.pFillPsig).toBeGreaterThan(27);
    expect(d.pFillPsig).toBeLessThan(28);
    expect(d.safetyFactorPct).toBe(10);
    expect(d.requiredAcceptanceGal).toBeCloseTo(d.netExpansionGal * 1.1, 5);
    expect(d.requiredTankGal).toBeCloseTo(d.requiredTankGalUnfactored * 1.1, 5);
    expect(d.passes).toBe(true);
  });

  it("flags tight relief-valve margin (> 90%, <= 100%) as warning and relief elevation exceedance as FAIL", () => {
    const tight = registry.run({
      calc: EXPANSION_TANK_SIZING_CALC_ID,
      inputs: {
        system_mode: "potable_dhw",
        system_volume_gal: 80,
        t_min_f: 50,
        t_max_f: 140,
        p_fill_psig: 60,
        p_max_psig: 142,
        relief_valve_psig: 150,
      },
    });
    if (!tight.ok) throw new Error(tight.reason);
    const dt = tight.run.detail as ExpansionTankSizingResult;
    expect(dt.reliefValveStatus).toBe("tight_margin");
    expect(dt.reliefValvePass).toBe(true);
    expect(tight.run.issues.some((i) => i.severity === "warning" && i.message.includes("margin"))).toBe(true);

    // Tank located 20 ft ABOVE the boiler relief valve: relief valve sees ~8.67 psi higher static pressure!
    const elevatedFail = registry.run({
      calc: EXPANSION_TANK_SIZING_CALC_ID,
      inputs: {
        system_mode: "hydronic_closed",
        system_volume_gal: 600,
        t_min_f: 50,
        t_max_f: 180,
        p_fill_psig: 12,
        p_max_psig: 25,
        relief_valve_psig: 30,
        relief_elevation_diff_ft: 20,
      },
    });
    if (!elevatedFail.ok) throw new Error(elevatedFail.reason);
    const de = elevatedFail.run.detail as ExpansionTankSizingResult;
    expect(de.pressureAtReliefValvePsig).toBeGreaterThan(33);
    expect(de.reliefValveStatus).toBe("fail");
    expect(de.passes).toBe(false);
  });

  it("flags static-head violation when explicit p_fill_psig is below static_height_ft + min_top_psig", () => {
    const res = registry.run({
      calc: EXPANSION_TANK_SIZING_CALC_ID,
      inputs: {
        system_mode: "hydronic_closed",
        system_volume_gal: 400,
        t_min_f: 50,
        t_max_f: 180,
        static_height_ft: 40,
        p_fill_psig: 12, // Needs ~17.3 + 4 = 21.3 psig!
        p_max_psig: 45,
      },
    });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as ExpansionTankSizingResult;
    expect(d.staticHeadPass).toBe(false);
    expect(d.passes).toBe(false);
    expect(res.run.issues.some((i) => i.severity === "error" && i.message.includes("static head"))).toBe(true);
  });
});

describe("plumbing.expansion_tank_sizing fail-closed validation", () => {
  const cases: readonly (readonly [string, Record<string, unknown>])[] = [
    ["non-positive system_volume_gal", { system_mode: "potable_dhw", system_volume_gal: 0, t_min_f: 50, t_max_f: 140, p_fill_psig: 60, p_max_psig: 135 }],
    ["missing volume entirely", { system_mode: "potable_dhw", t_min_f: 50, t_max_f: 140, p_fill_psig: 60, p_max_psig: 135 }],
    ["both system_volume_gal and heater_volume_gal", { system_mode: "potable_dhw", system_volume_gal: 100, heater_volume_gal: 100, t_min_f: 50, t_max_f: 140, p_fill_psig: 60, p_max_psig: 135 }],
    ["t_max_f <= t_min_f", { system_mode: "potable_dhw", system_volume_gal: 100, t_min_f: 140, t_max_f: 140, p_fill_psig: 60, p_max_psig: 135 }],
    ["t_min_f below 32 F", { system_mode: "hydronic_closed", system_volume_gal: 100, t_min_f: 25, t_max_f: 140, p_fill_psig: 12, p_max_psig: 27 }],
    ["t_max_f above 250 F", { system_mode: "hydronic_closed", system_volume_gal: 100, t_min_f: 50, t_max_f: 260, p_fill_psig: 12, p_max_psig: 27 }],
    ["p_max_psig <= p_fill_psig", { system_mode: "potable_dhw", system_volume_gal: 100, t_min_f: 50, t_max_f: 140, p_fill_psig: 80, p_max_psig: 80 }],
    ["non-positive p_fill_psig", { system_mode: "potable_dhw", system_volume_gal: 100, t_min_f: 50, t_max_f: 140, p_fill_psig: 0, p_max_psig: 135 }],
    ["glycol with potable_dhw", { system_mode: "potable_dhw", system_volume_gal: 100, fluid: "propylene_glycol", glycol_pct: 30, t_min_f: 50, t_max_f: 140, p_fill_psig: 60, p_max_psig: 135 }],
    ["glycol_pct > 50", { system_mode: "hydronic_closed", system_volume_gal: 500, fluid: "propylene_glycol", glycol_pct: 60, t_min_f: 45, t_max_f: 120, p_fill_psig: 15, p_max_psig: 45 }],
    ["water with glycol_pct > 0", { system_mode: "hydronic_closed", system_volume_gal: 500, fluid: "water", glycol_pct: 20, t_min_f: 45, t_max_f: 120, p_fill_psig: 15, p_max_psig: 45 }],
    ["glycol fluid with glycol_pct = 0", { system_mode: "hydronic_closed", system_volume_gal: 500, fluid: "ethylene_glycol", glycol_pct: 0, t_min_f: 45, t_max_f: 120, p_fill_psig: 15, p_max_psig: 45 }],
    ["negative static_height_ft", { system_mode: "hydronic_closed", system_volume_gal: 500, t_min_f: 50, t_max_f: 180, static_height_ft: -5, p_fill_psig: 15, p_max_psig: 45 }],
    ["negative safety_factor_pct", { system_mode: "potable_dhw", system_volume_gal: 100, t_min_f: 50, t_max_f: 140, p_fill_psig: 60, p_max_psig: 135, safety_factor_pct: -5 }],
    ["selected_acceptance_gal > selected_tank_gal", { system_mode: "potable_dhw", system_volume_gal: 100, t_min_f: 50, t_max_f: 140, p_fill_psig: 60, p_max_psig: 135, selected_tank_gal: 4, selected_acceptance_gal: 5 }],
  ];

  it.each(cases)("refuses %s", (_label, inputs) => {
    const res = registry.run({ calc: EXPANSION_TANK_SIZING_CALC_ID, inputs });
    expect(res.ok).toBe(false);
  });
});

describe("plumbing.expansion_tank_sizing live calc sheet block", () => {
  it("evaluates identically to CALC_POINT and prints cleanly without pipe characters", () => {
    const inputs = {
      system_mode: "hydronic_closed" as const,
      system_volume_gal: 800,
      fluid: "propylene_glycol" as const,
      glycol_pct: 30,
      t_min_f: 42,
      t_max_f: 95,
      pipe_material: "copper" as const,
      tank_type: "diaphragm_bladder" as const,
      static_height_ft: 40,
      p_fill_psig: 22,
      p_max_psig: 65,
      relief_valve_psig: 75,
      selected_tank_gal: 25,
    };
    const options = expansionTankSizingSheetOptions(inputs, "ET-CHW-1");
    const spec = expansionTankSizingSheetSpec({ options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) throw new Error(spec.refused);

    const evaluated = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in evaluated) throw new Error(evaluated.refused);
    expect(evaluated.values.required_tank_out).toBeCloseTo(19.98, 1);
    expect(spec.title).toContain("ET-CHW-1");
    const rendered = renderCalcSheet(spec, evaluated).text;
    expect(rendered).toContain("THERMAL EXPANSION TANK SIZING");
    expect(rendered).toContain("Expansion & acceptance breakdown");
    expect(rendered).toContain("Tank selection & pressure checks");
    expect(rendered).toContain("PASS");
    // Ensure zero pipe characters that could break markdown/table cells
    for (const sec of spec.sections ?? []) {
      for (const h of sec.headers) expect(h).not.toContain("|");
      for (const row of sec.rows) for (const cell of row) expect(cell).not.toContain("|");
    }
    expect(EXPANSION_TANK_SIZING_TEMPLATE.id).toBe(EXPANSION_TANK_SIZING_CALC_ID);
  });

  it("refuses unknown sheet block options fail-closed", () => {
    expect(EXPANSION_TANK_SIZING_SHEET_ID).toBe(EXPANSION_TANK_SIZING_CALC_ID);
    const spec = expansionTankSizingSheetSpec({
      options: { system_mode: "potable_dhw", system_volume_gal: 100, t_min_f: 50, t_max_f: 140, p_fill_psig: 60, p_max_psig: 135, bogus_opt: 1 },
    });
    expect("refused" in spec && spec.refused).toContain("bogus_opt");
  });
});
