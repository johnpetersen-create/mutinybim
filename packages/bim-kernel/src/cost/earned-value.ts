// SPDX-License-Identifier: Apache-2.0
import { addMoney, multiplyMoney, zeroMoney } from "@permitzip/bim-units";
import { installStatusOn, readInstallRecord } from "../construction/install-status";
import { installProgressOptionsProblem, type InstallProgressProblem } from "../construction/install-progress";
import { constructionStages, stageMembersOf } from "../construction/members";
import { datesOf, isPlannedDate, plannedTimeShareAt, stateAt, type PlannedStageState } from "../construction/stage-dates";
import { constructionStageIdOf } from "../qto/group";
import type { CostBasis, CostBasisLevel, CostParty, Money } from "../qto/types";
import { elementValues, isLiveElement } from "../store";
import type { ModelState } from "../types";
import {
  evaluatePriceTakeoff,
  pricingCoverage,
  scopedPricingTakeoff,
  type NoRateLine,
  type PriceTakeoffOptions,
  type PricedLine,
  type PricingCoverage,
  type UnpricedLine,
} from "./price";
import type { ReaderParty } from "./sources";

/**
 * Earned value from priced installed quantity (#2291, later step 2):
 * combines per-element recorded installed status against the 4D plan with one
 * party's private price book (`CostSourceDef`), completely in memory — no
 * money is ever stored in the model.
 *
 * - **BAC (Budget at Completion):** priced value of every scoped stage element.
 * - **PV (Planned Value):** `BAC × unrounded planned fraction` on `on` (null for an undated stage).
 * - **EV (Earned Value):** priced value of the exact elements recorded installed or inspected on or before `on`.
 * - **SV (Schedule Variance):** `EV − PV` (negative is behind schedule; null when PV is null).
 * - **SPI (Schedule Performance Index):** `EV / PV` (under 1 is behind schedule; null when PV is null or 0).
 *
 * Unpriced or unmeasured elements are never given fabricated dollar amounts:
 * every unpriced or no-rate group is reported transparently per stage and in
 * overall `coverage`.
 */

export interface EarnedValueOptions extends PriceTakeoffOptions {
  /** The day to evaluate earned value on (YYYY-MM-DD). Never reads the clock. */
  readonly on: string;
  /** Optional stage ids to scope to. Omitted: every construction stage; empty: none. */
  readonly stageIds?: readonly string[];
}

export interface StageEarnedValue {
  readonly stageId: string;
  readonly name: string;
  readonly kind: "task" | "milestone";
  readonly plannedStart: string | null;
  readonly plannedFinish: string | null;
  readonly plannedState: PlannedStageState | "undated";
  /** Share of the stage's planned span passed by `on` (0 before start, 100 from finish); null when undated. */
  readonly plannedPercent: number | null;
  readonly elementCount: number;
  readonly installedCount: number;
  readonly inspectedCount: number;
  /** Budget at completion: priced value of the stage's elements. */
  readonly bac: Money;
  /** Planned value on `on`: `BAC × unrounded planned fraction`, or null when undated. */
  readonly pv: Money | null;
  /** Earned value on `on`: priced value of elements recorded installed or inspected on or before `on`. */
  readonly ev: Money;
  /** Schedule variance (`EV − PV`), or null when `pv` is null. */
  readonly sv: Money | null;
  /** Schedule performance index (`EV / PV`, 3 decimal places), or null when `pv` is null or 0. */
  readonly spi: number | null;
  /** Earned share of priced budget (`EV / BAC × 100`, 1 decimal place), or null when `bac` is 0. */
  readonly percentEarned: number | null;
  readonly plannedLines: readonly PricedLine[];
  readonly earnedLines: readonly PricedLine[];
  readonly unpriced: readonly UnpricedLine[];
  readonly noRate: readonly NoRateLine[];
  readonly coverage: PricingCoverage;
}

export interface EarnedValueTotals {
  readonly elementCount: number;
  readonly installedCount: number;
  readonly inspectedCount: number;
  readonly bac: Money;
  /** Sum of stage PVs when every priced stage has planned dates; null if any priced stage is undated or no stages are dated. */
  readonly pv: Money | null;
  readonly ev: Money;
  readonly sv: Money | null;
  readonly spi: number | null;
  readonly percentEarned: number | null;
  readonly coverage: PricingCoverage;
  /** Stage ids with elements whose planned dates are missing, so overall PV/SV/SPI cannot be summed honestly. */
  readonly undatedStages: readonly string[];
}

