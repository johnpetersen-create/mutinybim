// SPDX-License-Identifier: Apache-2.0
import { money, multiplyMoney } from "@permitzip/bim-units";
import { constructionStages } from "../construction/members";
import { datesOf } from "../construction/stage-dates";
import type { ModelState } from "../types";
import type { PricedTakeoff, PricedLine, PricedBreakdownTotals } from "./price";

/** Deliberately omit unit rates, party names, provenance and object references. Amounts are in minor units. */
export interface ConstructionCostRow {
  name: string;
  labor: number;
  material: number;
  other: number;
  unsplit: number;
}
export interface ConstructionCostSummary {
  currency: string;
  rows: ConstructionCostRow[];
  missing: number;
  warnings: number;
}
export function constructionTotal(row: ConstructionCostRow): number {
  return row.labor + row.material + row.other + row.unsplit;
}
function group(system: string, code: string) {
  const key = system.toLowerCase();
  if (/masterformat|csi/.test(key) && /^\d{2}/.test(code)) return "CSI " + code.slice(0, 2);
  if (key.includes("uniformat") && /^[A-G]\d{2}/i.test(code)) return "UniFormat " + code.slice(0, 3).toUpperCase();
  // Local classification keys can contain private identifiers.
  return "Other work";
}

/** Private estimate data. Currency amounts are in minor units. Only reconciled splits supply labor hours. */
export interface EstimateAmounts {
  amount: number;
  laborHours: number;
  labor: number;
  material: number;
  equipment: number;
  subcontract: number;
  indirects: number;
  markup: number;
  unsplit: number;
}

export interface ConstructionEstimateStage extends EstimateAmounts {
  stageId: string | null;
  name: string;
  plannedStart?: string;
  plannedFinish?: string;
}

export interface ConstructionEstimate {
  summary: ConstructionCostSummary;
  total: EstimateAmounts;
  stages: ConstructionEstimateStage[];
}

function emptyAmounts(): EstimateAmounts {
  return { amount: 0, laborHours: 0, labor: 0, material: 0, equipment: 0, subcontract: 0, indirects: 0, markup: 0, unsplit: 0 };
}

/** Use the same line reconciliation for the public discussion projection and the private schedule. */
function split(line: PricedLine, currency: string): PricedBreakdownTotals | undefined {
  if (line.amount.currency !== currency) throw new Error("Check the currency of each amount.");
  const b = line.breakdown;
  if (!b) return undefined;
  const components = [b.labor, b.material, b.equipment, b.subcontract, b.indirects, b.markup];
  if (components.some((part) => part.currency !== currency)) throw new Error("Check the currency of each cost component.");
  if (Math.abs(line.amount.minor - components.reduce((n, c) => n + c.minor, 0)) > 1) return undefined;
  return b;
}

function accumulate(row: EstimateAmounts, amount: number, b: PricedBreakdownTotals | undefined) {
  row.amount += amount;
  if (!b) {
    row.unsplit += amount;
    return;
  }
  row.laborHours = Math.round((row.laborHours + b.laborHours) * 100) / 100;
  row.labor += b.labor.minor;
  row.material += b.material.minor;
  row.equipment += b.equipment.minor;
  row.subcontract += b.subcontract.minor;
  row.indirects += b.indirects.minor;
  // Place the one-cent extension residual in overhead, never in a labor or material line.
  row.markup += amount - b.labor.minor - b.material.minor - b.equipment.minor - b.subcontract.minor - b.indirects.minor;
}

/** Covered scope only. Never infer a labor split from an all-in price. */
export function constructionCostSummary(priced: PricedTakeoff): ConstructionCostSummary {
  return groupCosts(priced);
}

function groupCosts(priced: PricedTakeoff, visit?: (line: PricedLine, parts: PricedBreakdownTotals | undefined) => void): ConstructionCostSummary {
  const groups = new Map<string, ConstructionCostRow>();
  const currency = priced.source.currency;
  for (const line of priced.lines) {
    const name = group(line.system, line.code);
    const row = groups.get(name) ?? { name, labor: 0, material: 0, other: 0, unsplit: 0 };
    const parts = split(line, currency);
    if (!parts) row.unsplit += line.amount.minor;
    else {
      row.labor += parts.labor.minor;
      row.material += parts.material.minor;
      row.other += line.amount.minor - parts.labor.minor - parts.material.minor;
    }
    visit?.(line, parts);
    groups.set(name, row);
  }
  const rows = [...groups.values()].sort((a, b) => constructionTotal(b) - constructionTotal(a));
  if (
    priced.total.currency !== currency ||
    rows.reduce((sum, r) => sum + constructionTotal(r), 0) !== priced.total.minor
  )
    throw new Error("Cost groups do not reconcile with the priced amount.");
  return {
    currency,
    rows,
    missing: priced.coverage.unpricedCount,
    warnings: (priced.breakdownGaps?.length ?? 0) + (priced.pricedTwice?.length ?? 0),
  };
}

/** Attach the construction schedule to this exact priced takeoff. No second quantity or price pass. */
export function constructionEstimate(model: Pick<ModelState, "elements">, priced: PricedTakeoff): ConstructionEstimate {
  const total = emptyAmounts();
  const amounts = new Map<string | null, EstimateAmounts>();
  const summary = groupCosts(priced, (line, parts) => {
    const row = amounts.get(line.stageId) ?? emptyAmounts();
    accumulate(row, line.amount.minor, parts);
    amounts.set(line.stageId, row);
    accumulate(total, line.amount.minor, parts);
  });
  const stages: ConstructionEstimateStage[] = [];
  for (const stage of constructionStages(model.elements)) {
    const stageId = String(stage.id);
    const row = amounts.get(stageId);
    if (!row) continue;
    const dates = datesOf(stage);
    stages.push({ ...row, stageId, name: stage.stage.name,
      ...(dates && { plannedStart: dates.start, plannedFinish: dates.finish }) });
    amounts.delete(stageId);
  }
  // Keep unassigned lines and dangling stage references in the budget without inventing a work window.
  for (const [stageId, row] of amounts) stages.push({ ...row, stageId, name: stageId === null ? "Unassigned" : "Missing stage" });
  return { summary, stages, total };
}

/** One private scenario, per area or lump sums (quantity one). Never add allowances to a priced takeoff. */
export function constructionAllowances(
  currency: string,
  quantity: number,
  rates: readonly ConstructionCostRow[],
): ConstructionCostSummary {
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error("Enter a positive scope quantity.");
  function extend(minor: number) {
    return multiplyMoney(money(minor, currency), quantity).minor;
  }
  return {
    currency,
    missing: 0,
    warnings: 0,
    rows: rates.map((row) => ({
      name: row.name,
      labor: extend(row.labor),
      material: extend(row.material),
      other: extend(row.other),
      unsplit: extend(row.unsplit),
    })),
  };
}
