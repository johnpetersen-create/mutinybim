// SPDX-License-Identifier: Apache-2.0
import {
  addCalendarMonths,
  apportionInteger,
  calendarMonthIndex,
  calendarMonthsBetween,
  isCalendarMonth,
  isPlannedDate,
  spreadOverStageDates,
  type ModelState,
  type UnscheduledStageReason,
} from "@permitzip/bim-kernel";
import { addMoney, formatMoney, money, multiplyMoney, zeroMoney, type MoneyAmount } from "@permitzip/bim-units";
import {
  checkProFormaInput,
  ProFormaInputError,
  schematicProForma,
  type ProFormaInput,
  type ProFormaReport,
  type ProFormaWarning,
} from "./schematic-pro-forma";

/**
 * Monthly development cash flow, optional construction loan, and unlevered /
 * levered IRR worked from the model's construction stage planned dates and one
 * party's private assumptions, in the reader's process only. Nothing about
 * money is ever stored in the model.
 *
 * Hard cost is read per construction stage via `schematicProForma` and spread
 * evenly in whole cents across each stage's planned calendar months using the
 * kernel's `spreadOverStageDates` primitive. Soft cost is apportioned across
 * build months so monthly totals reconcile exactly to the pro forma's hard
 * cost, soft cost and land in whole minor units (cents). Stages with cost but
 * no planned dates (and no script-supplied override) are explicitly named as
 * unscheduled rather than guessed.
 *
 * New floors earn nothing until the build ends, then lease up in a straight
 * line. What was there before the job (the pro forma's `existing` part) earns
 * from the month the land is paid, or from the first month when there is no
 * land month. `timing.existingIncomeShare` says how much of that income keeps
 * coming in until the build ends, since a renovation can empty a building; the
 * rest leases up with the new floors. Absent, all of it does, with a warning
 * that gives the amount.
 *
 * When `loan` is supplied, one construction loan is layered on top:
 * - Loan principal commitment is `maxLtc * totalCost` (before interest & fees).
 * - Equity funds project costs first up to `totalCost - loanCommitment`, then
 *   the loan draws up to `loanCommitment`.
 * - Optional origination fee (`originationFeeShare` of commitment or flat
 *   `originationFee`) is added to the loan balance on the first draw month.
 * - Monthly interest accrues at `annualInterestRate / 12` on the beginning-of-
 *   month loan balance (rounded half away from zero to whole cents) and is
 *   capitalized into the loan balance each month.
 * - Operating income and net sale proceeds repay the loan first; remaining cash
 *   goes to equity. Any unpaid balance at sale is reported as `loan.shortfall`.
 */

export type CashFlowStatus = "complete" | "incomplete";
export type SoftCostSpreadMode = "with_hard_cost" | "even_over_build";

export interface CashFlowStageDateOverride {
  readonly start: string;
  readonly finish: string;
}

export interface CashFlowTimingInput {
  /** Calendar month ("YYYY-MM") when land is paid. Required when land cost is non-zero. */
  readonly landMonth?: string;
  /** How soft cost is spread over build months: "with_hard_cost" (default) or "even_over_build". */
  readonly softCostSpread?: SoftCostSpreadMode;
  /** Whole months (>= 0) of linear lease-up starting the month after construction ends. */
  readonly leaseUpMonths: number;
  /**
   * Share of the existing floors', units' and stalls' net operating income that keeps coming in until
   * construction ends, 0 to 1: 1 stays let throughout, 0 is empty for the work. It counts from the land
   * month, or the first month without one. The rest leases up after construction with the new floors.
   * Absent: 1, with a warning when there is any.
   */
  readonly existingIncomeShare?: number;
  /** Whole months (>= 1) after the final build month when the project sells. Mutually exclusive with saleMonth. */
  readonly holdMonthsAfterBuild?: number;
  /** Calendar month ("YYYY-MM") when the project sells. Mutually exclusive with holdMonthsAfterBuild. */
  readonly saleMonth?: string;
  /** Selling cost as a share of gross sale proceeds, 0 to 1 (0.02 is 2%). Absent: 0, with a warning. */
  readonly sellingCostShare?: number;
  /** Exit cap rate at sale, more than 0 and less than 1. Absent: uses capRate. */
  readonly exitCapRate?: number;
  /** Optional explicit start/finish dates ("YYYY-MM-DD") for stages lacking planned dates in the model. */
  readonly stageDates?: Readonly<Record<string, CashFlowStageDateOverride>>;
}

export interface CashFlowLoanInput {
  /**
   * Maximum loan principal as a share of total development cost before interest
   * and fees, more than 0 and up to 1 (0.65 is 65% loan-to-cost).
   */
  readonly maxLtc: number;
  /**
   * Nominal annual interest rate, 0 or more (0.08 is 8%/yr).
   * Accrues monthly at `annualInterestRate / 12` on the beginning-of-month
   * loan balance (rounded half away from zero to whole cents) and is
   * capitalized into the loan balance each month.
   */
  readonly annualInterestRate: number;
  /**
   * Optional origination / commitment fee as a share of the loan commitment,
   * from 0 to less than 1 (0.01 is 1%). Mutually exclusive with `originationFee`.
   * Absent: 0.
   */
  readonly originationFeeShare?: number;
  /**
   * Optional flat origination / commitment fee in the report's currency (>= 0).
   * Mutually exclusive with `originationFeeShare`. Absent: 0.
   */
  readonly originationFee?: MoneyAmount;
}

export interface CashFlowInput extends Omit<ProFormaInput, "columns"> {
  readonly timing: CashFlowTimingInput;
  /** Optional single construction loan. Omitted: unlevered cash flow only. */
  readonly loan?: CashFlowLoanInput;
}

export interface CashFlowMonthLoan {
  /** Cash contributed by equity this month (non-negative). */
  readonly equityIn: MoneyAmount;
  /** Cash distributed to equity this month after debt service / payoff (non-negative). */
  readonly equityOut: MoneyAmount;
  /** Construction loan principal drawn for project costs this month (non-negative). */
  readonly draw: MoneyAmount;
  /** Origination / commitment fee added to the loan balance this month (non-negative). */
  readonly fee: MoneyAmount;
  /** Monthly interest accrued on the beginning loan balance and capitalized (non-negative). */
  readonly interest: MoneyAmount;
  /** Loan repayment applied from operating income and net sale proceeds this month (non-negative). */
  readonly repayment: MoneyAmount;
  /** Ending construction loan balance at month end (non-negative). */
  readonly endingBalance: MoneyAmount;
  /** Net levered cash flow to equity this month (`equityOut - equityIn`). */
  readonly leveredCashFlow: MoneyAmount;
  /** Cumulative net levered cash flow to equity through this month. */
  readonly cumulativeLeveredCashFlow: MoneyAmount;
}

