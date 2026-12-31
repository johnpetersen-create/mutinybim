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

describe("construction loan, monthly loan balance, interest and levered equity IRR (issue #4441 Slice 2)", () => {
  function makeSmallModel(plannedStart = "2027-01-01", plannedFinish = "2027-02-28"): ModelState {
    let m: ModelState = { modelId: "cf-loan-small", revision: 1 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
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
      placement: { kind: "area", outline: rect(0, 0, 50, 20) }, // 1,000 SF
      size: { thicknessMm: 250 },
      values: { "struct.occupancy": "residential" },
    });
    run({
      type: "add_construction_stage",
      stageId: "st-build",
      name: "Build",
      order: 1,
      plannedStart,
      plannedFinish,
    });
    run({ type: "set_construction_stage", stageId: "st-build", elementIds: ["res-1"] });
    return m;
  }

  const SMALL_INPUT: CashFlowInput = {
    currency: "USD",
    capRate: 0.06,
    vacancy: 0,
    opex: { shareOfIncome: 0 },
    softCostShare: 0,
    land: usd(50_000),
    uses: {
      residential: {
        label: "Residential",
        hardCost: { amount: usd(100), per: "ft2" }, // $100,000
        rent: { amount: usd(12), per: "ft2", period: "year" }, // $12,000/yr = $1,000/mo
      },
    },
    timing: {
      landMonth: "2026-12",
      leaseUpMonths: 0,
      holdMonthsAfterBuild: 2,
      sellingCostShare: 0,
    },
  };

  it("keeps unlevered calls 100% backward compatible when loan is omitted", () => {
    const r = developmentCashFlow(makeSmallModel(), SMALL_INPUT);
    expect(r.loan).toBeNull();
    expect(r.assumptions.loan).toBeNull();
    expect(r.months.every((m) => m.loan === undefined)).toBe(true);
    expect(r.table.header).toHaveLength(8);
  });

  it("matches every hand-calculated cent for equity-first draws, capitalized interest, origination fee and payoff", () => {
    const r = developmentCashFlow(makeSmallModel(), {
      ...SMALL_INPUT,
      loan: {
        maxLtc: 0.6,
        annualInterestRate: 0.12, // 1.00% per month exact
        originationFeeShare: 0.01,
      },
    });
    expect(r.status).toBe("complete");
    expect(r.loan).not.toBeNull();
    const loan = r.loan!;

    // Month 0 (2026-12): $50,000 land funded by equity.
    expect(r.months[0]!.loan).toEqual({
      equityIn: usd(50_000),
      equityOut: usd(0),
      draw: usd(0),
      fee: usd(0),
      interest: usd(0),
      repayment: usd(0),
      endingBalance: usd(0),
      leveredCashFlow: usd(-50_000),
      cumulativeLeveredCashFlow: usd(-50_000),
    });

    // Month 1 (2027-01): $10,000 remaining equity + $40,000 first loan draw + $900 origination fee -> $40,900 balance.
    expect(r.months[1]!.loan).toEqual({
      equityIn: usd(10_000),
      equityOut: usd(0),
      draw: usd(40_000),
      fee: usd(900),
      interest: usd(0),
      repayment: usd(0),
      endingBalance: usd(40_900),
      leveredCashFlow: usd(-10_000),
      cumulativeLeveredCashFlow: usd(-60_000),
    });

    // Month 2 (2027-02): $409 interest (1% of $40,900) + $50,000 draw -> $91,309 balance.
    expect(r.months[2]!.loan).toEqual({
      equityIn: usd(0),
      equityOut: usd(0),
      draw: usd(50_000),
      fee: usd(0),
      interest: usd(409),
      repayment: usd(0),
      endingBalance: usd(91_309),
      leveredCashFlow: usd(0),
      cumulativeLeveredCashFlow: usd(-60_000),
    });

    // Month 3 (2027-03): $913.09 interest, $1,000 NOI repays loan -> $91,222.09 balance, $0 to equity.
    expect(r.months[3]!.loan).toEqual({
      equityIn: usd(0),
      equityOut: usd(0),
      draw: usd(0),
      fee: usd(0),
      interest: { minor: 91_309, currency: "USD" },
      repayment: usd(1_000),
      endingBalance: { minor: 9_122_209, currency: "USD" },
      leveredCashFlow: usd(0),
      cumulativeLeveredCashFlow: usd(-60_000),
    });

    // Month 4 (2027-04, sale): $912.22 interest, $92,134.31 payoff from $201,000 inflow -> $108,865.69 to equity.
    expect(r.months[4]!.loan).toEqual({
      equityIn: usd(0),
      equityOut: { minor: 10_886_569, currency: "USD" },
      draw: usd(0),
      fee: usd(0),
      interest: { minor: 91_222, currency: "USD" },
      repayment: { minor: 9_213_431, currency: "USD" },
      endingBalance: usd(0),
      leveredCashFlow: { minor: 10_886_569, currency: "USD" },
      cumulativeLeveredCashFlow: { minor: 4_886_569, currency: "USD" },
    });

    // Summary totals and exact whole-cent accounting invariants.
    expect(loan.loanCommitment).toEqual(usd(90_000));
    expect(loan.requiredEquity).toEqual(usd(60_000));
    expect(loan.totalDrawn).toEqual(usd(90_000));
    expect(loan.totalFees).toEqual(usd(900));
    expect(loan.totalInterest).toEqual({ minor: 223_431, currency: "USD" });
    expect(loan.totalRepayments).toEqual({ minor: 9_313_431, currency: "USD" });
    expect(loan.shortfall).toEqual(usd(0));
    expect(loan.maxLoanBalance).toEqual(usd(91_309));
    expect(loan.totalEquityIn).toEqual(usd(60_000));
    expect(loan.totalEquityOut).toEqual({ minor: 10_886_569, currency: "USD" });
    expect(loan.peakEquityNeeded).toEqual(usd(60_000));
    expect(loan.leveredProfit).toEqual({ minor: 4_886_569, currency: "USD" });
    expect(loan.leveredEquityMultiple).toBeCloseTo(10_886_569 / 6_000_000, 10);
    expect(loan.leveredIrrReason).toBeNull();
    expect(loan.leveredIrr!).toBeGreaterThan(r.summary.annualIrr!);

    // Exact whole-cent identities.
    expect(loan.totalEquityIn.minor + loan.totalDrawn.minor).toBe(r.summary.totalCost.minor);
    expect(loan.totalRepayments.minor).toBe(loan.totalDrawn.minor + loan.totalInterest.minor + loan.totalFees.minor);
    expect(loan.leveredProfit!.minor).toBe(r.summary.totalProfit.minor - loan.totalInterest.minor - loan.totalFees.minor);
    expect(r.assumptions.loan).toEqual({
      maxLtc: 0.6,
      annualInterestRate: 0.12,
      monthlyInterestRate: 0.01,
      originationFeeShare: 0.01,
      originationFee: usd(900),
      interestConvention: "beginning_balance_capitalized",
    });
    expect(r.table.header).toHaveLength(13);
  });

  it("produces positive levered IRR lift on the #4441 12-month vs 24-month worked example and reconciles to exact cents", () => {
    const loanTerms = { maxLtc: 0.65, annualInterestRate: 0.08, originationFeeShare: 0.01 };
    const b12 = developmentCashFlow(makeSingleStageModel("2027-01-01", "2027-12-31"), { ...WORKED_4441, loan: loanTerms });
    const b24 = developmentCashFlow(makeSingleStageModel("2027-01-01", "2028-12-31"), { ...WORKED_4441, loan: loanTerms });

    for (const r of [b12, b24]) {
      const l = r.loan!;
      expect(r.status).toBe("complete");
      expect(l.loanCommitment).toEqual(usd(4_550_000));
      expect(l.requiredEquity).toEqual(usd(2_450_000));
      expect(l.totalDrawn).toEqual(usd(4_550_000));
      expect(l.totalFees).toEqual(usd(45_500));
      expect(l.totalEquityIn).toEqual(usd(2_450_000));
      expect(l.peakEquityNeeded).toEqual(usd(2_450_000));
      expect(l.shortfall).toEqual(usd(0));
      expect(l.leveredIrrReason).toBeNull();
      // Exact whole-cent reconciliation across every month.
      let bal = 0;
      for (const m of r.months) {
        const ml = m.loan!;
        expect(ml.equityIn.minor + ml.draw.minor).toBe(m.land.minor + m.hardCost.minor + m.softCost.minor);
        bal = bal + ml.interest.minor + ml.draw.minor + ml.fee.minor - ml.repayment.minor;
        expect(ml.endingBalance.minor).toBe(bal);
      }
      expect(bal).toBe(0);
      expect(l.totalRepayments.minor).toBe(l.totalDrawn.minor + l.totalInterest.minor + l.totalFees.minor);
      expect(l.leveredProfit!.minor).toBe(r.summary.totalProfit.minor - l.totalInterest.minor - l.totalFees.minor);
      // Positive leverage: unlevered IRR > 8% loan rate -> levered IRR > unlevered IRR.
      expect(l.leveredIrr!).toBeGreaterThan(r.summary.annualIrr!);
      expect(l.leveredEquityMultiple!).toBeGreaterThan(r.summary.equityMultiple!);
    }

    // 24-month build accrues more interest and has a lower levered IRR than 12-month build.
    expect(b24.loan!.totalInterest.minor).toBeGreaterThan(b12.loan!.totalInterest.minor);
    expect(b12.loan!.leveredIrr!).toBeGreaterThan(b24.loan!.leveredIrr!);
  });

  it("handles zero-interest loan and flat originationFee cleanly", () => {
    const zeroRate = developmentCashFlow(makeSmallModel(), {
      ...SMALL_INPUT,
      loan: { maxLtc: 0.6, annualInterestRate: 0 },
    });
    expect(zeroRate.loan!.totalInterest).toEqual(usd(0));
    expect(zeroRate.loan!.totalFees).toEqual(usd(0));
    expect(zeroRate.loan!.totalRepayments).toEqual(usd(90_000));
    expect(zeroRate.loan!.leveredProfit).toEqual(zeroRate.summary.totalProfit);
    expect(zeroRate.loan!.leveredIrr!).toBeGreaterThan(zeroRate.summary.annualIrr!);

    const flatFee = developmentCashFlow(makeSmallModel(), {
      ...SMALL_INPUT,
      loan: { maxLtc: 0.6, annualInterestRate: 0, originationFee: usd(2_500) },
    });
    expect(flatFee.loan!.totalFees).toEqual(usd(2_500));
    expect(flatFee.loan!.totalRepayments).toEqual(usd(92_500));
    expect(flatFee.loan!.leveredProfit!.minor).toBe(flatFee.summary.totalProfit.minor - 250_000);
    expect(flatFee.assumptions.loan!.originationFeeShare).toBeNull();
    expect(flatFee.assumptions.loan!.originationFee).toEqual(usd(2_500));
  });

  it("reports exact shortfall and warning on an underwater sale instead of fabricating equity recovery", () => {
    // High exit cap rate (25%) cuts gross sale from $200k to $48k, well below the ~$92k loan balance.
    const underwater = developmentCashFlow(makeSmallModel(), {
      ...SMALL_INPUT,
      timing: { ...SMALL_INPUT.timing, exitCapRate: 0.25 },
      loan: { maxLtc: 0.6, annualInterestRate: 0.12, originationFeeShare: 0.01 },
    });
    const l = underwater.loan!;
    expect(l.shortfall.minor).toBeGreaterThan(0);
    expect(l.shortfall.minor).toBe(underwater.months[underwater.months.length - 1]!.loan!.endingBalance.minor);
    expect(l.totalEquityOut).toEqual(usd(0));
    expect(l.leveredEquityMultiple).toBe(0);
    expect(l.leveredIrr).toBeNull();
    expect(l.leveredIrrReason).toMatch(/zero or negative/i);
    expect(underwater.warnings.some((w) => w.code === "loan_shortfall")).toBe(true);
    // Exact balance sheet identity even when underwater:
    expect(l.totalRepayments.minor + l.shortfall.minor).toBe(l.totalDrawn.minor + l.totalInterest.minor + l.totalFees.minor);
    expect(l.leveredProfit!.minor - l.shortfall.minor).toBe(
      underwater.summary.totalProfit.minor - l.totalInterest.minor - l.totalFees.minor,
    );
  });

  it("returns null levered IRR with honest reason for 100% LTC (no equity outlay) and multi-sign-change equity flows", () => {
    // 100% LTC: equity puts in $0 -> IRR undefined, equity multiple null.
    const fullDebt = developmentCashFlow(makeSmallModel(), {
      ...SMALL_INPUT,
      loan: { maxLtc: 1, annualInterestRate: 0.06 },
    });
    expect(fullDebt.loan!.totalEquityIn).toEqual(usd(0));
    expect(fullDebt.loan!.leveredEquityMultiple).toBeNull();
    expect(fullDebt.loan!.leveredIrr).toBeNull();
    expect(fullDebt.loan!.leveredIrrReason).toMatch(/zero or positive/i);

    // Multi-sign-change levered series producing 2 real roots: [-100k, +230k, ~-104k] -> null leveredIrr with explicit reason.
    const multiSign = developmentCashFlow(makeSmallModel("2027-01-01", "2027-01-31"), {
      currency: "USD",
      capRate: 0.06,
      vacancy: 0,
      opex: { shareOfIncome: 0 },
      softCostShare: 0,
      land: usd(362_000),
      uses: {
        residential: {
          hardCost: { amount: usd(100), per: "ft2" }, // $100,000 in 2027-01
          rent: { amount: usd(2760), per: "ft2", period: "year" }, // $230,000/mo in 2027-02 and 2027-03
        },
      },
      timing: {
        landMonth: "2027-03", // late land outflow -> [-100k, +230k, ~-104k] (2 real IRRs)
        leaseUpMonths: 0,
        saleMonth: "2027-03",
        exitCapRate: 0.99,
        sellingCostShare: 0.99,
      },
      loan: { maxLtc: 0.01, annualInterestRate: 0 },
    });
    const signs = multiSign.months
      .map((m) => Math.sign(m.loan!.leveredCashFlow.minor))
      .filter((s) => s !== 0);
    expect(signs).toEqual([-1, 1, -1]);
    expect(multiSign.loan!.leveredIrr).toBeNull();
    expect(multiSign.loan!.leveredIrrReason).toMatch(/2 IRRs/i);
  });

  it("populates incomplete loan summary cleanly when a stage lacks planned dates", () => {
    const undatedModel = makeSmallModel();
    // Remove planned dates by using an undated stage model from Slice 1 helper.
    const incomplete = developmentCashFlow(makeSingleStageModel(), {
      ...WORKED_4441,
      loan: { maxLtc: 0.65, annualInterestRate: 0.08, originationFeeShare: 0.01 },
    });
    expect(undatedModel.modelId).toBe("cf-loan-small");
    expect(incomplete.status).toBe("incomplete");
    expect(incomplete.loan).not.toBeNull();
    expect(incomplete.loan!.loanCommitment).toEqual(usd(4_550_000));
    expect(incomplete.loan!.requiredEquity).toEqual(usd(2_450_000));
    expect(incomplete.loan!.totalFees).toEqual(usd(45_500));
    expect(incomplete.loan!.leveredIrr).toBeNull();
    expect(incomplete.loan!.leveredIrrReason).toContain("Main Build (st-build)");
  });

  it("refuses invalid loan inputs cleanly", () => {
    const model = makeSmallModel();
    const withLoan = (loan: unknown) => () =>
      developmentCashFlow(model, { ...SMALL_INPUT, loan: loan as CashFlowInput["loan"] });

    expect(withLoan({ maxLtc: 0, annualInterestRate: 0.08 })).toThrow(/maxLtc/);
    expect(withLoan({ maxLtc: -0.5, annualInterestRate: 0.08 })).toThrow(/maxLtc/);
    expect(withLoan({ maxLtc: 1.05, annualInterestRate: 0.08 })).toThrow(/maxLtc/);
    expect(withLoan({ maxLtc: Number.NaN, annualInterestRate: 0.08 })).toThrow(/maxLtc/);
    expect(withLoan({ maxLtc: 0.65, annualInterestRate: -0.01 })).toThrow(/annualInterestRate/);
    expect(withLoan({ maxLtc: 0.65, annualInterestRate: Number.POSITIVE_INFINITY })).toThrow(/annualInterestRate/);
    expect(withLoan({ maxLtc: 0.65, annualInterestRate: 0.08, originationFeeShare: -0.01 })).toThrow(/originationFeeShare/);
    expect(withLoan({ maxLtc: 0.65, annualInterestRate: 0.08, originationFeeShare: 1 })).toThrow(/originationFeeShare/);
    expect(
      withLoan({ maxLtc: 0.65, annualInterestRate: 0.08, originationFeeShare: 0.01, originationFee: usd(1000) }),
    ).toThrow(/not both/);
    expect(
      withLoan({ maxLtc: 0.65, annualInterestRate: 0.08, originationFee: { minor: -100, currency: "USD" } }),
    ).toThrow(/originationFee/);
    expect(
      withLoan({ maxLtc: 0.65, annualInterestRate: 0.08, originationFee: { minor: 1000, currency: "EUR" } }),
    ).toThrow(/every amount must be in USD/);
  });
});

