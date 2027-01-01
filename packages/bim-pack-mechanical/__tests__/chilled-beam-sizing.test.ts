/**
 * @jest-environment node
 *
 * Unit and integration tests for `mech.chilled_beam_sizing` (ASHRAE / REHVA
 * Guidebook No. 5 active & passive chilled beam sizing, condensation safety
 * margin, DOAS latent balance, induced air balance, hydronic flow, optional
 * 4-pipe heating check, and live sheet block `CHILLED_BEAM_SHEET`).
 */
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { evaluateCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  CHILLED_BEAM_CALC_ID,
  CHILLED_BEAM_REFERENCES,
  CHILLED_BEAM_SHEET,
  chilledBeamSheetOptions,
  chilledBeamSheetSpec,
  evaluateChilledBeamSizing,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const EMPTY_MODEL: ModelState = {
  modelId: "chilled-beam-test",
  revision: 1 as Revision,
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const OFFICE_BASE = {
  mark: "ACB-1",
  mode: "active" as const,
  room_db_f: 75,
  room_rh_pct: 50,
  elevation_ft: 0,
  space_sensible_btuh: 12_000,
  space_latent_btuh: 2_400,
  primary_air_cfm: 250,
  primary_air_db_f: 55,
  primary_air_dp_f: 46,
  induction_ratio: 4.0,
  nozzle_static_in_wg: 0.5,
  ewt_f: 58,
  water_delta_t_f: 4,
  min_condensation_margin_f: 2.0,
  beam_length_ft: 8,
  beam_count: 4,
};

describe("mech.chilled_beam_sizing reference cases and core physics", () => {
  it("passes all 4 pinned synthetic reference cases via the calc registry", () => {
    expect(CHILLED_BEAM_REFERENCES).toHaveLength(4);
    for (const ref of CHILLED_BEAM_REFERENCES) {
      const res = runReferenceCase(registry, ref);
      expect(res.ok ? "ok" : res.reason).toBe("ok");
      if (res.ok) expect(res.mismatches).toEqual([]);
    }
  });

  it("correctly evaluates altitude-corrected 1.08 and 0.68 factors at 5,280 ft elevation", () => {
    const seaLevel = evaluateChilledBeamSizing(OFFICE_BASE);
    const denver = evaluateChilledBeamSizing({ ...OFFICE_BASE, elevation_ft: 5280 });
    expect(seaLevel.altitudeFactor).toBeCloseTo(1.0, 4);
    expect(denver.altitudeFactor).toBeCloseTo(0.8234, 3);
    expect(denver.sensibleFactorIp).toBeCloseTo(1.08 * denver.altitudeFactor, 4);
    expect(denver.latentFactorGrIp).toBeCloseTo(0.68 * denver.altitudeFactor, 4);
    expect(denver.qSensiblePaBtuh).toBeLessThan(seaLevel.qSensiblePaBtuh);
    expect(denver.qCoilReqBtuh).toBeGreaterThan(seaLevel.qCoilReqBtuh);
  });

  it("supports primary air specified by wet-bulb temperature or humidity ratio (gr/lb)", () => {
    const byDp = evaluateChilledBeamSizing(OFFICE_BASE);
    const byWb = evaluateChilledBeamSizing({
      ...OFFICE_BASE,
      primary_air_dp_f: undefined,
      primary_air_wb_f: byDp.primaryAirWbF ?? 50.5,
    });
    const byW = evaluateChilledBeamSizing({
      ...OFFICE_BASE,
      primary_air_dp_f: undefined,
      primary_air_w_gr_lb: byDp.wPaGrLb ?? 45.89,
    });
    expect(byWb.qLatentPaBtuh).toBeCloseTo(byDp.qLatentPaBtuh, 0);
    expect(byW.qLatentPaBtuh).toBeCloseTo(byDp.qLatentPaBtuh, 0);
  });

  it("flags marginal condensation safety margin (0 < margin < min_condensation_margin_f) as FAIL", () => {
    // 75°F / 50% RH -> room DP = 55.11°F; EWT = 56.5°F gives margin = 1.39°F < 2.0°F
    const res = evaluateChilledBeamSizing({ ...OFFICE_BASE, ewt_f: 56.5 });
    expect(res.condensationRisk).toBe("below_margin");
    expect(res.condensationPass).toBe(false);
    expect(res.status).toBe("FAIL");
    expect(res.failedChecks.some((m) => /Condensation margin/i.test(m))).toBe(true);
  });

  it("auto-sizes beam count when omitted and fails when provided beam_count is insufficient", () => {
    const autoSized = evaluateChilledBeamSizing({ ...OFFICE_BASE, beam_count: undefined });
    expect(autoSized.beamCountAutoSized).toBe(true);
    expect(autoSized.requiredBeamCount).toBe(4);
    expect(autoSized.providedBeamCount).toBe(4);
    expect(autoSized.beamSizingPass).toBe(true);

    const undersized = evaluateChilledBeamSizing({ ...OFFICE_BASE, beam_count: 3 });
    expect(undersized.beamCountAutoSized).toBe(false);
    expect(undersized.beamSizingPass).toBe(false);
    expect(undersized.status).toBe("FAIL");
    expect(undersized.beamUtilizationPct).toBeGreaterThan(100);
  });

  it("emits comfort, hydronic flow, and nozzle static advisories when out of recommended ranges", () => {
    // High nozzle static (> 1.0 in. wg), cold discharge (< 60°F), and low per-beam flow (< 0.5 gpm)
    const coldNoisy = evaluateChilledBeamSizing({
      ...OFFICE_BASE,
      primary_air_cfm: 180,
      primary_air_db_f: 50,
      primary_air_dp_f: 44,
      induction_ratio: 1.5,
      nozzle_static_in_wg: 1.35,
      space_sensible_btuh: 9_000,
      space_latent_btuh: 1_200,
      beam_count: 8,
    });
    expect(coldNoisy.dischargeComfortOk).toBe(false);
    expect(coldNoisy.advisories.some((a) => /60 °F/.test(a))).toBe(true);
    expect(coldNoisy.advisories.some((a) => /0\.5 gpm/.test(a))).toBe(true);
    expect(coldNoisy.advisories.some((a) => /Nozzle static/.test(a))).toBe(true);

    // High per-beam flow (> 1.5 gpm)
    const highFlow = evaluateChilledBeamSizing({
      ...OFFICE_BASE,
      space_sensible_btuh: 28_000,
      water_delta_t_f: 3,
      beam_rated_sensible_btuh_per_ft: 800,
      beam_count: 4,
    });
    expect(highFlow.beamChwGpm).toBeGreaterThan(1.5);
    expect(highFlow.advisories.some((a) => /1\.5 gpm/.test(a))).toBe(true);
  });

  it("checks optional 4-pipe heating capacity and flags stratification when heating EWT > 120 °F", () => {
    const passHeat = evaluateChilledBeamSizing({
      ...OFFICE_BASE,
      space_heating_btuh: 8_000,
      heating_ewt_f: 110,
      heating_water_delta_t_f: 15,
    });
    expect(passHeat.heating?.heatingPass).toBe(true);
    expect(passHeat.heating?.stratificationWarning).toBe(false);
    expect(passHeat.status).toBe("PASS");

    const highEwt = evaluateChilledBeamSizing({
      ...OFFICE_BASE,
      space_heating_btuh: 8_000,
      heating_ewt_f: 135,
    });
    expect(highEwt.heating?.stratificationWarning).toBe(true);
    expect(highEwt.advisories.some((a) => /stratification/i.test(a))).toBe(true);

    const failHeat = evaluateChilledBeamSizing({
      ...OFFICE_BASE,
      space_heating_btuh: 25_000,
      heating_ewt_f: 105,
    });
    expect(failHeat.heating?.heatingPass).toBe(false);
    expect(failHeat.status).toBe("FAIL");
  });

  it("refuses invalid mode/input combinations via Zod validation", () => {
    const badActive = registry.run({
      calc: CHILLED_BEAM_CALC_ID,
      inputs: { ...OFFICE_BASE, primary_air_cfm: 0 },
    });
    expect(badActive.ok).toBe(false);

    const badPassive = registry.run({
      calc: CHILLED_BEAM_CALC_ID,
      inputs: { ...OFFICE_BASE, mode: "passive", induction_ratio: 3 },
    });
    expect(badPassive.ok).toBe(false);

    const badDewPoint = registry.run({
      calc: CHILLED_BEAM_CALC_ID,
      inputs: { ...OFFICE_BASE, primary_air_dp_f: 60 },
    });
    expect(badDewPoint.ok).toBe(false);
  });

  it("builds and evaluates a live CHILLED_BEAM_SHEET calculation block cleanly", () => {
    const built = chilledBeamSheetOptions(OFFICE_BASE);
    expect("options" in built).toBe(true);
    if (!("options" in built)) return;

    const spec = chilledBeamSheetSpec({ options: built.options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;

    expect(CHILLED_BEAM_SHEET.id).toBe(CHILLED_BEAM_CALC_ID);
    const evaluation = evaluateCalcSheet(EMPTY_MODEL, spec, { tables: { table: () => null }, limits: {} });
    expect("refused" in evaluation).toBe(false);
    if ("refused" in evaluation) return;
    expect(evaluation.missing).toEqual([]);
    expect(evaluation.values.condensation_margin).toBeCloseTo(2.88, 2);
    expect(evaluation.values.q_coil_req).toBeCloseTo(6600, 0);
    expect(evaluation.values.total_chw_gpm).toBeCloseTo(3.3, 2);
    expect(spec.sections?.length).toBe(3);

    const unknown = chilledBeamSheetSpec({ options: { ...built.options, bogusOption: 1 } });
    expect("refused" in unknown).toBe(true);
  });
});
