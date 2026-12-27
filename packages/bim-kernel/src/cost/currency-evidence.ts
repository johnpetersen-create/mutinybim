// SPDX-License-Identifier: Apache-2.0
import { currencyMinorDigits, isCurrencyCode, money, type MoneyAmount } from "@permitzip/bim-units";
import { z } from "zod";
import { canonicalize, sha256HexOf } from "../authorship/canonical";

const label = z.string().trim().min(1).max(200).regex(/^[^\u0000-\u001f]+$/);
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const currency = z.string().refine(isCurrencyCode, "Use a currency code with three uppercase letters.");
const day = z.string().refine((value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Use a real date (YYYY-MM-DD).");
const amount = z.object({ minor: z.number().safe().int(), currency }).strict();
const rounding = z.enum(["half-away-from-zero", "half-even"]);
const decimal = z.string().regex(/^(?:0|[1-9]\d{0,7})(?:\.\d{1,12})?$/, "Give a plain positive decimal rate with up to 12 decimal places.")
  .refine((value) => /[1-9]/.test(value), "The pinned rate must be greater than zero.");
const document = z.object({ id: label, revision: label, sha256: digest }).strict();
const basis = z.object({ source: document, currency, lines: z.array(z.object({ id: label, amount }).strict()).min(1).max(20_000) }).strict();
const quotedRate = z.object({ from: currency, to: currency, effectiveDate: day, publishedOn: day,
  source: document, targetPerSource: decimal }).strict();
const request = z.object({ scenario: label, asOf: day, rounding, basis, rate: quotedRate }).strict();
export type CurrencyEvidenceRequest = z.input<typeof request>;

type Rounding = z.output<typeof rounding>;

function scaledRate(value: string) {
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(value);
  const whole = match?.[1];
  if (!match || whole === undefined) throw new Error("FX exchange rate must be a positive finite number.");
  const fraction = match[2] ?? "";
  const places = fraction.length - Number(match[3] ?? 0);
  const coefficient = BigInt(whole + fraction);
  return places >= 0 ? { numerator: coefficient, denominator: 10n ** BigInt(places) }
    : { numerator: coefficient * 10n ** BigInt(-places), denominator: 1n };
}

/** Exchange a quoted major-unit amount once at the target currency's final precision. */
function convertExactCurrency(original: MoneyAmount, to: string, method: Rounding, fraction: ReturnType<typeof scaledRate>): MoneyAmount {
  const absolute = BigInt(Math.abs(original.minor));
  const numerator = absolute * fraction.numerator * 10n ** BigInt(currencyMinorDigits(to));
  const denominator = fraction.denominator * 10n ** BigInt(currencyMinorDigits(original.currency));
  const quotient = numerator / denominator;
  const doubledRemainder = (numerator % denominator) * 2n;
  const tiesUp = method === "half-away-from-zero" || quotient % 2n === 1n;
  const up = doubledRemainder > denominator || doubledRemainder === denominator && tiesUp;
  const signed = (quotient + (up ? 1n : 0n)) * (original.minor < 0 ? -1n : 1n);
  if (signed > BigInt(Number.MAX_SAFE_INTEGER) || signed < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error("The converted amount is larger than the exact minor-unit range.");
  }
  return money(Number(signed), to);
}

/**
 * Create a read-only derived view from one explicit, independently pinned rate.
 * The approved original is copied into the receipt, never repriced or mutated.
 * No provider is contacted and no inverse, prior, future, or implied rate is selected.
 */
export function prepareCurrencyEvidence(input: unknown) {
  const { scenario, asOf, basis: approved, rate, rounding: method } = request.parse(input);
  if (rate.from !== approved.currency || rate.from === rate.to) throw new Error("Supply a directional rate from the approved currency to a different target currency.");
  if (rate.effectiveDate > asOf || rate.publishedOn > asOf) throw new Error("This rate was not available for the requested as-of date. Supply a dated rate that was available.");
  const ratio = scaledRate(rate.targetPerSource);
  const seen = new Set<string>();
  const lines = approved.lines.map((line) => {
    if (seen.has(line.id)) throw new Error(`The approved amount ${line.id} was entered twice.`);
    seen.add(line.id);
    if (line.amount.currency !== approved.currency) throw new Error(`Line ${line.id} is not in the approved currency.`);
    return { id: line.id, original: line.amount, converted: convertExactCurrency(line.amount, rate.to, method, ratio) };
  });
  const body = { schema: "mutiny-currency-evidence/v1" as const, scenario, asOf, rounding: method, basis: approved.source, rate, lines };
  return { ...body, sha256: `sha256:${sha256HexOf(canonicalize(body))}` };
}

/** Keep the original API while using the decimal representation of its numeric quote. */
export function convertPinnedMajorQuote(original: MoneyAmount, target: string, rate: number): MoneyAmount {
  if (!Number.isFinite(rate) || rate <= 0) throw new Error("FX exchange rate must be a positive finite number.");
  return convertExactCurrency(original, target, "half-away-from-zero", scaledRate(String(rate)));
}

export type CurrencyEvidenceReceipt = ReturnType<typeof prepareCurrencyEvidence>;

const receiptSchema = z.strictObject({
  schema: z.literal("mutiny-currency-evidence/v1"), scenario: label, asOf: day, rounding,
  basis: document, rate: quotedRate, sha256: digest,
  lines: z.array(z.strictObject({ id: label, original: amount, converted: amount })).min(1).max(20_000),
});

/** Replay retained evidence without applying the current or a replacement rate. No source file or approval is authenticated here. */
export function reopenCurrencyEvidence(input: unknown): CurrencyEvidenceReceipt {
  const retained = receiptSchema.parse(input);
  const recomputed = prepareCurrencyEvidence({
    scenario: retained.scenario, asOf: retained.asOf, rounding: retained.rounding, rate: retained.rate,
    basis: { source: retained.basis, currency: retained.rate.from,
      lines: retained.lines.map(({ id, original }) => ({ id, amount: original })) },
  });
  if (canonicalize(recomputed) !== canonicalize(retained)) {
    throw new Error("The retained currency receipt does not match its saved inputs and conversion.");
  }
  return recomputed;
}