export interface CashFlowMonthRow {
  /** 0-based month index from the first cash-flow month. */
  readonly index: number;
  /** Calendar month label ("YYYY-MM"). */
  readonly month: string;
  readonly land: MoneyAmount;
  readonly hardCost: MoneyAmount;
  readonly softCost: MoneyAmount;
  readonly operatingIncome: MoneyAmount;
  readonly saleProceeds: MoneyAmount;
  readonly sellingCost: MoneyAmount;
  readonly netCashFlow: MoneyAmount;
  readonly cumulativeCashFlow: MoneyAmount;
  /** Monthly construction loan and levered equity figures; present only when `input.loan` is given. */
  readonly loan?: CashFlowMonthLoan;
}

export interface CashFlowStageSchedule {
  readonly stageId: string;
  readonly stageName: string;
  readonly start: string;
  readonly finish: string;
  readonly dateSource: "model" | "override";
  readonly hardCost: MoneyAmount;
  readonly monthCount: number;
}

export interface CashFlowUnscheduledStage {
  readonly stageId: string;
  readonly stageName: string;
  readonly hardCost: MoneyAmount;
  readonly reason: UnscheduledStageReason;
  readonly message: string;
}

export interface CashFlowWarning {
  readonly code: ProFormaWarning["code"] | "unscheduled_stage" | "no_selling_cost" | "no_scheduled_build" | "unused_stage_date" | "loan_shortfall" | "existing_income";
  readonly quantity?: "units" | "stalls";
  readonly message: string;
  readonly ids?: readonly string[];
}

export interface CashFlowLoanSummary {
  /** Maximum loan principal commitment (`maxLtc * totalCost` before interest and fees). */
  readonly loanCommitment: MoneyAmount;
  /** Required equity contribution for project costs (`totalCost - loanCommitment`). */
  readonly requiredEquity: MoneyAmount;
  /** Total loan principal drawn for project costs. */
  readonly totalDrawn: MoneyAmount;
  /** Total origination / commitment fees. */
  readonly totalFees: MoneyAmount;
  /** Total monthly capitalized interest accrued over the loan life. */
  readonly totalInterest: MoneyAmount;
  /** Total loan repayments applied from operating income and net sale proceeds. */
  readonly totalRepayments: MoneyAmount;
  /** Unpaid loan balance remaining after sale proceeds (0 when fully repaid). */
  readonly shortfall: MoneyAmount;
  /** Highest month-end loan balance; null when schedule is incomplete. */
  readonly maxLoanBalance: MoneyAmount | null;
  /** Total cash contributed by equity across all months. */
  readonly totalEquityIn: MoneyAmount;
  /** Total cash distributed to equity across all months. */
  readonly totalEquityOut: MoneyAmount;
  /** Peak cumulative equity out of pocket (non-negative); null when schedule is incomplete. */
  readonly peakEquityNeeded: MoneyAmount | null;
  /** Net levered profit to equity (`totalEquityOut - totalEquityIn`); null when schedule is incomplete. */
  readonly leveredProfit: MoneyAmount | null;
  /** Equity's net inflows divided by its net outflows, netted month by month like `equityMultiple`; null when outflows are zero or schedule is incomplete. */
  readonly leveredEquityMultiple: number | null;
  /** Monthly levered equity IRR; null when undefined, non-existent, multi-root or incomplete. */
  readonly leveredMonthlyIrr: number | null;
  /** Effective annualized levered equity IRR: `(1 + leveredMonthlyIrr)^12 - 1`; null when leveredMonthlyIrr is null. */
  readonly leveredIrr: number | null;
  /** Plain-language reason whenever leveredIrr is null; null when leveredIrr is present. */
  readonly leveredIrrReason: string | null;
}

export interface CashFlowLoanAssumptions {
  readonly maxLtc: number;
  readonly annualInterestRate: number;
  readonly monthlyInterestRate: number;
  readonly originationFeeShare: number | null;
  readonly originationFee: MoneyAmount;
  readonly interestConvention: "beginning_balance_capitalized";
}

export interface CashFlowSummary {
  readonly hardCost: MoneyAmount;
  readonly softCost: MoneyAmount;
  readonly land: MoneyAmount;
  readonly totalCost: MoneyAmount;
  readonly totalIncome: MoneyAmount;
  readonly grossSaleProceeds: MoneyAmount;
  readonly sellingCost: MoneyAmount;
  readonly netSaleProceeds: MoneyAmount;
  readonly totalProfit: MoneyAmount;
  /** Total cash inflows divided by total cash outflows; null when total outflows are zero or schedule is incomplete. */
  readonly equityMultiple: number | null;
  /** Peak cumulative cash out of pocket (non-negative); null when schedule is incomplete. */
  readonly peakCashNeeded: MoneyAmount | null;
  /** Monthly internal rate of return; null when undefined, non-existent, multi-root or incomplete. */
  readonly monthlyIrr: number | null;
  /** Effective annualized IRR: (1 + monthlyIrr)^12 - 1; null when monthlyIrr is null. */
  readonly annualIrr: number | null;
  /** Plain-language reason whenever annualIrr is null; null when annualIrr is present. */
  readonly irrReason: string | null;
}

export interface CashFlowReport {
  readonly basis: { readonly modelId: string; readonly revision: number };
  readonly currency: string;
  readonly status: CashFlowStatus;
  readonly buildStartMonth: string | null;
  readonly buildEndMonth: string | null;
  readonly saleMonth: string | null;
  readonly months: readonly CashFlowMonthRow[];
  readonly stages: readonly CashFlowStageSchedule[];
  readonly unscheduledStages: readonly CashFlowUnscheduledStage[];
  readonly summary: CashFlowSummary;
  /** Construction loan summary and levered equity returns; null when `input.loan` is omitted. */
  readonly loan: CashFlowLoanSummary | null;
  readonly proForma: ProFormaReport;
  readonly warnings: readonly CashFlowWarning[];
  readonly assumptions: {
    readonly capRate: number;
    readonly exitCapRate: number;
    readonly vacancy: number;
    readonly softCostShare: number;
    readonly softCostSpread: SoftCostSpreadMode;
    readonly landMonth: string | null;
    readonly leaseUpMonths: number;
    /** The share used, given or not. */
    readonly existingIncomeShare: number;
    readonly holdMonthsAfterBuild: number | null;
    readonly saleMonth: string | null;
    readonly sellingCostShare: number;
    readonly targetProfit: { readonly share: number; readonly of: "cost" | "value" } | null;
    readonly loan: CashFlowLoanAssumptions | null;
  };
  readonly table: { readonly header: readonly string[]; readonly rows: readonly (readonly string[])[] };
}

export interface IrrSolution {
  readonly monthlyIrr: number | null;
  readonly annualIrr: number | null;
  readonly reason: string | null;
}

const MAX_LEASE_UP_MONTHS = 600;
const MAX_HOLD_MONTHS = 600;
const MAX_HORIZON_MONTHS = 1200;
const MAX_ANNUAL_INTEREST_RATE = 10;

const roundMinor = (x: number): number => Math.sign(x) * Math.round(Math.abs(x));
const sub = (a: MoneyAmount, b: MoneyAmount): MoneyAmount => addMoney(a, money(-b.minor, b.currency));

