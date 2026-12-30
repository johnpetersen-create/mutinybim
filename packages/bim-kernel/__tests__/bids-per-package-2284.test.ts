/**
 * @jest-environment node
 *
 * Bids leveled within one bid package (#2284, second slice). Before: a bid
 * for one trade was leveled against the whole job, so every other trade's
 * code read as a gap in it, and a bid that left out part of its own package
 * was hidden among them. Now `scope` narrows the comparison to the package's
 * elements on this revision: only they are priced and checked, an element
 * taken out of the package is no gap, one put in by id is, and a phase
 * narrows it further, demolition included.
 */
import { bidPackageSplit, compareCostSources, type BidPackageDef, type CostRate, type CostSourceDef, type ModelState } from "../src";
import { commit, levelRecord, modelOf, wallRecord } from "./q7-fixtures";

const READER = "org-estimator";
const CSI = "firm:csi_2018";
const usd = (minor: number) => ({ minor, currency: "USD" });
const provenance = { ownedBy: { party: READER }, source: "synthetic", date: "2026-12-01" };
const rate = (code: string, minor: number, extra: Partial<CostRate> = {}): CostRate => ({ classification: { system: CSI, code }, measure: "qto.length", per: "m", unitRate: usd(minor), provenance, ...extra });
const book = (id: string, rates: readonly CostRate[]): CostSourceDef => ({ id, party: { kind: "gc", id: READER, label: id }, basis: "bid", currency: "USD", effectiveDate: "2026-12-01", visibility: { kind: "party_only" }, rates: () => rates });
/** 10 m long. */
const wall = (id: string, y: number, code: string) => wallRecord(id, { x: 0, y }, { x: 10_000, y }, { classification: [{ system: CSI, code }] });

/** Two concrete walls, one steel wall, one drywall partition. */
function job(): ModelState {
  return modelOf([levelRecord(), wall("c1", 0, "03 30 00"), wall("c2", 3000, "03 30 00"), wall("s1", 6000, "05 12 00"), wall("d1", 9000, "09 21 16")]);
}

const CONCRETE: BidPackageDef = { id: "BP-03", label: "Concrete", system: CSI, codes: ["03"] };
/** A concrete sub: rates concrete only. */
const concreteA = book("conc-a", [rate("03 30 00", 20_000)]);
const concreteB = book("conc-b", [rate("03 30 00", 18_000)]);
const sources = [concreteA, concreteB];

