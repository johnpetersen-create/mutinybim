/**
 * @jest-environment node
 *
 * Tests for `mech.data_center_cooling` (ASHRAE TC 9.9 / ASHRAE 90.4 / Uptime
 * Institute data center thermal envelope, CRAC/CRAH sizing, containment airflow,
 * and partial design PUE), its 4 hand-worked reference cases, and its live
 * calculation sheet block.
 */
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  ASHRAE_TC99_ENVELOPES,
  DATA_CENTER_COOLING_CALC_ID,
  DATA_CENTER_COOLING_REFERENCES,
  DATA_CENTER_COOLING_SHEET,
  DATA_CENTER_COOLING_SHEET_ID,
  DATA_CENTER_COOLING_VERSION,
  dataCenterCoolingCalc,
  dataCenterCoolingInputSchema,
  dataCenterCoolingInputsFromOptions,
  dataCenterCoolingSheetOptions,
  dataCenterCoolingSheetSpec,
  solveDataCenterCooling,
  type DataCenterCoolingInput,
  type DataCenterCoolingResult,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const EMPTY_MODEL: ModelState = {
  modelId: "dc-test",
  revision: 0 as ModelState["revision"],
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

function runCalc(inputs: unknown) {
  return registry.run({ calc: DATA_CENTER_COOLING_CALC_ID, inputs });
}

describe("mech.data_center_cooling (ASHRAE TC 9.9 / ASHRAE 90.4 / Uptime redundancy)", () => {
  it("registers pinned version 1.0.0 with 4 hand-worked reference cases including an edge case", () => {
    const reg = registry.get(DATA_CENTER_COOLING_CALC_ID);
    expect(reg).toBeDefined();
    expect(reg?.info.id).toBe(DATA_CENTER_COOLING_CALC_ID);
    expect(reg?.info.version).toBe(DATA_CENTER_COOLING_VERSION);
    expect(reg?.info.domain).toBe("mechanical");
    expect(reg?.info.needsModel).toBe(false);
    expect(DATA_CENTER_COOLING_REFERENCES).toHaveLength(4);
    expect(DATA_CENTER_COOLING_REFERENCES.every((r) => r.version === "1.0.0")).toBe(true);
    expect(DATA_CENTER_COOLING_REFERENCES.some((r) => r.edge === true)).toBe(true);
  });

  it("passes all 4 hand-worked reference cases through runReferenceCase", () => {
    for (const ref of DATA_CENTER_COOLING_REFERENCES) {
      const check = runReferenceCase(registry, ref);
      expect(check.ok).toBe(true);
      if (check.ok) expect(check.mismatches).toEqual([]);
    }
  });

  it("keeps all CalcValue keys strictly alphabetical snake_case with zero digits", () => {
    const parsed = dataCenterCoolingInputSchema.parse(dataCenterCoolingCalc.info.example);
    const out = solveDataCenterCooling(parsed);
    for (const v of out.values) {
      expect(v.key).toMatch(/^[a-z_]+$/);
    }
  });

  it("verifies ASHRAE TC 9.9 recommended vs allowable A1-A4 envelopes and dew-point inputs", () => {
    // 85 degF / 40% RH is outside Recommended (80.6 max) but inside A1 Allowable (89.6 max, DP 58.6 <= 62.6)
    const a1Res = runCalc({
      it_load_kw: 250,
      thermal_class: "A1",
      supply_air_temp_f: 85,
      supply_rh_pct: 40,
      unit_sensible_kw: 150,
    });
    expect(a1Res.ok).toBe(true);
    if (!a1Res.ok) return;
    const a1Detail = a1Res.run.detail as DataCenterCoolingResult;
    expect(a1Detail.checks.recommendedEnvelopeOk).toBe(false);
    expect(a1Detail.checks.allowableEnvelopeOk).toBe(true);
    expect(a1Detail.checks.thermalEnvelopeOk).toBe(true);
    expect(a1Detail.overallPass).toBe(true);
    expect(a1Res.run.issues.some((i) => i.severity === "warning" && i.message.includes("Recommended"))).toBe(true);

    // Dew-point-only input resolves RH cleanly
    const dpOnly = dataCenterCoolingInputSchema.parse({
      it_load_kw: 250,
      supply_air_temp_f: 72,
      supply_dewpoint_f: 50,
      unit_sensible_tons: 40,
    });
    const dpRes = solveDataCenterCooling(dpOnly);
    expect(dpRes.detail.thermalEnvelope.supplyDewPointF).toBeCloseTo(50, 2);
    expect(dpRes.detail.thermalEnvelope.supplyRhPct).toBeGreaterThan(44);
    expect(dpRes.detail.thermalEnvelope.supplyRhPct).toBeLessThan(48);
    expect(dpRes.detail.checks.thermalEnvelopeOk).toBe(true);

    // All 5 classes have monotonically increasing upper temperature limits
    expect(ASHRAE_TC99_ENVELOPES.recommended.maxTempF).toBeLessThan(ASHRAE_TC99_ENVELOPES.A1.maxTempF);
    expect(ASHRAE_TC99_ENVELOPES.A1.maxTempF).toBeLessThan(ASHRAE_TC99_ENVELOPES.A2.maxTempF);
    expect(ASHRAE_TC99_ENVELOPES.A2.maxTempF).toBeLessThan(ASHRAE_TC99_ENVELOPES.A3.maxTempF);
    expect(ASHRAE_TC99_ENVELOPES.A3.maxTempF).toBeLessThan(ASHRAE_TC99_ENVELOPES.A4.maxTempF);
  });

  it("supports 2N redundancy, explicit component cooling powers, and target MLC checks", () => {
    const parsed = dataCenterCoolingInputSchema.parse({
      it_load_kw: 400,
      unit_sensible_kw: 150,
      redundancy_mode: "2N",
      fan_kw: 24,
      chiller_or_dx_kw: 68,
      pump_tower_kw: 16,
      target_mlc: 0.3,
      target_pue: 1.4,
    });
    const out = solveDataCenterCooling(parsed);
    expect(out.detail.equipment.activeUnits).toBe(3);
    expect(out.detail.equipment.requiredTotalUnits).toBe(6);
    expect(out.detail.equipment.installedUnits).toBe(6);
    expect(out.detail.equipment.survivingUnitsOnFailure).toBe(3);
    expect(out.detail.efficiency.powerBasis).toBe("explicit_components");
    expect(out.detail.efficiency.coolingPowerKw).toBeCloseTo(108, 3);
    expect(out.detail.efficiency.designMlc).toBeCloseTo(0.27, 4);
    expect(out.detail.checks.pueTargetOk).toBe(true);
    expect(out.detail.overallPass).toBe(true);
  });

  it("sizes the operating row for both airflow and capacity before adding standby units", () => {
    const base = { it_load_kw: 300, unit_sensible_kw: 115, unit_airflow_cfm: 18_000, bypass_fraction: 0.25 };
    const design = solveDataCenterCooling(base).detail;
    expect(design.equipment.activeUnits).toBe(4);
    expect(design.equipment.requiredTotalUnits).toBe(5);
    expect(design.equipment.survivingAirflowCfm).toBe(72_000);
    expect(design.overallPass).toBe(true);
    const audit = solveDataCenterCooling({ ...base, installed_units: 4 }).detail;
    expect(audit.equipment.installedUnits).toBe(4);
    expect(audit.equipment.modeFailureCapacityKw).toBeGreaterThan(audit.loads.totalSensibleKw);
    expect(audit.checks.airflowOk).toBe(false);
    expect(audit.overallPass).toBe(false);
  });

  it("applies the 5th edition coupon limits without relaxing the dew point ceiling", () => {
    const base = { it_load_kw: 250, unit_sensible_kw: 150, supply_air_temp_f: 68, supply_rh_pct: 65 };
    const low = { ...base, silver_corrosion_a_per_month: 199 };
    expect(solveDataCenterCooling(base).detail.checks.recommendedEnvelopeOk).toBe(false);
    expect(solveDataCenterCooling(low).detail.checks.recommendedEnvelopeOk).toBe(true);
    expect(solveDataCenterCooling({ ...low, copper_corrosion_a_per_month: 300 }).detail.checks.recommendedEnvelopeOk).toBe(false);
    expect(solveDataCenterCooling({ ...base, copper_corrosion_a_per_month: 299 }).detail.checks.recommendedEnvelopeOk).toBe(true);
    expect(solveDataCenterCooling({ ...low, supply_air_temp_f: 78 }).detail.checks.recommendedEnvelopeOk).toBe(false);
    const options = dataCenterCoolingSheetOptions(low);
    expect(options.silver_corrosion_a_per_month).toBe(199);
    expect(dataCenterCoolingInputsFromOptions(options)).toEqual({ inputs: low });
  });

  it("derates the allowable inlet temperature by equipment class and flags elevations outside the table", () => {
    const base = { it_load_kw: 250, unit_sensible_kw: 150, supply_dewpoint_f: 50 };
    for (const [thermal_class, riseM, limitF] of [
      ["A1", 300, 87.8], ["A2", 300, 93.2], ["A3", 175, 102.2], ["A4", 125, 111.2],
    ] as const) {
      const site = { ...base, thermal_class, altitude_ft: (900 + riseM) / 0.3048 };
      expect(solveDataCenterCooling({ ...site, supply_air_temp_f: limitF }).detail.checks.thermalEnvelopeOk).toBe(true);
      expect(solveDataCenterCooling({ ...site, supply_air_temp_f: limitF + 0.1 }).detail.checks.thermalEnvelopeOk).toBe(false);
    }
    expect(solveDataCenterCooling({ ...base, altitude_ft: 10_500 }).detail.checks.thermalEnvelopeOk).toBe(false);
    expect(solveDataCenterCooling({ ...base, altitude_ft: 9_800, supply_air_temp_f: 80 }).detail.checks.thermalEnvelopeOk).toBe(false);
  });

  it("does not silently discard given loads or infer an equipment rating", () => {
    const base = { it_load_kw: 200, unit_sensible_kw: 100 };
    for (const extra of [
      { supply_rh_pct: 0, supply_dewpoint_f: 40 }, { lighting_w_per_sf: 1 },
      { fan_kw: 10 }, { installed_tile_count: 20 },
    ]) expect(dataCenterCoolingInputSchema.safeParse({ ...base, ...extra }).success).toBe(false);
    const result = solveDataCenterCooling(base);
    expect(result.values.find(v => v.key === "airflow_ok")?.value).toBeNull();
    expect(result.values.find(v => v.key === "pue_target_ok")?.value).toBeNull();
    const spec = dataCenterCoolingSheetSpec({ options: dataCenterCoolingSheetOptions(base) }, EMPTY_MODEL);
    if ("refused" in spec) throw new Error("Unexpected refusal");
    const rows = spec.sections?.flatMap(section => section.rows);
    expect(rows?.find(row => row[0] === "Supply Airflow Adequacy")?.[1]).toBe("VERIFY");
    expect(rows?.find(row => row[0] === "ASHRAE 90.4 MLC & Design PUE")?.[1]).toBe("NO TARGET");
  });

  it("flags undersized raised-floor perforated tile counts", () => {
    const parsed = dataCenterCoolingInputSchema.parse({
      it_load_kw: 200,
      hall_area_sf: 2000,
      raised_floor: true,
      max_tile_cfm: 750,
      installed_tile_count: 25,
      unit_sensible_kw: 120,
    });
    const out = solveDataCenterCooling(parsed);
    expect(out.detail.checks.tileCapacityOk).toBe(false);
    expect(out.detail.overallPass).toBe(false);
    expect(out.detail.failedChecks).toContain("tile_capacity_ok");
  });

  it("refuses conflicting capacity, dew-point, and cooling power inputs", () => {
    expect(dataCenterCoolingInputSchema.safeParse({ it_load_kw: 200 }).success).toBe(false);

    expect(
      dataCenterCoolingInputSchema.safeParse({
        it_load_kw: 200,
        unit_sensible_kw: 100,
        unit_sensible_tons: 50,
      }).success,
    ).toBe(false);

    expect(
      dataCenterCoolingInputSchema.safeParse({
        it_load_kw: 200,
        unit_sensible_kw: 100,
        supply_air_temp_f: 72,
        supply_rh_pct: 45,
        supply_dewpoint_f: 65,
      }).success,
    ).toBe(false);

    expect(
      dataCenterCoolingInputSchema.safeParse({
        it_load_kw: 200,
        unit_sensible_kw: 100,
        cooling_kw_per_ton: 0.85,
        fan_kw: 15,
      }).success,
    ).toBe(false);
  });

  it("renders a pipe-free live CALC_SHEET_POINT block matching the solver with zero unresolved tokens", () => {
    const row = calcSheetTemplate(DATA_CENTER_COOLING_SHEET_ID);
    expect(row).toBeDefined();
    expect(row?.id).toBe(DATA_CENTER_COOLING_SHEET.id);

    const input: DataCenterCoolingInput = DATA_CENTER_COOLING_REFERENCES[0]!.inputs as DataCenterCoolingInput;
    const options = dataCenterCoolingSheetOptions(input, "DH-1");
    const spec = dataCenterCoolingSheetSpec({ options }, EMPTY_MODEL);
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;

    expect(spec.title).toContain("DH-1");
    const evaluated = evaluateCalcSheet({ elements: EMPTY_MODEL.elements }, spec, {
      tables: { table: () => null },
      limits: {},
    });
    expect("refused" in evaluated).toBe(false);
    if ("refused" in evaluated) return;
    const rendered = renderCalcSheet(spec, evaluated);
    expect(rendered.unresolved).toEqual([]);
    expect(evaluated.values.estimated_pue).toBeDefined();

    const direct = solveDataCenterCooling(dataCenterCoolingInputSchema.parse(input)).detail;
    expect(evaluated.values.estimated_pue).toBeCloseTo(direct.efficiency.estimatedPue, 3);

    // Every rendered section header and table cell must be single-line and pipe-free.
    for (const sec of spec.sections ?? []) {
      expect(sec.title).not.toContain("|");
      for (const h of sec.headers) {
        expect(h).not.toContain("|");
        expect(h).not.toContain("\n");
      }
      for (const r of sec.rows) {
        for (const cell of r) {
          expect(cell).not.toContain("|");
          expect(cell).not.toContain("\n");
        }
      }
    }

    // Unknown options are refused cleanly.
    const bad = dataCenterCoolingInputsFromOptions({ ...options, bogus_flag: 123 });
    expect("refused" in bad).toBe(true);
  });
});
