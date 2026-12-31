// SPDX-License-Identifier: Apache-2.0
import { money, multiplyMoney } from "@permitzip/bim-units";
import type { PricedTakeoff } from "./price";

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

/** Covered scope only. Never infer a labor split from an all-in price. */
export function constructionCostSummary(priced: PricedTakeoff): ConstructionCostSummary {
  const groups = new Map<string, ConstructionCostRow>();
  const currency = priced.source.currency;
  for (const line of priced.lines) {
    const name = group(line.system, line.code);
    const row = groups.get(name) ?? { name, labor: 0, material: 0, other: 0, unsplit: 0 };
    if (line.amount.currency !== currency) throw new Error("Check the currency of each amount.");
    const parts = line.breakdown;
    if (!parts) row.unsplit += line.amount.minor;
    else {
      const rest = [parts.equipment, parts.subcontract, parts.indirects, parts.markup];
      if ([parts.labor, parts.material, ...rest].some((part) => part.currency !== currency))
        throw new Error("Check the currency of each cost component.");
      const other = rest.reduce((sum, part) => sum + part.minor, 0);
      const remainder = line.amount.minor - parts.labor.minor - parts.material.minor - other;
      if (Math.abs(remainder) > 1) row.unsplit += line.amount.minor;
      else {
        row.labor += parts.labor.minor;
        row.material += parts.material.minor;
        row.other += other + remainder;
      }
    }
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
