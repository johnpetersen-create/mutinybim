import { formatMoney, money } from "@permitzip/bim-units";
import type { CostRate, CostRateBreakdown, Money } from "../qto/types";

/**
 * A price book rate's unit cost build-up checked against its unit rate.
 *
 * A rate may carry a breakdown (parts per unit, then indirects and markup
 * percentages) beside its all-in `unitRate`. Pricing always multiplies the
 * unit rate; the breakdown only explains it. When the two disagree, the
 * totals a person reads (material, labor, equipment, indirects, markup) no
 * longer add up to the amount priced, so the gap is reported, never thrown
 * and never silently corrected.
 */

/** How far, in minor currency units (cents), a built-up unit rate may differ from the unit rate before it is reported: rounding only. */
export const RATE_BREAKDOWN_TOLERANCE_MINOR = 1;

export interface RateBreakdownGap {
  readonly system: string;
  readonly code: string;
  readonly measure: string;
  readonly per: string;
  readonly stageId?: string;
  readonly typeId?: string;
  readonly unitRate: Money;
  /** What the breakdown adds up to per unit, rounded to the minor unit; null when a part is in another currency. */
  readonly builtUp: Money | null;
  /** `unitRate − builtUp` in minor units (positive: the unit rate is more than its parts); null when the currencies differ. */
  readonly gapMinor: number | null;
  /** In words, for the person reading the price book. */
  readonly message: string;
}

export interface RateBreakdownCheckOptions {
  /** Largest difference (minor units) treated as rounding. Default `RATE_BREAKDOWN_TOLERANCE_MINOR`. */
  readonly toleranceMinor?: number;
}

function hasParts(b: CostRateBreakdown): boolean {
  return b.material !== undefined || b.labor !== undefined || b.equipment !== undefined || b.subcontract !== undefined;
}

function partCurrencies(b: CostRateBreakdown): string[] {
  return [b.material?.currency, b.labor?.ratePerHour.currency, b.equipment?.currency, b.subcontract?.currency].filter((c): c is string => c !== undefined);
}

/**
 * The unit rate a breakdown builds up to, in minor units before rounding:
 * (material + labor hours × rate + equipment + subcontract) × (1 + indirects %) × (1 + markup %).
 * The same build-up pricing applies to a quantity, here for one unit.
 */
export function rateBreakdownUnitMinor(b: CostRateBreakdown): number {
  const direct = (b.material?.minor ?? 0) + (b.labor ? b.labor.hoursPerUnit * b.labor.ratePerHour.minor : 0) + (b.equipment?.minor ?? 0) + (b.subcontract?.minor ?? 0);
  const subtotal = direct * (1 + (b.indirectPct ?? 0) / 100);
  return subtotal * (1 + (b.markupPct ?? 0) / 100);
}

function rateIdentity(rate: CostRate): { readonly system: string; readonly code: string } {
  if (rate.classification) return { system: rate.classification.system, code: rate.classification.code };
  if (rate.classId) return { system: "class", code: rate.classId };
  if (rate.groupKey) return { system: "group", code: rate.groupKey };
  if (rate.typeId) return { system: "type", code: rate.typeId };
  return { system: "native", code: rate.measure };
}

function rateWords(rate: CostRate): string {
  return `The ${rateIdentity(rate).code} rate (${rate.measure.replace(/^qto\./, "").replace(/_/g, " ")})`;
}

/** The gap between one rate's breakdown and its unit rate, or null when it has no breakdown or they agree within the tolerance. */
export function checkRateBreakdown(rate: CostRate, options: RateBreakdownCheckOptions = {}): RateBreakdownGap | null {
  const b = rate.breakdown;
  if (!b || !hasParts(b)) return null;
  const tolerance = options.toleranceMinor ?? RATE_BREAKDOWN_TOLERANCE_MINOR;
  const currency = rate.unitRate.currency;
  const id = rateIdentity(rate);
  const where = {
    system: id.system,
    code: id.code,
    measure: rate.measure,
    per: rate.per,
    ...(rate.stageId !== undefined ? { stageId: rate.stageId } : {}),
    ...(rate.typeId !== undefined ? { typeId: rate.typeId } : {}),
    unitRate: { minor: rate.unitRate.minor, currency },
  };
  const other = partCurrencies(b).find((c) => c !== currency);
  if (other) {
    return { ...where, builtUp: null, gapMinor: null, message: `${rateWords(rate)} is in ${currency} but part of its breakdown is in ${other}, so the breakdown can't be checked against it. Put every part in ${currency}.` };
  }
  const raw = rateBreakdownUnitMinor(b);
  if (!Number.isFinite(raw)) {
    return { ...where, builtUp: null, gapMinor: null, message: `${rateWords(rate)} has a breakdown that doesn't add up to a number. Check its parts and percentages.` };
  }
  const builtMinor = Math.sign(raw) * Math.round(Math.abs(raw));
  const gapMinor = rate.unitRate.minor - builtMinor;
  if (Math.abs(gapMinor) <= tolerance) return null;
  const fmt = (minor: number) => formatMoney(money(minor, currency));
  const side = gapMinor > 0 ? "more" : "less";
  return {
    ...where,
    builtUp: { minor: builtMinor, currency },
    gapMinor,
    message: `${rateWords(rate)} is ${fmt(rate.unitRate.minor)} per ${rate.per}, but its breakdown adds up to ${fmt(builtMinor)}: the unit rate is ${fmt(Math.abs(gapMinor))} ${side} than its parts. Pricing uses the unit rate; fix the breakdown or the rate so they agree.`,
  };
}

/** Every rate in a price book whose breakdown doesn't add up to its unit rate, in the book's order. */
export function rateBreakdownGaps(rates: readonly CostRate[], options: RateBreakdownCheckOptions = {}): RateBreakdownGap[] {
  const out: RateBreakdownGap[] = [];
  for (const r of rates) {
    const gap = checkRateBreakdown(r, options);
    if (gap) out.push(gap);
  }
  return out;
}
