import { UnitError } from "./errors";

/**
 * Money with a currency (ISO 4217): an amount in the currency's minor unit
 * (cents) and its three-letter code. Integer minor units, so totals never
 * drift. Amounts in different currencies never add: converting is a
 * party's own business, not this library's.
 *
 * The `money` quantity kind (`USD`) stays for typed parameter values; this is
 * the shape prices and totals take. MutinyBIM models never store it.
 */

export interface MoneyAmount {
  readonly minor: number;
  readonly currency: string;
}

const CODE = /^[A-Z]{3}$/;

/** Minor-unit digits for currencies that don't use two. Any other well-formed code uses two. */
const MINOR_DIGITS: Readonly<Record<string, number>> = { JPY: 0, KRW: 0, ISK: 0, CLP: 0, VND: 0, BHD: 3, KWD: 3, OMR: 3, JOD: 3, TND: 3 };

export function isCurrencyCode(code: string): boolean {
  return CODE.test(code);
}

export function currencyMinorDigits(currency: string): number {
  if (!isCurrencyCode(currency)) throw new UnitError("unknown_unit", `"${currency}" isn't a currency code (three capital letters, ISO 4217, like USD).`);
  return MINOR_DIGITS[currency] ?? 2;
}

export function money(minor: number, currency: string): MoneyAmount {
  if (!Number.isSafeInteger(minor)) throw new UnitError("parse", `A money amount is a whole number of ${currency} minor units; got ${minor}.`);
  currencyMinorDigits(currency);
  return Object.freeze({ minor, currency });
}

/** Exact decimal magnitude shared by price extensions and quoted currency conversions. */
export function decimalRatio(value: string) {
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(value);
  const whole = match?.[1];
  if (!match || whole === undefined || value.length > 400 || Math.abs(Number(match[3] ?? 0)) > 324) {
    throw new UnitError("parse", "Expected a non-negative decimal within numeric range.");
  }
  const fraction = match[2] ?? "";
  const places = fraction.length - Number(match[3] ?? 0);
  const coefficient = BigInt(whole + fraction);
  return places >= 0 ? { numerator: coefficient, denominator: 10n ** BigInt(places) }
    : { numerator: coefficient * 10n ** BigInt(-places), denominator: 1n };
}

/** Round a nonnegative minor-unit magnitude once, before restoring the sign. */
export function roundMinorRatio(numerator: bigint, denominator: bigint, method: "half-away-from-zero" | "half-even"): bigint {
  if (numerator < 0n || denominator <= 0n) throw new UnitError("parse", "Expected a magnitude and a positive denominator.");
  const quotient = numerator / denominator;
  const doubledRemainder = (numerator % denominator) * 2n;
  const tiesUp = method === "half-away-from-zero" || quotient % 2n === 1n;
  const up = doubledRemainder > denominator || doubledRemainder === denominator && tiesUp;
  return quotient + (up ? 1n : 0n);
}

function roundedProduct(minor: number, multiplier: number): number {
  if (Number.isSafeInteger(multiplier)) return minor * multiplier;
  const { numerator, denominator } = decimalRatio(String(Math.abs(multiplier)));
  const rounded = roundMinorRatio(BigInt(Math.abs(minor)) * numerator, denominator, "half-away-from-zero");
  return Math.sign(minor) * Math.sign(multiplier) * Number(rounded);
}

/** From a major-unit amount (dollars), rounded half away from zero to the minor unit. */
export function moneyFromMajor(major: number, currency: string): MoneyAmount {
  if (!Number.isFinite(major)) throw new UnitError("parse", `A money amount must be a number; got ${major}.`);
  const scale = 10 ** currencyMinorDigits(currency);
  return money(roundedProduct(scale, major), currency);
}

export function zeroMoney(currency: string): MoneyAmount {
  return money(0, currency);
}

export function addMoney(a: MoneyAmount, b: MoneyAmount): MoneyAmount {
  if (a.currency !== b.currency) throw new UnitError("unit_not_in_kind", `${a.currency} and ${b.currency} amounts can't be added; convert one first.`);
  return money(a.minor + b.minor, a.currency);
}

/** A rate times a quantity (a unit price × 120 ft), rounded half away from zero to the minor unit. */
export function multiplyMoney(rate: MoneyAmount, quantity: number): MoneyAmount {
  if (!Number.isFinite(quantity)) throw new UnitError("parse", `A quantity to price must be a number; got ${quantity}.`);
  return money(roundedProduct(rate.minor, quantity), rate.currency);
}

/** "$1,234.50" for USD; "1,234.50 EUR" for codes without a symbol here. */
export function formatMoney(m: MoneyAmount): string {
  const digits = currencyMinorDigits(m.currency);
  const major = Math.abs(m.minor) / 10 ** digits;
  const text = major.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const sign = m.minor < 0 ? "-" : "";
  return m.currency === "USD" ? `${sign}$${text}` : `${sign}${text} ${m.currency}`;
}
