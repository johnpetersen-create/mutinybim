/** @jest-environment node */
import { auditPricingIntegrity, capturePricingBaseline, priceTakeoff, type CostRate, type CostSourceDef } from "../src";
import { commit, threeOffices, typeRecord } from "./q7-fixtures";

const reader = "org-reader";
const system = "firm:test_bid_codes";
const usd = (minor: number) => ({ minor, currency: "USD" });
const rate = (code: string, minor: number): CostRate => ({
  classification: { system, code }, measure: "qto.count", per: "ea", unitRate: usd(minor),
  provenance: { ownedBy: { party: reader }, source: "synthetic", date: "2026-12-01" },
});
const book = (...rates: CostRate[]): CostSourceDef => ({
  id: "book", party: { kind: "gc", id: reader, label: "Book" }, basis: "contract", basisLevel: "contractor_bid",
  currency: "USD", effectiveDate: "2026-12-01", visibility: { kind: "party_only" }, rates: () => rates,
});

/** Two walls coded A and three coded B. Three doors carry no code, so no book here prices them. */
function model() {
  const m = commit(threeOffices(), { type: "set_classification", elementIds: ["W-11", "W-12"], system, code: "A" });
  return commit(m, { type: "set_classification", elementIds: ["W-13", "W-14", "W-15"], system, code: "B" });
}
const both = book(rate("A", 10_000), rate("B", 20_000));
const onlyA = book(rate("A", 10_000));
const baselineOf = (m: ReturnType<typeof model>, source: CostSourceDef) => capturePricingBaseline(m, priceTakeoff(m, "book", reader, { sources: [source] }));
const audit = (m: ReturnType<typeof model>, baseline: ReturnType<typeof baselineOf>, source: CostSourceDef) => auditPricingIntegrity(m, baseline, { sources: [source], reader }).repriced;

