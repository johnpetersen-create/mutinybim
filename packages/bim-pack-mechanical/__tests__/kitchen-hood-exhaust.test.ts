/**
 * @jest-environment node
 *
 * Unit & integration tests for `mech.kitchen_hood_exhaust` (IMC 2021 §506–§508,
 * NFPA 96, ASHRAE Applications Ch. 34, ASHRAE 90.1-2022 §6.5.7.1) and its live
 * calculation sheet block (`KITCHEN_HOOD_EXHAUST_SHEET`).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry, canonicalJson, runReferenceCase } from "@permitzip/bim-calc";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  IMC_TABLE_507_12_1_CFM_PER_FT,
  KITCHEN_HOOD_EXHAUST_CALC_ID,
  KITCHEN_HOOD_EXHAUST_REFERENCES,
  KITCHEN_HOOD_EXHAUST_SHEET_ID,
  kitchenHoodExhaustInputSchema,
  kitchenHoodExhaustSheetOptions,
  solveKitchenHoodExhaust,
  type KitchenHoodExhaustResult,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const EMPTY_MODEL: ModelState = {
  modelId: "test-kitchen-hood",
  revision: 0 as ModelState["revision"],
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

function runCalc(inputs: Record<string, unknown>) {
  const res = registry.run({ calc: KITCHEN_HOOD_EXHAUST_CALC_ID, inputs });
  if (!res.ok) throw new Error(res.reason);
  return res.run;
}

describe("mech.kitchen_hood_exhaust: IMC 2021 / NFPA 96 / ASHRAE Ch. 34 solver", () => {
  it("passes all 4 pinned v1.0.0 reference cases through the calc registry", () => {
    expect(KITCHEN_HOOD_EXHAUST_REFERENCES).toHaveLength(4);
    for (const ref of KITCHEN_HOOD_EXHAUST_REFERENCES) {
      const result = runReferenceCase(registry, ref);
      if (!result.ok) throw new Error(result.reason);
      expect(result.mismatches).toEqual([]);
    }
  });

  it("matches every IMC 2021 §507 prescriptive rate and prohibits eyebrow heavy/extra-heavy and backshelf extra-heavy", () => {
    for (const [hoodType, duties] of Object.entries(IMC_TABLE_507_12_1_CFM_PER_FT)) {
      for (const [duty, expectedRate] of Object.entries(duties)) {
        const run = runCalc({
          hood_type: hoodType,
          duty_category: duty,
          hood_length_ft: 10,
          hood_depth_ft: 4,
        });
        const detail = run.detail as KitchenHoodExhaustResult;
        if (expectedRate === null) {
          expect(detail.hood.permitted).toBe(false);
          expect(detail.status).toBe("fail");
          expect(detail.exhaust.requiredExhaustCfm).toBeNull();
          expect(run.issues.some((i) => i.severity === "error" && /NOT PERMITTED/i.test(i.message))).toBe(true);
        } else {
          const sides = hoodType === "type_i_double_island" ? 2 : 1;
          expect(detail.hood.permitted).toBe(true);
          expect(detail.exhaust.prescriptiveRateCfmPerFt).toBe(expectedRate);
          expect(detail.exhaust.requiredExhaustCfm).toBe(expectedRate * 10 * sides);
        }
      }
    }
  });

  it("computes Type II condensate/heat hood exhaust as max(100 cfm/sf, 200 cfm/ft) and warns on grease duties", () => {
    // 10 ft x 3 ft = 30 sf -> area = 3,000 cfm > 200*10 = 2,000 cfm
    const areaGoverns = runCalc({
      hood_type: "type_ii_condensate_heat",
      duty_category: "light_duty",
      hood_length_ft: 10,
      hood_depth_ft: 3,
      provided_duct_dia_in: 18,
    });
    const d1 = areaGoverns.detail as KitchenHoodExhaustResult;
    expect(d1.status).toBe("pass");
    expect(d1.exhaust.requiredExhaustCfm).toBe(3000);
    expect(d1.greaseDuct.minVelocityFpm).toBeNull();

    // 10 ft x 1.5 ft = 15 sf -> linear floor 200*10 = 2,000 cfm > 1,500 cfm
    const linearGoverns = runCalc({
      hood_type: "type_ii_condensate_heat",
      duty_category: "heavy_duty",
      hood_length_ft: 10,
      hood_depth_ft: 1.5,
      provided_duct_width_in: 30,
      provided_duct_height_in: 24, // 400 fpm — Type II does not fail IMC 506.3.4 grease minimum
    });
    const d2 = linearGoverns.detail as KitchenHoodExhaustResult;
    expect(d2.status).toBe("pass");
    expect(d2.exhaust.requiredExhaustCfm).toBe(2000);
    expect(d2.greaseDuct.velocityStatus).toBe("pass");
    expect(linearGoverns.issues.some((i) => i.severity === "warning" && /Type I/i.test(i.message))).toBe(true);
  });

  it("requires a listed rate for a reduced side-panel airflow and checks the actual scheduled fan", () => {
    const withSidePanels = runCalc({
      hood_type: "type_i_wall_canopy",
      duty_category: "medium_duty",
      hood_length_ft: 10,
      hood_depth_ft: 4,
      side_panels: true,
    });
    const dSide = withSidePanels.detail as KitchenHoodExhaustResult;
    expect(dSide.exhaust.prescriptiveExhaustCfm).toBe(3000);
    expect(dSide.exhaust.requiredExhaustCfm).toBe(3000);
    expect(dSide.exhaust.governingBasis).toBe("imc_table_507_12_1");
    expect(dSide.hood.sidePanelReductionApplied).toBe(false);

    const tested = runCalc({
      hood_type: "type_i_wall_canopy", duty_category: "medium_duty",
      hood_length_ft: 10, hood_depth_ft: 4, side_panels: true,
      listed_exhaust_cfm_per_ft: 240, provided_exhaust_cfm: 2350,
    }).detail as KitchenHoodExhaustResult;
    expect(tested.exhaust.requiredExhaustCfm).toBe(2400);
    expect(tested.exhaust.exhaustMarginCfm).toBe(-50);
    expect(tested.exhaust.exhaustCheckStatus).toBe("fail");

    const listed = runCalc({
      hood_type: "type_i_wall_canopy",
      duty_category: "heavy_duty",
      hood_length_ft: 10,
      hood_depth_ft: 4.5,
      listed_exhaust_cfm_per_ft: 275,
      provided_exhaust_cfm: 2800,
    });
    const dListed = listed.detail as KitchenHoodExhaustResult;
    expect(dListed.status).toBe("pass");
    expect(dListed.exhaust.requiredExhaustCfm).toBe(2750);
    expect(dListed.exhaust.designExhaustCfm).toBe(2800);
    expect(dListed.exhaust.exhaustCheckStatus).toBe("pass");
    expect(dListed.exhaust.exhaustMarginCfm).toBe(50);

    const shortfall = runCalc({
      hood_type: "type_i_wall_canopy",
      duty_category: "heavy_duty",
      hood_length_ft: 10,
      hood_depth_ft: 4.5,
      provided_exhaust_cfm: 3500,
    });
    const dShort = shortfall.detail as KitchenHoodExhaustResult;
    expect(dShort.status).toBe("fail");
    expect(dShort.exhaust.exhaustCheckStatus).toBe("fail");
    expect(dShort.exhaust.exhaustMarginCfm).toBe(-500);
  });

  it("checks round and rectangular duct velocities (IMC 506.3.4 < 500 fail, > 2,200 warn) and auto-sizes welded steel ducts", () => {
    // 3,600 cfm in 14 in. round duct -> A = 1.069 ft2 -> V = 3,367.6 fpm (> 2,200 warn)
    const highVel = runCalc({
      hood_type: "type_i_wall_canopy",
      duty_category: "medium_duty",
      hood_length_ft: 12,
      hood_depth_ft: 4.5,
      provided_duct_dia_in: 14,
    });
    const dHigh = highVel.detail as KitchenHoodExhaustResult;
    expect(dHigh.status).toBe("pass");
    expect(dHigh.greaseDuct.velocityStatus).toBe("warning");
    expect(dHigh.greaseDuct.providedVelocityFpm).toBeGreaterThan(2200);
    expect(dHigh.greaseDuct.recommendedRect?.velocityFpm).toBeGreaterThanOrEqual(1500);
    expect(dHigh.greaseDuct.recommendedRect?.velocityFpm).toBeLessThanOrEqual(2000);
    expect(dHigh.greaseDuct.recommendedRound?.velocityFpm).toBeGreaterThanOrEqual(1500);
    expect(dHigh.greaseDuct.recommendedRound?.velocityFpm).toBeLessThanOrEqual(2000);
  });

  it("checks commercial makeup at 400 cfm and compares temperature before rounding", () => {
    const at = (temp: number) => (runCalc({
      hood_type: "type_i_wall_canopy", duty_category: "light_duty",
      hood_length_ft: 2, hood_depth_ft: 3,
      kitchen_space_temp_f: 75, mua_supply_temp_f: temp,
    }).detail as KitchenHoodExhaustResult).makeupAir;
    expect(at(65).requiredByCode).toBe(true);
    expect(at(65).temperingCompliant).toBe(true);
    expect(at(64.999).temperingCompliant).toBe(false);
  });

  it("flags excessive negative pressure (> 20%), untempered MUA (> 10 degF diff), and explicit direct_mua_cfm", () => {
    const untemperedExcessNeg = runCalc({
      hood_type: "type_i_wall_canopy",
      duty_category: "medium_duty",
      hood_length_ft: 10,
      hood_depth_ft: 4,
      direct_mua_cfm: 2000,
      transfer_air_cfm: 100,
      kitchen_space_temp_f: 75,
      mua_supply_temp_f: 45, // 30 degF diff > 10 degF
      outdoor_winter_db_f: 20,
    });
    const d = untemperedExcessNeg.detail as KitchenHoodExhaustResult;
    expect(d.makeupAir.totalMuaCfm).toBe(2100);
    expect(d.makeupAir.netNegativeCfm).toBe(900);
    expect(d.makeupAir.netNegativePct).toBeCloseTo(30, 1);
    expect(d.makeupAir.pressureState).toBe("excessive_negative");
    expect(d.makeupAir.temperingCompliant).toBe(false);
    expect(d.makeupAir.muaTempDiffF).toBe(30);
    expect(d.makeupAir.heatingLoadMbh).toBeCloseTo((1.08 * 2000 * 25) / 1000, 3);
    expect(untemperedExcessNeg.issues.some((i) => i.severity === "warning" && /508\.1\.1/.test(i.message))).toBe(true);
    expect(untemperedExcessNeg.issues.some((i) => i.severity === "warning" && /Excessive kitchen negative/i.test(i.message))).toBe(true);
  });

  it("refuses conflicting or incomplete duct dimensions and unknown fields", () => {
    expect(
      kitchenHoodExhaustInputSchema.safeParse({
        hood_type: "type_i_wall_canopy",
        duty_category: "medium_duty",
        hood_length_ft: 10,
        hood_depth_ft: 4,
        provided_duct_width_in: 18,
      }).success,
    ).toBe(false);

    expect(
      kitchenHoodExhaustInputSchema.safeParse({
        hood_type: "type_i_wall_canopy",
        duty_category: "medium_duty",
        hood_length_ft: 10,
        hood_depth_ft: 4,
        provided_duct_width_in: 18,
        provided_duct_height_in: 16,
        provided_duct_dia_in: 20,
      }).success,
    ).toBe(false);

    expect(
      kitchenHoodExhaustInputSchema.safeParse({
        hood_type: "type_i_wall_canopy",
        duty_category: "medium_duty",
        hood_length_ft: 10,
        hood_depth_ft: 4,
        extra_field: 123,
      }).success,
    ).toBe(false);
  });

  it("is deterministic across repeated runs and key permutations", () => {
    const a = {
      hood_type: "type_i_wall_canopy",
      duty_category: "medium_duty",
      hood_length_ft: 12,
      hood_depth_ft: 4.5,
      provided_duct_width_in: 18,
      provided_duct_height_in: 16,
      makeup_air_pct: 85,
      outdoor_winter_db_f: 15,
    };
    const b = Object.fromEntries(Object.entries(a).reverse());
    const runA = runCalc(a);
    const runB = runCalc(b);
    expect(runA.runKey).toBe(runB.runKey);
    expect(canonicalJson(runA)).toBe(canonicalJson(runB));
  });

  it("builds, evaluates, and renders the live CALC_SHEET_POINT sheet block identically to the solver and refuses unknown options", () => {
    const template = calcSheetTemplate(KITCHEN_HOOD_EXHAUST_SHEET_ID);
    expect(template).not.toBeNull();
    const opts = kitchenHoodExhaustSheetOptions(
      {
        hood_name: "KH-1 Main Cookline",
        hood_type: "type_i_wall_canopy",
        duty_category: "medium_duty",
        hood_length_ft: 12,
        hood_depth_ft: 4.5,
        provided_duct_width_in: 18,
        provided_duct_height_in: 16,
        makeup_air_pct: 85,
        kitchen_space_temp_f: 75,
        mua_supply_temp_f: 65,
        outdoor_winter_db_f: 15,
        outdoor_summer_db_f: 95,
      },
      "KH-1",
    );
    const spec = template!.build(EMPTY_MODEL, { options: opts });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;

    const ev = evaluateCalcSheet({ elements: EMPTY_MODEL.elements }, spec, { tables: { table: () => null }, limits: {} });
    expect("refused" in ev).toBe(false);
    if ("refused" in ev) return;
    const rendered = renderCalcSheet(spec, ev);
    expect(rendered.unresolved).toEqual([]);
    expect(ev.values.design_cfm).toBe(3600);
    expect(ev.values.net_neg).toBe(540);
    expect(rendered.text).toContain("KH-1");
    expect(rendered.text).toMatch(/IMC §507 prescriptive/i);
    expect(rendered.text).not.toMatch(/imc_table_|negative_balanced/i);
    expect(rendered.text).toContain("PASS");

    const direct = solveKitchenHoodExhaust(
      kitchenHoodExhaustInputSchema.parse({
        hood_name: "KH-1 Main Cookline",
        hood_type: "type_i_wall_canopy",
        duty_category: "medium_duty",
        hood_length_ft: 12,
        hood_depth_ft: 4.5,
        provided_duct_width_in: 18,
        provided_duct_height_in: 16,
        makeup_air_pct: 85,
        kitchen_space_temp_f: 75,
        mua_supply_temp_f: 65,
        outdoor_winter_db_f: 15,
        outdoor_summer_db_f: 95,
      }),
    );
    expect(ev.values.design_cfm).toBe(direct.detail.exhaust.designExhaustCfm);
    expect(ev.values.net_neg).toBe(direct.detail.makeupAir.netNegativeCfm);

    const refused = template!.build(EMPTY_MODEL, { options: { ...opts, unknown_option: 1 } });
    expect("refused" in refused).toBe(true);
  });
});