describe("bids leveled within one bid package (#2284)", () => {
  it("without a scope, a trade's bid reads every other trade as a gap", () => {
    const c = compareCostSources(job(), ["conc-a", "conc-b"], READER, { sources });
    expect(c.scope).toBeUndefined();
    expect(c.scopeGaps.map((g) => g.code)).toEqual(["05 12 00", "09 21 16"]);
  });

  it("within the package, prices and checks only its elements", () => {
    const c = compareCostSources(job(), ["conc-a", "conc-b"], READER, { sources, scope: CONCRETE });
    expect(c.scope).toEqual({ packageId: "BP-03", label: "Concrete", elementIds: ["c1", "c2"], unmatchedCodes: [] });
    expect(c.scopeGaps).toEqual([]);
    expect(c.lines.map((l) => [l.code, l.quantity, l.lowestSourceId])).toEqual([["03 30 00", 20, "conc-b"]]);
    expect(c.sources.map((s) => [s.sourceId, s.total.minor])).toEqual([["conc-a", 400_000], ["conc-b", 360_000]]);
  });

  it("takes one of the split's own packages, and the split's elements are the ones priced", () => {
    const m = job();
    const split = bidPackageSplit(m, [CONCRETE, { id: "BP-05", system: CSI, codes: ["05"] }]);
    const c = compareCostSources(m, ["conc-a"], READER, { sources, scope: split.packages[0]! });
    expect(c.scope?.elementIds).toEqual(split.packages[0]!.elementIds);
    expect(c.sources[0]?.total).toEqual(usd(400_000));
  });

  it("finds a gap inside the package that the whole job hid among other trades", () => {
    // The package takes the steel wall too, by id: a concrete bid that leaves it out has a gap in its own package.
    const c = compareCostSources(job(), ["conc-a", "conc-b"], READER, { sources, scope: { ...CONCRETE, include: ["s1"] } });
    expect(c.scope?.elementIds).toEqual(["c1", "c2", "s1"]);
    expect(c.scopeGaps).toEqual([{ system: CSI, code: "05 12 00", stageId: null, missingInSources: ["conc-a", "conc-b"] }]);
  });

  it("leaves an element taken out of the package unpriced", () => {
    const c = compareCostSources(job(), ["conc-a"], READER, { sources, scope: { ...CONCRETE, exclude: ["c2"] } });
    expect(c.scope?.elementIds).toEqual(["c1"]);
    expect(c.lines.map((l) => [l.code, l.quantity])).toEqual([["03 30 00", 10]]);
    expect(c.sources[0]?.total).toEqual(usd(200_000));
    expect(c.scopeGaps).toEqual([]);
  });

  it("splits the package again on each revision: a new concrete wall is in it", () => {
    const m = modelOf([...Object.values(job().elements), wall("c3", 12_000, "03 31 00")]);
    const c = compareCostSources(m, ["conc-a"], READER, { sources, scope: CONCRETE });
    expect(c.scope?.elementIds).toEqual(["c1", "c2", "c3"]);
    expect(c.scopeGaps).toEqual([{ system: CSI, code: "03 31 00", stageId: null, missingInSources: ["conc-a"] }]);
  });

  it("narrows a phase's work to the package, demolition on its own row", () => {
    let m = commit(job(), { type: "set_element_phases", ids: ["c2", "s1"], phaseCreated: "phase-existing" });
    m = commit(m, { type: "demolish_elements", ids: ["c2", "s1"], phaseId: "phase-new" });
    const demo = book("demo", [rate("03 30 00", 20_000), rate("03 30 00", 5_000, { work: "demolition" })]);
    const c = compareCostSources(m, ["demo"], READER, { sources: [demo], scope: CONCRETE });
    expect(c.scope?.elementIds).toEqual(["c1", "c2"]);
    expect(c.lines.map((l) => [l.work ?? "new", l.quantity])).toEqual([["new", 10], ["demolition", 10]]);
    // The steel wall coming out is another package's: no gap, though the book has no demolition rate for it.
    expect(c.scopeGaps).toEqual([]);
    expect(c.sources[0]?.total).toEqual(usd(250_000));
  });

  it("answers an empty package with nothing priced and a typo named, and refuses a bad package in words", () => {
    const c = compareCostSources(job(), ["conc-a"], READER, { sources, scope: { id: "BP-99", system: CSI, codes: ["99"] } });
    expect(c.scope).toEqual({ packageId: "BP-99", label: "BP-99", elementIds: [], unmatchedCodes: ["99"] });
    expect([c.lines, c.scopeGaps, c.sources[0]?.total]).toEqual([[], [], usd(0)]);
    expect(() => compareCostSources(job(), ["conc-a"], READER, { sources, scope: { id: "BP-03", codes: ["03"] } })).toThrow("codes need the code system");
    expect(() => compareCostSources(job(), ["conc-a"], READER, { sources, scope: { ...CONCRETE, exclud: ["c1"] } as never })).toThrow("unknown key exclud");
    expect(() => compareCostSources(job(), ["conc-a"], READER, { sources, scope: null as never })).toThrow("scope must be one bid package");
  });

  it("carries splitRole on scope and accepts packages with allowSharedWith from a multi-package split", () => {
    const furnish: BidPackageDef = { id: "BP-03-F", label: "Concrete Furnish", system: CSI, codes: ["03"], splitRole: "furnish", allowSharedWith: ["BP-03-I"] };
    const install: BidPackageDef = { id: "BP-03-I", label: "Concrete Install", system: CSI, codes: ["03"], splitRole: "install", allowSharedWith: ["BP-03-F"] };
    const m = job();
    const split = bidPackageSplit(m, [furnish, install]);
    expect(split.doubleAssigned).toEqual([]);
    expect(split.deliberateSplits).toHaveLength(2);
    const leveled = compareCostSources(m, ["conc-a", "conc-b"], READER, { sources, scope: split.packages[0]! });
    expect(leveled.scope).toEqual({
      packageId: "BP-03-F",
      label: "Concrete Furnish",
      splitRole: "furnish",
      elementIds: ["c1", "c2"],
      unmatchedCodes: [],
    });
    const fromDef = compareCostSources(m, ["conc-a"], READER, { sources, scope: furnish });
    expect(fromDef.scope?.splitRole).toBe("furnish");
  });
});