describe("the cost change when the two prices don't cover the same work", () => {
  it.each(["covered", "pricedBy", "unpriced"] as const)("requires the complete baseline after a JSON round trip without %s", (key) => {
    const m = model();
    const captured = JSON.parse(JSON.stringify(baselineOf(m, both)));
    expect(audit(m, captured, both)?.costDelta).toEqual(usd(0));
    delete captured[key];
    const repriced = audit(m, captured, both);
    expect(repriced?.notRecorded).toBe(true);
    expect(repriced?.costDelta).toBeUndefined();
  });

  it("is not given when a rate has gone missing", () => {
    const m = model();
    const repriced = audit(m, baselineOf(m, both), onlyA);
    expect(repriced).toMatchObject({ previousTotal: usd(80_000), currentTotal: usd(20_000) });
    expect(repriced?.costDelta).toBeUndefined();
    expect(repriced?.notCompared).toEqual([expect.objectContaining({ code: "B", reason: "no_price_now" })]);
  });

  it("is not given when a missing rate has arrived", () => {
    const m = model();
    const repriced = audit(m, baselineOf(m, onlyA), both);
    expect(repriced?.costDelta).toBeUndefined();
    expect(repriced?.notCompared).toEqual([expect.objectContaining({ code: "B", reason: "no_price_then" })]);
  });

  it("is not given when more work falls in a group with no rate", () => {
    const m = model();
    const baseline = baselineOf(m, onlyA);
    const moved = commit(m, { type: "set_classification", elementIds: ["W-12"], system, code: "B" });
    const repriced = audit(moved, baseline, onlyA);
    expect(repriced?.costDelta).toBeUndefined();
    expect(repriced?.notCompared).toEqual([expect.objectContaining({ code: "B", reason: "no_price_either" })]);
  });

  it("is given when the same work is priced, even beside work no rate covers", () => {
    const m = model();
    expect(audit(m, baselineOf(m, both), both)?.costDelta).toEqual(usd(0));
    expect(audit(m, baselineOf(m, onlyA), onlyA)?.costDelta).toEqual(usd(0));
    const less = commit(m, { type: "delete_elements", ids: ["W-15"], policy: "cascade" });
    expect(audit(less, baselineOf(m, both), both)?.costDelta).toEqual(usd(-20_000));
    expect(audit(m, baselineOf(m, both), book(rate("A", 15_000), rate("B", 20_000)))?.costDelta).toEqual(usd(10_000));
  });

  it("is not given when a wall leaves the group with no rate and a priced one takes its place", () => {
    const m = model();
    const baseline = baselineOf(m, onlyA);
    const fewer = commit(m, { type: "delete_elements", ids: ["W-15"], policy: "cascade" });
    const swapped = commit(fewer, { type: "set_classification", elementIds: ["W-12"], system, code: "B" });
    expect(audit(swapped, baseline, onlyA)?.costDelta).toBeUndefined();
  });

  it("is not given when work with no rate is taken out, since what that saves isn't known", () => {
    const m = model();
    const baseline = baselineOf(m, onlyA);
    expect(audit(commit(m, { type: "delete_elements", ids: ["W-15"], policy: "cascade" }), baseline, onlyA)?.costDelta).toBeUndefined();
    expect(audit(commit(m, { type: "delete_elements", ids: ["W-13", "W-14", "W-15"], policy: "cascade" }), baseline, onlyA)?.costDelta).toBeUndefined();
  });

  it("is still given when only priced work changes beside work with no rate", () => {
    // Its door goes first: a door has no rate here, so deleting it with the wall would leave no change to give.
    const m = commit(model(), { type: "delete_elements", ids: ["D-12"], policy: "cascade" });
    const less = commit(m, { type: "delete_elements", ids: ["W-12"], policy: "cascade" });
    expect(audit(less, baselineOf(m, onlyA), onlyA)?.costDelta).toEqual(usd(-10_000));
  });

  it("is never given from an older baseline that didn't record what it left out", () => {
    const m = commit(model(), { type: "delete_elements", ids: ["D-12", "D-13", "D-14"], policy: "cascade" });
    const { unpriced: _unpriced, ...older } = baselineOf(m, onlyA);
    for (const source of [onlyA, both]) {
      const repriced = audit(m, older, source);
      expect(repriced?.costDelta).toBeUndefined();
      expect(repriced?.notRecorded).toBe(true);
    }
  });

  /** Five walls coded A: three of one type and two of another. */
  const twoTypes = () => {
    const base = threeOffices();
    let m: typeof base = { ...base, elements: { ...base.elements, "t-2hr": typeRecord("t-2hr", "2-hour wall") } };
    m = commit(m, { type: "set_element_type", elementIds: ["W-14", "W-15"], typeId: "t-2hr" });
    return commit(m, { type: "set_classification", elementIds: ["W-11", "W-12", "W-13", "W-14", "W-15"], system, code: "A" });
  };

  it("is not given when a different type under the same code and stage loses its price", () => {
    const m = twoTypes();
    const first = book({ ...rate("A", 10_000), typeId: "t-1hr" });
    const second = book({ ...rate("A", 10_000), typeId: "t-2hr" });
    const before = priceTakeoff(m, "book", reader, { sources: [first] });
    expect([before.total, priceTakeoff(m, "book", reader, { sources: [second] }).total]).toEqual([usd(30_000), usd(20_000)]);
    const repriced = audit(m, baselineOf(m, first), second);
    expect(repriced?.costDelta).toBeUndefined();
    expect(repriced?.notCompared).toEqual([expect.objectContaining({ system, code: "A", stageId: null, reason: "no_price_either" })]);
    // The same type left out both times is the same work, whatever the rate for the other does.
    expect(audit(m, baselineOf(m, first), book({ ...rate("A", 12_000), typeId: "t-1hr" }))?.costDelta).toEqual(usd(6_000));
  });

  it("is not given when a type with a rate of its own keeps only part of it", () => {
    const m = twoTypes();
    const length: CostRate = { ...rate("A", 5_000), measure: "qto.length", per: "ft" };
    const repriced = audit(m, baselineOf(m, book(rate("A", 10_000), length)), book(rate("A", 10_000)));
    expect(repriced?.costDelta).toBeUndefined();
    expect(repriced?.notCompared).toEqual([expect.objectContaining({ code: "A", reason: "no_price_now" })]);
  });

  const by = (code: string, measure: CostRate["measure"], per: string, minor = 5_000): CostRate => ({ ...rate(code, minor), measure, per });

  it("is not given when two measures are lost and only one arrives", () => {
    const m = model();
    const before = book(rate("A", 10_000), by("A", "qto.length", "ft"), by("A", "qto.area_gross", "m2"), rate("B", 20_000));
    const after = book(rate("A", 10_000), by("A", "qto.volume", "m3", 1), rate("B", 20_000));
    const repriced = audit(m, baselineOf(m, before), after);
    expect(repriced?.costDelta).toBeUndefined();
    expect(repriced?.notCompared).toEqual([expect.objectContaining({ code: "A", reason: "no_price_now" })]);
    expect(audit(m, baselineOf(m, after), before)?.notCompared).toEqual([expect.objectContaining({ code: "A", reason: "no_price_then" })]);
  });

  it("is not given when the same walls lose a measure by being priced in another code system", () => {
    const other = "firm:other_bid_codes";
    const m = commit(model(), { type: "set_classification", elementIds: ["W-11", "W-12"], system: other, code: "X" });
    const inOther = (r: CostRate): CostRate => ({ ...r, classification: { system: other, code: "X" } });
    const before = book(rate("A", 10_000), by("A", "qto.length", "ft"), rate("B", 20_000));
    const repriced = audit(m, baselineOf(m, before), book(inOther(rate("A", 10_000)), rate("B", 20_000)));
    expect(repriced?.costDelta).toBeUndefined();
    expect(repriced?.notCompared).toContainEqual(expect.objectContaining({ system, code: "A", reason: "no_price_now" }));
    // Priced in the other system by the same measures, it is the same work.
    const same = book(inOther(rate("A", 12_000)), inOther(by("A", "qto.length", "ft")), rate("B", 20_000));
    expect(audit(m, baselineOf(m, before), same)?.costDelta).toEqual(usd(4_000));
  });

  it("is given when one measure takes the place of one other", () => {
    const m = model();
    const before = priceTakeoff(m, "book", reader, { sources: [both] });
    const byLength = book(by("A", "qto.length", "ft"), rate("B", 20_000));
    const now = priceTakeoff(m, "book", reader, { sources: [byLength] });
    expect(audit(m, baselineOf(m, both), byLength)?.costDelta).toEqual(usd(now.total.minor - before.total.minor));
  });

  it("records nothing as left out from a copy of a price, which can't say which elements it left out", () => {
    const m = model();
    const copy = JSON.parse(JSON.stringify(priceTakeoff(m, "book", reader, { sources: [onlyA] }))) as ReturnType<typeof priceTakeoff>;
    const repriced = audit(m, capturePricingBaseline(m, copy), onlyA);
    expect(repriced?.costDelta).toBeUndefined();
    expect(repriced?.notRecorded).toBe(true);
  });
});