describe("a floor that was there before the job", () => {
  it("adds no build cost, so having no construction stage doesn't leave the cash flow unscheduled", () => {
    const run = (m: ModelState, c: Record<string, unknown>) => {
      const r = withUpgradePolicy(() => true, () => executeCommand(m, c as unknown as Command));
      if (!r.ok) throw new Error(r.error.message);
      return r.model;
    };
    const unstaged = run(makeSingleStageModel("2027-01-01", "2027-12-31"), {
      type: "create_element", elementId: "res-old", kind: "slab", levelId: "L1", placement: { kind: "area", outline: rect(300, 0, 500, 120) },
      size: { thicknessMm: 250 }, values: { "struct.occupancy": "residential" },
    });
    expect(developmentCashFlow(unstaged, WORKED_4441).status).toBe("incomplete");
    const report = developmentCashFlow(run(unstaged, { type: "set_element_phases", ids: ["res-old"], phaseCreated: "phase-existing" }), WORKED_4441);
    expect(report.status).toBe("complete");
    // The new 24,000 SF floor alone is built; both floors earn rent.
    expect(report.summary.hardCost).toEqual(usd(4_800_000));
    expect(report.months.reduce((a, m) => a + m.hardCost.minor, 0)).toBe(usd(4_800_000).minor);
    expect(report.proForma.total.noi).toEqual(usd(1_200_000));
    expect(report.warnings.filter((w) => w.code === "existing").map((w) => w.ids)).toEqual([["res-old"]]);
  });
});