export interface EarnedValueReport {
  readonly on: string;
  readonly rateSnapshot?: string;
  readonly phaseId?: string;
  readonly source: {
    readonly id: string;
    readonly party: CostParty;
    readonly basis: CostBasis;
    readonly basisLevel?: CostBasisLevel;
    readonly currency: string;
    readonly effectiveDate: string;
  };
  readonly stages: readonly StageEarnedValue[];
  readonly totals: EarnedValueTotals;
  /** Unpriced takeoff groups across the scoped planned elements. */
  readonly unpriced: readonly UnpricedLine[];
  /** Groups with no rate in the price book across the scoped planned elements. */
  readonly noRate: readonly NoRateLine[];
  /** With every stage read: elements recorded installed by `on` that are in no stage (not in stage EV). */
  readonly unstagedInstalled: readonly string[];
  /** Elements whose installed status record could not be read (counted not installed). */
  readonly problems: readonly InstallProgressProblem[];
}

function sumMoney(lines: readonly PricedLine[], currency: string): Money {
  const total = lines.reduce((acc, l) => addMoney(acc, { minor: l.amount.minor, currency: l.amount.currency }), zeroMoney(currency));
  return { minor: total.minor, currency: total.currency };
}

function ratio3(num: number, den: number): number | null {
  return den > 0 ? Math.round((num / den) * 1000) / 1000 : null;
}

function pct1(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;
}

/** A problem with `earnedValue` options in words, or null. */
export function earnedValueOptionsProblem(model: Pick<ModelState, "elements">, options: EarnedValueOptions): string | null {
  if (!options || typeof options !== "object") return "earnedValue needs an options object with `on` (YYYY-MM-DD).";
  if (typeof options.on !== "string" || !isPlannedDate(options.on)) return `"${String(options.on)}" is not a date. Write it as YYYY-MM-DD, for example 2026-12-20`;
  const stageProblem = installProgressOptionsProblem(model.elements, options.on, { ...(options.stageIds !== undefined ? { stageIds: options.stageIds } : {}) });
  if (stageProblem) return stageProblem;
  return null;
}

/**
 * Compute earned value (BAC, PV, EV, SV, SPI) on `options.on` from priced
 * installed quantities using one party's private price book. Pure read: never
 * mutates the model or stores money.
 */
