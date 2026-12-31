/**
 * @jest-environment node
 *
 * IPC §803.2 / ASPE Vol. 2 / NFPA 45 / EPA 40 CFR 403.5(b)(2) Laboratory Acid
 * Waste Neutralization Basin & Limestone Chip Bed Sizing (`plumbing.acid_neutralization`)
 * + Live Calc Sheet Block tests.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry, canonicalJson } from "@permitzip/bim-calc";
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import {
  CALC_OPTION_LENGTH,
  calcSheetSpecProblems,
  placeCalcSheet,
  renderCalcSheet,
} from "@permitzip/bim-kernel/calc-sheets";
import {
  ACID_NEUTRALIZATION_CALC_ID,
  ACID_NEUTRALIZATION_CALC_VERSION,
  ACID_NEUTRALIZATION_EXAMPLE,
  ACID_NEUTRALIZATION_REFERENCES,
  ACID_NEUTRALIZATION_SHEET_ID,
  ACID_NEUTRALIZATION_TEMPLATE,
  acidNeutralizationInputFromOptions,
  acidNeutralizationSheetOptions,
  aspeMinContactTimeMin,
  aspeSinkTableTankGal,
  effectiveBasinVoidRatio,
  estimateEffluentPh,
  runAcidNeutralization,
  selectStandardNeutralizationTankGal,
  type AcidNeutralizationInput,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

function emptyModel(): ModelState {
  return {
    modelId: "acid-neutralization-test",
    revision: asRevision(1),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("plumbing.acid_neutralization core equations", () => {
  it("computes ASPE contact time bands, void ratio, sink table, standard tank sizing, and effluent pH", () => {
    expect(aspeMinContactTimeMin(1.5)).toEqual({ minutes: 60, band: "strong" });
    expect(aspeMinContactTimeMin(2.5)).toEqual({ minutes: 30, band: "moderate" });
    expect(aspeMinContactTimeMin(3.5)).toEqual({ minutes: 15, band: "weak" });

    expect(effectiveBasinVoidRatio(0.65, 0.45)).toBeCloseTo(0.6425, 8);
    expect(aspeSinkTableTankGal(0)).toBe(0);
    expect(aspeSinkTableTankGal(1)).toBe(5);
    expect(aspeSinkTableTankGal(3)).toBe(15);
    expect(aspeSinkTableTankGal(6)).toBe(30);
    expect(aspeSinkTableTankGal(12)).toBe(55);
    expect(aspeSinkTableTankGal(20)).toBe(100);
    expect(aspeSinkTableTankGal(100)).toBe(500);
    expect(aspeSinkTableTankGal(700)).toBe(5000);

    expect(selectStandardNeutralizationTankGal(4.9)).toBe(5);
    expect(selectStandardNeutralizationTankGal(490.27)).toBe(500);
    expect(selectStandardNeutralizationTankGal(1400.8)).toBe(1500);
    expect(selectStandardNeutralizationTankGal(5001)).toBeNull();

    expect(estimateEffluentPh(2.5, 30, 30, 95)).toBeCloseTo(2.5 + 4.5 * (1 - Math.exp(-2)), 6);
    expect(estimateEffluentPh(2.5, 30, 30, 75)).toBeLessThan(estimateEffluentPh(2.5, 30, 30, 95));
  });

  it("ships 4 hand-worked reference cases pinned to version 1.0.0", () => {
    expect(ACID_NEUTRALIZATION_REFERENCES).toHaveLength(4);
    for (const ref of ACID_NEUTRALIZATION_REFERENCES) {
      expect(ref.calc).toBe(ACID_NEUTRALIZATION_CALC_ID);
      expect(ref.version).toBe(ACID_NEUTRALIZATION_CALC_VERSION);
    }
  });

  it("is deterministic across input field ordering via registry.run", () => {
    const r1 = registry.run({ calc: ACID_NEUTRALIZATION_CALC_ID, inputs: ACID_NEUTRALIZATION_EXAMPLE });
    const reversed = Object.fromEntries(Object.entries(ACID_NEUTRALIZATION_EXAMPLE).reverse());
    const r2 = registry.run({ calc: ACID_NEUTRALIZATION_CALC_ID, inputs: reversed });
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) throw new Error("expected ok");
    expect(r1.run.runKey).toBe(r2.run.runKey);
    expect(canonicalJson(r1.run)).toBe(canonicalJson(r2.run));
  });
});

describe("plumbing.acid_neutralization engineering scenarios & compliance flags", () => {
  it("sizes central basin from mixed fixture counts with simultaneous_use_factor alias and auto-selects standard tank", () => {
    const res = runAcidNeutralization({
      lab_sink_count: 8,
      cup_sink_count: 6,
      fume_hood_sink_count: 2,
      glassware_washer_count: 2,
      simultaneous_use_factor: 0.4,
      influent_ph: 2.8,
      target_min_effluent_ph: 6.0,
    }).detail;

    // 8*1.5 + 6*0.5 + 2*1.5 + 2*4.0 = 12 + 3 + 3 + 8 = 26 gpm connected -> 26 * 0.4 = 10.4 gpm
    expect(res.flow.connectedFlowGpm).toBeCloseTo(26.0, 6);
    expect(res.flow.designFlowGpm).toBeCloseTo(10.4, 6);
    expect(res.flow.totalDfu).toBe(8 * 2 + 6 * 1 + 2 * 2 + 2 * 3);
    expect(res.sizing.recommendedTankGal).toBe(500);
    expect(res.sizing.evaluatedTankGal).toBe(500);
    expect(res.compliance.ventAssumedDefault).toBe(true);
    expect(res.compliance.ventDiameterIn).toBe(2.0);
    expect(res.compliance.overallPass).toBe(true);
  });

  it("lets ASPE sink-count table govern when low-flow weak-acid cup sinks exceed HRT volume", () => {
    const res = runAcidNeutralization({
      cup_sink_count: 20,
      diversity_factor: 0.1,
      influent_ph: 4.5,
      limestone_purity_pct: 95,
    }).detail;
    // 20 * 0.5 * 0.1 = 1.0 gpm -> 15 min HRT -> 15 / 0.6425 = 23.35 gal, but 20 sinks table = 100 gal
    expect(res.sizing.aspeSinkTableGal).toBe(100);
    expect(res.sizing.governingCriterion).toBe("aspe_sink_table");
    expect(res.sizing.requiredGrossTankGal).toBe(100);
    expect(res.sizing.recommendedTankGal).toBe(100);
    expect(res.compliance.overallPass).toBe(true);
  });

  it("flags low limestone purity (<90%), undersized vent, chip size outside 1-3 in., and >5,000 gal custom basin", () => {
    const lowPurity = runAcidNeutralization({
      lab_sink_count: 6,
      limestone_purity_pct: 75,
      chip_size_in: 0.75,
      vent_diameter_in: 1.5,
      provided_tank_gal: 150,
    }).detail;
    expect(lowPurity.compliance.limestonePurityOk).toBe(false);
    expect(lowPurity.compliance.ventOk).toBe(false);
    expect(lowPurity.compliance.overallPass).toBe(false);
    expect(lowPurity.warnings.some((w) => w.includes("90%"))).toBe(true);
    expect(lowPurity.warnings.some((w) => w.includes("chip size"))).toBe(true);
    expect(lowPurity.warnings.some((w) => w.includes("vent"))).toBe(true);

    const huge = runAcidNeutralization({
      design_flow_gpm: 120,
      influent_ph: 1.2,
      provided_tank_gal: 5000,
    }).detail;
    expect(huge.sizing.recommendedTankGal).toBeNull();
    expect(huge.compliance.volumeOk).toBe(false);
    expect(huge.warnings.some((w) => w.includes("5,000 gal"))).toBe(true);
  });

  it("honors explicit daily_acid_waste_gal and min_contact_time_min overrides and emits piping/strong-acid notes", () => {
    const res = runAcidNeutralization({
      design_flow_gpm: 4,
      influent_ph: 1.8,
      min_contact_time_min: 45,
      daily_acid_waste_gal: 500,
      limestone_purity_pct: 95,
    }).detail;
    expect(res.sizing.contactTimeSource).toBe("override");
    expect(res.sizing.minContactTimeMin).toBe(45);
    expect(res.flow.dailyWasteSource).toBe("explicit");
    expect(res.flow.dailyAcidWasteGal).toBe(500);
    expect(res.compliance.phMonitoringPortRequired).toBe(true);
    expect(res.compliance.pipingMaterialNote).toContain("borosilicate glass");
    expect(res.warnings.some((w) => w.includes("Strong acid"))).toBe(true);
  });
});

describe("plumbing.acid_neutralization fail-closed validation", () => {
  const runBad = (inputs: unknown) => registry.run({ calc: ACID_NEUTRALIZATION_CALC_ID, inputs });

  it("rejects missing both design_flow_gpm and fixture counts", () => {
    const r = runBad({ influent_ph: 2.5 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("design_flow_gpm");
  });

  it("rejects conflicting diversity_factor and simultaneous_use_factor", () => {
    const r = runBad({ lab_sink_count: 4, diversity_factor: 0.35, simultaneous_use_factor: 0.5 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("simultaneous_use_factor");
  });

  it("rejects out-of-range influent_ph, negative flows, unknown fields, and out-of-range purity", () => {
    expect(runBad({ design_flow_gpm: 5, influent_ph: 0.2 }).ok).toBe(false);
    expect(runBad({ design_flow_gpm: 5, influent_ph: 7.5 }).ok).toBe(false);
    expect(runBad({ design_flow_gpm: -2 }).ok).toBe(false);
    expect(runBad({ design_flow_gpm: 5, limestone_purity_pct: 105 }).ok).toBe(false);
    expect(runBad({ design_flow_gpm: 5, unknown_param: 1 }).ok).toBe(false);
  });
});

describe("plumbing.acid_neutralization live calc sheet block", () => {
  it("chunks inputs within CALC_OPTION_LENGTH, round-trips cleanly, and renders all sections pipe-free", () => {
    const options = acidNeutralizationSheetOptions(ACID_NEUTRALIZATION_EXAMPLE, {
      mark: "ANT-1 Teaching Chem Lab",
    });
    for (const [k, v] of Object.entries(options)) {
      expect(v.length).toBeLessThanOrEqual(CALC_OPTION_LENGTH);
      expect(k).toMatch(/^(an\d+|mark)$/);
    }
    const decoded = acidNeutralizationInputFromOptions(options);
    expect("refused" in decoded).toBe(false);

    const placed = placeCalcSheet(
      emptyModel(),
      ACID_NEUTRALIZATION_SHEET_ID,
      { options },
      { tables: { table: () => null }, limits: {} },
    );
    expect("refused" in placed).toBe(false);
    if ("refused" in placed) throw new Error(placed.refused);

    expect(calcSheetSpecProblems(placed.spec)).toEqual([]);
    // Verify zero pipe characters inside table cells
    for (const section of placed.spec.sections ?? []) {
      for (const header of section.headers) expect(header).not.toContain("|");
      for (const row of section.rows) {
        for (const cell of row) expect(cell).not.toContain("|");
      }
    }

    const rendered = renderCalcSheet(placed.spec, placed.evaluation);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("IPC 803.2 ACID WASTE NEUTRALIZATION - ANT-1 TEACHING CHEM LAB (PASS)");
    expect(rendered.text).toContain("Section: Hydraulic Retention & Basin Sizing");
    expect(rendered.text).toContain("Section: Limestone Bed Stoichiometry & Recharge");
    expect(rendered.text).toContain("Section: Code & Discharge Compliance Summary");
    expect(rendered.text).toContain("IPC §803.2");
  });

  it("refuses unknown options, missing payload, and malformed JSON fail-closed", () => {
    expect("refused" in acidNeutralizationInputFromOptions({})).toBe(true);
    expect("refused" in acidNeutralizationInputFromOptions({ an0: "{not json" })).toBe(true);
    const unknown = acidNeutralizationInputFromOptions({
      ...acidNeutralizationSheetOptions(ACID_NEUTRALIZATION_EXAMPLE),
      badField: "x",
    });
    expect("refused" in unknown && unknown.refused).toContain("badField");
    expect(ACID_NEUTRALIZATION_TEMPLATE.id).toBe(ACID_NEUTRALIZATION_SHEET_ID);
  });

  it("renders a FAIL calc sheet with Engineering Notes & Warnings section cleanly", () => {
    const failInput = ACID_NEUTRALIZATION_REFERENCES[1]!.inputs as AcidNeutralizationInput;
    const options = acidNeutralizationSheetOptions(failInput, { mark: "ANT-2 Research Lab" });
    const placed = placeCalcSheet(
      emptyModel(),
      ACID_NEUTRALIZATION_SHEET_ID,
      { options },
      { tables: { table: () => null }, limits: {} },
    );
    expect("refused" in placed).toBe(false);
    if ("refused" in placed) throw new Error(placed.refused);
    const rendered = renderCalcSheet(placed.spec, placed.evaluation);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("ANT-2 RESEARCH LAB (FAIL)");
    expect(rendered.text).toContain("Section: Engineering Notes & Warnings");
  });
});

it("counts measured acidity once and keeps a low outlet sample from passing", () => {
  const load = { ...ACID_NEUTRALIZATION_EXAMPLE, daily_acid_waste_gal: 100, limestone_purity_pct: 100 };
  const estimate = runAcidNeutralization(load).detail;
  expect(estimate.compliance.sampleMeetsMinimum).toBeNull();
  expect(estimate.limestone.titratableAcidityMgLAsCaCO3).toBeNull();
  const measured = runAcidNeutralization({ ...load, titratable_acidity_mg_l_as_caco3: 500, measured_effluent_ph: 4.9 }).detail;
  expect(measured.limestone.dailyLimestoneLb).toBeCloseTo(100 * 3.785411784 * 0.5 / 453.59237, 8);
  expect(measured.limestone.dailyLimestoneLb).toBeGreaterThan(estimate.limestone.dailyLimestoneLb);
  expect(measured.sizing.estimatedEffluentPh).toEqual(estimate.sizing.estimatedEffluentPh);
  expect(measured.compliance.effluentPhOk).toBe(true);
  expect(measured.compliance.sampleMeetsMinimum).toBe(false);
  expect(measured.compliance.overallPass).toBe(false);
  expect(runAcidNeutralization({ ...load, measured_effluent_ph: 5.5 }).detail.compliance.sampleMeetsMinimum).toBe(true);
  expect(() => runAcidNeutralization({ ...load, titratable_acidity_mg_l_as_caco3: -1 })).toThrow();
});
