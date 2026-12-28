import { addMoney, convert, money, multiplyMoney, unitCandidates, zeroMoney, type UnitCode } from "@permitzip/bim-units";
import { pricingCoverage, type PricingCoverage } from "../cost/price";
import { costSourceFor, type ReaderCostSources, type ReaderParty } from "../cost/sources";
import type { QuantityDelta } from "../graph/types";
import type { PackSet } from "../packs/set";
import type { QuantityDeltaEvidence } from "./delta";
import type { CostBasis, CostParty, CostRate, Money } from "./types";

/**
 * A quantity change priced with one party's own price list, in the reader's
 * process (round 8b, lane O): "+42 ft of TEST-0100 at that company's rate".
 * Two companies price the same change privately; neither sees the other's
 * rates, and nothing is stored. A sized row carries the code used for
 * pricing separately from its display group. Otherwise the whole group
 * must match a general rate for that measure. Scoped rates cannot apply
 * to changes summed across scopes. A missing rate is reported in noRate.
 *
 * Rows that list every measure (`all` with `explain`) repeat one change once
 * per measure: a taller wall is more face area and more volume. A list rates
 * a wall by one of them, so a row whose elements all have a measure the list
 * rates is covered by that rate, not missing a price.
 *
 * Rows that say their work follow the same rules as pricing the model: what is
 * demolished takes the list's demolition rates only, new work never does, and
 * what was there and stays is listed without a price.
 */

export interface PricedDeltaLine {
  /** "demolition": priced at the list's demolition rate. Absent: new work. */
  readonly work?: "demolition";
  readonly group: string;
  readonly measure: string;
  readonly label: string;
  /** The change in the rate's unit (negative: less). */
  readonly quantity: number;
  readonly per: string;
  readonly unitRate: Money;
  readonly amount: Money;
}

export interface PricedDelta {
  readonly source: { readonly id: string; readonly party: CostParty; readonly basis: CostBasis; readonly currency: string; readonly effectiveDate: string };
  readonly lines: readonly PricedDeltaLine[];
  /** Rows with no general rate in this list (or not grouped by a code), by label. */
  readonly noRate: readonly { readonly work?: "demolition"; readonly group: string; readonly label: string }[];
  /**
   * Rows the list rates only by a measure that didn't change (a taller wall
   * rated by length). They cost nothing with this list, and are named so a
   * total of zero says why.
   */
  readonly unchanged: readonly { readonly work?: "demolition"; readonly group: string; readonly label: string; readonly ratedBy: readonly string[] }[];
  /** Rows about what was there before the job and stays: not priced, and not counted in `coverage`. Present only when there are some. */
  readonly existing?: readonly { readonly group: string; readonly label: string }[];
  readonly total: Money;
  /** Whether every delta was priced, only some were priced, or none had a rate. */
  readonly coverage: PricingCoverage;
}

function rateLabel(r: CostRate): string {
  return r.classification?.code ?? r.groupKey ?? r.classId ?? r.typeId ?? r.measure;
}

function asUnit(code: string): UnitCode | null {
  return unitCandidates(code).find((c) => c === code) ?? null;
}

interface RatesFor {
  readonly general: Map<string, CostRate>;
  /** Code rates for any class, and code rates for one class, for rows that say which class they are. */
  readonly anyClass: Map<string, CostRate>;
  readonly oneClass: Map<string, CostRate>;
}

const newRates = (): RatesFor => ({ general: new Map(), anyClass: new Map(), oneClass: new Map() });

