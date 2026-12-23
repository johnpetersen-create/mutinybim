/**
 * @jest-environment node
 *
 * One object is priced once. Before: a wall coded in two systems the price
 * list rates was added to the total twice and read "complete", and a wall
 * priced through one system read as missing a price in the other. An object
 * one code prices by two measures stays in the total, and is named.
 */
import { compareCostSources, priceTakeoff, type BimElement, type CostRate, type CostSourceDef } from "../src";
import { modelOf, openingRecord, wallRecord } from "./q7-fixtures";

const READER = "org-estimator";
const A = "firm:a";
const B = "firm:b";
const usd = (minor: number) => ({ minor, currency: "USD" });
const provenance = { ownedBy: { party: READER }, source: "synthetic", date: "2026-12-01" };
const rate = (system: string, code: string, measure: string, per: string, minor: number, extra: Partial<CostRate> = {}): CostRate => ({ classification: { system, code }, measure, per, unitRate: usd(minor), provenance, ...extra });
const byLength = (system: string, code: string, extra: Partial<CostRate> = {}) => rate(system, code, "qto.length", "m", 10_000, extra);
const book = (id: string, rates: readonly CostRate[]): CostSourceDef => ({ id, party: { kind: "gc", id: READER, label: "Estimator" }, basis: "estimate", currency: "USD", effectiveDate: "2026-12-01", visibility: { kind: "party_only" }, rates: () => rates });
const price = (elements: readonly BimElement[], rates: readonly CostRate[]) => priceTakeoff(modelOf(elements), "book", READER, { sources: [book("book", rates)] });
/** 10 m long. */
const wall = (id: string, y: number, ...codes: readonly (readonly [string, string])[]): BimElement =>
  wallRecord(id, { x: 0, y }, { x: 10_000, y }, { classification: codes.map(([system, code]) => ({ system, code })) });

describe("an object coded in two systems the list rates", () => {
  const both = wall("both", 0, [A, "A1"], [B, "B1"]);

  it("is named and left out of the total", () => {
    const p = price([both], [byLength(A, "A1"), byLength(B, "B1")]);
    expect(p.total).toEqual(usd(0));
    expect(p.coverage).toEqual({ status: "unpriced", pricedCount: 0, unpricedCount: 1 });
    expect(p.unpriced).toEqual([
      expect.objectContaining({
        system: A,
        code: "A1",
        alsoCoded: [{ system: B, code: "B1" }],
        elementIds: ["both"],
        elementCount: 1,
        reason: "Coded A1 in firm:a and B1 in firm:b, and this price list rates both. Left out of the total so it isn't priced twice; keep one code or one rate",
      }),
    ]);
  });

  it("leaves the other objects of either code priced", () => {
    const p = price([both, wall("a", 5000, [A, "A1"]), wall("b", 10_000, [B, "B1"])], [byLength(A, "A1"), byLength(B, "B1")]);
    expect(p.total).toEqual(usd(200_000));
    expect(p.lines.map((l) => [l.code, l.quantity, l.quantityFrom.elementCount])).toEqual([["A1", 10, 1], ["B1", 10, 1]]);
    expect(p.coverage).toEqual({ status: "partial", pricedCount: 2, unpricedCount: 1 });
  });

  it.each([
    ["the other code has no rate", byLength(B, "OTHER")],
    ["the other code's rate is for a type it isn't", byLength(B, "B1", { typeId: "t-else" })],
  ])("is priced once, and complete, when %s", (_when, other) => {
    const p = price([both], [byLength(A, "A1"), other]);
    expect(p.total).toEqual(usd(100_000));
    expect([p.unpriced, p.noRate]).toEqual([[], []]);
    expect(p.coverage.status).toBe("complete");
  });

  it("still reads as having no rate when neither code has one", () => {
    const p = price([both], [byLength(A, "OTHER"), byLength(B, "OTHER")]);
    expect(p.coverage.status).toBe("unpriced");
  });

  it("carries into a bid comparison: no doubled total, no false gap", () => {
    const m = modelOf([both, wall("a", 5000, [A, "A1"])]);
    const sources = [book("one", [byLength(A, "A1"), byLength(B, "OTHER")]), book("two", [byLength(A, "A1"), byLength(B, "B1")])];
    const c = compareCostSources(m, ["one", "two"], READER, { sources });
    expect(c.sources.map((s) => s.total.minor)).toEqual([200_000, 100_000]);
    expect(c.sources.map((s) => [s.missingScopeCodes, s.partialScopeCodes])).toEqual([[[], []], [["firm:b:B1"], ["firm:a:A1"]]]);
    // The second bid covers one wall of two, so it isn't ranked as the low bid.
    expect(c.lines.map((l) => [l.code, l.lowestSourceId])).toEqual([["A1", null]]);
  });
});

