/**
 * @jest-environment node
 *
 * Monthly unlevered development cash flow and IRR (`cost.cashFlow` in the
 * script kit), including the exact worked example from issue #4441:
 *   $7.0M TDC ($1.0M land in month 0 + $6.0M build spread evenly over 12 vs 24 months),
 *   $600,000/yr stabilized NOI, 6% cap rate ($10.0M value), 6-month linear lease-up,
 *   sale 18 months after build ends -> ~24.1% vs ~18.1% annual unlevered IRR.
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { developmentCashFlow, ProFormaInputError, solveMonthlyIrr, type CashFlowInput } from "../src";

const FT = 304.8;
const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });
const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0 * FT, y: y0 * FT },
  { x: x1 * FT, y: y0 * FT },
  { x: x1 * FT, y: y1 * FT },
  { x: x0 * FT, y: y1 * FT },
];

function makeSingleStageModel(plannedStart?: string, plannedFinish?: string): ModelState {
  let m: ModelState = { modelId: "cf-4441", revision: 1 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const run = (c: Record<string, unknown>) => {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c as unknown as Command));
    if (!r.ok) throw new Error(r.error.message);
    m = r.model;
  };
  run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  run({
    type: "create_element",
    elementId: "res-1",
    kind: "slab",
    levelId: "L1",
    placement: { kind: "area", outline: rect(0, 0, 200, 120) }, // 24,000 SF
    size: { thicknessMm: 250 },
    values: { "struct.occupancy": "residential", "development.building": "Building 1" },
  });
  run({
    type: "add_construction_stage",
    stageId: "st-build",
    name: "Main Build",
    order: 1,
    ...(plannedStart ? { plannedStart } : {}),
    ...(plannedFinish ? { plannedFinish } : {}),
  });
  run({ type: "set_construction_stage", stageId: "st-build", elementIds: ["res-1"] });
  return m;
}

/** Worked #4441 assumptions: 24,000 SF * $200 = $4.8M hard + 25% soft ($1.2M) = $6.0M build + $1.0M land = $7.0M TDC; $600k/yr NOI; 6% cap = $10.0M value. */
const WORKED_4441: CashFlowInput = {
  currency: "USD",
  capRate: 0.06,
  vacancy: 0,
  opex: { shareOfIncome: 0 },
  softCostShare: 0.25,
  land: usd(1_000_000),
  uses: {
    residential: {
      label: "Residential",
      hardCost: { amount: usd(200), per: "ft2" },
      rent: { amount: usd(25), per: "ft2", period: "year" },
    },
  },
  timing: {
    landMonth: "2026-12",
    leaseUpMonths: 6,
    holdMonthsAfterBuild: 18,
    sellingCostShare: 0,
  },
};

