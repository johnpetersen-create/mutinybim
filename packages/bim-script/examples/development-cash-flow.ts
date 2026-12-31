// SPDX-License-Identifier: Apache-2.0
/**
 * Unlevered monthly development cash flow and IRR from construction stage
 * planned dates: draws a 24,000 SF residential building assigned to a dated
 * construction stage and compares a 12-month build against a 24-month build
 * using cost.cashFlow (the worked example from issue #4441).
 *
 * Both schedules share the same $7.0M total development cost ($1.0M land in
 * month 0, $4.8M hard cost + 25% soft cost = $6.0M build), $600,000/yr NOI,
 * 6-month linear lease-up, and sale 18 months after build ends at a 6% cap
 * rate ($10.0M value), yet yield ~24.1% vs ~18.1% unlevered annual IRR.
 *
 * The assumptions below are PLACEHOLDERS for illustration only and are never
 * written to the model. Not for underwriting.
 *
 * npm run example -- development-cash-flow
 */
import { building, cost, defineScript, schedule, units, type CashFlowInput } from "@permitzip/bim-script";

const { ft } = units;
const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });
const at = (x: number, y: number) => ({ x: ft(2400 + x), y: ft(2400 + y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
const GROUP = "group-cf-massing";

// PLACEHOLDER assumptions, for illustration only. Replace every figure with your own.
const baseInput = (stageDates?: CashFlowInput["timing"]["stageDates"]): CashFlowInput => ({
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
    ...(stageDates ? { stageDates } : {}),
  },
});

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Monthly development cash flow and unlevered IRR (12-month vs 24-month build)");
    ctx.note({ publicNote: "Draw a 24,000 SF sample floor in a dated 12-month construction stage and compare 12-month vs 24-month unlevered monthly cash flow and IRR from placeholder assumptions." });

    const existing = ctx.model.levels().find((l) => l.kind === "level" && l.name === "Level 1");
    const level = existing ? existing.id : building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const slab = building.floor(ctx, {
      level,
      points: rect(0, 0, 200, 120),
      thickness: units.in(10),
      occupancy: "residential",
      values: { "development.building": "Building 1" },
    });

    if (!ctx.model.find(GROUP)) ctx.edit({ type: "create_group", groupId: GROUP, name: "Cash flow massing" });
    ctx.edit({ type: "assign_elements_to_group", groupId: GROUP, ids: [slab] });

    const stageId = schedule.addStage(ctx, {
      id: "stage-cf-main",
      name: "Main Build (12 months)",
      plannedStart: "2027-01-01",
      plannedFinish: "2027-12-31",
      elementIds: [slab],
    });

    // 12-month build read directly from the stage's planned dates in the model.
    const build12 = cost.cashFlow(ctx, baseInput());
    // 24-month build compared via an in-memory timing.stageDates override (no model edit).
    const build24 = cost.cashFlow(ctx, baseInput({
      [stageId]: { start: "2027-01-01", finish: "2028-12-31" },
    }));

    const summarize = (label: string, r: ReturnType<typeof cost.cashFlow>) => ({
      schedule: label,
      status: r.status,
      months: r.months.length,
      saleMonth: r.saleMonth,
      totalCostUsd: r.summary.totalCost.minor / 100,
      totalIncomeUsd: r.summary.totalIncome.minor / 100,
      netSaleUsd: r.summary.netSaleProceeds.minor / 100,
      totalProfitUsd: r.summary.totalProfit.minor / 100,
      peakCashNeededUsd: r.summary.peakCashNeeded ? r.summary.peakCashNeeded.minor / 100 : null,
      equityMultiple: r.summary.equityMultiple !== null ? Number(r.summary.equityMultiple.toFixed(3)) : null,
      annualIrrPct: r.summary.annualIrr !== null ? Number((r.summary.annualIrr * 100).toFixed(1)) : null,
    });

    ctx.report("Schedule comparison (placeholder assumptions — not for underwriting)", [
      summarize("12-month build", build12),
      summarize("24-month build", build24),
    ]);
    ctx.report("12-month build cash flow table", build12.table);
  },
});
