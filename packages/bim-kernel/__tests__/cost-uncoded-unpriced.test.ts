/**
 * @jest-environment node
 *
 * An object with no code is named as unpriced whenever the reader's list has
 * only code rates. Before, it was named only when nothing in the model had a
 * code: coding one wall made the other walls vanish and the price "complete".
 */
import { priceTakeoff, type BimElement, type CostRate, type CostSourceDef } from "../src";
import { modelOf, wallRecord } from "./q7-fixtures";

const READER = "org-estimator";
const usd = (minor: number) => ({ minor, currency: "USD" });
const provenance = { ownedBy: { party: READER }, source: "synthetic", date: "2026-12-01" };
const byCode = (system: string, code: string): CostRate => ({ classification: { system, code }, measure: "qto.length", per: "m", unitRate: usd(10_000), provenance });
const price = (elements: readonly BimElement[], rates: readonly CostRate[]) => {
  const book: CostSourceDef = { id: "book", party: { kind: "gc", id: READER, label: "Estimator" }, basis: "estimate", currency: "USD", effectiveDate: "2026-12-01", visibility: { kind: "party_only" }, rates: () => rates };
  return priceTakeoff(modelOf(elements), "book", READER, { sources: [book] });
};
/** 10 m long. */
const wall = (id: string, y: number, codes: readonly (readonly [string, string])[] = []): BimElement =>
  wallRecord(id, { x: 0, y }, { x: 10_000, y }, codes.length ? { classification: codes.map(([system, code]) => ({ system, code })) } : {});
const space = { id: "s", kind: "space", levelId: "L", bounds: { kind: "outline", outline: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 5000 }, { x: 0, y: 5000 }] } } as unknown as BimElement;

const room = { id: "r", kind: "room", levelId: "L", name: "Office", number: "101", outline: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 5000 }, { x: 0, y: 5000 }], areaSqM: 25 } as unknown as BimElement;

const A = "firm:a";
const B = "firm:b";

describe("uncoded objects beside coded ones", () => {
  it("names the uncoded twin of a priced wall and calls the price partial", () => {
    const p = price([wall("w1", 0, [[A, "TEST-0100"]]), wall("w2", 9000)], [byCode(A, "TEST-0100")]);
    expect(p.total).toEqual(usd(100_000));
    expect(p.coverage).toEqual({ status: "partial", pricedCount: 1, unpricedCount: 1 });
    expect(p.unpriced).toEqual([expect.objectContaining({ code: "arch.wall", elementCount: 1, reason: expect.stringMatching(/^Not classified in firm:a; assign a classification code/) })]);
  });

  it("names an object coded only in a system the list doesn't use", () => {
    const p = price([wall("w1", 0, [[A, "TEST-0100"]]), wall("w2", 9000, [["firm:other", "X"]])], [byCode(A, "TEST-0100")]);
    expect(p.coverage.status).toBe("partial");
    expect(p.unpriced.map((u) => u.elementCount)).toEqual([1]);
  });

  it("with rates in two systems, names only what neither covers", () => {
    const p = price([wall("w1", 0, [[A, "TEST-0100"]]), wall("w2", 9000, [[B, "TEST-0200"]]), wall("w3", 18_000)], [byCode(A, "TEST-0100"), byCode(B, "TEST-0200")]);
    expect(p.total).toEqual(usd(200_000));
    expect(p.unpriced).toEqual([expect.objectContaining({ code: "arch.wall", elementCount: 1, reason: expect.stringContaining("firm:a, firm:b") })]);
  });

  it("stays complete when only rooms and spaces have no code", () => {
    const p = price([wall("w1", 0, [[A, "TEST-0100"]]), space, room], [byCode(A, "TEST-0100")]);
    expect(p.unpriced).toEqual([]);
    expect(p.coverage.status).toBe("complete");
  });

  it("never reads complete when it priced nothing, even over spaces alone", () => {
    expect(price([space], [byCode(A, "TEST-0100")]).coverage.status).toBe("unpriced");
  });

  it("prices no uncoded object from a native rate while a code rate has lost its system", () => {
    const damaged: CostRate = { ...byCode(A, "TEST-0100"), classification: JSON.parse('{"code":"TEST-0100"}') };
    const native: CostRate = { classId: "arch.wall", measure: "qto.length", per: "m", unitRate: usd(100), provenance };
    const p = price([wall("w1", 0, [[A, "TEST-0100"]])], [damaged, native]);
    expect(p.total).toEqual(usd(0));
    expect(p.lines).toEqual([]);
  });
});