describe("issue #4441 worked example: 12-month build vs 24-month build", () => {
  const build12 = developmentCashFlow(makeSingleStageModel("2027-01-01", "2027-12-31"), WORKED_4441);
  const build24 = developmentCashFlow(makeSingleStageModel("2027-01-01", "2028-12-31"), WORKED_4441);

  it("matches the identical pro forma figures and produces ~24.1% vs ~18.1% annual unlevered IRR", () => {
    expect(build12.status).toBe("complete");
    expect(build24.status).toBe("complete");

    // Identical pro forma metrics on both schedules.
    for (const r of [build12, build24]) {
      expect(r.proForma.total.hardCost).toEqual(usd(4_800_000));
      expect(r.proForma.total.softCost).toEqual(usd(1_200_000));
      expect(r.proForma.total.land).toEqual(usd(1_000_000));
      expect(r.proForma.total.totalDevelopmentCost).toEqual(usd(7_000_000));
      expect(r.proForma.total.noi).toEqual(usd(600_000));
      expect(r.proForma.total.stabilizedValue).toEqual(usd(10_000_000));
      expect(r.proForma.total.yieldOnCost).toBeCloseTo(600_000 / 7_000_000, 10);
      expect(r.summary.peakCashNeeded).toEqual(usd(7_000_000));
      // 6-month linear ramp (1/6..6/6 = 3.5 months of $50k = $175k) + 12 stabilized months ($600k) = $775k operating income.
      expect(r.summary.totalIncome).toEqual(usd(775_000));
      expect(r.summary.netSaleProceeds).toEqual(usd(10_000_000));
      expect(r.summary.totalProfit).toEqual(usd(3_775_000));
      expect(r.summary.equityMultiple).toBeCloseTo(10_775_000 / 7_000_000, 10);
      expect(r.summary.irrReason).toBeNull();
    }

    // 12-month build: month 0 (2026-12) + 12 build + 18 hold = 31 rows; effective annual IRR ≈ 24.08% (24.1%).
    expect(build12.months).toHaveLength(31);
    expect(build12.months[0]!.month).toBe("2026-12");
    expect(build12.months[0]!.netCashFlow).toEqual(usd(-1_000_000));
    expect(build12.saleMonth).toBe("2029-06");
    expect(build12.summary.annualIrr!).toBeCloseTo(0.2408, 3);
    expect((build12.summary.annualIrr! * 100).toFixed(1)).toBe("24.1");

    // 24-month build: month 0 (2026-12) + 24 build + 18 hold = 43 rows; effective annual IRR ≈ 18.09% (18.1%).
    expect(build24.months).toHaveLength(43);
    expect(build24.saleMonth).toBe("2030-06");
    expect(build24.summary.annualIrr!).toBeCloseTo(0.1809, 3);
    expect((build24.summary.annualIrr! * 100).toFixed(1)).toBe("18.1");
  });

  it("reconciles monthly hard cost, soft cost and land to the pro forma in exact whole cents", () => {
    // Choose a 7-month build with an odd prime cost to force cent remainders on both hard and soft cost.
    const model = makeSingleStageModel("2027-01-01", "2027-07-31");
    const report = developmentCashFlow(model, {
      ...WORKED_4441,
      softCostShare: 0.173,
      land: { minor: 123_456_789, currency: "USD" },
      uses: {
        residential: {
          label: "Residential",
          hardCost: { amount: { minor: 19_999, currency: "USD" }, per: "ft2" },
          rent: { amount: usd(25), per: "ft2", period: "year" },
        },
      },
      timing: {
        landMonth: "2026-12",
        leaseUpMonths: 3,
        saleMonth: "2028-12",
        sellingCostShare: 0.025,
      },
    });
    expect(report.status).toBe("complete");
    const sum = (pick: (r: (typeof report.months)[number]) => number) => report.months.reduce((a, r) => a + pick(r), 0);
    expect(sum((r) => r.hardCost.minor)).toBe(report.proForma.total.hardCost.minor);
    expect(sum((r) => r.softCost.minor)).toBe(report.proForma.total.softCost.minor);
    expect(sum((r) => r.land.minor)).toBe(report.proForma.total.land.minor);
    expect(sum((r) => r.netCashFlow.minor)).toBe(report.summary.totalProfit.minor);
    expect(report.months[report.months.length - 1]!.cumulativeCashFlow.minor).toBe(report.summary.totalProfit.minor);
    expect(report.summary.totalCost.minor).toBe(report.proForma.total.totalDevelopmentCost.minor);
    expect(report.summary.sellingCost.minor).toBeGreaterThan(0);
    expect(report.summary.netSaleProceeds.minor).toBe(report.summary.grossSaleProceeds.minor - report.summary.sellingCost.minor);
  });

  it("is a pure read: touches no model elements and stores no money", () => {
    const model = makeSingleStageModel("2027-01-01", "2027-12-31");
    const before = JSON.stringify(model.elements);
    const r1 = developmentCashFlow(model, WORKED_4441);
    const r2 = developmentCashFlow(model, WORKED_4441);
    expect(r2).toEqual(r1);
    expect(JSON.stringify(model.elements)).toBe(before);
    expect(before).not.toContain("minor");
  });
});