export function earnedValue(
  model: ModelState,
  sourceId: string,
  reader: ReaderParty,
  options: EarnedValueOptions,
): EarnedValueReport {
  const problem = earnedValueOptionsProblem(model, options);
  if (problem) throw new Error(problem);
  const { on } = options;
  const wanted = options.stageIds === undefined ? null : new Set(options.stageIds);
  const allStages = constructionStages(model.elements);
  const members = stageMembersOf(model.elements);
  const problems: InstallProgressProblem[] = [];
  const seenProblems = new Set<string>();
  const recordProblem = (elementId: string, message: string) => {
    if (seenProblems.has(elementId)) return;
    seenProblems.add(elementId);
    problems.push({ elementId, message });
  };

  const stagedIds = new Set<string>();
  const installedIds = new Set<string>();
  const stageMeta: Array<{
    readonly stageId: string;
    readonly name: string;
    readonly kind: "task" | "milestone";
    readonly plannedStart: string | null;
    readonly plannedFinish: string | null;
    readonly plannedState: PlannedStageState | "undated";
    readonly progress: ReturnType<typeof plannedTimeShareAt> | null;
    readonly elementCount: number;
    readonly installedCount: number;
    readonly inspectedCount: number;
  }> = [];

  for (const stage of allStages) {
    const stageId = String(stage.id);
    if (wanted && !wanted.has(stageId)) continue;
    const kind = stage.stage.kind ?? "task";
    const dates = datesOf(stage);
    const plannedState = dates ? stateAt(dates.start, dates.finish, on) : "undated";
    const progress = dates ? plannedTimeShareAt(dates.start, dates.finish, on) : null;
    const ids = [...(members.byStage.get(stage.id) ?? [])].filter((id) => isLiveElement(model.elements[id])).sort();
    let installedCount = 0;
    let inspectedCount = 0;
    for (const id of ids) {
      const el = model.elements[id];
      if (!el) continue;
      stagedIds.add(id);
      const read = readInstallRecord(el);
      if ("problem" in read) {
        recordProblem(id, read.problem);
        continue;
      }
      const status = installStatusOn(read.record, on);
      if (status !== "not_started") {
        installedCount += 1;
        installedIds.add(id);
      }
      if (status === "inspected") inspectedCount += 1;
    }
    stageMeta.push({
      stageId,
      name: stage.stage.name,
      kind,
      plannedStart: dates?.start ?? null,
      plannedFinish: dates?.finish ?? null,
      plannedState,
      progress,
      elementCount: ids.length,
      installedCount,
      inspectedCount,
    });
  }

  const priceOpts: PriceTakeoffOptions = {
    ...(options.sources !== undefined ? { sources: options.sources } : {}),
    ...(options.phaseId !== undefined ? { phaseId: options.phaseId } : {}),
  };
  const plannedTakeoff = scopedPricingTakeoff(model, priceOpts, stagedIds);
  const earnedTakeoff = scopedPricingTakeoff(model, priceOpts, installedIds);
  const { priced: planned } = evaluatePriceTakeoff(model, sourceId, reader, priceOpts, undefined, plannedTakeoff);
  const { priced: earned } = evaluatePriceTakeoff(model, sourceId, reader, priceOpts, undefined, earnedTakeoff);
  const currency = planned.source.currency;

  const groupByStage = <T extends { readonly stageId?: string | null }>(items: readonly T[]): Map<string, T[]> => {
    const map = new Map<string, T[]>();
    for (const item of items) {
      const sid = item.stageId ?? "";
      const list = map.get(sid);
      if (list) list.push(item);
      else map.set(sid, [item]);
    }
    return map;
  };
  const plannedByStage = groupByStage(planned.lines);
  const earnedByStage = groupByStage(earned.lines);
  const unpricedByStage = groupByStage(planned.unpriced);
  const noRateByStage = groupByStage(planned.noRate);

  const stages: StageEarnedValue[] = stageMeta.map(({ progress, ...s }) => {
    const plannedLines = plannedByStage.get(s.stageId) ?? [];
    const earnedLines = earnedByStage.get(s.stageId) ?? [];
    const unpriced = unpricedByStage.get(s.stageId) ?? [];
    const noRate = noRateByStage.get(s.stageId) ?? [];
    const bac = sumMoney(plannedLines, currency);
    const ev = sumMoney(earnedLines, currency);
    const pvAmt = progress !== null ? multiplyMoney({ minor: bac.minor, currency: bac.currency }, progress.fraction) : null;
    const pv: Money | null = pvAmt ? { minor: pvAmt.minor, currency: pvAmt.currency } : null;
    const sv: Money | null = pv !== null ? { minor: ev.minor - pv.minor, currency } : null;
    const spi = pv !== null ? ratio3(ev.minor, pv.minor) : null;
    return {
      ...s,
      plannedPercent: progress?.percent ?? null,
      bac,
      pv,
      ev,
      sv,
      spi,
      percentEarned: pct1(ev.minor, bac.minor),
      plannedLines,
      earnedLines,
      unpriced,
      noRate,
      coverage: pricingCoverage(plannedLines.length, unpriced.length + noRate.length),
    };
  });

  const unstagedInstalled: string[] = [];
  if (!wanted) {
    const stageIdSet = new Set(allStages.map((s) => String(s.id)));
    for (const el of elementValues(model.elements)) {
      if (!isLiveElement(el) || !("installStatus" in el) || el.installStatus === undefined) continue;
      const sid = constructionStageIdOf(el);
      if (sid !== null && stageIdSet.has(sid)) continue;
      const read = readInstallRecord(el);
      if ("problem" in read) {
        recordProblem(String(el.id), read.problem);
        continue;
      }
      if (installStatusOn(read.record, on) !== "not_started") unstagedInstalled.push(String(el.id));
    }
    unstagedInstalled.sort();
  }

  const totalBac = sumMoney(planned.lines, currency);
  const totalEv = sumMoney(earned.lines, currency);
  const undatedStages = stages.filter((s) => s.plannedPercent === null && s.elementCount > 0).map((s) => s.stageId);
  const hasDatedStage = stages.some((s) => s.plannedPercent !== null);
  let totalPv: Money | null = null;
  if (undatedStages.length === 0 && hasDatedStage) {
    const pvMinor = stages.reduce((sum, s) => sum + (s.pv?.minor ?? 0), 0);
    totalPv = { minor: pvMinor, currency };
  }
  const totalSv: Money | null = totalPv !== null ? { minor: totalEv.minor - totalPv.minor, currency } : null;
  const totalSpi = totalPv !== null ? ratio3(totalEv.minor, totalPv.minor) : null;

  return {
    on,
    ...(planned.rateSnapshot ? { rateSnapshot: planned.rateSnapshot } : {}),
    ...(options.phaseId !== undefined ? { phaseId: options.phaseId } : {}),
    source: planned.source,
    stages,
    totals: {
      elementCount: stages.reduce((n, s) => n + s.elementCount, 0),
      installedCount: stages.reduce((n, s) => n + s.installedCount, 0),
      inspectedCount: stages.reduce((n, s) => n + s.inspectedCount, 0),
      bac: totalBac,
      pv: totalPv,
      ev: totalEv,
      sv: totalSv,
      spi: totalSpi,
      percentEarned: pct1(totalEv.minor, totalBac.minor),
      coverage: planned.coverage,
      undatedStages,
    },
    unpriced: planned.unpriced,
    noRate: planned.noRate,
    unstagedInstalled,
    problems: problems.sort((a, b) => a.elementId.localeCompare(b.elementId)),
  };
}