describe("income from what was there before the job", () => {
  /** An existing and a new office floor of 10,000 SF each. The new one is built over 2027 and 2028. */
  function halfExisting({ build = true }: { build?: boolean } = {}): ModelState {
    let m: ModelState = { modelId: "cf-existing", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const run = (c: Record<string, unknown>) => {
      const r = withUpgradePolicy(() => true, () => executeCommand(m, c as unknown as Command));
      if (!r.ok) throw new Error(r.error.message);
      m = r.model;
    };
    run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    const floor = (elementId: string, x: number) =>
      run({ type: "create_element", elementId, kind: "slab", levelId: "L1", placement: { kind: "area", outline: rect(x, 0, x + 100, 100) }, size: { thicknessMm: 250 }, values: { "struct.occupancy": "office" } });
    floor("old", 0);
    run({ type: "set_element_phases", ids: ["old"], phaseCreated: "phase-existing" });
    if (build) {
      floor("new", 200);
      run({ type: "add_construction_stage", stageId: "st", name: "Build", order: 1, plannedStart: "2027-01-01", plannedFinish: "2028-12-31" });
      run({ type: "set_construction_stage", stageId: "st", elementIds: ["new"] });
    }
    return m;
  }

  /** $30/SF a year on 10,000 SF is $300,000 a floor, $25,000 a month. The new floor costs $2,000,000. */
  const input = (timing: Partial<CashFlowInput["timing"]> = {}, more: Partial<CashFlowInput> = {}): CashFlowInput => ({
    currency: "USD", capRate: 0.06, vacancy: 0, opex: { shareOfIncome: 0 }, softCostShare: 0,
    uses: { office: { hardCost: { amount: usd(200), per: "ft2" }, rent: { amount: usd(30), per: "ft2", period: "year" } } },
    timing: { leaseUpMonths: 12, holdMonthsAfterBuild: 12, sellingCostShare: 0, ...timing },
    ...more,
  });
  const income = (r: ReturnType<typeof developmentCashFlow>) => r.months.map((m) => m.operatingIncome.minor / 100);
  const warned = (r: ReturnType<typeof developmentCashFlow>) => r.warnings.filter((w) => w.code === "existing_income").map((w) => w.message);

  it("counts it through the build, leases up only the new floor, and says so with the amount", () => {
    const r = developmentCashFlow(halfExisting(), input());
    expect(r.proForma.total.existing.noi).toEqual(usd(300_000));
    // 24 build months at $25,000, then $25,000 plus the new floor's $25,000 over 12 months of lease-up.
    expect(income(r).slice(0, 24)).toEqual(Array(24).fill(25_000));
    expect(income(r)[24]).toBeCloseTo(25_000 + 25_000 / 12, 2);
    expect(income(r)[35]).toBe(50_000);
    // $600,000 in the build, then 12 × $25,000 + $25,000 × (1 + … + 12) / 12.
    expect(r.summary.totalIncome.minor / 100).toBeCloseTo(600_000 + 300_000 + 162_500, 0);
    expect(r.assumptions.existingIncomeShare).toBe(1);
    expect(warned(r)).toEqual([expect.stringMatching(/^No timing\.existingIncomeShare given.* let from 2027-01, through construction: \$25,000\.00 a month/)]);
  });

  it("takes the share that stays let, and leases up the rest with the new floors", () => {
    const empty = developmentCashFlow(halfExisting(), input({ existingIncomeShare: 0 }));
    // Both floors lease up together: $50,000 × 6.5.
    expect(income(empty).slice(0, 24)).toEqual(Array(24).fill(0));
    expect(empty.summary.totalIncome.minor / 100).toBeCloseTo(325_000, 0);
    const some = developmentCashFlow(halfExisting(), input({ existingIncomeShare: 0.4 }));
    expect(income(some).slice(0, 24)).toEqual(Array(24).fill(10_000));
    expect(income(some)[24]).toBeCloseTo(10_000 + 40_000 / 12, 2);
    expect(income(some)[35]).toBe(50_000);
    // A share that was given is an answer, not something to warn about.
    expect([empty, some].map((r) => [r.assumptions.existingIncomeShare, warned(r)])).toEqual([[0, []], [0.4, []]]);
    // Rent during the build raises the return and lowers the cash needed.
    const full = developmentCashFlow(halfExisting(), input());
    expect(full.summary.annualIrr!).toBeGreaterThan(some.summary.annualIrr!);
    expect(some.summary.annualIrr!).toBeGreaterThan(empty.summary.annualIrr!);
    expect([full, empty].map((r) => r.summary.peakCashNeeded!.minor / 100)).toEqual([1_400_000, 2_000_000]);
  });

  it("starts with the land, before or during the build", () => {
    const early = developmentCashFlow(halfExisting(), input({ landMonth: "2026-10" }, { land: usd(1_000_000) }));
    expect([early.months[0]!.month, income(early).slice(0, 27)]).toEqual(["2026-10", Array(27).fill(25_000)]);
    const late = developmentCashFlow(halfExisting(), input({ landMonth: "2027-03" }, { land: usd(1_000_000) }));
    expect(income(late).slice(0, 4)).toEqual([0, 0, 25_000, 25_000]);
    expect(warned(late)[0]).toContain("from 2027-03");
    // Paid for after the build: nothing was assumed about the build, so there is nothing to say.
    const after = developmentCashFlow(halfExisting(), input({ landMonth: "2029-02" }, { land: usd(1_000_000) }));
    expect([income(after).slice(0, 24), warned(after)]).toEqual([Array(24).fill(0), []]);
    // January is after construction, but the existing floor is acquired in February.
    expect(income(after)[24]).toBeCloseTo(25_000 / 12, 2);
    expect(income(after)[25]).toBeCloseTo(25_000 + 2 * 25_000 / 12, 2);
    const instant = developmentCashFlow(halfExisting(), input({ landMonth: "2029-02", leaseUpMonths: 0, existingIncomeShare: 0.4 }));
    expect(income(instant).slice(24, 26)).toEqual([25_000, 50_000]);
  });

  it("earns from the purchase to the sale when nothing is built", () => {
    const r = developmentCashFlow(halfExisting({ build: false }), input({ landMonth: "2027-01", saleMonth: "2028-12", holdMonthsAfterBuild: undefined }, { land: usd(4_000_000) }));
    expect(income(r)).toEqual(Array(24).fill(25_000));
    expect(warned(r)).toEqual([expect.stringContaining("from 2027-01: $25,000.00 a month")]);
  });

  it("repays the loan with it once the loan is drawn, and nets each month in the levered multiple", () => {
    const r = developmentCashFlow(halfExisting(), input({}, { loan: { maxLtc: 0.6, annualInterestRate: 0.08 } }));
    const loan = r.loan!;
    // Equity pays the first $800,000 of cost, and the rent of those months goes back to it.
    expect(r.months[0]!.loan).toMatchObject({ draw: usd(0), equityOut: usd(25_000), repayment: usd(0) });
    const drawn = r.months.filter((m) => m.loan!.draw.minor > 0 && m.loan!.equityIn.minor === 0);
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.every((m) => m.loan!.repayment.minor === usd(25_000).minor)).toBe(true);
    expect(loan.totalEquityIn.minor + loan.totalDrawn.minor).toBe(r.summary.totalCost.minor);
    expect(loan.totalRepayments.minor).toBe(loan.totalDrawn.minor + loan.totalInterest.minor);
    expect(loan.leveredProfit!.minor).toBe(r.summary.totalProfit.minor - loan.totalInterest.minor);
    const empty = developmentCashFlow(halfExisting(), input({ existingIncomeShare: 0 }, { loan: { maxLtc: 0.6, annualInterestRate: 0.08 } }));
    expect(loan.totalInterest.minor).toBeLessThan(empty.loan!.totalInterest.minor);
    // A loan too small to draw a cent leaves equity with the project's own cash flow, so the same multiple.
    const none = developmentCashFlow(halfExisting(), input({}, { loan: { maxLtc: 1e-12, annualInterestRate: 0 } }));
    expect(none.loan!.totalDrawn.minor).toBe(0);
    expect(none.loan!.leveredEquityMultiple).toBe(none.summary.equityMultiple);
  });

  it("changes nothing when the job builds everything, and refuses a share that isn't one", () => {
    const r = developmentCashFlow(makeSingleStageModel("2027-01-01", "2027-12-31"), WORKED_4441);
    expect([r.proForma.total.existing.noi, warned(r), r.summary.totalIncome]).toEqual([usd(0), [], usd(775_000)]);
    expect(() => developmentCashFlow(halfExisting(), input({ existingIncomeShare: 1.5 }))).toThrow(/timing\.existingIncomeShare is a share from 0 to 1/);
  });
});
