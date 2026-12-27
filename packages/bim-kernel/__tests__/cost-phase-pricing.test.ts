/**
 * @jest-environment node
 *
 * A price covers work. Before: a wall that was already there, and one coming
 * out, were each priced as a new wall and the result read "complete". Now new
 * work takes the normal rates, demolished work its own demolition rates (or is
 * named as having none), and existing work that stays is listed, not priced.
 */
import { asElementId, auditPricingIntegrity, capturePricingBaseline, compareCostSources, priceQuantityDeltas, priceTakeoff, type CostRate, type CostSourceDef, type ModelState, type PriceTakeoffOptions } from "../src";
import { PackSet } from "../src/packs";
import { commit, levelRecord, modelOf, typeRecord, wallRecord } from "./q7-fixtures";

const READER = "org-estimator";
const S = "firm:codes";
const usd = (minor: number) => ({ minor, currency: "USD" });
const provenance = { ownedBy: { party: READER }, source: "synthetic", date: "2026-12-01" };
const rate = (code: string, minor: number, extra: Partial<CostRate> = {}): CostRate => ({ classification: { system: S, code }, measure: "qto.length", per: "m", unitRate: usd(minor), provenance, ...extra });
const out = { work: "demolition" } as const;
const NEW = rate("W1", 10_000);
const DEMO = rate("W1", 2_000, out);
const book = (rates: readonly CostRate[], id = "book"): CostSourceDef => ({ id, party: { kind: "gc", id: READER, label: "Estimator" }, basis: "estimate", currency: "USD", effectiveDate: "2026-12-01", visibility: { kind: "party_only" }, rates: () => rates });
const price = (m: ModelState, rates: readonly CostRate[], options: PriceTakeoffOptions = {}) => priceTakeoff(m, "book", READER, { ...options, sources: [book(rates)] });
/** 10 m long: $1,000 new, $200 to take out. */
const wall = (id: string, y: number, extra: Record<string, unknown> = { classification: [{ system: S, code: "W1" }] }) => wallRecord(id, { x: 0, y }, { x: 10_000, y }, extra);

/** One wall stays, one comes out, one is new. */
function renovation(extra?: Record<string, unknown>): ModelState {
  let m = modelOf([levelRecord(), wall("stays", 0, extra), wall("goes", 5000, extra), wall("new", 9000, extra)]);
  m = commit(m, { type: "set_element_phases", ids: ["stays", "goes"], phaseCreated: "phase-existing" });
  return commit(m, { type: "demolish_elements", ids: ["goes"], phaseId: "phase-new" });
}

describe("a renovation", () => {
  it("prices the new wall as new and the demolished one at its demolition rate", () => {
    const p = price(renovation(), [NEW, DEMO]);
    expect(p.lines.map((l) => [l.work ?? "new", l.quantity, l.amount.minor])).toEqual([["new", 10, 100_000], ["demolition", 10, 20_000]]);
    expect(p.total).toEqual(usd(120_000));
    expect(p.coverage).toEqual({ status: "complete", pricedCount: 2, unpricedCount: 0 });
    expect(p.existing).toEqual([{ system: S, code: "W1", groupLabel: expect.any(String), elementCount: 1 }]);
    expect(new Set(p.lines.map((l) => l.takeoffKey)).size).toBe(2);
  });

  it("names demolition with no demolition rate: never the new rate, never zero", () => {
    const p = price(renovation(), [NEW]);
    expect(p.total).toEqual(usd(100_000));
    expect(p.noRate).toEqual([expect.objectContaining({ work: "demolition", code: "W1", elementCount: 1 })]);
    expect(p.coverage).toEqual({ status: "partial", pricedCount: 1, unpricedCount: 1 });
  });

  it("does not use a demolition rate for new work", () => {
    const p = price(modelOf([wall("new", 0)]), [DEMO]);
    expect(p.lines).toEqual([]);
    expect(p.noRate).toEqual([expect.objectContaining({ code: "W1", elementCount: 1 })]);
    expect(p.noRate[0]).not.toHaveProperty("work");
  });

  it("works the same for walls with no code, rated by type", () => {
    const m = renovation({ typeId: asElementId("t") });
    const typed = commit(m, { type: "set_element_phases", ids: ["new"], phaseCreated: "phase-new" });
    const withType: ModelState = { ...typed, elements: { ...typed.elements, t: typeRecord("t", "Partition", {}) } };
    const by = (minor: number, extra: Partial<CostRate> = {}): CostRate => ({ typeId: "t", measure: "qto.length", per: "m", unitRate: usd(minor), provenance, ...extra });
    expect(price(withType, [by(10_000), by(2_000, out)]).total).toEqual(usd(120_000));
    const none = price(withType, [by(10_000)]);
    expect([none.total, none.noRate.map((l) => l.work)]).toEqual([usd(100_000), ["demolition"]]);
  });

  it("names temporary work, and prices it both ways", () => {
    const m = commit(modelOf([levelRecord(), wall("w", 0)]), { type: "demolish_elements", ids: ["w"] });
    const p = price(m, [NEW, DEMO]);
    expect(p.total).toEqual(usd(120_000));
    expect(p.temporary?.elementIds).toEqual(["w"]);
    expect(p.temporary?.message).toContain("set the phase created to Existing");
  });

  it("leaves a model that uses no phases exactly as it was", () => {
    const p = price(modelOf([wall("a", 0), wall("b", 5000)]), [NEW]);
    expect(p.total).toEqual(usd(200_000));
    for (const key of ["existing", "temporary"]) expect(p).not.toHaveProperty(key);
    expect(p.lines[0]).not.toHaveProperty("work");
  });
});

