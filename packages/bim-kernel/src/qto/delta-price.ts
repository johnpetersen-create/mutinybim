import { addMoney, convert, money, multiplyMoney, unitCandidates, zeroMoney, type UnitCode } from "@permitzip/bim-units";
import { classificationRateMatches, pricingCoverage, selectorRateMatches, specificity, type PricingCoverage, type RateTarget } from "../cost/price";
import { costSourceFor, type ReaderCostSources, type ReaderParty } from "../cost/sources";
import type { QuantityDelta } from "../graph/types";
import type { PackSet } from "../packs/set";
import type { QuantityDeltaEvidence, QuantityDeltaPart } from "./delta";
import type { AssumedQuantity, ClassificationAssignment, CostBasis, CostParty, CostRate, Money } from "./types";

/**
 * A quantity change priced with one party's own price list, in the reader's
 * process (round 8b, lane O): "+42 ft of TEST-0100 at that company's rate".
 * Two companies price the same change privately; neither sees the other's
 * rates, and nothing is stored. A sized row carries the code used for
 * pricing separately from its display group. Otherwise the whole group
 * must match a general rate for that measure. A missing rate is reported in
 * noRate.
 *
 * A rate limited to a type, stage, system or size prices only a row that says
 * how much of its change is in each (`parts`, from `explain`), matched as
 * pricing the model matches it. A row without parts is a sum across them, so
 * such a rate can't apply to it.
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
  /** Canonical classification carried by the pricing rate or quantity delta when present. */
  readonly classification?: ClassificationAssignment;
  readonly measure: string;
  readonly label: string;
  /** The change in the rate's unit (negative: less). */
  readonly quantity: number;
  readonly per: string;
  readonly unitRate: Money;
  readonly amount: Money;
  /** The changed elements whose quantity rests on a value nobody stated, by what was assumed. Present only when the row says so (`explain`). */
  readonly assumed?: readonly AssumedQuantity[];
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
  readonly general: Map<string, CostRate[]>;
  /** Rates limited to a type, stage, system or size. */
  readonly limited: CostRate[];
}

const newRates = (): RatesFor => ({ general: new Map(), limited: [] });

type Row = QuantityDelta | QuantityDeltaEvidence;

/** A row's part as a takeoff line, so a limited rate is matched the same way in both. */
function targetOf(d: Row, part: QuantityDeltaPart, measure: string): RateTarget {
  // The group's own key: a sized row joins its size on with "|".
  const suffix = part.sizeGroup === null ? "" : `|${part.sizeGroup}`;
  const key = suffix !== "" && d.group.endsWith(suffix) ? d.group.slice(0, -suffix.length) : d.group;
  return { ...part, group: { key, ...(d.classification ? { classification: d.classification } : {}) }, measure: { key: measure } };
}