function checkShare(name: string, v: unknown, open = false): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1 || (open && (v === 0 || v === 1))) {
    throw new ProFormaInputError(`${name} is a share ${open ? "more than 0 and less than 1" : "from 0 to 1"} (0.05 is 5%); got ${String(v)}.`);
  }
  return v;
}

function checkLoanInput(loan: CashFlowLoanInput, currency: string): void {
  if (!loan || typeof loan !== "object" || Array.isArray(loan)) {
    throw new ProFormaInputError("loan must be { maxLtc, annualInterestRate, originationFeeShare? | originationFee? }.");
  }
  if (typeof loan.maxLtc !== "number" || !Number.isFinite(loan.maxLtc) || loan.maxLtc <= 0 || loan.maxLtc > 1) {
    throw new ProFormaInputError(`loan.maxLtc is a share more than 0 and up to 1 (0.65 is 65% loan-to-cost); got ${String(loan.maxLtc)}.`);
  }
  if (
    typeof loan.annualInterestRate !== "number" ||
    !Number.isFinite(loan.annualInterestRate) ||
    loan.annualInterestRate < 0 ||
    loan.annualInterestRate > MAX_ANNUAL_INTEREST_RATE
  ) {
    throw new ProFormaInputError(
      `loan.annualInterestRate is an annual rate from 0 to ${MAX_ANNUAL_INTEREST_RATE} (0.08 is 8%/yr); got ${String(loan.annualInterestRate)}.`,
    );
  }
  const hasFeeShare = loan.originationFeeShare !== undefined;
  const hasFlatFee = loan.originationFee !== undefined;
  if (hasFeeShare && hasFlatFee) {
    throw new ProFormaInputError("Give either loan.originationFeeShare or loan.originationFee, not both.");
  }
  if (hasFeeShare) {
    if (
      typeof loan.originationFeeShare !== "number" ||
      !Number.isFinite(loan.originationFeeShare) ||
      loan.originationFeeShare < 0 ||
      loan.originationFeeShare >= 1
    ) {
      throw new ProFormaInputError(`loan.originationFeeShare is a share from 0 to less than 1 (0.01 is 1%); got ${String(loan.originationFeeShare)}.`);
    }
  }
  if (hasFlatFee) {
    const f = loan.originationFee as { minor?: unknown; currency?: unknown } | null;
    if (!f || typeof f !== "object" || typeof f.minor !== "number" || !Number.isSafeInteger(f.minor) || f.minor < 0 || typeof f.currency !== "string") {
      throw new ProFormaInputError(`loan.originationFee is non-negative money: { minor, currency } in whole minor units (cents), like { minor: 50_000_00, currency: "${currency}" }.`);
    }
    if (f.currency !== currency) {
      throw new ProFormaInputError(`loan.originationFee is in ${f.currency}; every amount must be in ${currency}.`);
    }
  }
}

/** Validates timing, optional loan, and pro forma inputs before running the cash flow. */
export function checkCashFlowInput(input: CashFlowInput): void {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ProFormaInputError("Give the cash flow its assumptions and timing: { currency, uses, capRate, timing: { leaseUpMonths, holdMonthsAfterBuild | saleMonth, … }, loan? }.");
  }
  const { timing, loan, ...proFormaRest } = input;
  checkProFormaInput({ ...proFormaRest, columns: "stage" });

  if (!timing || typeof timing !== "object" || Array.isArray(timing)) {
    throw new ProFormaInputError("timing is required: { leaseUpMonths, holdMonthsAfterBuild | saleMonth, landMonth?, softCostSpread?, existingIncomeShare?, sellingCostShare?, exitCapRate?, stageDates? }.");
  }
  if (timing.landMonth !== undefined && (typeof timing.landMonth !== "string" || !isCalendarMonth(timing.landMonth))) {
    throw new ProFormaInputError(`timing.landMonth must be a calendar month "YYYY-MM" (for example "2026-12"); got ${JSON.stringify(timing.landMonth)}.`);
  }
  if (timing.softCostSpread !== undefined && timing.softCostSpread !== "with_hard_cost" && timing.softCostSpread !== "even_over_build") {
    throw new ProFormaInputError(`timing.softCostSpread must be "with_hard_cost" or "even_over_build"; got ${JSON.stringify(timing.softCostSpread)}.`);
  }
  if (typeof timing.leaseUpMonths !== "number" || !Number.isSafeInteger(timing.leaseUpMonths) || timing.leaseUpMonths < 0 || timing.leaseUpMonths > MAX_LEASE_UP_MONTHS) {
    throw new ProFormaInputError(`timing.leaseUpMonths must be a whole number of months from 0 to ${MAX_LEASE_UP_MONTHS}; got ${String(timing.leaseUpMonths)}.`);
  }
  const hasHold = timing.holdMonthsAfterBuild !== undefined;
  const hasSale = timing.saleMonth !== undefined;
  if (!hasHold && !hasSale) {
    throw new ProFormaInputError('Give either timing.holdMonthsAfterBuild (whole months >= 1 after build ends) or timing.saleMonth ("YYYY-MM").');
  }
  if (hasHold && hasSale) {
    throw new ProFormaInputError("Give either timing.holdMonthsAfterBuild or timing.saleMonth, not both.");
  }
  if (hasHold) {
    if (
      typeof timing.holdMonthsAfterBuild !== "number" ||
      !Number.isSafeInteger(timing.holdMonthsAfterBuild) ||
      timing.holdMonthsAfterBuild < 1 ||
      timing.holdMonthsAfterBuild > MAX_HOLD_MONTHS
    ) {
      throw new ProFormaInputError(`timing.holdMonthsAfterBuild must be a whole number of months from 1 to ${MAX_HOLD_MONTHS}; got ${String(timing.holdMonthsAfterBuild)}.`);
    }
  }
  if (hasSale && (typeof timing.saleMonth !== "string" || !isCalendarMonth(timing.saleMonth))) {
    throw new ProFormaInputError(`timing.saleMonth must be a calendar month "YYYY-MM" (for example "2029-06"); got ${JSON.stringify(timing.saleMonth)}.`);
  }
  if (timing.existingIncomeShare !== undefined) checkShare("timing.existingIncomeShare", timing.existingIncomeShare);
  if (timing.sellingCostShare !== undefined) checkShare("timing.sellingCostShare", timing.sellingCostShare);
  if (timing.exitCapRate !== undefined) checkShare("timing.exitCapRate", timing.exitCapRate, true);
  if (timing.stageDates !== undefined) {
    if (!timing.stageDates || typeof timing.stageDates !== "object" || Array.isArray(timing.stageDates)) {
      throw new ProFormaInputError('timing.stageDates must map stage ids to { start: "YYYY-MM-DD", finish: "YYYY-MM-DD" }.');
    }
    for (const [stageId, win] of Object.entries(timing.stageDates)) {
      if (!win || typeof win !== "object" || Array.isArray(win)) {
        throw new ProFormaInputError(`timing.stageDates["${stageId}"] must be { start: "YYYY-MM-DD", finish: "YYYY-MM-DD" }.`);
      }
      if (typeof win.start !== "string" || !isPlannedDate(win.start)) {
        throw new ProFormaInputError(`timing.stageDates["${stageId}"].start must be a calendar date "YYYY-MM-DD"; got ${JSON.stringify(win.start)}.`);
      }
      if (typeof win.finish !== "string" || !isPlannedDate(win.finish)) {
        throw new ProFormaInputError(`timing.stageDates["${stageId}"].finish must be a calendar date "YYYY-MM-DD"; got ${JSON.stringify(win.finish)}.`);
      }
      if (win.start > win.finish) {
        throw new ProFormaInputError(`timing.stageDates["${stageId}"].start (${win.start}) cannot be after finish (${win.finish}).`);
      }
    }
  }
  if (loan !== undefined) {
    checkLoanInput(loan, input.currency);
  }
}

