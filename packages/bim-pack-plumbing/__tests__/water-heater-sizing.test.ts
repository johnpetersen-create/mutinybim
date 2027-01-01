/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { CALC_OPTION_LENGTH, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  ASHRAE_BUILDING_FACTORS,
  WATER_HEATER_BUILDING_TYPES,
  WATER_HEATER_SIZING_CALC_ID,
  WATER_HEATER_SIZING_REFERENCES,
  WATER_HEATER_SIZING_SHEET_ID,
  WATER_HEATER_SIZING_TEMPLATE,
  waterHeaterSizingInputSchema,
  waterHeaterSizingInputsFromOptions,
  waterHeaterSizingSheetOptions,
  waterHeaterSizingSheetSpec,
  type WaterHeaterSizingInput,
  type WaterHeaterSizingResult,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const EMPTY_MODEL: ModelState = {
  modelId: "wh-sizing-test",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

function runCalc(inputs: WaterHeaterSizingInput) {
  const res = registry.run({ calc: WATER_HEATER_SIZING_CALC_ID, inputs });
  if (!res.ok) throw new Error(res.reason);
  return {
    run: res.run,
    detail: res.run.detail as WaterHeaterSizingResult,
  };
}

describe("plumbing.water_heater_sizing — ASHRAE Ch. 50 / ASPE Vol. 2", () => {
  it("passes all 4 pinned hand-worked reference cases at v1.0.0", () => {
    expect(WATER_HEATER_SIZING_REFERENCES.length).toBeGreaterThanOrEqual(4);
    for (const ref of WATER_HEATER_SIZING_REFERENCES) {
      expect(ref.version).toBe("1.0.0");
      const out = runReferenceCase(registry, ref);
      expect(out.ok).toBe(true);
      if (out.ok) expect(out.mismatches).toEqual([]);
    }
  });

  it("supports all 10 commercial building types with ASHRAE Table 7 / ASPE factors", () => {
    for (const bType of WATER_HEATER_BUILDING_TYPES) {
      const { detail } = runCalc({
        building_type: bType,
        fixtures: [
          { fixture_type: "lavatory_public", quantity: 10 },
          { fixture_type: "shower", quantity: 4 },
          { fixture_type: "mop_basin", quantity: 1 },
        ],
      });
      const expected = ASHRAE_BUILDING_FACTORS[bType];
      expect(detail.demandFactor).toBe(expected.demandFactor);
      expect(detail.storageFactor).toBe(expected.storageFactor);
      expect(detail.probableMaxDemandGph).toBeCloseTo(detail.grossDemandGph * expected.demandFactor, 4);
      expect(detail.requiredStorageGal).toBeCloseTo(detail.storageDemandGph * expected.storageFactor, 4);
      expect(detail.requiredRecoveryGph).toBeCloseTo(detail.storageDemandGph, 4);
    }
  });

  it("supports per-fixture gph_each override and custom fixtures, refusing custom without gph_each", () => {
    const { detail } = runCalc({
      building_type: "restaurant_full",
      fixtures: [
        { fixture_type: "pot_sink", quantity: 2 },
        { fixture_type: "pre_rinse_spray", quantity: 2 },
        { fixture_type: "dishwasher", quantity: 1, gph_each: 180, label: "High-temp conveyor DW" },
        { fixture_type: "custom", quantity: 1, gph_each: 40, label: "Steam kettle fill" },
      ],
    });
    expect(detail.grossDemandGph).toBeCloseTo(2 * 40 + 2 * 45 + 180 + 40, 4);
    expect(detail.fixtures[2]?.source).toBe("user_override");
    expect(detail.fixtures[3]?.label).toBe("Steam kettle fill");

    const bad = waterHeaterSizingInputSchema.safeParse({
      building_type: "office",
      fixtures: [{ fixture_type: "custom", quantity: 1 }],
    });
    expect(bad.success).toBe(false);
  });

  it("conserves energy under mixing-valve dilution and emits scald/Legionella warnings", () => {
    const base = runCalc({
      peak_demand_gph: 200,
      cold_water_temp_f: 50,
      storage_temp_f: 120,
      storage_factor: 1.0,
    });
    const diluted = runCalc({
      peak_demand_gph: 200,
      cold_water_temp_f: 50,
      storage_temp_f: 160,
      delivery_temp_f: 120,
      storage_factor: 1.0,
    });
    // f_hot = (120 - 50) / (160 - 50) = 70 / 110
    expect(diluted.detail.hotWaterFraction).toBeCloseTo(70 / 110, 6);
    expect(diluted.detail.requiredStorageGal).toBeLessThan(base.detail.requiredStorageGal);
    // Thermal energy duty is strictly conserved: 8.33 * 200 * 70 === 8.33 * (200 * 70/110) * 110
    expect(diluted.detail.recoveryOutputBtuh).toBeCloseTo(base.detail.recoveryOutputBtuh, 4);
    expect(diluted.run.issues.some((i) => i.severity === "warning" && /ASSE 1017|140/.test(i.message))).toBe(true);

    const coldRisk = runCalc({
      peak_demand_gph: 100,
      cold_water_temp_f: 50,
      storage_temp_f: 110,
    });
    expect(coldRisk.run.issues.some((i) => i.severity === "warning" && /Legionella/i.test(i.message))).toBe(true);
  });

  it("solves fixed-recovery tank sizing and multi-hour demand profiles", () => {
    const fixedRec = runCalc({
      peak_demand_gph: 240,
      duration_hours: 2,
      heater_recovery_gph: 150,
      usable_storage_fraction: 0.75,
    });
    // Deficit over 2 hr = (240 - 150) * 2 = 180 gal usable => 180 / 0.75 = 240 gal nominal
    expect(fixedRec.detail.sizingMode).toBe("fixed_recovery");
    expect(fixedRec.detail.usableStorageGal).toBeCloseTo(180, 4);
    expect(fixedRec.detail.requiredStorageGal).toBeCloseTo(240, 4);

    const profile = runCalc({
      demand_profile: [
        { label: "06:00-07:00", duration_hours: 1, demand_gph: 80 },
        { label: "07:00-08:00", duration_hours: 1, demand_gph: 260 },
        { label: "08:00-09:00", duration_hours: 1, demand_gph: 220 },
        { label: "09:00-10:00", duration_hours: 1, demand_gph: 60 },
      ],
      storage_tank_gal: 200,
      usable_storage_fraction: 0.7,
    });
    // Usable storage = 140 gal. Window 2+3 = 480 gal over 2 h => (480 - 140) / 2 = 170 GPH;
    // Window 2 alone = (260 - 140) / 1 = 120 GPH. Governing window is 2+3 at 170 GPH!
    expect(profile.detail.demandMode).toBe("demand_profile");
    expect(profile.detail.requiredRecoveryGph).toBeCloseTo(170, 4);
    expect(profile.detail.governingWindowLabel).toContain("07:00-08:00");
  });

  it("handles heat pump COP, indirect HX, standby_loss_pct, and 2x67% / 3x50% redundancy", () => {
    const hp = runCalc({
      peak_demand_gph: 100,
      cold_water_temp_f: 50,
      storage_temp_f: 140,
      standby_loss_pct: 5,
      fuel_type: "heat_pump",
      cop: 3.5,
      voltage_v: 208,
      phase: 3,
      power_factor: 0.9,
      redundancy: "2x67%",
    });
    const expectedRecBtuh = 8.33 * 100 * 90;
    const expectedTotalOut = expectedRecBtuh * 1.05;
    const expectedInputKw = expectedTotalOut / 3.5 / 3412.14;
    const expectedAmps = (expectedInputKw * 1000) / (Math.sqrt(3) * 208 * 0.9);
    expect(hp.detail.standbyLossBtuh).toBeCloseTo(expectedRecBtuh * 0.05, 2);
    expect(hp.detail.totalInputKw).toBeCloseTo(expectedInputKw, 4);
    expect(hp.detail.electricAmps).toBeCloseTo(expectedAmps, 3);
    expect(hp.detail.gasInputCfh).toBeNull();
    expect(hp.detail.redundancy.totalUnits).toBe(2);
    expect(hp.detail.redundancy.perUnitShare).toBe(0.67);
    expect(hp.detail.redundancy.firmCapacityPct).toBeCloseTo(67, 2);

    const indirect = runCalc({
      peak_demand_gph: 100,
      fuel_type: "steam_or_boiler_indirect",
      redundancy: "3x50%",
    });
    expect(indirect.detail.efficiencyOrCop).toBe(0.95);
    expect(indirect.detail.gasInputCfh).toBeNull();
    expect(indirect.detail.electricAmps).toBeNull();
    expect(indirect.detail.redundancy.totalUnits).toBe(3);
    expect(indirect.detail.redundancy.firmCapacityPct).toBeCloseTo(100, 2);
  });

  it("refuses invalid temperature rise, mixed modes, and conflicting constraints", () => {
    expect(waterHeaterSizingInputSchema.safeParse({ peak_demand_gph: 100, cold_water_temp_f: 140, storage_temp_f: 140 }).success).toBe(false);
    expect(waterHeaterSizingInputSchema.safeParse({ peak_demand_gph: 100, cold_water_temp_f: 50, storage_temp_f: 140, delivery_temp_f: 150 }).success).toBe(false);
    expect(waterHeaterSizingInputSchema.safeParse({ peak_demand_gph: 100, storage_tank_gal: 100, heater_recovery_gph: 50 }).success).toBe(false);
    expect(waterHeaterSizingInputSchema.safeParse({ peak_demand_gph: 100, standby_loss_btuh: 1000, standby_loss_pct: 5 }).success).toBe(false);
    expect(waterHeaterSizingInputSchema.safeParse({ peak_demand_gph: 100, fuel_type: "heat_pump", efficiency: 0.9 }).success).toBe(false);
    expect(waterHeaterSizingInputSchema.safeParse({ peak_demand_gph: 100, fuel_type: "gas_condensing", cop: 3.2 }).success).toBe(false);
    expect(waterHeaterSizingInputSchema.safeParse({ peak_demand_gph: 100, voltage_v: 480 }).success).toBe(false);
    expect(waterHeaterSizingInputSchema.safeParse({ peak_demand_gph: 100, redundancy: "N", active_units: 2 }).success).toBe(false);
    expect(waterHeaterSizingInputSchema.safeParse({}).success).toBe(false);
  });

  it("renders a live CALC_SHEET_POINT block matching the calc solver, chunking long JSON and sanitizing pipes", () => {
    const manyFixtures = Array.from({ length: 12 }, (_, idx) => ({
      fixture_type: "lavatory_public" as const,
      quantity: 2,
      label: `Floor ${idx + 1} | Restroom Lavatory`,
    }));
    const inputs: WaterHeaterSizingInput = {
      building_type: "office",
      fixtures: manyFixtures,
      cold_water_temp_f: 50,
      storage_temp_f: 140,
      recirculation_loss_btuh: 8000,
      fuel_type: "gas_condensing",
      redundancy: "2x67%",
      proposed: { storage_gal: 100, input_mbh: 80 },
    };

    const opts = waterHeaterSizingSheetOptions(inputs, "WH-1 | Penthouse");
    // Long fixture JSON should chunk across fixtures_json_0, fixtures_json_1, ...
    expect(JSON.stringify(manyFixtures).length).toBeGreaterThan(CALC_OPTION_LENGTH);
    expect(opts.fixtures_json).toBeUndefined();
    expect(typeof opts.fixtures_json_0).toBe("string");

    const spec = waterHeaterSizingSheetSpec({ options: opts });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.title).toContain("WH-1 / Penthouse");
    expect(spec.title).not.toContain("|");

    const ev = evaluateCalcSheet(EMPTY_MODEL, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    const rendered = renderCalcSheet(spec, ev);
    expect(rendered.unresolved).toEqual([]);
    const { detail } = runCalc(inputs);
    expect(ev.values.total_in_mbh).toBeCloseTo(detail.totalInputMbh, 2);
    expect(ev.values.total_in_kw).toBeCloseTo(detail.totalInputKw, 2);
    expect(rendered.text).toContain("Floor 1 / Restroom Lavatory");
    expect(rendered.text).not.toContain("Floor 1 | Restroom Lavatory");
    expect(rendered.text).toContain("Proposed equipment check");

    // Template row sanity & unknown-option refusal
    expect(WATER_HEATER_SIZING_TEMPLATE.id).toBe(WATER_HEATER_SIZING_SHEET_ID);
    const badOpts = waterHeaterSizingInputsFromOptions({ ...opts, bogus_opt: 1 });
    expect("refused" in badOpts).toBe(true);
  });
});