/** Price `deltas` with source `sourceId`, as `reader` (who must be allowed to read it). */
export function priceQuantityDeltas(deltas: readonly Row[], set: PackSet, sourceId: string, reader: ReaderParty, extra: ReaderCostSources = []): PricedDelta {
  const source = costSourceFor(set, sourceId, reader, extra);
  const ratesByWork = { new: newRates(), demolition: newRates() };
  const ratedSystems = new Set<string>();
  for (const r of source.rates()) {
    if (r.unitRate.currency !== source.currency) {
      throw new Error(`Price list ${source.id} is in ${source.currency} but a rate for ${rateLabel(r)} is in ${r.unitRate.currency}. Fix the rate in the list.`);
    }
    if (r.classification) ratedSystems.add(r.classification.system);
    const { general, limited } = ratesByWork[r.work ?? "new"];
    if (r.stageId !== undefined || r.typeId !== undefined || r.sizeGroup !== undefined || r.systemId !== undefined || r.systemKind !== undefined) {
      limited.push(r);
      continue;
    }
    const target = r.classification ? `code:${r.classification.system}:${r.classification.code}` : r.groupKey ?? (r.classId ? `class:${r.classId}` : undefined);
    if (target === undefined) continue;
    const key = `${target}\u0000${r.measure}`;
    const group = general.get(key);
    if (group) group.push(r);
    else general.set(key, [r]);
  }
  const lines: PricedDeltaLine[] = [];
  const noRate: { work?: "demolition"; group: string; label: string }[] = [];
  const unchanged: { work?: "demolition"; group: string; label: string; ratedBy: string[] }[] = [];
  const existing: { group: string; label: string }[] = [];
  const partKey = (p: QuantityDeltaPart | undefined) => (p ? [p.typeId, p.stageId, p.systemId, p.systemKind, p.classId, p.sizeGroup].map((v) => v ?? "").join("\u0000") : "");
  const rowKey = (d: QuantityDeltaEvidence, measure: string, part?: QuantityDeltaPart) => `${d.group}\u0000${d.classId ?? ""}\u0000${d.work ?? ""}\u0000${measure}\u0000${partKey(part)}`;
  const partsOf = (d: QuantityDeltaEvidence): readonly QuantityDeltaPart[] => d.parts ?? [];
  const changed = new Set(deltas.flatMap((d) => [rowKey(d, d.measure), ...partsOf(d).map((p) => rowKey(d, d.measure, p))]));
  let total = zeroMoney(source.currency);

  /** The limited rate that prices this part by `measure`, as pricing the model picks one. */
  const limitedRateFor = (d: Row, part: QuantityDeltaPart, measure: string): CostRate | undefined => {
    const target = targetOf(d, part, measure);
    // A code in a system the list rates is priced by its code alone.
    const matches = d.classification && ratedSystems.has(d.classification.system) ? classificationRateMatches : selectorRateMatches;
    const [first, ...rest] = ratesByWork[d.work === "demolition" ? "demolition" : "new"].limited.filter((r) => matches(r, target));
    return first && rest.reduce((best, r) => (specificity(r) > specificity(best) ? r : best), first);
  };

  /** Price a whole row, or one part of it. */
  const priceRow = (d: Row, part?: QuantityDeltaPart): void => {
    const work = d.work === "demolition" ? { work: d.work } : {};
    const { general } = ratesByWork[d.work === "demolition" ? "demolition" : "new"];
    const label = part?.label ?? d.label;
    // A legacy key such as PL|2210 could be a literal code. Never guess a size by splitting it.
    const scope = part ?? partsOf(d)[0];
    const group = d.classification ? `code:${d.classification.system}:${d.classification.code}` : scope ? targetOf(d, scope, d.measure).group.key : d.group;
    const generalRateFor = (measure: string): CostRate | undefined => {
      const classId = scope?.classId ?? ("classId" in d ? d.classId : undefined);
      const byGroup = general.get(`${group}\u0000${measure}`) ?? [];
      const classified = d.classification && ratedSystems.has(d.classification.system);
      const candidates = !classified && classId && group !== `class:${classId}`
        ? [...byGroup, ...(general.get(`class:${classId}\u0000${measure}`) ?? [])]
        : byGroup;
      // A native class rate is a fallback for a type. As in the takeoff,
      // respect all filters and keep the first rate on a specificity tie.
      let best: CostRate | undefined;
      for (const r of candidates) {
        if (classified && !r.classification) continue;
        if (r.groupKey !== undefined && r.groupKey !== group) continue;
        if (r.classId !== undefined && classId !== undefined && r.classId !== classId && group !== `class:${r.classId}`) continue;
        if (!best || specificity(r) > specificity(best)) best = r;
      }
      return best;
    };
    const rateFor = (measure: string): CostRate | undefined => {
      const whole = generalRateFor(measure);
      const limited = part && limitedRateFor(d, part, measure);
      return limited && (!whole || specificity(limited) > specificity(whole)) ? limited : whole;
    };
    const rate = rateFor(d.measure);
    if (!rate && "alsoMeasured" in d) {
      const ratedBy = (d.alsoMeasured ?? []).filter((m) => rateFor(m) !== undefined);
      if (ratedBy.length > 0) {
        // A rated measure that changed has its own row here, priced or named in noRate.
        if (!ratedBy.some((m) => changed.has(rowKey(d, m, part)))) unchanged.push({ ...work, group: d.group, label, ratedBy });
        return;
      }
    }
    const from = asUnit(d.unit);
    const per = rate ? asUnit(rate.per) : null;
    if (!rate || !from || !per) {
      noRate.push({ ...work, group: d.group, label });
      return;
    }
    let quantity: number;
    try {
      quantity = convert(part?.delta ?? d.delta, from, per);
    } catch (err) {
      console.error("[cost] a rate's unit doesn't convert from the change's quantity; shown as no price", { sourceId, measure: d.measure, per: rate.per, err });
      noRate.push({ ...work, group: d.group, label });
      return;
    }
    const amount = multiplyMoney(money(rate.unitRate.minor, rate.unitRate.currency), quantity);
    total = addMoney(total, amount);
    const assumed = part ? part.assumed : "assumed" in d ? d.assumed : undefined;
    const classification = rate.classification ?? d.classification;
    lines.push({
      ...work,
      group: d.group,
      ...(classification ? { classification: { system: classification.system, code: classification.code } } : {}),
      measure: d.measure,
      label,
      quantity,
      per: rate.per,
      unitRate: { minor: rate.unitRate.minor, currency: rate.unitRate.currency },
      amount: { minor: amount.minor, currency: amount.currency },
      ...(assumed ? { assumed } : {}),
    });
  };

  for (const d of deltas) {
    if (d.work === "existing") {
      existing.push({ group: d.group, label: d.label });
      continue;
    }
    const parts = partsOf(d);
    const measures = [d.measure, ...("alsoMeasured" in d ? (d.alsoMeasured ?? []) : [])];
    // Split a row only when a limited rate reaches some of it. Otherwise it reads as one line.
    if (d.delta === 0 && parts.length > 0) {
      // Only a rate on this measure can make offsetting parts cost money.
      if (parts.some((p) => limitedRateFor(d, p, d.measure))) for (const p of parts) priceRow(d, p);
    } else if (parts.some((p) => measures.some((m) => limitedRateFor(d, p, m) !== undefined))) for (const p of parts) priceRow(d, p);
    else priceRow(d);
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
