// SPDX-License-Identifier: Apache-2.0
/**
 * Development cash flow with one construction loan and levered equity IRR:
 * draws a 24,000 SF residential building in a dated construction stage and
 * compares unlevered cash flow against a 65% LTC construction loan (8% annual
 * interest capitalized monthly, 1% origination fee) across 12-month and
 * 24-month build schedules using cost.cashFlow (issue #4441 Slice 2).
 *
 * Equity goes in first up to (totalCost - loanCommitment), then the loan draws
 * for remaining costs up to maxLtc * totalCost. Interest accrues monthly at
 * annualInterestRate / 12 on the beginning-of-month balance and is capitalized.
 * Lease-up NOI and net sale proceeds repay the loan before equity distributions.
 *
 * The assumptions below are PLACEHOLDERS for illustration only and are never
 * written to the model. Not for underwriting.
 *
 * npm run example -- development-cash-flow-loan
 */
import { building, cost, defineScript, schedule, units, type CashFlowInput, type CashFlowLoanInput } from "@permitzip/bim-script";

const { ft } = units;
const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });
const at = (x: number, y: number) => ({ x: ft(2400 + x), y: ft(2400 + y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
const GROUP = "group-cf-loan-massing";

// PLACEHOLDER construction loan terms, for illustration only.
const LOAN: CashFlowLoanInput = {
  maxLtc: 0.65,
  annualInterestRate: 0.08,
  originationFeeShare: 0.01,
};

// PLACEHOLDER development assumptions, for illustration only. Replace every figure with your own.
const makeInput = (opts: { stageDates?: CashFlowInput["timing"]["stageDates"]; loan?: CashFlowLoanInput } = {}): CashFlowInput => ({
  currency: "USD",
  groups: [GROUP],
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
    ...(opts.stageDates ? { stageDates: opts.stageDates } : {}),
  },
  ...(opts.loan ? { loan: opts.loan } : {}),
});

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Construction loan cash flow and levered equity IRR (unlevered vs 65% LTC)");
    ctx.note({ publicNote: "Draw a 24,000 SF sample floor in a dated 12-month construction stage and compare unlevered vs 65% LTC construction loan monthly cash flow and equity IRR from placeholder assumptions." });

    const existing = ctx.model.levels().find((l) => l.kind === "level" && l.name === "Level 1");
    const level = existing ? existing.id : building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const slab = building.floor(ctx, {
      level,
      points: rect(0, 0, 200, 120),
      thickness: units.in(10),
      occupancy: "residential",
      values: { "development.building": "Building 1" },
    });

    if (!ctx.model.find(GROUP)) ctx.edit({ type: "create_group", groupId: GROUP, name: "Cash flow loan massing" });
    ctx.edit({ type: "assign_elements_to_group", groupId: GROUP, ids: [slab] });

    const stageId = schedule.addStage(ctx, {
      id: "stage-cf-loan-main",
      name: "Main Build (12 months)",
      plannedStart: "2027-01-01",
      plannedFinish: "2027-12-31",
      elementIds: [slab],
    });

    const unlevered12 = cost.cashFlow(ctx, makeInput());
    const levered12 = cost.cashFlow(ctx, makeInput({ loan: LOAN }));
    const levered24 = cost.cashFlow(ctx, makeInput({
      stageDates: { [stageId]: { start: "2027-01-01", finish: "2028-12-31" } },
      loan: LOAN,
    }));

    const row = (label: string, r: ReturnType<typeof cost.cashFlow>) => ({
      scenario: label,
      months: r.months.length,
      totalCostUsd: r.summary.totalCost.minor / 100,
      loanCommitmentUsd: r.loan ? r.loan.loanCommitment.minor / 100 : 0,
      totalInterestUsd: r.loan ? r.loan.totalInterest.minor / 100 : 0,
      totalFeesUsd: r.loan ? r.loan.totalFees.minor / 100 : 0,
      maxLoanBalanceUsd: r.loan?.maxLoanBalance ? r.loan.maxLoanBalance.minor / 100 : 0,
      peakEquityUsd: r.loan?.peakEquityNeeded ? r.loan.peakEquityNeeded.minor / 100 : (r.summary.peakCashNeeded ? r.summary.peakCashNeeded.minor / 100 : null),
      profitUsd: r.loan?.leveredProfit ? r.loan.leveredProfit.minor / 100 : r.summary.totalProfit.minor / 100,
      equityMultiple: r.loan
        ? (r.loan.leveredEquityMultiple !== null ? Number(r.loan.leveredEquityMultiple.toFixed(3)) : null)
        : (r.summary.equityMultiple !== null ? Number(r.summary.equityMultiple.toFixed(3)) : null),
      unleveredIrrPct: r.summary.annualIrr !== null ? Number((r.summary.annualIrr * 100).toFixed(1)) : null,
      leveredIrrPct: r.loan?.leveredIrr !== null && r.loan?.leveredIrr !== undefined ? Number((r.loan.leveredIrr * 100).toFixed(1)) : null,
    });

    ctx.report("Unlevered vs 65% LTC construction loan (placeholder assumptions — not for underwriting)", [
      row("12-month build (unlevered)", unlevered12),
      row("12-month build (65% LTC, 8%, 1% fee)", levered12),
      row("24-month build (65% LTC, 8%, 1% fee)", levered24),
    ]);
    ctx.report("12-month build levered cash flow table", levered12.table);
  },
});