/**
 * Evaluates scaled NPV(u) where u = ln(1 + r), avoiding floating-point
 * overflow for any u in (-Infinity, +Infinity) by factoring out exp(u * M)
 * when u < 0 (strictly positive factor, so signs and roots are identical).
 */
function evalScaledNpv(a: readonly number[], u: number): number {
  const m = a.length - 1;
  let sum = 0;
  if (u >= 0) {
    for (let t = 0; t <= m; t++) sum += (a[t] ?? 0) * Math.exp(-u * t);
  } else {
    for (let t = 0; t <= m; t++) sum += (a[t] ?? 0) * Math.exp(u * (m - t));
  }
  return sum;
}

/** Derivative of evalScaledNpv with respect to u (same sign-preserving scaling). */
function evalScaledNpvDeriv(a: readonly number[], u: number): number {
  const m = a.length - 1;
  let sum = 0;
  if (u >= 0) {
    for (let t = 1; t <= m; t++) sum += -t * (a[t] ?? 0) * Math.exp(-u * t);
  } else {
    for (let t = 0; t < m; t++) sum += (m - t) * (a[t] ?? 0) * Math.exp(u * (m - t));
  }
  return sum;
}

function bisect(fn: (x: number) => number, loIn: number, hiIn: number, iterations = 100): number {
  let lo = loIn;
  let hi = hiIn;
  let fLo = fn(lo);
  for (let i = 0; i < iterations; i++) {
    const mid = 0.5 * (lo + hi);
    const fMid = fn(mid);
    if (fMid === 0) return mid;
    if ((fLo > 0 && fMid > 0) || (fLo < 0 && fMid < 0)) {
      lo = mid;
      fLo = fMid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

function toAnnualized(u: number): IrrSolution {
  const monthlyIrr = Math.expm1(u);
  const annualIrr = Math.expm1(12 * u);
  if (!Number.isFinite(monthlyIrr) || !Number.isFinite(annualIrr)) {
    return {
      monthlyIrr: null,
      annualIrr: null,
      reason: "The implied annualized IRR exceeds representable numeric range.",
    };
  }
  return { monthlyIrr, annualIrr, reason: null };
}

/**
 * Solves for the unique monthly IRR (r > -1) of a periodic cash-flow series
 * and converts it to an effective annualized rate `(1 + r)^12 - 1`.
 *
 * Returns `null` with a plain-language reason whenever no real root exists,
 * all cash flows have the same sign, or multiple real roots exist.
 */
export function solveMonthlyIrr(netCashFlows: readonly number[]): IrrSolution {
  const firstNonZero = netCashFlows.findIndex((c) => c !== 0);
  if (firstNonZero === -1) {
    return { monthlyIrr: null, annualIrr: null, reason: "All monthly net cash flows are zero, so IRR is undefined." };
  }
  let lastNonZero = netCashFlows.length - 1;
  while (lastNonZero > firstNonZero && netCashFlows[lastNonZero] === 0) lastNonZero--;

  const trimmed = netCashFlows.slice(firstNonZero, lastNonZero + 1);
  let signChanges = 0;
  let prevSign = 0;
  for (const c of trimmed) {
    if (c === 0) continue;
    const s = c > 0 ? 1 : -1;
    if (prevSign !== 0 && s !== prevSign) signChanges++;
    prevSign = s;
  }

  if (signChanges === 0) {
    return prevSign < 0
      ? { monthlyIrr: null, annualIrr: null, reason: "Every monthly net cash flow is zero or negative, so cash is never recovered and no IRR exists." }
      : { monthlyIrr: null, annualIrr: null, reason: "Every monthly net cash flow is zero or positive (no cash outlay), so IRR is undefined." };
  }

  const maxAbs = trimmed.reduce((m, c) => Math.max(m, Math.abs(c)), 0);
  const a = trimmed.map((c) => c / maxAbs);
  const fn = (u: number) => evalScaledNpv(a, u);

  // Single sign change: Descartes' Rule of Signs guarantees exactly one real root u in (-Inf, +Inf).
  if (signChanges === 1) {
    const f0 = fn(0);
    if (f0 === 0) return { monthlyIrr: 0, annualIrr: 0, reason: null };
    // Limit as u -> +Inf is a[0]; limit as u -> -Inf is a[last].
    const searchPos = (f0 > 0 && (a[0] ?? 0) < 0) || (f0 < 0 && (a[0] ?? 0) > 0);
    const dir = searchPos ? 1 : -1;
    let lo = 0;
    let hi = 0;
    let step = 0.05;
    let found = false;
    for (let i = 0; i < 40; i++) {
      const next = dir * step;
      const fNext = fn(next);
      if (fNext === 0) return toAnnualized(next);
      if ((f0 > 0 && fNext < 0) || (f0 < 0 && fNext > 0)) {
        lo = Math.min(0, next);
        hi = Math.max(0, next);
        found = true;
        break;
      }
      step *= 2;
      if (step > 100) break;
    }
    if (!found) {
      return { monthlyIrr: null, annualIrr: null, reason: "Could not bracket a finite monthly IRR for these cash flows." };
    }
    return toAnnualized(bisect(fn, lo, hi));
  }

  // Two or more sign changes: scan u = ln(1 + r) across [-6, 6] plus wide tails to find all crossing and tangent roots.
  const grid: number[] = [-30, -15, -10];
  for (let i = -3000; i <= 3000; i++) grid.push(i * 0.002);
  grid.push(10, 15, 30);

  const roots: { readonly u: number; readonly crossing: boolean }[] = [];
  const addRoot = (u: number, crossing: boolean) => {
    if (!roots.some((r) => Math.abs(r.u - u) < 1e-5)) roots.push({ u, crossing });
  };

  let prevU = grid[0] ?? -30;
  let prevF = fn(prevU);
  let prevD = evalScaledNpvDeriv(a, prevU);
  if (Math.abs(prevF) < 1e-12) addRoot(prevU, true);

  for (let i = 1; i < grid.length; i++) {
    const u = grid[i];
    if (u === undefined) continue;
    const f = fn(u);
    const d = evalScaledNpvDeriv(a, u);
    if (f === 0) {
      const left = fn(u - 1e-5);
      const right = fn(u + 1e-5);
      addRoot(u, (left < 0 && right > 0) || (left > 0 && right < 0));
    } else if ((prevF > 0 && f < 0) || (prevF < 0 && f > 0)) {
      addRoot(bisect(fn, prevU, u), true);
    } else if ((prevD > 0 && d < 0) || (prevD < 0 && d > 0)) {
      // Check local extremum for a tangent (repeated even-multiplicity) root.
      const uExt = bisect((x) => evalScaledNpvDeriv(a, x), prevU, u, 80);
      if (Math.abs(fn(uExt)) < 1e-8) {
        addRoot(uExt, false);
      }
    }
    prevU = u;
    prevF = f;
    prevD = d;
  }

  if (roots.length === 0) {
    return {
      monthlyIrr: null,
      annualIrr: null,
      reason: "No real IRR exists for these cash flows (net present value never reaches zero).",
    };
  }
  if (roots.length > 1) {
    return {
      monthlyIrr: null,
      annualIrr: null,
      reason: `Cash flows change sign more than once and produce ${roots.length} IRRs, so a single IRR cannot be reported.`,
    };
  }
  const only = roots[0];
  if (!only || !only.crossing) {
    return {
      monthlyIrr: null,
      annualIrr: null,
      reason: "Cash flows have a repeated tangent root with no unique IRR crossing, so a single IRR cannot be reported.",
    };
  }
  return toAnnualized(only.u);
}

const pct = (x: number | null) => (x === null ? "—" : `${(x * 100).toFixed(2)}%`);

function buildTable(
  months: readonly CashFlowMonthRow[],
  summary: CashFlowSummary,
  loanSummary: CashFlowLoanSummary | null,
): { readonly header: readonly string[]; readonly rows: readonly (readonly string[])[] } {
  if (!loanSummary) {
    const header = ["Month", "Land", "Hard cost", "Soft cost", "Operating income", "Net sale", "Net cash flow", "Cumulative"];
    const rows: string[][] = months.map((r) => [
      r.month,
      formatMoney(r.land),
      formatMoney(r.hardCost),
      formatMoney(r.softCost),
      formatMoney(r.operatingIncome),
      formatMoney(sub(r.saleProceeds, r.sellingCost)),
      formatMoney(r.netCashFlow),
      formatMoney(r.cumulativeCashFlow),
    ]);
    rows.push([
      "Total",
      formatMoney(summary.land),
      formatMoney(summary.hardCost),
      formatMoney(summary.softCost),
      formatMoney(summary.totalIncome),
      formatMoney(summary.netSaleProceeds),
      formatMoney(summary.totalProfit),
      summary.annualIrr === null ? "IRR: —" : `IRR: ${pct(summary.annualIrr)}`,
    ]);
    return { header, rows };
  }

  const header = [
    "Month",
    "Land",
    "Hard cost",
    "Soft cost",
    "Operating income",
    "Net sale",
    "Unlevered net",
    "Loan draw",
    "Interest & fee",
    "Repayment",
    "Loan balance",
    "Levered cash flow",
    "Cum. equity",
  ];
  const rows: string[][] = months.map((r) => {
    const l = r.loan;
    return [
      r.month,
      formatMoney(r.land),
      formatMoney(r.hardCost),
      formatMoney(r.softCost),
      formatMoney(r.operatingIncome),
      formatMoney(sub(r.saleProceeds, r.sellingCost)),
      formatMoney(r.netCashFlow),
      l ? formatMoney(l.draw) : "—",
      l ? formatMoney(addMoney(l.interest, l.fee)) : "—",
      l ? formatMoney(l.repayment) : "—",
      l ? formatMoney(l.endingBalance) : "—",
      l ? formatMoney(l.leveredCashFlow) : "—",
      l ? formatMoney(l.cumulativeLeveredCashFlow) : "—",
    ];
  });
  rows.push([
    "Total",
    formatMoney(summary.land),
    formatMoney(summary.hardCost),
    formatMoney(summary.softCost),
    formatMoney(summary.totalIncome),
    formatMoney(summary.netSaleProceeds),
    formatMoney(summary.totalProfit),
    formatMoney(loanSummary.totalDrawn),
    formatMoney(addMoney(loanSummary.totalInterest, loanSummary.totalFees)),
    formatMoney(loanSummary.totalRepayments),
    formatMoney(loanSummary.shortfall),
    loanSummary.leveredProfit === null ? "—" : formatMoney(loanSummary.leveredProfit),
    loanSummary.leveredIrr === null ? "Levered IRR: —" : `Levered IRR: ${pct(loanSummary.leveredIrr)}`,
  ]);
  return { header, rows };
}

interface ResolvedLoanTerms {
  readonly commitmentMinor: number;
  readonly requiredEquityMinor: number;
  readonly originationFeeMinor: number;
  readonly monthlyInterestRate: number;
  readonly assumptions: CashFlowLoanAssumptions;
}

function resolveLoanTerms(loan: CashFlowLoanInput, totalCost: MoneyAmount, currency: string): ResolvedLoanTerms {
  const totalCostMinor = totalCost.minor;
  const rawCommit = multiplyMoney(totalCost, loan.maxLtc).minor;
  const commitmentMinor = Math.max(0, Math.min(totalCostMinor, rawCommit));
  const requiredEquityMinor = totalCostMinor - commitmentMinor;
  const originationFeeMinor =
    loan.originationFeeShare !== undefined
      ? multiplyMoney(money(commitmentMinor, currency), loan.originationFeeShare).minor
      : loan.originationFee !== undefined
        ? loan.originationFee.minor
        : 0;
  const monthlyInterestRate = loan.annualInterestRate / 12;
  return {
    commitmentMinor,
    requiredEquityMinor,
    originationFeeMinor,
    monthlyInterestRate,
    assumptions: {
      maxLtc: loan.maxLtc,
      annualInterestRate: loan.annualInterestRate,
      monthlyInterestRate,
      originationFeeShare: loan.originationFeeShare ?? null,
      originationFee: money(originationFeeMinor, currency),
      interestConvention: "beginning_balance_capitalized",
    },
  };
}

function incompleteLoanSummary(terms: ResolvedLoanTerms, currency: string, reason: string): CashFlowLoanSummary {
  const zeroM = zeroMoney(currency);
  return {
    loanCommitment: money(terms.commitmentMinor, currency),
    requiredEquity: money(terms.requiredEquityMinor, currency),
    totalDrawn: zeroM,
    totalFees: money(terms.originationFeeMinor, currency),
    totalInterest: zeroM,
    totalRepayments: zeroM,
    shortfall: zeroM,
    maxLoanBalance: null,
    totalEquityIn: zeroM,
    totalEquityOut: zeroM,
    peakEquityNeeded: null,
    leveredProfit: null,
    leveredEquityMultiple: null,
    leveredMonthlyIrr: null,
    leveredIrr: null,
    leveredIrrReason: reason,
  };
}

/**
 * Monthly development cash flow, optional construction loan, and unlevered /
 * levered IRR for the model as it stands.
 * Reads only; nothing about money is stored in the model.
 */
export function developmentCashFlow(model: ModelState, input: CashFlowInput): CashFlowReport {
  checkCashFlowInput(input);
  const { timing, loan, ...proFormaRest } = input;
  const proForma = schematicProForma(model, { ...proFormaRest, columns: "stage" });
  const currency = proForma.currency;
  const zeroM = zeroMoney(currency);
  const softCostSpread: SoftCostSpreadMode = timing.softCostSpread ?? "with_hard_cost";
  const exitCapRate = timing.exitCapRate ?? input.capRate;
  const sellingCostShare = timing.sellingCostShare ?? 0;
  const existingIncomeShare = timing.existingIncomeShare ?? 1;
  const loanTerms = loan ? resolveLoanTerms(loan, proForma.total.totalDevelopmentCost, currency) : null;

  if (proForma.total.land.minor !== 0 && !timing.landMonth) {
    throw new ProFormaInputError('timing.landMonth ("YYYY-MM") is required when land cost is non-zero; land timing is never guessed.');
  }

  const warnings: CashFlowWarning[] = proForma.warnings.map((w) => ({ ...w }));

  const stageItems = proForma.columns.map((c) => ({ stageId: c.key, total: c.hardCost.minor }));
  const columnKeys = new Set(proForma.columns.map((c) => c.key));
  if (timing.stageDates) {
    for (const stageId of Object.keys(timing.stageDates).sort()) {
      if (!columnKeys.has(stageId)) {
        warnings.push({
          code: "unused_stage_date",
          message: `timing.stageDates["${stageId}"] does not match any stage column in this pro forma and was not used.`,
        });
      }
    }
  }

  const spread = spreadOverStageDates(model.elements, stageItems, timing.stageDates);

  const stages: CashFlowStageSchedule[] = spread.byStage.map((s) => ({
    stageId: s.stageId,
    stageName: s.stageName,
    start: s.start,
    finish: s.finish,
    dateSource: s.dateSource,
    hardCost: money(s.total, currency),
    monthCount: s.months.length,
  }));

  const unscheduledStages: CashFlowUnscheduledStage[] = spread.unscheduled.map((u) => {
    const hardCost = money(u.total, currency);
    const how =
      u.reason === "unstaged"
        ? `Assign those elements to a dated construction stage, or pass timing.stageDates["unstaged"] = { start, finish }.`
        : `Set plannedStart and plannedFinish on stage "${u.stageId}", or pass timing.stageDates["${u.stageId}"] = { start, finish }.`;
    return {
      stageId: u.stageId,
      stageName: u.stageName,
      hardCost,
      reason: u.reason,
      message: `${u.stageName} (${u.stageId}) has ${formatMoney(hardCost)} in hard cost but no planned dates. ${how}`,
    };
  });

  const grossSaleMinor =
    exitCapRate === input.capRate
      ? proForma.total.stabilizedValue.minor
      : roundMinor(proForma.total.noi.minor / exitCapRate);
  const grossSaleProceeds = money(grossSaleMinor, currency);
  const sellingCost = multiplyMoney(grossSaleProceeds, sellingCostShare);
  const netSaleProceeds = sub(grossSaleProceeds, sellingCost);
  if (timing.sellingCostShare === undefined && grossSaleMinor !== 0) {
    warnings.push({
      code: "no_selling_cost",
      message: "No timing.sellingCostShare given, so sale proceeds take off no selling cost.",
    });
  }

  const assumptions = {
    capRate: proForma.assumptions.capRate,
    exitCapRate,
    vacancy: proForma.assumptions.vacancy,
    softCostShare: proForma.assumptions.softCostShare,
    softCostSpread,
    landMonth: timing.landMonth ?? null,
    leaseUpMonths: timing.leaseUpMonths,
    existingIncomeShare,
    holdMonthsAfterBuild: timing.holdMonthsAfterBuild ?? null,
    saleMonth: timing.saleMonth ?? null,
    sellingCostShare,
    targetProfit: proForma.assumptions.targetProfit,
    loan: loanTerms ? loanTerms.assumptions : null,
  };

  if (unscheduledStages.length > 0) {
    for (const u of unscheduledStages) {
      warnings.push({ code: "unscheduled_stage", message: u.message });
    }
    const names = unscheduledStages.map((u) => `${u.stageName} (${u.stageId})`).join(", ");
    const irrReason = `Cannot compute monthly cash flow or IRR because construction stage(s) with cost lack planned dates: ${names}.`;
    const summary: CashFlowSummary = {
      hardCost: proForma.total.hardCost,
      softCost: proForma.total.softCost,
      land: proForma.total.land,
      totalCost: proForma.total.totalDevelopmentCost,
      totalIncome: zeroM,
      grossSaleProceeds,
      sellingCost,
      netSaleProceeds,
      totalProfit: sub(netSaleProceeds, proForma.total.totalDevelopmentCost),
      equityMultiple: null,
      peakCashNeeded: null,
      monthlyIrr: null,
      annualIrr: null,
      irrReason,
    };
    const loanSummary = loanTerms ? incompleteLoanSummary(loanTerms, currency, irrReason) : null;
    return {
      basis: proForma.basis,
      currency,
      status: "incomplete",
      buildStartMonth: spread.months[0] ?? null,
      buildEndMonth: spread.months[spread.months.length - 1] ?? null,
      saleMonth: timing.saleMonth ?? null,
      months: [],
      stages,
      unscheduledStages,
      summary,
      loan: loanSummary,
      proForma,
      warnings,
      assumptions,
      table: buildTable([], summary, loanSummary),
    };
  }

  if (spread.months.length === 0 && timing.holdMonthsAfterBuild !== undefined) {
    const irrReason = "No dated construction stage exists to anchor timing.holdMonthsAfterBuild. Set planned dates on a stage, pass timing.stageDates, or give an explicit timing.saleMonth.";
    warnings.push({ code: "no_scheduled_build", message: irrReason });
    const summary: CashFlowSummary = {
      hardCost: proForma.total.hardCost,
      softCost: proForma.total.softCost,
      land: proForma.total.land,
      totalCost: proForma.total.totalDevelopmentCost,
      totalIncome: zeroM,
      grossSaleProceeds,
      sellingCost,
      netSaleProceeds,
      totalProfit: sub(netSaleProceeds, proForma.total.totalDevelopmentCost),
      equityMultiple: null,
      peakCashNeeded: null,
      monthlyIrr: null,
      annualIrr: null,
      irrReason,
    };
    const loanSummary = loanTerms ? incompleteLoanSummary(loanTerms, currency, irrReason) : null;
    return {
      basis: proForma.basis,
      currency,
      status: "incomplete",
      buildStartMonth: null,
      buildEndMonth: null,
      saleMonth: null,
      months: [],
      stages,
      unscheduledStages: [],
      summary,
      loan: loanSummary,
      proForma,
      warnings,
      assumptions,
      table: buildTable([], summary, loanSummary),
    };
  }

  const buildStartMonth = spread.months[0] ?? null;
  const buildEndMonth = spread.months[spread.months.length - 1] ?? null;
  const resolvedSaleMonth =
    timing.saleMonth ??
    (buildEndMonth !== null && timing.holdMonthsAfterBuild !== undefined
      ? addCalendarMonths(buildEndMonth, timing.holdMonthsAfterBuild)
      : (() => {
          throw new ProFormaInputError("Cannot resolve sale month without either timing.saleMonth or a dated construction stage.");
        })());

  if (buildEndMonth !== null && calendarMonthIndex(resolvedSaleMonth) < calendarMonthIndex(buildEndMonth)) {
    throw new ProFormaInputError(`timing.saleMonth (${resolvedSaleMonth}) cannot be before the final build month (${buildEndMonth}).`);
  }
  if (timing.landMonth !== undefined && calendarMonthIndex(timing.landMonth) > calendarMonthIndex(resolvedSaleMonth)) {
    throw new ProFormaInputError(`timing.landMonth (${timing.landMonth}) cannot be after sale month (${resolvedSaleMonth}).`);
  }

  const anchorStart = buildStartMonth ?? timing.landMonth ?? resolvedSaleMonth;
  const firstMonth =
    timing.landMonth !== undefined && calendarMonthIndex(timing.landMonth) < calendarMonthIndex(anchorStart)
      ? timing.landMonth
      : anchorStart;

  const spanCount = calendarMonthIndex(resolvedSaleMonth) - calendarMonthIndex(firstMonth) + 1;
  if (spanCount > MAX_HORIZON_MONTHS) {
    throw new ProFormaInputError(`Cash-flow span from ${firstMonth} to ${resolvedSaleMonth} is ${spanCount} months, exceeding the ${MAX_HORIZON_MONTHS}-month limit.`);
  }

  const allMonths = calendarMonthsBetween(firstMonth, resolvedSaleMonth);

  // Hard cost by month (exact sum = proForma.total.hardCost.minor).
  const hardByMonth = new Map<string, number>(spread.totalsByMonth.map((m) => [m.month, m.value]));

  // Soft cost apportioned across build months (exact sum = proForma.total.softCost.minor).
  const softByMonth = new Map<string, number>();
  if (proForma.total.softCost.minor !== 0 && spread.months.length > 0) {
    const weights =
      softCostSpread === "even_over_build"
        ? spread.months.map(() => 1)
        : spread.totalsByMonth.map((m) => Math.max(0, m.value));
    const softParts = apportionInteger(proForma.total.softCost.minor, weights);
    spread.months.forEach((m, i) => softByMonth.set(m, softParts[i] ?? 0));
  }

  const buildEndIdx = buildEndMonth !== null ? calendarMonthIndex(buildEndMonth) : null;
  const monthlyNoiExact = proForma.total.noi.minor / 12;
  // What the existing floors keep earning until the build ends. The rest of the income leases up after it.
  const monthlyExistingExact = proForma.total.existing.noi.minor / 12;
  const monthlyKeptExact = monthlyExistingExact * existingIncomeShare;
  const existingFromMonth = timing.landMonth ?? firstMonth;
  const existingFromIdx = calendarMonthIndex(existingFromMonth);
  if (timing.existingIncomeShare === undefined && proForma.total.existing.noi.minor !== 0 && existingFromIdx <= (buildEndIdx ?? calendarMonthIndex(resolvedSaleMonth))) {
    warnings.push({
      code: "existing_income",
      message: `No timing.existingIncomeShare given, so what was there before the job is counted as let from ${existingFromMonth}${buildEndIdx === null ? "" : ", through construction"}: ${formatMoney(money(roundMinor(monthlyKeptExact), currency))} a month of net operating income. If the work empties some of it, give the share that keeps coming in until construction ends (0 for none).`,
    });
  }

  const rows: CashFlowMonthRow[] = [];
  const netSeries: number[] = [];
  let cumulativeMinor = 0;
  let peakCashMinor = 0;
  let totalLandMinor = 0;
  let totalHardMinor = 0;
  let totalSoftMinor = 0;
  let totalIncomeMinor = 0;
  let totalInvestedMinor = 0;
  let totalReturnedMinor = 0;

  // Construction loan state (used only when loanTerms !== null).
  let loanBalanceMinor = 0;
  let remainingEquityMinor = loanTerms ? loanTerms.requiredEquityMinor : 0;
  let remainingCommitmentMinor = loanTerms ? loanTerms.commitmentMinor : 0;
  let feeApplied = false;
  let totalDrawnMinor = 0;
  let totalFeesMinor = 0;
  let totalInterestMinor = 0;
  let totalRepaymentsMinor = 0;
  let maxLoanBalanceMinor = 0;
  let totalEquityInMinor = 0;
  let totalEquityOutMinor = 0;
  let leveredInvestedMinor = 0;
  let leveredReturnedMinor = 0;
  let cumulativeEquityMinor = 0;
  let peakEquityMinor = 0;
  const leveredSeries: number[] = [];

  allMonths.forEach((month, index) => {
    const landMinor = timing.landMonth === month ? proForma.total.land.minor : 0;
    const hardMinor = hardByMonth.get(month) ?? 0;
    const softMinor = softByMonth.get(month) ?? 0;

    // With no build at all, only what was already there earns: nothing says when anything else would open.
    const monthIdx = calendarMonthIndex(month);
    const k = buildEndIdx === null ? 0 : monthIdx - buildEndIdx;
    let opIncMinor = 0;
    if (k >= 1) {
      const occ = timing.leaseUpMonths > 0 && k <= timing.leaseUpMonths ? k / timing.leaseUpMonths : 1;
      // The build and purchase have separate dates. New space leases up on
      // schedule, but none of the existing floor's NOI accrues before purchase.
      opIncMinor = roundMinor(monthIdx < existingFromIdx
        ? (monthlyNoiExact - monthlyExistingExact) * occ
        : monthlyKeptExact + (monthlyNoiExact - monthlyKeptExact) * occ);
    } else if (monthIdx >= existingFromIdx) {
      opIncMinor = roundMinor(monthlyKeptExact);
    }

    const saleMinor = month === resolvedSaleMonth ? grossSaleMinor : 0;
    const sellCostMinor = month === resolvedSaleMonth ? sellingCost.minor : 0;
    const netMinor = opIncMinor + saleMinor - landMinor - hardMinor - softMinor - sellCostMinor;
    cumulativeMinor += netMinor;
    if (-cumulativeMinor > peakCashMinor) peakCashMinor = -cumulativeMinor;

    totalLandMinor += landMinor;
    totalHardMinor += hardMinor;
    totalSoftMinor += softMinor;
    totalIncomeMinor += opIncMinor;
    if (netMinor < 0) totalInvestedMinor += -netMinor;
    else if (netMinor > 0) totalReturnedMinor += netMinor;
    netSeries.push(netMinor);

    let monthLoan: CashFlowMonthLoan | undefined;
    if (loanTerms) {
      // 1. Capitalize monthly interest on beginning-of-month balance.
      const interestMinor =
        loanBalanceMinor > 0 && loanTerms.monthlyInterestRate > 0
          ? roundMinor(loanBalanceMinor * loanTerms.monthlyInterestRate)
          : 0;
      loanBalanceMinor += interestMinor;

      // 2. Fund project costs: equity goes in first up to requiredEquity, then loan draws up to commitment.
      const costMinor = landMinor + hardMinor + softMinor;
      const equityForCostMinor = Math.min(costMinor, remainingEquityMinor);
      remainingEquityMinor -= equityForCostMinor;
      const remainingCostMinor = costMinor - equityForCostMinor;
      const drawMinor = Math.min(remainingCostMinor, remainingCommitmentMinor);
      remainingCommitmentMinor -= drawMinor;
      const extraEquityForCostMinor = remainingCostMinor - drawMinor;

      // 3. Apply origination fee once on the first draw month (or month 0 if commitment is 0 with a flat fee).
      let feeMinor = 0;
      if (!feeApplied && loanTerms.originationFeeMinor > 0 && (drawMinor > 0 || (loanTerms.commitmentMinor === 0 && index === 0))) {
        feeMinor = loanTerms.originationFeeMinor;
        feeApplied = true;
      }
      loanBalanceMinor += drawMinor + feeMinor;

      // 4. Repay loan first from operating income and net sale proceeds; remaining cash goes to equity.
      const inflowMinor = opIncMinor + saleMinor - sellCostMinor;
      let repaymentMinor = 0;
      let equityOutMinor = 0;
      let operatingDeficitMinor = 0;
      if (inflowMinor >= 0) {
        repaymentMinor = Math.min(loanBalanceMinor, inflowMinor);
        loanBalanceMinor -= repaymentMinor;
        equityOutMinor = inflowMinor - repaymentMinor;
      } else {
        operatingDeficitMinor = -inflowMinor;
      }

      const equityInMinor = equityForCostMinor + extraEquityForCostMinor + operatingDeficitMinor;
      const leveredNetMinor = equityOutMinor - equityInMinor;
      cumulativeEquityMinor += leveredNetMinor;
      if (-cumulativeEquityMinor > peakEquityMinor) peakEquityMinor = -cumulativeEquityMinor;
      if (loanBalanceMinor > maxLoanBalanceMinor) maxLoanBalanceMinor = loanBalanceMinor;

      totalDrawnMinor += drawMinor;
      totalFeesMinor += feeMinor;
      totalInterestMinor += interestMinor;
      totalRepaymentsMinor += repaymentMinor;
      totalEquityInMinor += equityInMinor;
      totalEquityOutMinor += equityOutMinor;
      // Rent can come back in a month equity also pays in, so the multiple nets each month, as the unlevered one does.
      if (leveredNetMinor < 0) leveredInvestedMinor += -leveredNetMinor;
      else leveredReturnedMinor += leveredNetMinor;
      leveredSeries.push(leveredNetMinor);

      monthLoan = {
        equityIn: money(equityInMinor, currency),
        equityOut: money(equityOutMinor, currency),
        draw: money(drawMinor, currency),
        fee: money(feeMinor, currency),
        interest: money(interestMinor, currency),
        repayment: money(repaymentMinor, currency),
        endingBalance: money(loanBalanceMinor, currency),
        leveredCashFlow: money(leveredNetMinor, currency),
        cumulativeLeveredCashFlow: money(cumulativeEquityMinor, currency),
      };
    }

    rows.push({
      index,
      month,
      land: money(landMinor, currency),
      hardCost: money(hardMinor, currency),
      softCost: money(softMinor, currency),
      operatingIncome: money(opIncMinor, currency),
      saleProceeds: money(saleMinor, currency),
      sellingCost: money(sellCostMinor, currency),
      netCashFlow: money(netMinor, currency),
      cumulativeCashFlow: money(cumulativeMinor, currency),
      ...(monthLoan ? { loan: monthLoan } : {}),
    });
  });

  const irr = solveMonthlyIrr(netSeries);
  const totalCostMinor = totalHardMinor + totalSoftMinor + totalLandMinor;
  const summary: CashFlowSummary = {
    hardCost: money(totalHardMinor, currency),
    softCost: money(totalSoftMinor, currency),
    land: money(totalLandMinor, currency),
    totalCost: money(totalCostMinor, currency),
    totalIncome: money(totalIncomeMinor, currency),
    grossSaleProceeds,
    sellingCost,
    netSaleProceeds,
    totalProfit: money(cumulativeMinor, currency),
    equityMultiple: totalInvestedMinor === 0 ? null : totalReturnedMinor / totalInvestedMinor,
    peakCashNeeded: money(peakCashMinor, currency),
    monthlyIrr: irr.monthlyIrr,
    annualIrr: irr.annualIrr,
    irrReason: irr.reason,
  };

  let loanSummary: CashFlowLoanSummary | null = null;
  if (loanTerms) {
    const shortfallMinor = loanBalanceMinor;
    if (shortfallMinor > 0) {
      warnings.push({
        code: "loan_shortfall",
        message: `Operating income and net sale proceeds left ${formatMoney(money(shortfallMinor, currency))} of the construction loan unpaid at sale.`,
      });
    }
    const leveredIrr = solveMonthlyIrr(leveredSeries);
    loanSummary = {
      loanCommitment: money(loanTerms.commitmentMinor, currency),
      requiredEquity: money(loanTerms.requiredEquityMinor, currency),
      totalDrawn: money(totalDrawnMinor, currency),
      totalFees: money(totalFeesMinor, currency),
      totalInterest: money(totalInterestMinor, currency),
      totalRepayments: money(totalRepaymentsMinor, currency),
      shortfall: money(shortfallMinor, currency),
      maxLoanBalance: money(maxLoanBalanceMinor, currency),
      totalEquityIn: money(totalEquityInMinor, currency),
      totalEquityOut: money(totalEquityOutMinor, currency),
      peakEquityNeeded: money(peakEquityMinor, currency),
      leveredProfit: money(cumulativeEquityMinor, currency),
      leveredEquityMultiple: leveredInvestedMinor === 0 ? null : leveredReturnedMinor / leveredInvestedMinor,
      leveredMonthlyIrr: leveredIrr.monthlyIrr,
      leveredIrr: leveredIrr.annualIrr,
      leveredIrrReason: leveredIrr.reason,
    };
  }

  return {
    basis: proForma.basis,
    currency,
    status: "complete",
    buildStartMonth,
    buildEndMonth,
    saleMonth: resolvedSaleMonth,
    months: rows,
    stages,
    unscheduledStages: [],
    summary,
    loan: loanSummary,
    proForma,
    warnings,
    assumptions: { ...assumptions, saleMonth: resolvedSaleMonth },
    table: buildTable(rows, summary, loanSummary),
  };
}
