/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { priceTakeoff, type CostRate, type CostSourceDef } from "../src";
import { RATE_BREAKDOWN_TOLERANCE_MINOR, checkRateBreakdown, rateBreakdownGaps, rateBreakdownUnitMinor } from "../src/cost/rate-breakdown";
import { commit, threeOffices } from "./q7-fixtures";

/** #780: a rate's breakdown that doesn't add up to its unit rate is reported (never thrown, never corrected). */

const usd = (minor: number) => ({ minor, currency: "USD" });
const prov = { ownedBy: { party: "org-reader" }, source: "synthetic", date: "2026-12-01" };
const SYSTEM = "firm:test_codes";

function rate(code: string, overrides: Partial<CostRate> = {}): CostRate {
  return { classification: { system: SYSTEM, code }, measure: "qto.count", per: "ea", unitRate: usd(10_000), provenance: prov, ...overrides };
}

function source(rates: readonly CostRate[]): CostSourceDef {
  return {
    id: "book",
    party: { kind: "gc", id: "org-reader", label: "Book" },
    basis: "contract",
    basisLevel: "detailed_line",
    currency: "USD",
    effectiveDate: "2026-12-01",
    visibility: { kind: "party_only" },
    rates: () => rates,
  };
}

describe("price book rate breakdowns add up to the unit rate", () => {
  it("builds a unit rate up from its parts, indirects and markup", () => {
    // (50.00 + 0.5 h × 100.00 + 5.00) × 1.10 × 1.08 = 124.74
    expect(rateBreakdownUnitMinor({ material: usd(5_000), labor: { hoursPerUnit: 0.5, ratePerHour: usd(10_000) }, equipment: usd(500), indirectPct: 10, markupPct: 8 })).toBeCloseTo(12_474, 6);
    expect(rateBreakdownUnitMinor({ subcontract: usd(4_200) })).toBe(4_200);
  });

  it("reports a breakdown that is short of or over its unit rate, with the gap in minor units", () => {
    const short = checkRateBreakdown(rate("A-1", { unitRate: usd(12_000), breakdown: { material: usd(5_000), labor: { hoursPerUnit: 0.5, ratePerHour: usd(10_000) }, equipment: usd(500), indirectPct: 10, markupPct: 8 } }));
    expect(short).toMatchObject({ code: "A-1", measure: "qto.count", per: "ea", unitRate: usd(12_000), builtUp: usd(12_474), gapMinor: -474 });
    expect(short!.message).toContain("$120.00 per ea");
    expect(short!.message).toContain("$124.74");
    expect(short!.message).toContain("$4.74 less than its parts");

    const over = checkRateBreakdown(rate("A-2", { unitRate: usd(10_000), breakdown: { material: usd(6_000), equipment: usd(1_000) } }));
    expect(over).toMatchObject({ builtUp: usd(7_000), gapMinor: 3_000 });
    expect(over!.message).toContain("$30.00 more than its parts");
  });

  it("accepts rounding within the tolerance and a rate with no breakdown or no parts", () => {
    // 0.333 h × 30.03 = 10.00 (999.999 minor, rounds to 1000).
    expect(checkRateBreakdown(rate("B-1", { unitRate: usd(1_000), breakdown: { labor: { hoursPerUnit: 0.333, ratePerHour: usd(3_003) } } }))).toBeNull();
    expect(checkRateBreakdown(rate("B-2", { unitRate: usd(1_001), breakdown: { material: usd(1_000) } }))).toBeNull();
    expect(RATE_BREAKDOWN_TOLERANCE_MINOR).toBe(1);
    expect(checkRateBreakdown(rate("B-3", { unitRate: usd(1_002), breakdown: { material: usd(1_000) } }))?.gapMinor).toBe(2);
    expect(checkRateBreakdown(rate("B-3", { unitRate: usd(1_002), breakdown: { material: usd(1_000) } }), { toleranceMinor: 2 })).toBeNull();
    expect(checkRateBreakdown(rate("B-4"))).toBeNull();
    expect(checkRateBreakdown(rate("B-5", { breakdown: { indirectPct: 10 } }))).toBeNull();
  });

  it("reports parts in another currency instead of throwing", () => {
    const gap = checkRateBreakdown(rate("C-1", { breakdown: { material: { minor: 10_000, currency: "EUR" } } }));
    expect(gap).toMatchObject({ code: "C-1", builtUp: null, gapMinor: null });
    expect(gap!.message).toContain("EUR");
  });

  it("lists every rate in a book that doesn't add up, in the book's order", () => {
    const book = [
      rate("D-1", { unitRate: usd(5_000), breakdown: { material: usd(4_000) } }),
      rate("D-2", { unitRate: usd(5_000), breakdown: { material: usd(5_000) } }),
      rate("D-3"),
      rate("D-4", { unitRate: usd(5_000), breakdown: { material: usd(6_000) } }),
    ];
    expect(rateBreakdownGaps(book).map((g) => [g.code, g.gapMinor])).toEqual([["D-1", 1_000], ["D-4", -1_000]]);
  });

  it("priceTakeoff carries the gaps of the rates it priced with, and still prices with the unit rate", () => {
    let model = commit(threeOffices(), { type: "set_classification", elementIds: ["W-11"], system: SYSTEM, code: "E-1" });
    model = commit(model, { type: "set_classification", elementIds: ["W-12"], system: SYSTEM, code: "E-2" });
    const rates = [
      rate("E-1", { unitRate: usd(12_000), breakdown: { material: usd(5_000), labor: { hoursPerUnit: 0.5, ratePerHour: usd(10_000) }, equipment: usd(500), indirectPct: 10, markupPct: 8 } }),
      rate("E-2", { unitRate: usd(7_000), breakdown: { material: usd(6_000), equipment: usd(1_000) } }),
      // In the book but used by nothing in this model: not this takeoff's gap.
      rate("E-9", { unitRate: usd(1_000), breakdown: { material: usd(9_000) } }),
    ];
    const priced = priceTakeoff(model, "book", "org-reader", { sources: [source(rates)] });
    expect(priced.lines.map((l) => [l.code, l.amount.minor])).toEqual([["E-1", 12_000], ["E-2", 7_000]]);
    expect(priced.total).toEqual(usd(19_000));
    expect(priced.breakdownGaps?.map((g) => [g.code, g.gapMinor])).toEqual([["E-1", -474]]);

    const clean = priceTakeoff(model, "book", "org-reader", { sources: [source([rates[1]!])] });
    expect(clean.breakdownGaps).toBeUndefined();
  });
});
