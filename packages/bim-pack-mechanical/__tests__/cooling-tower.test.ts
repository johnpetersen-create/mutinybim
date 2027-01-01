// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Unit and reference-case verification for `mech.cooling_tower_sizing` (v1.0.0)
 * and its live calculation sheet template (`COOLING_TOWER_SHEET` on
 * `CALC_SHEET_POINT`): ASHRAE Handbook—HVAC Systems & Equipment Ch. 40,
 * CTI STD-201, and ASHRAE 90.1-2022 §6.5.5.3 / Table 6.8.1-7.
 */
import { builtinCalcRegistry, compareReferenceCase, referenceMismatchWords } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { evaluateCalcSheet, renderCalcSheet, calcSheetTemplate } from "@permitzip/bim-kernel/calc-sheets";
import {
  ASHRAE_90_1_MIN_GPM_PER_HP,
  COOLING_TOWER_CALC_ID,
  COOLING_TOWER_REFERENCES,
  COOLING_TOWER_SHEET_ID,
  coolingTowerInputsFromOptions,
  coolingTowerSheetOptions,
  coolingTowerSheetSpec,
  type CoolingTowerSizingDetail,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

describe("mech.cooling_tower_sizing — hand-worked reference cases", () => {
  it("pins 4 reference cases to version 1.0.0 including an edge case", () => {
    expect(COOLING_TOWER_REFERENCES).toHaveLength(4);
    expect(COOLING_TOWER_REFERENCES.every((r) => r.version === "1.0.0")).toBe(true);
    expect(COOLING_TOWER_REFERENCES.some((r) => r.edge === true)).toBe(true);
  });

  it.each(COOLING_TOWER_REFERENCES.map((c) => [c.label, c] as const))("%s", (_label, refCase) => {
    const res = registry.run({ calc: COOLING_TOWER_CALC_ID, inputs: refCase.inputs });
    if (!res.ok) throw new Error(res.reason);
    const mismatches = compareReferenceCase(refCase, res.run.values);
    expect(referenceMismatchWords(refCase, mismatches)).toBe("");
    for (const v of res.run.values) {
      expect([v.key, v.cite.length > 0]).toEqual([v.key, true]);
    }
  });
});

describe("mech.cooling_tower_sizing — thermal modes, water chemistry, ASHRAE 90.1 & basin checks", () => {
  it("supports direct heat_rejection_btuh and verifies caller-supplied flow_gpm consistency", () => {
    const match = registry.run({
      calc: COOLING_TOWER_CALC_ID,
      inputs: {
        heat_rejection_btuh: 6_000_000,
        ewt_f: 95,
        lwt_f: 85,
        wet_bulb_f: 78,
        flow_gpm: 1200,
      },
    });
    if (!match.ok) throw new Error(match.reason);
    const d1 = match.run.detail as CoolingTowerSizingDetail;
    expect(d1.thermalFlowGpm).toBe(1200);
    expect(d1.designFlowGpm).toBe(1200);
    expect(d1.flowDeviationPct).toBe(0);
    expect(match.run.issues.filter((i) => i.severity === "warning")).toEqual([]);

    const mismatch = registry.run({
      calc: COOLING_TOWER_CALC_ID,
      inputs: {
        heat_rejection_btuh: 6_000_000,
        ewt_f: 95,
        lwt_f: 85,
        wet_bulb_f: 78,
        flow_gpm: 1350,
      },
    });
    if (!mismatch.ok) throw new Error(mismatch.reason);
    const d2 = mismatch.run.detail as CoolingTowerSizingDetail;
    expect(d2.thermalFlowGpm).toBe(1200);
    expect(d2.designFlowGpm).toBe(1350);
    expect(d2.flowDeviationPct).toBe(12.5);
    expect(mismatch.run.issues.some((i) => i.severity === "warning" && i.message.includes("differs by"))).toBe(true);
  });

  it("checks ASHRAE 90.1-2022 Table 6.8.1-7 thresholds for open_axial, open_centrifugal, and closed_axial", () => {
    expect(ASHRAE_90_1_MIN_GPM_PER_HP).toEqual({
      open_axial: 40.2,
      open_centrifugal: 20.0,
      closed_axial: 16.1,
    });

    const centPass = registry.run({
      calc: COOLING_TOWER_CALC_ID,
      inputs: { chiller_tons: 400, ewt_f: 95, lwt_f: 85, wet_bulb_f: 78, tower_type: "open_centrifugal", fan_hp_total: 60 },
    });
    if (!centPass.ok) throw new Error(centPass.reason);
    expect((centPass.run.detail as CoolingTowerSizingDetail).fanGpmPerHp).toBe(20);
    expect((centPass.run.detail as CoolingTowerSizingDetail).fanPowerPass).toBe(true);

    const centFail = registry.run({
      calc: COOLING_TOWER_CALC_ID,
      inputs: { chiller_tons: 400, ewt_f: 95, lwt_f: 85, wet_bulb_f: 78, tower_type: "open_centrifugal", fan_hp_total: 65 },
    });
    if (!centFail.ok) throw new Error(centFail.reason);
    expect((centFail.run.detail as CoolingTowerSizingDetail).fanPowerPass).toBe(false);
    expect((centFail.run.detail as CoolingTowerSizingDetail).passes).toBe(false);
    expect(centFail.run.issues.some((i) => i.severity === "error" && i.message.includes("20 gpm/hp"))).toBe(true);
  });

  it("fails water chemistry check when operating COC exceeds max_basin_tds_ppm / makeup_tds_ppm", () => {
    const res = registry.run({
      calc: COOLING_TOWER_CALC_ID,
      inputs: {
        chiller_tons: 300,
        ewt_f: 95,
        lwt_f: 85,
        wet_bulb_f: 78,
        cycles_of_concentration: 6.0,
        makeup_tds_ppm: 400,
        max_basin_tds_ppm: 1800,
      },
    });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as CoolingTowerSizingDetail;
    expect(d.maxTdsCoc).toBe(4.5);
    expect(d.basinTdsPpm).toBe(2400);
    expect(d.waterChemistryPass).toBe(false);
    expect(d.passes).toBe(false);
    expect(res.run.issues.some((i) => i.severity === "error" && i.message.includes("basin TDS"))).toBe(true);
  });

  it("checks cold-water basin draindown capacity (PASS, FAIL, and sizing-only when basin_volume_gal omitted)", () => {
    const sizingOnly = registry.run({
      calc: COOLING_TOWER_CALC_ID,
      inputs: { chiller_tons: 200, ewt_f: 95, lwt_f: 85, wet_bulb_f: 78, piping_draindown_gal: 400 },
    });
    if (!sizingOnly.ok) throw new Error(sizingOnly.reason);
    const dSizing = sizingOnly.run.detail as CoolingTowerSizingDetail;
    expect(dSizing.basinOperatingReserveGal).toBe(600);
    expect(dSizing.requiredBasinVolumeGal).toBe(1000);
    expect(dSizing.basinPass).toBeNull();
    expect(dSizing.passes).toBe(true);

    const basinFail = registry.run({
      calc: COOLING_TOWER_CALC_ID,
      inputs: { chiller_tons: 200, ewt_f: 95, lwt_f: 85, wet_bulb_f: 78, piping_draindown_gal: 400, basin_volume_gal: 850 },
    });
    if (!basinFail.ok) throw new Error(basinFail.reason);
    const dFail = basinFail.run.detail as CoolingTowerSizingDetail;
    expect(dFail.basinPass).toBe(false);
    expect(dFail.basinMarginGal).toBe(-150);
    expect(dFail.passes).toBe(false);
    expect(basinFail.run.issues.some((i) => i.severity === "error" && i.message.includes("basin volume"))).toBe(true);
  });

  it("warns on tight approach (< 5 °F) and drift-limited cycles without failing sizing", () => {
    const res = registry.run({
      calc: COOLING_TOWER_CALC_ID,
      inputs: {
        heat_rejection_btuh: 3_000_000,
        ewt_f: 90,
        lwt_f: 82,
        wet_bulb_f: 78,
        drift_rate_pct: 0.2,
        cycles_of_concentration: 6.0,
      },
    });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as CoolingTowerSizingDetail;
    expect(d.approachF).toBe(4);
    expect(d.driftLimited).toBe(true);
    expect(d.blowdownGpm).toBe(0);
    expect(d.effectiveCoc).toBeCloseTo(4.4, 2);
    expect(res.run.issues.some((i) => i.severity === "warning" && i.message.includes("Tight cooling tower approach"))).toBe(true);
    expect(res.run.issues.some((i) => i.severity === "warning" && i.message.includes("Drift loss"))).toBe(true);
  });
});

describe("mech.cooling_tower_sizing — fail-closed input validation", () => {
  const invalidCases: readonly [string, Record<string, unknown>][] = [
    ["no thermal capacity input", { ewt_f: 95, lwt_f: 85, wet_bulb_f: 78 }],
    ["multiple capacity inputs", { chiller_tons: 500, heat_rejection_btuh: 7_500_000, ewt_f: 95, lwt_f: 85, wet_bulb_f: 78 }],
    ["heat_rejection_btuh_per_ton without chiller_tons", { heat_rejection_btuh: 7_500_000, heat_rejection_btuh_per_ton: 15_000, ewt_f: 95, lwt_f: 85, wet_bulb_f: 78 }],
    ["non-positive chiller_tons", { chiller_tons: 0, ewt_f: 95, lwt_f: 85, wet_bulb_f: 78 }],
    ["ewt_f <= lwt_f (zero range)", { chiller_tons: 500, ewt_f: 85, lwt_f: 85, wet_bulb_f: 78 }],
    ["ewt_f < lwt_f (negative range)", { chiller_tons: 500, ewt_f: 82, lwt_f: 85, wet_bulb_f: 78 }],
    ["lwt_f <= wet_bulb_f (zero approach)", { chiller_tons: 500, ewt_f: 95, lwt_f: 78, wet_bulb_f: 78 }],
    ["lwt_f < wet_bulb_f (negative approach)", { chiller_tons: 500, ewt_f: 95, lwt_f: 76, wet_bulb_f: 78 }],
    ["cycles_of_concentration <= 1.0", { chiller_tons: 500, ewt_f: 95, lwt_f: 85, wet_bulb_f: 78, cycles_of_concentration: 1.0 }],
    ["negative drift_rate_pct", { chiller_tons: 500, ewt_f: 95, lwt_f: 85, wet_bulb_f: 78, drift_rate_pct: -0.01 }],
    ["non-positive fan_hp_total", { chiller_tons: 500, ewt_f: 95, lwt_f: 85, wet_bulb_f: 78, fan_hp_total: 0 }],
    ["cells < 1", { chiller_tons: 500, ewt_f: 95, lwt_f: 85, wet_bulb_f: 78, cells: 0 }],
    ["evap_latent_fraction below 0.65", { chiller_tons: 500, ewt_f: 95, lwt_f: 85, wet_bulb_f: 78, evap_latent_fraction: 0.6 }],
    ["evap_latent_fraction above 1.0", { chiller_tons: 500, ewt_f: 95, lwt_f: 85, wet_bulb_f: 78, evap_latent_fraction: 1.05 }],
    ["unpaired makeup_tds_ppm", { chiller_tons: 500, ewt_f: 95, lwt_f: 85, wet_bulb_f: 78, makeup_tds_ppm: 300 }],
    ["max_basin_tds_ppm <= makeup_tds_ppm", { chiller_tons: 500, ewt_f: 95, lwt_f: 85, wet_bulb_f: 78, makeup_tds_ppm: 500, max_basin_tds_ppm: 500 }],
    ["unknown extra key", { chiller_tons: 500, ewt_f: 95, lwt_f: 85, wet_bulb_f: 78, bogus_field: 1 }],
  ];

  it.each(invalidCases)("refuses %s", (_label, inputs) => {
    const res = registry.run({ calc: COOLING_TOWER_CALC_ID, inputs });
    expect(res.ok).toBe(false);
  });
});

describe("mech.cooling_tower_sizing — live calc sheet block (CALC_SHEET_POINT)", () => {
  it("is registered on CALC_SHEET_POINT, agrees with ctx.calc, and renders cleanly without stray pipe characters", () => {
    const row = calcSheetTemplate(COOLING_TOWER_SHEET_ID);
    expect(row?.discipline).toBe("mechanical");

    const inputs = {
      chiller_tons: 500,
      ewt_f: 95,
      lwt_f: 85,
      wet_bulb_f: 78,
      cells: 2,
      redundancy: "n_plus_1" as const,
      cycles_of_concentration: 5.0,
      makeup_tds_ppm: 250,
      max_basin_tds_ppm: 1500,
      tower_type: "open_axial" as const,
      fan_hp_total: 30,
      piping_draindown_gal: 600,
      basin_volume_gal: 2500,
    };

    const opts = coolingTowerSheetOptions(inputs, "CT-1 | Plant");
    const spec = coolingTowerSheetSpec({ options: opts });
    if ("refused" in spec) throw new Error(spec.refused);

    const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);

    expect(ev.values.range_f).toBeCloseTo(10, 4);
    expect(ev.values.approach_f).toBeCloseTo(7, 4);
    expect(ev.values.thermal_flow_gpm).toBeCloseTo(1500, 3);
    expect(ev.values.evaporation_gpm).toBeCloseTo(12.75, 4);
    expect(ev.values.drift_gpm).toBeCloseTo(0.075, 4);
    expect(ev.values.makeup_gpm).toBeCloseTo(15.9375, 4);

    const rendered = renderCalcSheet(spec, ev);
    expect(rendered.text).toContain("CT-1 / PLANT");
    expect(rendered.text).toContain("Total make-up (M)");
    expect(rendered.text).toContain("ASHRAE 90.1-2022 Sec. 6.5.5.3, Table 6.8.1-7");
    expect(rendered.text).toContain("PASS");

    // Verify every table row in sections has exact column count (no stray `|` splitting cells).
    for (const sec of spec.sections ?? []) {
      const expectedCols = sec.headers.length;
      for (const r of sec.rows) {
        expect(r).toHaveLength(expectedCols);
        for (const cell of r) expect(cell).not.toContain("|");
      }
    }
  });

  it("refuses unknown sheet options cleanly", () => {
    expect(coolingTowerInputsFromOptions({ chiller_tons: 500, ewt_f: 95, lwt_f: 85, wet_bulb_f: 78, unknownKey: 1 })).toEqual({
      refused: expect.stringContaining("unknownKey"),
    });
  });
});
