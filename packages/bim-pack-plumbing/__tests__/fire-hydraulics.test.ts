/**
 * @jest-environment node
 *
 * NFPA 13 (2022) Hazen-Williams Fire Sprinkler Hydraulic Demand Calculator
 * (`plumbing.fire_hydraulics`) + Live Calc Sheet Block tests.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry, canonicalJson } from "@permitzip/bim-calc";
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { CALC_OPTION_LENGTH, calcSheetSpecProblems, placeCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  FIRE_HYDRAULICS_CALC_ID,
  FIRE_HYDRAULICS_CALC_VERSION,
  FIRE_HYDRAULICS_EXAMPLE,
  FIRE_HYDRAULICS_REFERENCES,
  FIRE_HYDRAULICS_SHEET_ID,
  FIRE_HYDRAULICS_TEMPLATE,
  fireHydraulicsInputFromOptions,
  fireHydraulicsSheetOptions,
  nfpa13AvailableSupplyPsi,
  nfpa13FittingCMultiplier,
  nfpa13HazenWilliamsPsiPerFt,
  pipeVelocityFps,
  runFireHydraulics,
  type FireHydraulicsInput,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

function emptyModel(): ModelState {
  return {
    modelId: "fire-hydraulics-test",
    revision: asRevision(1),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("plumbing.fire_hydraulics core equations", () => {
  it("computes exact NFPA 13 §28.2.2.1 Hazen-Williams friction loss and continuity velocity", () => {
    // 100 gpm in 2" Sch 40 steel (ID 2.067 in), C = 120:
    // p = 4.52 * 100^1.85 / (120^1.85 * 2.067^4.87)
    const expectedP = (4.52 * 100 ** 1.85) / (120 ** 1.85 * 2.067 ** 4.87);
    expect(nfpa13HazenWilliamsPsiPerFt(100, 120, 2.067)).toBeCloseTo(expectedP, 10);
    expect(nfpa13HazenWilliamsPsiPerFt(0, 120, 2.067)).toBe(0);

    // Velocity V = Q / (448.8311688 * pi * (d/12)^2 / 4)
    const expectedV = 100 / 448.8311688 / ((Math.PI * (2.067 / 12) ** 2) / 4);
    expect(pipeVelocityFps(100, 2.067)).toBeCloseTo(expectedV, 8);
    expect(pipeVelocityFps(0, 2.067)).toBe(0);

    // Table 28.2.3.2.1 C-factor fitting multipliers
    expect(nfpa13FittingCMultiplier(120)).toBeCloseTo(1.0, 10);
    expect(nfpa13FittingCMultiplier(100)).toBeCloseTo(0.7137, 4);
    expect(nfpa13FittingCMultiplier(150)).toBeCloseTo(1.5111, 4);

    // Water supply curve N^1.85
    expect(nfpa13AvailableSupplyPsi(65, 50, 500, 0)).toBeCloseTo(65, 10);
    expect(nfpa13AvailableSupplyPsi(65, 50, 500, 500)).toBeCloseTo(50, 10);
  });

  it("ships 4 hand-worked reference cases pinned to version 1.0.0", () => {
    expect(FIRE_HYDRAULICS_REFERENCES).toHaveLength(4);
    for (const ref of FIRE_HYDRAULICS_REFERENCES) {
      expect(ref.calc).toBe(FIRE_HYDRAULICS_CALC_ID);
      expect(ref.version).toBe(FIRE_HYDRAULICS_CALC_VERSION);
    }
  });

  it("is deterministic across input key ordering via registry.run", () => {
    const r1 = registry.run({ calc: FIRE_HYDRAULICS_CALC_ID, inputs: FIRE_HYDRAULICS_EXAMPLE });
    const reversed = Object.fromEntries(Object.entries(FIRE_HYDRAULICS_EXAMPLE).reverse());
    const r2 = registry.run({ calc: FIRE_HYDRAULICS_CALC_ID, inputs: reversed });
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) throw new Error("expected ok");
    expect(r1.run.runKey).toBe(r2.run.runKey);
    expect(canonicalJson(r1.run)).toBe(canonicalJson(r2.run));
  });
});

describe("plumbing.fire_hydraulics engineering scenarios & edge cases", () => {
  it("enforces the 7.0 psi remote head floor when density pressure is lower, and density when higher", () => {
    const lowDensity = runFireHydraulics(FIRE_HYDRAULICS_EXAMPLE).detail;
    expect(lowDensity.remoteHead.floorGoverned).toBe(true);
    expect(lowDensity.remoteHead.pressurePsi).toBeCloseTo(7.0, 6);
    expect(lowDensity.remoteHead.flowGpm).toBeCloseTo(5.6 * Math.sqrt(7), 6);

    const highDensity = runFireHydraulics({
      ...FIRE_HYDRAULICS_EXAMPLE,
      design_density_gpm_sqft: 0.25,
    }).detail;
    const expectedP1 = ((0.25 * 130) / 5.6) ** 2;
    expect(highDensity.remoteHead.floorGoverned).toBe(false);
    expect(highDensity.remoteHead.pressurePsi).toBeCloseTo(expectedP1, 6);
    expect(highDensity.remoteHead.flowGpm).toBeCloseTo(0.25 * 130, 6);
  });

  it("supports cross-main K-factor balancing via add_equivalent_branch_lines and negative elevation drop", () => {
    const res = runFireHydraulics({
      hazard_class: "ordinary_1",
      design_density_gpm_sqft: 0.15,
      pipe_schedule: "sch40_steel",
      active_branch_lines: 1,
      branch_heads: [
        { id: "H1", k_factor: 5.6, coverage_area_sqft: 130, length_to_next_ft: 10, nominal_size_in: 1 },
        { id: "H2", k_factor: 5.6, coverage_area_sqft: 130, length_to_next_ft: 10, nominal_size_in: 1.25, fittings: [{ kind: "tee_90", count: 1 }] },
      ],
      main_segments: [
        { name: "Cross Main Bay 1", nominal_size_in: 2.5, length_ft: 12 },
        { name: "Cross Main Bay 2", nominal_size_in: 3, length_ft: 20, add_equivalent_branch_lines: 1, elevation_rise_ft: -5 },
      ],
      device_loss_psi: 8,
      device_label: "DCVA backflow preventer",
      water_supply: { static_psi: 70, residual_psi: 55, test_flow_gpm: 600 },
    }).detail;

    const kBranch = res.branchSummary.branchKFactor;
    const pBeforeBay2 = res.mainSegments[0]!.endPressurePsi;
    const expectedAddedBranchFlow = kBranch * Math.sqrt(pBeforeBay2);
    expect(res.mainSegments[1]!.addedBranchFlowGpm).toBeCloseTo(expectedAddedBranchFlow, 6);
    expect(res.mainSegments[1]!.elevationLossPsi).toBeCloseTo(-5 * 0.433, 6);
    expect(res.totals.totalDeviceLossPsi).toBeCloseTo(8, 6);
    expect(res.supply.status).toBe("PASS");
  });

  it("supports custom fitting equivalent lengths and explicit internal diameters with explicit C factor", () => {
    const res = runFireHydraulics({
      design_density_gpm_sqft: 0.1,
      branch_heads: [
        {
          id: "H1",
          k_factor: 5.6,
          coverage_area_sqft: 130,
          length_to_next_ft: 15,
          internal_diameter_in: 1.049,
          c_factor: 120,
          fittings: [{ kind: "custom", count: 1, equivalent_length_ft: 7.5 }],
        },
      ],
      main_segments: [],
      water_supply: { static_psi: 60, residual_psi: 45, test_flow_gpm: 300 },
    }).detail;
    expect(res.branchSegments[0]!.fittingEquivalentLengthFt).toBeCloseTo(7.5, 6);
    expect(res.branchSegments[0]!.totalLengthFt).toBeCloseTo(22.5, 6);
    expect(res.supply.status).toBe("PASS");
  });

  it("flags velocity warnings (>20 and >32 fps), safety-margin FAIL, and extrapolated / exceeded supply", () => {
    const highVel = runFireHydraulics({
      hazard_class: "extra_1",
      design_density_gpm_sqft: 0.3,
      pipe_schedule: "sch40_steel",
      branch_heads: [
        { id: "H1", k_factor: 11.2, coverage_area_sqft: 100, length_to_next_ft: 10, nominal_size_in: 1 },
        { id: "H2", k_factor: 11.2, coverage_area_sqft: 100, length_to_next_ft: 10, nominal_size_in: 1 },
      ],
      main_segments: [{ name: "Undersized Main", nominal_size_in: 1.25, length_ft: 30 }],
      outside_hose_gpm: 500,
      water_supply: { static_psi: 60, residual_psi: 30, test_flow_gpm: 250, safety_margin_psi: 10 },
    }).detail;

    expect(highVel.totals.maxVelocityFps).toBeGreaterThan(20);
    expect(highVel.warnings.some((w) => w.includes("velocity"))).toBe(true);
    expect(highVel.supply.extrapolated).toBe(true);
    expect(highVel.supply.availablePsi).toBe(0);
    expect(highVel.supply.utilization).toBeNull();
    expect(highVel.supply.status).toBe("FAIL");
    expect(highVel.assumptions.some((a) => a.includes("Hardy-Cross"))).toBe(true);
  });

  it("fails closed on safety_margin_psi even when raw margin is slightly positive", () => {
    const base = runFireHydraulics(FIRE_HYDRAULICS_EXAMPLE).detail;
    const tightMargin = base.supply.marginPsi + 1.0;
    const res = runFireHydraulics({
      ...FIRE_HYDRAULICS_EXAMPLE,
      water_supply: { ...FIRE_HYDRAULICS_EXAMPLE.water_supply, safety_margin_psi: tightMargin },
    }).detail;
    expect(res.supply.marginPsi).toBeGreaterThan(0);
    expect(res.supply.status).toBe("FAIL");
    expect(res.warnings.some((w) => w.includes("safety margin"))).toBe(true);
  });

  it("notes when inside_hose_gpm is applied at POC without an add_inside_hose riser segment", () => {
    const res = runFireHydraulics({
      ...FIRE_HYDRAULICS_EXAMPLE,
      inside_hose_gpm: 50,
    }).detail;
    expect(res.warnings.some((w) => w.includes("add_inside_hose"))).toBe(true);
  });
});

describe("plumbing.fire_hydraulics fail-closed validation", () => {
  const runBad = (inputs: unknown) => registry.run({ calc: FIRE_HYDRAULICS_CALC_ID, inputs });

  it("rejects residual_psi >= static_psi", () => {
    const r = runBad({
      ...FIRE_HYDRAULICS_EXAMPLE,
      water_supply: { static_psi: 50, residual_psi: 50, test_flow_gpm: 500 },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("residual_psi");
  });

  it("rejects min_operating_psi below NFPA 13 §28.2.4.11 7.0 psi floor", () => {
    const r = runBad({
      ...FIRE_HYDRAULICS_EXAMPLE,
      min_operating_psi: 5.5,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("7");
  });

  it("rejects non-positive K, density, coverage area, test_flow_gpm, and negative lengths", () => {
    expect(runBad({ ...FIRE_HYDRAULICS_EXAMPLE, design_density_gpm_sqft: 0 }).ok).toBe(false);
    expect(runBad({ ...FIRE_HYDRAULICS_EXAMPLE, branch_heads: [{ ...FIRE_HYDRAULICS_EXAMPLE.branch_heads[0]!, k_factor: -5.6 }] }).ok).toBe(false);
    expect(runBad({ ...FIRE_HYDRAULICS_EXAMPLE, branch_heads: [{ ...FIRE_HYDRAULICS_EXAMPLE.branch_heads[0]!, coverage_area_sqft: 0 }] }).ok).toBe(false);
    expect(runBad({ ...FIRE_HYDRAULICS_EXAMPLE, branch_heads: [{ ...FIRE_HYDRAULICS_EXAMPLE.branch_heads[0]!, length_to_next_ft: -1 }] }).ok).toBe(false);
    expect(runBad({ ...FIRE_HYDRAULICS_EXAMPLE, water_supply: { static_psi: 60, residual_psi: 40, test_flow_gpm: 0 } }).ok).toBe(false);
  });

  it("rejects unknown pipe size for schedule and untabulated fitting size", () => {
    const badSize = runBad({
      ...FIRE_HYDRAULICS_EXAMPLE,
      branch_heads: [{ id: "H1", k_factor: 5.6, coverage_area_sqft: 130, length_to_next_ft: 10, nominal_size_in: 1.75 }],
    });
    expect(badSize.ok).toBe(false);
    if (!badSize.ok) expect(badSize.reason).toContain("not tabulated");

    const badFitting = runBad({
      ...FIRE_HYDRAULICS_EXAMPLE,
      branch_heads: [
        { id: "H1", k_factor: 5.6, coverage_area_sqft: 130, length_to_next_ft: 10, nominal_size_in: 1, fittings: [{ kind: "butterfly_valve", count: 1 }] },
      ],
    });
    expect(badFitting.ok).toBe(false);
    if (!badFitting.ok) expect(badFitting.reason).toContain("butterfly_valve");
  });

  it("rejects explicit ID without c_factor, custom fitting without equivalent_length_ft, and multiple add_inside_hose segments", () => {
    const noC = runBad({
      design_density_gpm_sqft: 0.1,
      branch_heads: [{ id: "H1", k_factor: 5.6, coverage_area_sqft: 130, length_to_next_ft: 10, internal_diameter_in: 1.049 }],
      water_supply: { static_psi: 60, residual_psi: 45, test_flow_gpm: 400 },
    });
    expect(noC.ok).toBe(false);
    if (!noC.ok) expect(noC.reason).toContain("c_factor");

    const badCustom = runBad({
      ...FIRE_HYDRAULICS_EXAMPLE,
      branch_heads: [{ id: "H1", k_factor: 5.6, coverage_area_sqft: 130, length_to_next_ft: 10, nominal_size_in: 1, fittings: [{ kind: "custom", count: 1 }] }],
    });
    expect(badCustom.ok).toBe(false);

    const twoInsideHose = runBad({
      ...FIRE_HYDRAULICS_EXAMPLE,
      inside_hose_gpm: 50,
      main_segments: [
        { name: "M1", nominal_size_in: 3, length_ft: 20, add_inside_hose: true },
        { name: "M2", nominal_size_in: 4, length_ft: 20, add_inside_hose: true },
      ],
    });
    expect(twoInsideHose.ok).toBe(false);
    if (!twoInsideHose.ok) expect(twoInsideHose.reason).toContain("add_inside_hose");
  });
});

describe("plumbing.fire_hydraulics live calc sheet block", () => {
  it("chunks inputs within CALC_OPTION_LENGTH, round-trips cleanly, and renders segment schedule + supply summary", () => {
    const options = fireHydraulicsSheetOptions(FIRE_HYDRAULICS_EXAMPLE, { mark: "Riser R-1" });
    for (const [k, v] of Object.entries(options)) {
      expect(v.length).toBeLessThanOrEqual(CALC_OPTION_LENGTH);
      expect(k).toMatch(/^(fh\d+|mark)$/);
    }
    const decoded = fireHydraulicsInputFromOptions(options);
    expect("refused" in decoded).toBe(false);

    const placed = placeCalcSheet(emptyModel(), FIRE_HYDRAULICS_SHEET_ID, { options }, { tables: { table: () => null }, limits: {} });
    expect("refused" in placed).toBe(false);
    if ("refused" in placed) throw new Error(placed.refused);

    expect(calcSheetSpecProblems(placed.spec)).toEqual([]);
    const rendered = renderCalcSheet(placed.spec, placed.evaluation);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("NFPA 13 FIRE SPRINKLER HYDRAULICS - RISER R-1 (PASS)");
    expect(rendered.text).toContain("Section: Branch & Main Segment Schedule");
    expect(rendered.text).toContain("Section: Water Supply Margin Summary");
    expect(rendered.text).toContain("Feed Main FM-1");
    expect(rendered.text).toContain("Riser R-1");
    expect(rendered.text).toContain("Hydraulic Status | PASS");
    expect(rendered.text).toContain("NFPA 13 28.2.2.1");
  });

  it("refuses unknown options, missing payload, and malformed JSON fail-closed", () => {
    expect("refused" in fireHydraulicsInputFromOptions({})).toBe(true);
    expect("refused" in fireHydraulicsInputFromOptions({ fh0: "{not json" })).toBe(true);
    const unknown = fireHydraulicsInputFromOptions({ ...fireHydraulicsSheetOptions(FIRE_HYDRAULICS_EXAMPLE), badKey: "x" });
    expect("refused" in unknown && unknown.refused).toContain("badKey");
    expect(FIRE_HYDRAULICS_TEMPLATE.id).toBe(FIRE_HYDRAULICS_SHEET_ID);
  });

  it("renders a FAIL calc sheet with warning section cleanly", () => {
    const failInput = FIRE_HYDRAULICS_REFERENCES[2]!.inputs as FireHydraulicsInput;
    const options = fireHydraulicsSheetOptions(failInput, { mark: "Dry Riser" });
    const placed = placeCalcSheet(emptyModel(), FIRE_HYDRAULICS_SHEET_ID, { options }, { tables: { table: () => null }, limits: {} });
    expect("refused" in placed).toBe(false);
    if ("refused" in placed) throw new Error(placed.refused);
    const rendered = renderCalcSheet(placed.spec, placed.evaluation);
    expect(rendered.text).toContain("DRY RISER (FAIL)");
    expect(rendered.text).toContain("Hydraulic Status | FAIL");
    expect(rendered.text).toContain("Section: Warnings");
  });
});