describe("a job in two phases", () => {
  function phased(): ModelState {
    let m = modelOf([levelRecord(), wall("old", 0), wall("one", 5000), wall("two", 9000)]);
    m = commit(m, { type: "create_phase", phaseId: "phase-2", name: "Phase 2" });
    m = commit(m, { type: "set_element_phases", ids: ["old"], phaseCreated: "phase-existing" });
    m = commit(m, { type: "set_element_phases", ids: ["one"], phaseCreated: "phase-new", phaseDemolished: "phase-2" });
    return commit(m, { type: "set_element_phases", ids: ["two"], phaseCreated: "phase-2" });
  }

  it("prices every phase after Existing, whichever phase is active", () => {
    const m = phased();
    const other = commit(m, { type: "set_active_phase", phaseId: "phase-existing" });
    // Two walls built, and the first of them taken out later.
    for (const model of [m, other]) expect(price(model, [NEW, DEMO]).total).toEqual(usd(220_000));
    expect(price(m, [NEW, DEMO])).not.toHaveProperty("temporary");
  });

  it("prices one phase alone, with earlier phases already there", () => {
    const m = phased();
    const one = price(m, [NEW, DEMO], { phaseId: "phase-new" });
    const two = price(m, [NEW, DEMO], { phaseId: "phase-2" });
    expect([one.total, two.total]).toEqual([usd(100_000), usd(120_000)]);
    expect([one.existing?.[0]?.elementCount, two.existing?.[0]?.elementCount]).toEqual([1, 1]);
  });

  it("keeps a pinned single phase scoped when another phase gains its work", () => {
    const m = phased();
    const phaseId = "phase-2";
    const p = price(m, [NEW, DEMO], { phaseId });
    const baseline = capturePricingBaseline(m, p);
    const options = { sources: [book([NEW, DEMO])], reader: READER };
    const moved = commit(m, { type: "set_element_phases", ids: ["two"], phaseCreated: "phase-new" });
    expect(price(moved, [NEW, DEMO]).total).toEqual(price(m, [NEW, DEMO]).total);
    const audit = auditPricingIntegrity(moved, baseline, options);
    expect(audit.status).toBe("stale");
    expect(audit.visualDiff.modifiedIds).toContain("two");
    expect(audit.repriced).toEqual({ previousTotal: usd(120_000), currentTotal: usd(20_000), costDelta: usd(-100_000) });
    expect(auditPricingIntegrity(m, baseline, options).repriced?.costDelta).toEqual(usd(0));
    expect(() => auditPricingIntegrity(m, baseline, { ...options, phaseId: "phase-new" })).toThrow(/phase/i);
  });

  it("does not reuse all work when an empty phase is requested after pricing", () => {
    const m = phased();
    price(m, [NEW]);
    expect(() => price(m, [NEW], { phaseId: "" })).toThrow(/no phase/);
  });

  it("says why a phase can't be priced", () => {
    expect(() => price(phased(), [NEW], { phaseId: "phase-existing" })).toThrow('"Existing" is what was there before the job');
    expect(() => price(phased(), [NEW], { phaseId: "nope" })).toThrow('This model has no phase "nope"');
  });
});

describe("what reads a price", () => {
  it("levels bids with demolition on its own row, and no gap for existing work", () => {
    const m = commit(renovation(), { type: "set_element_phases", ids: ["stays"], phaseCreated: "phase-existing" });
    const only = commit(modelOf([levelRecord(), wall("stays", 0, { classification: [{ system: S, code: "OLD" }] }), wall("new", 5000)]), { type: "set_element_phases", ids: ["stays"], phaseCreated: "phase-existing" });
    const compare = (model: ModelState) => compareCostSources(model, ["full", "bare"], READER, { sources: [book([NEW, DEMO], "full"), book([NEW], "bare")] });
    const c = compare(m);
    expect(c.lines.map((l) => [l.work ?? "new", l.quantity, l.missingInSources])).toEqual([["new", 10, []], ["demolition", 10, ["bare"]]]);
    expect(c.scopeGaps).toEqual([{ work: "demolition", system: S, code: "W1", stageId: null, missingInSources: ["bare"] }]);
    expect(compare(only).scopeGaps).toEqual([]);
  });

  it("finds a pinned price stale when a wall is demolished", () => {
    const m = commit(modelOf([levelRecord(), wall("w", 0)]), { type: "set_element_phases", ids: ["w"], phaseCreated: "phase-existing" });
    const plain = modelOf([levelRecord(), wall("w", 0)]);
    const baseline = capturePricingBaseline(plain, price(plain, [NEW]));
    expect(auditPricingIntegrity(plain, baseline).status).toBe("clean");
    const audit = auditPricingIntegrity(m, baseline);
    expect(audit.status).toBe("stale");
    expect(audit.findings[0]?.message).toContain("phase changed (new work -> existing, stays)");
  });

  it("never prices a change's added length at the demolition rate", () => {
    const delta = { measure: "qto.length", group: `code:${S}:W1`, delta: 10, unit: "m", label: "+10 m" };
    for (const rates of [[NEW, DEMO], [DEMO, NEW]]) expect(priceQuantityDeltas([delta], PackSet.create([]), "book", READER, [book(rates)]).total).toEqual(usd(100_000));
  });
});