describe("missing stage dates, zero-cost stages, multi-stage schedules and overrides", () => {
  function twoStageModel(stage2Dated: boolean): ModelState {
    let m: ModelState = { modelId: "cf-two-stage", revision: 2 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const run = (c: Record<string, unknown>) => {
      const r = withUpgradePolicy(() => true, () => executeCommand(m, c as unknown as Command));
      if (!r.ok) throw new Error(r.error.message);
      m = r.model;
    };
    run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    run({
      type: "create_element", elementId: "s1", kind: "slab", levelId: "L1",
      placement: { kind: "area", outline: rect(0, 0, 100, 100) }, size: { thicknessMm: 250 },
      values: { "struct.occupancy": "residential" },
    });
    run({
      type: "create_element", elementId: "s2", kind: "slab", levelId: "L1",
      placement: { kind: "area", outline: rect(120, 0, 220, 100) }, size: { thicknessMm: 250 },
      values: { "struct.occupancy": "residential" },
    });
    run({
      type: "create_element", elementId: "s3-zero", kind: "slab", levelId: "L1",
      placement: { kind: "area", outline: rect(240, 0, 260, 20) }, size: { thicknessMm: 250 },
      values: { "struct.occupancy": "amenity" },
    });
    run({ type: "add_construction_stage", stageId: "st-1", name: "Phase 1", order: 1, plannedStart: "2027-01-01", plannedFinish: "2027-06-30" });
    run({
      type: "add_construction_stage", stageId: "st-2", name: "Phase 2", order: 2,
      ...(stage2Dated ? { plannedStart: "2027-07-01", plannedFinish: "2027-12-31" } : {}),
    });
    run({ type: "add_construction_stage", stageId: "st-zero", name: "Free Amenity", order: 3 });
    run({ type: "set_construction_stage", stageId: "st-1", elementIds: ["s1"] });
    run({ type: "set_construction_stage", stageId: "st-2", elementIds: ["s2"] });
    run({ type: "set_construction_stage", stageId: "st-zero", elementIds: ["s3-zero"] });
    return m;
  }

  const twoStageInput: CashFlowInput = {
    ...WORKED_4441,
    uses: {
      residential: WORKED_4441.uses.residential!,
      amenity: { label: "Amenity" }, // $0 hard cost
    },
  };

  it("names stages with cost but no planned dates instead of guessing, and ignores zero-cost undated stages", () => {
    const incomplete = developmentCashFlow(twoStageModel(false), twoStageInput);
    expect(incomplete.status).toBe("incomplete");
    expect(incomplete.months).toEqual([]);
    expect(incomplete.summary.annualIrr).toBeNull();
    expect(incomplete.summary.peakCashNeeded).toBeNull();
    expect(incomplete.summary.irrReason).toContain("Phase 2 (st-2)");
    expect(incomplete.unscheduledStages).toHaveLength(1);
    expect(incomplete.unscheduledStages[0]).toMatchObject({
      stageId: "st-2",
      stageName: "Phase 2",
      reason: "missing_planned_dates",
    });
    expect(incomplete.warnings.some((w) => w.code === "unscheduled_stage" && w.message.includes("st-2"))).toBe(true);

    // Zero-cost undated stage `st-zero` does NOT block when `st-2` is dated.
    const complete = developmentCashFlow(twoStageModel(true), twoStageInput);
    expect(complete.status).toBe("complete");
    expect(complete.unscheduledStages).toEqual([]);
    expect(complete.stages.map((s) => s.stageId)).toEqual(["st-1", "st-2"]);
  });

  it("accepts script-supplied stageDates overrides for undated stages and reconciles exact totals", () => {
    const report = developmentCashFlow(twoStageModel(false), {
      ...twoStageInput,
      timing: {
        ...twoStageInput.timing,
        softCostSpread: "even_over_build",
        stageDates: {
          "st-2": { start: "2027-07-01", finish: "2027-12-31" },
        },
      },
    });
    expect(report.status).toBe("complete");
    expect(report.stages.find((s) => s.stageId === "st-2")?.dateSource).toBe("override");
    expect(report.months.reduce((a, r) => a + r.hardCost.minor, 0)).toBe(report.proForma.total.hardCost.minor);
    expect(report.months.reduce((a, r) => a + r.softCost.minor, 0)).toBe(report.proForma.total.softCost.minor);
  });
});

describe("IRR edge cases and input refusals", () => {
  it("returns null with explicit reason for all-negative, all-positive, zero, no-root and multi-root cash flows", () => {
    const allNeg = solveMonthlyIrr([-1000, -500, -250]);
    expect(allNeg.annualIrr).toBeNull();
    expect(allNeg.reason).toMatch(/zero or negative/i);

    const allPos = solveMonthlyIrr([1000, 500, 250]);
    expect(allPos.annualIrr).toBeNull();
    expect(allPos.reason).toMatch(/zero or positive/i);

    const allZero = solveMonthlyIrr([0, 0, 0]);
    expect(allZero.annualIrr).toBeNull();
    expect(allZero.reason).toMatch(/all monthly net cash flows are zero/i);

    // Classic two-root polynomial: -100 + 230/(1+r) - 132/(1+r)^2 = 0 has roots r = 10% and r = 20%.
    const twoRoots = solveMonthlyIrr([-100_00, 230_00, -132_00]);
    expect(twoRoots.annualIrr).toBeNull();
    expect(twoRoots.reason).toMatch(/multiple|2 IRRs/i);

    // No real root: -100 + 150/(1+r) - 100/(1+r)^2 < 0 for all r > -1.
    const noRoot = solveMonthlyIrr([-100_00, 150_00, -100_00]);
    expect(noRoot.annualIrr).toBeNull();
    expect(noRoot.reason).toMatch(/no real irr/i);

    // Tangent double root: -100 + 200/(1+r) - 100/(1+r)^2 = -100 * (1 - 1/(1+r))^2 <= 0.
    const tangent = solveMonthlyIrr([-100_00, 200_00, -100_00]);
    expect(tangent.annualIrr).toBeNull();
    expect(tangent.reason).toMatch(/tangent/i);

    // Standard single-sign-change negative return: invest $100, get back $50 in month 12 -> annual IRR = -50%.
    const negReturn = solveMonthlyIrr([-100_00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 50_00]);
    expect(negReturn.reason).toBeNull();
    expect(negReturn.annualIrr!).toBeCloseTo(-0.5, 6);
  });

  it("produces null IRR when a project has zero rent and zero sale proceeds", () => {
    const model = makeSingleStageModel("2027-01-01", "2027-06-30");
    const report = developmentCashFlow(model, {
      ...WORKED_4441,
      uses: { residential: { hardCost: { amount: usd(200), per: "ft2" } } },
    });
    expect(report.status).toBe("complete");
    expect(report.summary.annualIrr).toBeNull();
    expect(report.summary.irrReason).toMatch(/zero or negative/i);
    expect(report.summary.equityMultiple).toBe(0);
  });

  it("refuses missing landMonth when land > 0, ambiguous sale timing, and invalid dates", () => {
    const model = makeSingleStageModel("2027-01-01", "2027-12-31");
    expect(() =>
      developmentCashFlow(model, {
        ...WORKED_4441,
        timing: { leaseUpMonths: 6, holdMonthsAfterBuild: 18 },
      }),
    ).toThrow(/landMonth.*required/);

    expect(() =>
      developmentCashFlow(model, {
        ...WORKED_4441,
        timing: { landMonth: "2026-12", leaseUpMonths: 6 },
      }),
    ).toThrow(ProFormaInputError);

    expect(() =>
      developmentCashFlow(model, {
        ...WORKED_4441,
        timing: { landMonth: "2026-12", leaseUpMonths: 6, holdMonthsAfterBuild: 18, saleMonth: "2029-06" },
      }),
    ).toThrow(/not both/);

    expect(() =>
      developmentCashFlow(model, {
        ...WORKED_4441,
        timing: { landMonth: "2026-12", leaseUpMonths: 6, saleMonth: "2027-06" },
      }),
    ).toThrow(/cannot be before the final build month/);
  });
});
