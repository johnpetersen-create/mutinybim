// SPDX-License-Identifier: Apache-2.0
import { convertPinnedAmount } from "../src/cost/integrity";
import { prepareCurrencyEvidence, reopenCurrencyEvidence, type CurrencyEvidenceRequest } from "../src/cost/currency-evidence";

const source = { id: "synthetic-approval", revision: "A", sha256: `sha256:${"a".repeat(64)}` };
const published = { id: "synthetic-rate-sheet", revision: "B", sha256: `sha256:${"b".repeat(64)}` };
const spec = (from = "USD", to = "EUR", targetPerSource = "0.5"): CurrencyEvidenceRequest => ({
  scenario: "Estimate in a second currency",
  asOf: "2027-01-03",
  rounding: "half-away-from-zero",
  basis: { source, currency: from, lines: [{ id: "one", amount: { minor: 1, currency: from } }, { id: "credit", amount: { minor: -1, currency: from } }] },
  rate: { from, to, targetPerSource, effectiveDate: "2027-01-02", publishedOn: "2027-01-02", source: published },
});

it("preserves approved amounts and binds an explicitly selected rate, direction, date, and rule", () => {
  const start = spec();
  const original = JSON.stringify(start);
  const r = prepareCurrencyEvidence(start);
  expect(r).toMatchObject({
    basis: source, rate: { targetPerSource: "0.5", source: published },
    lines: [
      { original: { minor: 1, currency: "USD" }, converted: { minor: 1, currency: "EUR" } },
      { original: { minor: -1, currency: "USD" }, converted: { minor: -1, currency: "EUR" } },
    ],
  });
  expect(prepareCurrencyEvidence(start).sha256).toBe(r.sha256);
  const changed = prepareCurrencyEvidence({ ...start, scenario: "New quote", rate: { ...start.rate, targetPerSource: "0.7" } });
  expect(changed.lines.map((line) => line.original)).toEqual(r.lines.map((line) => line.original));
  expect(changed.sha256).not.toBe(r.sha256);
  expect(JSON.stringify(start)).toBe(original);
});

it("rounds exact half ties for credit and debit, independent of display currency precision", () => {
  const row = spec("EUR", "JPY", "50");
  expect(prepareCurrencyEvidence({ ...row, rounding: "half-even" }).lines.map((l) => l.converted.minor)).toEqual([0, 0]);
  expect(prepareCurrencyEvidence(row).lines.map((l) => l.converted.minor)).toEqual([1, -1]);
  const another = spec("JPY", "KWD", "0.0015");
  expect(prepareCurrencyEvidence({ ...another, rounding: "half-even" }).lines.map((l) => l.converted.minor)).toEqual([2, -2]);
});

it("will not infer a rate, accept a reversed rate, use an unavailable future quote or mix currencies", () => {
  const row = spec();
  expect(() => prepareCurrencyEvidence({ ...row, rate: undefined })).toThrow();
  expect(() => prepareCurrencyEvidence({ ...row, rate: { ...row.rate, from: "EUR", to: "USD" } })).toThrow(/directional/);
  expect(() => prepareCurrencyEvidence({ ...row, rate: { ...row.rate, publishedOn: "2027-02-01" } })).toThrow(/not available/);
  expect(() => prepareCurrencyEvidence({ ...row, rate: { ...row.rate, effectiveDate: "2027-02-01" } })).toThrow(/not available/);
  expect(() => prepareCurrencyEvidence({ ...row, rate: { ...row.rate, targetPerSource: "0.0000" } })).toThrow(/greater than zero/);
  expect(() => prepareCurrencyEvidence({ ...row, rate: { ...row.rate, effectiveDate: "2027-02-31" } })).toThrow(/real date/);
  expect(() => prepareCurrencyEvidence({ ...row, basis: { ...row.basis, lines: [{ id: "wrong-currency", amount: { minor: 21, currency: "JPY" } }] } })).toThrow(/approved currency/);
});

it("refuses duplicate rows or inexact minor units instead of overstating a derived figure", () => {
  const row = spec("USD", "EUR", "2");
  expect(() => prepareCurrencyEvidence({ ...row, basis: { ...row.basis, lines: [row.basis.lines[0]!, row.basis.lines[0]!] } })).toThrow(/entered twice/);
  expect(() => prepareCurrencyEvidence({ ...row, basis: { ...row.basis, lines: [
    { id: "too large after conversion", amount: { minor: Number.MAX_SAFE_INTEGER, currency: "USD" } },
  ] } })).toThrow(/exact minor-unit range/);
});


it("reopens a historical receipt without fetching or accepting a later quote", () => {
  const request = spec("USD", "JPY", "150.5");
  const original = prepareCurrencyEvidence(request);
  const reopened = JSON.parse(JSON.stringify(original));
  expect(reopenCurrencyEvidence(reopened)).toEqual(original);
  const newer = prepareCurrencyEvidence({
    ...request, scenario: "Another quote", rate: { ...request.rate, targetPerSource: "170.5" },
  });
  expect(newer.sha256).not.toBe(original.sha256);
  expect(reopenCurrencyEvidence(reopened)).toEqual(original);
  reopened.lines[0].converted.minor = 700;
  expect(() => reopenCurrencyEvidence(reopened)).toThrow(/does not match/);
});

it("converts existing numeric quotes in major units and rounds once at target precision", () => {
  const quote = { fromCurrency: "USD", toCurrency: "JPY", rate: 150.25, asOfDate: "2026-01-02",
    sourceRef: "synthetic quote", sourceDigest: published.sha256 };
  const usd = { minor: 100, currency: "USD" };
  expect(convertPinnedAmount(usd, quote).converted).toEqual({ minor: 150, currency: "JPY" });
  expect(convertPinnedAmount({ ...usd, minor: -100 }, { ...quote, rate: 150.5 }).converted.minor).toBe(-151);
  expect(convertPinnedAmount(usd, { ...quote, toCurrency: "KWD", rate: 0.3055 }).converted).toEqual({ minor: 306, currency: "KWD" });
  expect(convertPinnedAmount({ minor: 1, currency: "JPY" }, { ...quote, fromCurrency: "JPY", toCurrency: "KWD", rate: 0.0005 }).converted.minor)
    .toBe(1);
  expect(convertPinnedAmount(usd, { ...quote, rate: 1e-10 }).converted.minor).toBe(0);
  expect(() => convertPinnedAmount(usd, { ...quote, fromCurrency: "JPY", toCurrency: "USD" })).toThrow(/not USD/);
  expect(() => convertPinnedAmount(usd, { ...quote, asOfDate: "2026-02-31" })).toThrow(/real as-of date/);
  expect(() => convertPinnedAmount(usd, { ...quote, sourceDigest: "unknown" })).toThrow(/SHA-256/);
  const retained = convertPinnedAmount(usd, quote);
  usd.minor = 700;
  expect(retained.approvedNative.minor).toBe(100);
});
