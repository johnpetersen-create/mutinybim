// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Unit tests for `mech.plate_heat_exchanger` (AHRI 400 / ASHRAE Ch. 44)
 * thermal sizing engine, fluid property correlations,
 * Second-Law crossover guards, LMTD / epsilon-NTU mathematical identities,
 * compliance flags, and live `CALC_SHEET_POINT` block rendering.
 */
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  PLATE_HEAT_EXCHANGER_CALC_ID,
  PLATE_HEAT_EXCHANGER_REFERENCES,
  PLATE_HEAT_EXCHANGER_SHEET_ID,
  PLATE_HEAT_EXCHANGER_VERSION,
  fluidPropertiesAt,
  plateHeatExchangerCalc,
  plateHeatExchangerInputSchema,
  plateHeatExchangerSheetOptions,
  plateHeatExchangerSheetSpec,
  solvePlateHeatExchanger,
  type PlateHeatExchangerResult,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const EMPTY_MODEL: ModelState = {
  modelId: "plate-hx-unit-test",
  revision: asRevision(1),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

describe("mech.plate_heat_exchanger (AHRI 400 / ASHRAE Ch. 44)", () => {
  it("registers in builtinCalcRegistry at its pinned version", () => {
    const meta = registry.list().find((c) => c.id === PLATE_HEAT_EXCHANGER_CALC_ID);
    expect(meta).toBeDefined();
    expect(meta?.version).toBe(PLATE_HEAT_EXCHANGER_VERSION);
    expect(meta?.domain).toBe("mechanical");
    expect(meta?.needsModel).toBe(false);
  });

  it("passes all 4 hand-worked reference cases", () => {
    expect(PLATE_HEAT_EXCHANGER_REFERENCES).toHaveLength(4);
    for (const ref of PLATE_HEAT_EXCHANGER_REFERENCES) {
      const check = runReferenceCase(registry, ref);
      expect(check.ok).toBe(true);
      if (check.ok) expect(check.mismatches).toEqual([]);
    }
  });

  it("satisfies exact UA = C_min * NTU = Q / LMTD identity for both asymmetric and balanced flows", () => {
    const asymmetric = solvePlateHeatExchanger(
      plateHeatExchangerInputSchema.parse({
        application: "hydronic_isolation",
        duty_mbh: 1200,
        hot_fluid: "water",
        hot_entering_temp_f: 180,
        hot_leaving_temp_f: 150,
        cold_fluid: "propylene_glycol",
        cold_glycol_pct: 30,
        cold_entering_temp_f: 110,
        cold_leaving_temp_f: 135,
      }),
    ).detail as PlateHeatExchangerResult;

    expect(asymmetric.thermal.lmtdUsedLimit).toBe(false);
    expect(asymmetric.thermal.ntuUsedBalancedLimit).toBe(false);
    expect(Math.abs(asymmetric.thermal.cMinBtuhF * asymmetric.thermal.ntu - asymmetric.thermal.requiredUaBtuhF)).toBeLessThan(1e-3);

    const balanced = solvePlateHeatExchanger(
      plateHeatExchangerInputSchema.parse({
        application: "custom",
        duty_mbh: 1000,
        hot_entering_temp_f: 100,
        hot_leaving_temp_f: 80,
        cold_entering_temp_f: 70,
        cold_leaving_temp_f: 90,
      }),
    ).detail as PlateHeatExchangerResult;

    expect(balanced.thermal.lmtdUsedLimit).toBe(true);
    expect(balanced.thermal.ntuUsedBalancedLimit).toBe(true);
    expect(balanced.thermal.lmtdF).toBeCloseTo(10.0, 6);
    expect(balanced.thermal.ntu).toBeCloseTo(2.0, 6);
    expect(Math.abs(balanced.thermal.cMinBtuhF * balanced.thermal.ntu - balanced.thermal.requiredUaBtuhF)).toBeLessThan(1e-3);
  });

  it("solves missing leaving temperatures when duty and flows are supplied, and solves duty from one complete side", () => {
    const byFlows = registry.run({
      calc: PLATE_HEAT_EXCHANGER_CALC_ID,
      inputs: {
        application: "hydronic_isolation",
        duty_mbh: 1000,
        hot_entering_temp_f: 140,
        hot_gpm: 100,
        cold_entering_temp_f: 90,
        cold_gpm: 120,
      },
    });
    expect(byFlows.ok).toBe(true);
    if (!byFlows.ok) throw new Error(byFlows.reason);
    const d1 = byFlows.run.detail as PlateHeatExchangerResult;
    expect(d1.hot.leavingTempF).toBeLessThan(121);
    expect(d1.hot.leavingTempF).toBeGreaterThan(119);
    expect(d1.cold.leavingTempF).toBeGreaterThan(106);
    expect(d1.cold.leavingTempF).toBeLessThan(108);

    const byHotSide = registry.run({
      calc: PLATE_HEAT_EXCHANGER_CALC_ID,
      inputs: {
        hot_entering_temp_f: 160,
        hot_leaving_temp_f: 130,
        hot_gpm: 80,
        cold_entering_temp_f: 100,
        cold_leaving_temp_f: 125,
      },
    });
    expect(byHotSide.ok).toBe(true);
    if (!byHotSide.ok) throw new Error(byHotSide.reason);
    const d2 = byHotSide.run.detail as PlateHeatExchangerResult;
    expect(d2.dutyMbh).toBeGreaterThan(1150);
    expect(d2.dutyMbh).toBeLessThan(1210);
    expect(d2.cold.gpm).toBeGreaterThan(90);
  });

  it("derates cp, raises SG, and elevates viscosity for ethylene and propylene glycol", () => {
    const water = fluidPropertiesAt("water", 0, 100);
    const eg40 = fluidPropertiesAt("ethylene_glycol", 40, 100);
    const pg40 = fluidPropertiesAt("propylene_glycol", 40, 100);

    expect(eg40.specificHeat).toBeLessThan(water.specificHeat);
    expect(pg40.specificHeat).toBeLessThan(water.specificHeat);
    expect(eg40.specificGravity).toBeGreaterThan(water.specificGravity);
    expect(pg40.specificGravity).toBeGreaterThan(water.specificGravity);
    expect(eg40.viscosityCp).toBeGreaterThan(water.viscosityCp * 2);
    expect(pg40.viscosityCp).toBeGreaterThan(eg40.viscosityCp);
  });

  it("refuses Second-Law temperature crossovers (direct and solved) and mismatched energy balances", () => {
    // T_h,in <= T_c,in
    const r1 = registry.run({
      calc: PLATE_HEAT_EXCHANGER_CALC_ID,
      inputs: { duty_mbh: 500, hot_entering_temp_f: 50, hot_leaving_temp_f: 45, cold_entering_temp_f: 55, cold_leaving_temp_f: 60 },
    });
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.reason).toContain("Second-Law");

    // T_h,out <= T_c,in crossover
    const r2 = registry.run({
      calc: PLATE_HEAT_EXCHANGER_CALC_ID,
      inputs: { duty_mbh: 500, hot_entering_temp_f: 60, hot_leaving_temp_f: 42, cold_entering_temp_f: 44, cold_leaving_temp_f: 54 },
    });
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.reason).toContain("crossover");

    // T_c,out >= T_h,in crossover
    const r3 = registry.run({
      calc: PLATE_HEAT_EXCHANGER_CALC_ID,
      inputs: { duty_mbh: 500, hot_entering_temp_f: 60, hot_leaving_temp_f: 50, cold_entering_temp_f: 45, cold_leaving_temp_f: 62 },
    });
    expect(r3.ok).toBe(false);
    if (!r3.ok) expect(r3.reason).toContain("crossover");

    // Solved leaving temp crossover (too little flow for duty)
    const r4 = registry.run({
      calc: PLATE_HEAT_EXCHANGER_CALC_ID,
      inputs: { duty_mbh: 1000, hot_entering_temp_f: 60, hot_gpm: 50, cold_entering_temp_f: 45, cold_gpm: 200 },
    });
    expect(r4.ok).toBe(false);
    if (!r4.ok) expect(r4.reason).toContain("crossover");

    // Water with glycol_pct > 0
    const r5 = registry.run({
      calc: PLATE_HEAT_EXCHANGER_CALC_ID,
      inputs: { duty_mbh: 500, hot_fluid: "water", hot_glycol_pct: 30, hot_entering_temp_f: 120, hot_leaving_temp_f: 100, cold_entering_temp_f: 80, cold_leaving_temp_f: 100 },
    });
    expect(r5.ok).toBe(false);
  });

  it("flags waterside economizer approach > 3.0 degF and undersized port nozzle velocity > 15 fps", () => {
    const wideApproach = registry.run({
      calc: PLATE_HEAT_EXCHANGER_CALC_ID,
      inputs: {
        application: "waterside_economizer",
        duty_tons: 200,
        hot_entering_temp_f: 56,
        hot_leaving_temp_f: 46,
        cold_entering_temp_f: 41,
        cold_leaving_temp_f: 51,
        hot_nozzle_in: 3, // ~400 GPM through 3" ID 3.068" -> ~17.3 fps > 15 fps
      },
    });
    expect(wideApproach.ok).toBe(true);
    if (!wideApproach.ok) throw new Error(wideApproach.reason);
    const d = wideApproach.run.detail as PlateHeatExchangerResult;
    expect(d.compliance.approachOk).toBe(false);
    expect(d.compliance.nozzleVelocityOk).toBe(false);
    expect(d.compliance.overallPass).toBe(false);
  });

  describe("which end the approach limit is tested at", () => {
    const solve = (inputs: Record<string, unknown>) => solvePlateHeatExchanger(plateHeatExchangerInputSchema.parse({ duty_tons: 500, ...inputs }));
    const temps = (hotIn: number, hotOut: number, coldIn: number, coldOut: number) => ({
      hot_entering_temp_f: hotIn,
      hot_leaving_temp_f: hotOut,
      cold_entering_temp_f: coldIn,
      cold_leaving_temp_f: coldOut,
    });
    const economizer = (hotIn: number, hotOut: number, coldIn: number, coldOut: number, more: Record<string, unknown> = {}) =>
      solve({ application: "waterside_economizer", ...temps(hotIn, hotOut, coldIn, coldOut), ...more });
    const approachIssues = (out: ReturnType<typeof solve>) => out.issues.filter((i) => /approach/i.test(i.message)).map((i) => i.message);

    it("fails an economizer whose cold end is 8 degF apart, however close its hot end is", () => {
      const out = economizer(60, 50, 42, 58);
      expect(out.detail.thermal).toMatchObject({ terminalDtHotEndF: 2, terminalDtColdEndF: 8, closestApproachF: 2, limitedApproachEnd: "cold_end", limitedApproachF: 8 });
      expect(out.detail.compliance).toMatchObject({ minApproachOk: true, maxApproachOk: false, approachOk: false, overallPass: false });
      expect(approachIssues(out)).toEqual([
        "Cold-end approach (chilled water leaving at 50.0 °F minus tower water entering at 42.0 °F = 8.00 °F) exceeds maximum allowable approach (3.0 °F) for waterside_economizer.",
      ]);
    });

    it("passes an economizer whose cold end is close, with an even or a wide hot end", () => {
      for (const out of [economizer(56, 44, 42, 54), economizer(60, 45, 42, 52), economizer(60, 44.5, 42, 52)]) {
        expect(out.detail.compliance).toMatchObject({ approachOk: true, overallPass: true });
        expect(approachIssues(out)).toEqual([]);
      }
    });

    it("tests the cold end when the leaving temperature is solved from the flow, and against a stated limit", () => {
      const solved = solve({ application: "waterside_economizer", hot_entering_temp_f: 60, hot_gpm: 1200, cold_entering_temp_f: 42, cold_leaving_temp_f: 58 });
      expect(solved.detail.hot.leavingTempF).toBeCloseTo(50, 1);
      expect(solved.detail.compliance.approachOk).toBe(false);
      expect(economizer(60, 50, 42, 58, { max_approach_f: 8 }).detail.compliance.approachOk).toBe(true);
      expect(economizer(60, 50, 42, 58, { max_approach_f: 7.9 }).detail.compliance.approachOk).toBe(false);
    });

    it("keeps the 1 degF minimum on whichever end is closer, and reports both problems at once", () => {
      const tightHotEnd = economizer(56, 44, 42, 55.5);
      expect(tightHotEnd.detail.compliance).toMatchObject({ minApproachOk: false, maxApproachOk: true, approachOk: false });
      expect(approachIssues(tightHotEnd)).toHaveLength(1);
      expect(economizer(56, 42.5, 42, 54).detail.compliance).toMatchObject({ minApproachOk: false, maxApproachOk: true, approachOk: false });
      const both = economizer(60, 50, 42, 59.5);
      expect(both.detail.compliance).toMatchObject({ minApproachOk: false, maxApproachOk: false });
      expect(approachIssues(both)).toHaveLength(2);
    });

    it("still tests the closest end for every other application, and only against a stated limit", () => {
      for (const application of ["hydronic_isolation", "district_energy", "domestic_hot_water", "custom"]) {
        const unlimited = solve({ application, ...temps(60, 50, 42, 58) });
        expect(unlimited.detail.thermal).toMatchObject({ limitedApproachEnd: "closest_end", limitedApproachF: 2, maxApproachF: null });
        expect(unlimited.detail.compliance.approachOk).toBe(true);
        expect(solve({ application, ...temps(60, 50, 42, 58), max_approach_f: 3 }).detail.compliance.approachOk).toBe(true);
        const over = solve({ application, ...temps(60, 50, 42, 55), max_approach_f: 3 });
        expect(over.detail.compliance.approachOk).toBe(false);
        expect(approachIssues(over)).toEqual([`Closest approach temperature (5.00 °F) exceeds maximum allowable approach (3.0 °F) for ${application}.`]);
      }
    });

    it("shows the cold end and its limit on the sheet, and doesn't cite ASHRAE 90.1 for it", () => {
      const sheet = (inputs: Record<string, unknown>) => {
        const spec = plateHeatExchangerSheetSpec({ options: { duty_tons: 500, ...inputs } }, EMPTY_MODEL);
        if ("refused" in spec) throw new Error(spec.refused);
        const row = spec.sections?.flatMap((s) => s.rows).find((r) => r[0] === "Approach Temperature");
        return { row, inputs: new Map(spec.inputs.map((i) => [i.key, i.basis])), text: JSON.stringify(spec) };
      };
      const wide = sheet({ application: "waterside_economizer", ...temps(60, 50, 42, 58) });
      expect(wide.row).toEqual(["Approach Temperature", "FAIL", "Cold end 8 degF vs <= 3 degF limit; closest end 2 degF (>= 1 degF min)"]);
      expect(wide.inputs.get("closest_approach_f")).toBe("Minimum practical >= 1 degF (PASS)");
      expect(wide.inputs.get("cold_end_approach_f")).toBe("Limit <= 3 degF (FAIL)");
      const other = sheet({ application: "custom", ...temps(60, 50, 42, 58), max_approach_f: 3 });
      expect(other.row).toEqual(["Approach Temperature", "PASS", "Closest approach 2 degF vs <= 3 degF limit"]);
      expect(other.inputs.get("closest_approach_f")).toBe("Limit <= 3 degF (PASS)");
      expect(other.inputs.has("cold_end_approach_f")).toBe(false);

      const out = economizer(60, 50, 42, 58);
      const approach = [...out.values.filter((v) => v.key.includes("approach")), ...out.issues.filter((i) => /approach/i.test(i.message))];
      expect(approach).toHaveLength(3);
      for (const item of approach) for (const c of item.cite ?? []) expect(c.code).not.toContain("90.1");
    });
  });

  it("keeps 25 ft as a default head loss limit the caller can change, and cites no code clause for it", () => {
    const inputs = { application: "waterside_economizer", duty_tons: 500, hot_entering_temp_f: 56, hot_leaving_temp_f: 44, cold_entering_temp_f: 42, cold_leaving_temp_f: 54 };
    const solve = (more: Record<string, unknown> = {}) => solvePlateHeatExchanger(plateHeatExchangerInputSchema.parse({ ...inputs, ...more }));
    expect(solve().detail.limits.maxHeadLossFt).toBe(25);
    const loss = solve().detail.hot.totalHeadLossFt;
    expect(solve({ max_head_loss_ft: loss * 2 }).detail.compliance.headLossOk).toBe(true);
    const over = solve({ max_head_loss_ft: loss / 2 });
    expect(over.detail.compliance.headLossOk).toBe(false);
    expect(over.issues.some((i) => /hydraulic head loss/.test(i.message))).toBe(true);
    const sheet = plateHeatExchangerSheetSpec({ options: inputs }, EMPTY_MODEL);
    for (const text of [JSON.stringify(over), JSON.stringify(sheet), plateHeatExchangerCalc.info.summary]) expect(text).not.toContain("90.1");
  });

  it("renders a clean pipe-free live CALC_SHEET_POINT block matching calc outputs", () => {
    const registered = calcSheetTemplate(PLATE_HEAT_EXCHANGER_SHEET_ID);
    expect(registered).not.toBeNull();
    expect(registered?.discipline).toBe("mechanical");

    const inputs = plateHeatExchangerInputSchema.parse(PLATE_HEAT_EXCHANGER_REFERENCES[0]!.inputs);
    const opts = plateHeatExchangerSheetOptions(inputs);
    const spec = plateHeatExchangerSheetSpec({ options: opts }, EMPTY_MODEL);
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) throw new Error(spec.refused);

    const evaluated = evaluateCalcSheet(
      { elements: EMPTY_MODEL.elements },
      spec,
      { tables: { table: () => null }, limits: {} },
    );
    expect("refused" in evaluated).toBe(false);
    if ("refused" in evaluated) throw new Error(evaluated.refused);

    const rendered = renderCalcSheet(spec, evaluated);
    expect(spec.title).toContain("HX-1");
    expect(spec.sections?.length).toBe(3);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("HX-1");

    // Every table cell must be pipe-free and have zero unresolved template tokens.
    for (const sec of spec.sections ?? []) {
      for (const h of sec.headers) {
        expect(h).not.toContain("|");
        expect(h).not.toContain("\n");
      }
      for (const row of sec.rows) {
        for (const cell of row) {
          expect(cell).not.toContain("|");
          expect(cell).not.toMatch(/\{[a-z_]+\}/);
        }
      }
    }
    expect(rendered.text).not.toMatch(/\{[a-z_]+\}/);

    // Unknown option refusal
    const bad = plateHeatExchangerSheetSpec(
      { options: { ...opts, unknown_opt: 123 } },
      EMPTY_MODEL,
    );
    expect("refused" in bad).toBe(true);
  });

  it("emits strictly alphabetical snake_case value keys with zero digits", () => {
    const out = solvePlateHeatExchanger(plateHeatExchangerInputSchema.parse(PLATE_HEAT_EXCHANGER_REFERENCES[0]!.inputs));
    for (const v of out.values) {
      expect(v.key).toMatch(/^[a-z]+(_[a-z]+)*$/);
    }
  });
});