describe("an object one code prices by two measures", () => {
  const door = { ...openingRecord("d", "w", "door", 1000, 2000), classification: [{ system: A, code: "A1" }] } as BimElement;
  const model = [wall("w", 0, [A, "A1"]), door];
  const count = rate(A, "A1", "qto.count", "ea", 5_000);

  it("limits a code rate to its class in either order and reports the uncovered class", () => {
    const doors = { ...count, classId: "arch.door" };
    for (const elements of [model, [...model].reverse()]) {
      const p = price(elements, [doors]);
      expect(p.total).toEqual(usd(5_000));
      expect(p.lines).toMatchObject([{ classId: "arch.door", quantity: 1 }]);
      expect(p.unpriced).toMatchObject([{ classId: "arch.wall", elementCount: 1 }]);
      expect(p.coverage.status).toBe("partial");
      const both = price(elements, [doors, byLength(A, "A1")]);
      expect(both.total).toEqual(usd(105_000));
      expect(both).not.toHaveProperty("pricedTwice");
      expect(price(elements, [count]).lines).toMatchObject([{ quantity: 2 }]);
    }
  });

  it("keeps class-specific and generic bids separate and charges the other code only once", () => {
    const doors = { ...count, classId: "arch.door" };
    const sources = [book("doors", [doors]), book("all", [count])];
    const c = compareCostSources(modelOf(model), ["doors", "all"], READER, { sources });
    expect(c.sources.map((s) => [s.total.minor, s.partialScopeCodes])).toEqual([[5_000, ["firm:a:A1"]], [10_000, []]]);
    const dual = wall("w", 0, [A, "A1"], [B, "B1"]);
    const p = price([dual, door], [doors, byLength(B, "B1")]);
    expect(p.total).toEqual(usd(105_000));
    expect(p.coverage.status).toBe("complete");
  });

  it("stays in the total and is named; the door, priced by count alone, is not", () => {
    const p = price(model, [byLength(A, "A1"), count]);
    expect(p.total).toEqual(usd(110_000));
    expect(p.coverage.status).toBe("complete");
    expect(p.pricedTwice).toEqual([
      expect.objectContaining({ system: A, code: "A1", measures: ["qto.count", "qto.length"], elementIds: ["w"], message: expect.stringMatching(/^A1: 1 element.* is priced by count and by length, and the total adds them\./) }),
    ]);
  });

  it("says nothing when each object has one price", () => {
    const p = price([wall("w", 0, [A, "A1"]), wall("x", 5000, [B, "B1"])], [byLength(A, "A1"), rate(B, "B1", "qto.count", "ea", 5_000)]);
    expect(p).not.toHaveProperty("pricedTwice");
  });

  it("names the same thing under a class rate, with and without a code system in the list", () => {
    const bare = [wallRecord("w", { x: 0, y: 0 }, { x: 10_000, y: 0 }, {})];
    const cls = (measure: string, per: string): CostRate => ({ classId: "arch.wall", measure, per, unitRate: usd(100), provenance });
    const rates = [cls("qto.length", "m"), cls("qto.count", "ea")];
    for (const extra of [[], [byLength(A, "A1")], [byLength(A, "A1"), byLength(B, "B1")]]) {
      expect(price(bare, [...rates, ...extra]).pricedTwice?.map((t) => [t.code, t.elementIds])).toEqual([["arch.wall", ["w"]]]);
    }
  });
});