/** Price `deltas` with source `sourceId`, as `reader` (who must be allowed to read it). */
export function priceQuantityDeltas(deltas: readonly (QuantityDelta | QuantityDeltaEvidence)[], set: PackSet, sourceId: string, reader: ReaderParty, extra: ReaderCostSources = []): PricedDelta {
  const source = costSourceFor(set, sourceId, reader, extra);
  const ratesByWork = { new: newRates(), demolition: newRates() };
  for (const r of source.rates()) {
    if (r.unitRate.currency !== source.currency) {
      throw new Error(`Price list ${source.id} is in ${source.currency} but a rate for ${rateLabel(r)} is in ${r.unitRate.currency}. Fix the rate in the list.`);
    }
    if (r.stageId !== undefined || r.typeId !== undefined || r.sizeGroup !== undefined || r.systemId !== undefined || r.systemKind !== undefined) continue;
    const { general, anyClass, oneClass } = ratesByWork[r.work ?? "new"];
    if (r.classification || r.groupKey?.startsWith("code:")) {
      const target = r.classification ? `code:${r.classification.system}:${r.classification.code}` : r.groupKey;
      const key = `${target}\u0000${r.measure}`;
      general.set(key, r);
      if (r.classId === undefined) anyClass.set(key, r);
      else oneClass.set(`${key}\u0000${r.classId}`, r);
    } else if (r.groupKey) {
      general.set(`${r.groupKey}\u0000${r.measure}`, r);
    } else if (r.classId) {
      general.set(`class:${r.classId}\u0000${r.measure}`, r);
    }
  }
  const lines: PricedDeltaLine[] = [];
  const noRate: { work?: "demolition"; group: string; label: string }[] = [];
  const unchanged: { work?: "demolition"; group: string; label: string; ratedBy: string[] }[] = [];
  const existing: { group: string; label: string }[] = [];
  const rowKey = (d: QuantityDeltaEvidence, measure: string) => `${d.group}\u0000${d.classId ?? ""}\u0000${d.work ?? ""}\u0000${measure}`;
  const changed = new Set(deltas.map((d) => rowKey(d, d.measure)));
  let total = zeroMoney(source.currency);
  for (const d of deltas) {
    if (d.work === "existing") {
      existing.push({ group: d.group, label: d.label });
      continue;
    }
    const work = d.work === "demolition" ? { work: d.work } : {};
    const { general, anyClass, oneClass } = ratesByWork[d.work ?? "new"];
    // A legacy key such as PL|2210 could be a literal code. Never guess a size by splitting it.
    const group = d.classification ? `code:${d.classification.system}:${d.classification.code}` : d.group;
    const rateFor = (measure: string): CostRate | undefined => {
      const key = `${group}\u0000${measure}`;
      if (!("classId" in d) || !group.startsWith("code:")) return general.get(key);
      return oneClass.get(`${key}\u0000${d.classId ?? ""}`) ?? anyClass.get(key);
    };
    const rate = rateFor(d.measure);
    if (!rate && "alsoMeasured" in d) {
      const ratedBy = (d.alsoMeasured ?? []).filter((m) => rateFor(m) !== undefined);
      if (ratedBy.length > 0) {
        // A rated measure that changed has its own row here, priced or named in noRate.
        if (!ratedBy.some((m) => changed.has(rowKey(d, m)))) unchanged.push({ ...work, group: d.group, label: d.label, ratedBy });
        continue;
      }
    }
    const from = asUnit(d.unit);
    const per = rate ? asUnit(rate.per) : null;
    if (!rate || !from || !per) {
      noRate.push({ ...work, group: d.group, label: d.label });
      continue;
    }
    let quantity: number;
    try {
      quantity = convert(d.delta, from, per);
    } catch (err) {
      console.error("[cost] a rate's unit doesn't convert from the change's quantity; shown as no price", { sourceId, measure: d.measure, per: rate.per, err });
      noRate.push({ ...work, group: d.group, label: d.label });
      continue;
    }
    const amount = multiplyMoney(money(rate.unitRate.minor, rate.unitRate.currency), quantity);
    total = addMoney(total, amount);
    lines.push({ ...work, group: d.group, measure: d.measure, label: d.label, quantity, per: rate.per, unitRate: { minor: rate.unitRate.minor, currency: rate.unitRate.currency }, amount: { minor: amount.minor, currency: amount.currency } });
  }
  return {
    source: { id: source.id, party: source.party, basis: source.basis, currency: source.currency, effectiveDate: source.effectiveDate },
    lines,
    noRate,
    unchanged,
    ...(existing.length > 0 ? { existing } : {}),
    total: { minor: total.minor, currency: total.currency },
    coverage: pricingCoverage(lines.length, noRate.length),
  };
}
