/**
 * @jest-environment node
 *
 * A total never reads "complete" beside work it left out. Before: a coded
 * conduit bend, which nothing measures, and a wall whose measure rule threw
 * were both missing from the price without a word. And a rate for one wall
 * type priced the model but not a change order, which read $0.
 */
import { asElementId, compareCostSources, deltaDigest, MEASURE_RULE_POINT, priceQuantityDeltas, priceTakeoff, quantityDeltasBetween, type BimElement, type CostRate, type CostSourceDef, type MeasureRuleDef, type ModelState } from "../src";
import { carryTakeoff } from "../src/qto/takeoff";
import { contribute, definePack, PackSet, withPackSet } from "../src/packs";
import { modelOf, typeRecord, wallRecord } from "./q7-fixtures";

const READER = "org-estimator";
const SYSTEM = "firm:cost_codes";
const usd = (minor: number) => ({ minor, currency: "USD" });
const base = { unitRate: usd(10_000), provenance: { ownedBy: { party: READER }, source: "synthetic", date: "2026-12-01" } };
const byLength = (code: string, extra: Partial<CostRate> = {}): CostRate => ({ ...base, classification: { system: SYSTEM, code }, measure: "qto.length", per: "m", ...extra });
const book = (rates: readonly CostRate[], id = "book"): CostSourceDef => ({ id, party: { kind: "gc", id: READER, label: "Estimator" }, basis: "estimate", currency: "USD", effectiveDate: "2026-12-01", visibility: { kind: "party_only" }, rates: () => rates });
const coded = (code: string) => ({ classification: [{ system: SYSTEM, code }] });
/** 10 m long. */
const wall = (id: string, extra: Record<string, unknown> = {}, y = 0): BimElement => wallRecord(id, { x: 0, y }, { x: 10_000, y }, { height: 3000, ...extra });
const fitting = (id: string, extra: Record<string, unknown> = {}): BimElement =>
  ({ id: asElementId(id), kind: "run_fitting", version: 1, authoredRev: {}, fittingType: "elbow", label: "Elbow", domain: "conduit", systemId: "s", levelId: "l", position: { x: 0, y: 0, z: 0 }, ports: [], ...extra }) as unknown as BimElement;
const price = (m: ModelState, rates: readonly CostRate[]) => priceTakeoff(m, "book", READER, { sources: [book(rates)] });

describe("an element with no quantity", () => {
  const FITTINGS: CostRate = { ...base, classification: { system: SYSTEM, code: "F1" }, measure: "qto.count", per: "ea" };

  it("is named when it has a cost code, and the total is partial", () => {
    const p = price(modelOf([wall("w", coded("W1")), fitting("f1", coded("F1")), fitting("f2", coded("F1"))]), [byLength("W1"), FITTINGS]);
    expect(p.total).toEqual(usd(100_000));
    expect(p.coverage).toEqual({ status: "partial", pricedCount: 1, unpricedCount: 1 });
    expect(p.unpriced).toMatchObject([{ system: SYSTEM, code: "F1", elementCount: 2, elementIds: ["f1", "f2"], unmeasured: "no_quantity" }]);
    expect(p.unpriced[0]?.reason).toBe("The takeoff has no quantity for these 2 elements, so no rate can price them");
  });

  it("is named with the code its type gives it, and the type itself is not", () => {
    const p = price(modelOf([typeRecord("t", "Elbows", coded("F1")), fitting("f", { typeId: "t" })]), [FITTINGS]);
    expect(p.unpriced.map((u) => u.elementIds)).toEqual([["f"]]);
    expect(p.coverage.status).toBe("unpriced");
  });

  it("is not named when nobody coded it or rates its class", () => {
    const m = modelOf([wall("w", coded("W1")), fitting("f")]);
    expect(price(m, [byLength("W1")]).coverage.status).toBe("complete");
    const p = price(m, [byLength("W1"), { ...base, classId: "mep.run_fitting", measure: "qto.count", per: "ea" }]);
    expect(p.unpriced).toMatchObject([{ system: "class", code: "mep.run_fitting", elementIds: ["f"] }]);
  });

  it("matches a native rate to the unmeasured type it actually targets", () => {
    const m = modelOf([typeRecord("ta", "Type A"), typeRecord("tb", "Type B"), fitting("a", { typeId: "ta" }), fitting("b", { typeId: "tb" })]);
    const forA = { ...base, measure: "qto.count", per: "ea", typeId: "ta" };
    for (const rate of [forA, { ...forA, classId: "mep.run_fitting" }, { ...forA, groupKey: "type:ta" }]) {
      expect(price(m, [rate]).unpriced.map((line) => line.elementIds)).toEqual([["a"]]);
    }
  });

  it("counts as a gap when two bids are compared", () => {
    const m = modelOf([wall("w", coded("W1")), fitting("f", coded("F1"))]);
    const c = compareCostSources(m, ["a", "b"], READER, { sources: [book([byLength("W1")], "a"), book([byLength("W1"), FITTINGS], "b")] });
    expect(c.sources.map((s) => s.missingScopeCodes)).toEqual([[`${SYSTEM}:F1`], [`${SYSTEM}:F1`]]);
  });

  it("is named when measuring it failed, coded or not", () => {
    const rule: MeasureRuleDef = {
      id: "test.walls",
      label: "Walls",
      classes: ["arch.wall"],
      measures: [{ key: "qto.length", kind: "length", unit: "m", from: "a fixed length", primary: true }],
      measure: (el) => {
        if (el.id !== "good") throw new Error("this wall can't be measured");
        return { "qto.length": 10 };
      },
    };
    const set = PackSet.create([definePack({ id: "test", name: "Test", version: "1.0.0", kernel: "^1.0.0" }, [contribute(MEASURE_RULE_POINT, [rule])])]);
    const logged = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const p = withPackSet(set, () => price(modelOf([wall("good", coded("W1")), wall("bad", coded("W1"), 5000), wall("plain", {}, 9000)]), [byLength("W1")]));
      expect(p.total).toEqual(usd(100_000));
      expect(p.coverage).toEqual({ status: "partial", pricedCount: 1, unpricedCount: 2 });
      expect(p.unpriced.map((u) => [u.elementIds, u.unmeasured])).toEqual(expect.arrayContaining([[["bad"], "failed"], [["plain"], "failed"]]));
      expect(p.unpriced[0]?.reason).toBe("Measuring this element failed, so there is no quantity to price");
      expect(logged).toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });
});

describe("an element without the measurement its rate uses", () => {
  /** No height, so it has a length and a count but no face area. */
  const flat = (id: string, extra: Record<string, unknown> = {}, y = 5000) => wall(id, { height: 0, ...extra }, y);
  const byArea = (code: string, extra: Partial<CostRate> = {}): CostRate => ({ ...byLength(code, extra), measure: "qto.area_net", per: "m2" });

  it("is named beside others of its code that are priced", () => {
    const p = price(modelOf([wall("w", coded("W1")), flat("f1", coded("W1")), flat("f2", coded("W1"), 9000)]), [byArea("W1")]);
    expect(p.total).toEqual(usd(300_000));
    expect(p.lines.map((l) => l.quantityFrom.elementCount)).toEqual([1]);
    expect(p.coverage).toEqual({ status: "partial", pricedCount: 1, unpricedCount: 1 });
    expect(p.unpriced).toMatchObject([{ system: SYSTEM, code: "W1", elementCount: 2, elementIds: ["f1", "f2"], reason: "The book's W1 rate is by area net; these 2 elements have no area net" }]);
  });

  it("is not named when another of the code's rates counts it, or when nothing is missing", () => {
    const both = [wall("w", coded("W1")), flat("f", coded("W1"))];
    expect(price(modelOf(both), [byLength("W1")]).coverage.status).toBe("complete");
    expect(price(modelOf(both), [byLength("W1"), byArea("W1")]).unpriced).toEqual([]);
    expect(price(modelOf([wall("w", coded("W1")), wall("x", coded("W1"), 5000)]), [byArea("W1")]).coverage.status).toBe("complete");
  });

  it.each(["code", "class"] as const)("uses the %s rate for the wall's own type to explain the gap", (kind) => {
    const common = { classId: "arch.wall", ...(kind === "code" ? coded("W1") : {}) };
    const a = { ...common, typeId: asElementId("ta") };
    const m = modelOf([
      typeRecord("ta", "Type A"),
      typeRecord("tb", "Type B"),
      wall("w", a),
      flat("f", a),
      wall("b", { ...common, typeId: asElementId("tb") }, 9000),
    ]);
    const rates: CostRate[] = kind === "code"
      ? [byArea("W1", { typeId: "ta" }), byLength("W1", { typeId: "tb" })]
      : [
        { ...base, classId: "arch.wall", typeId: "ta", measure: "qto.area_net", per: "m2" },
        { ...base, classId: "arch.wall", typeId: "tb", measure: "qto.length", per: "m" },
      ];
    for (const ordered of [rates, [...rates].reverse()]) {
      const p = price(m, ordered);
      // 30 m² of type A and 10 m of type B, each at $100 per unit.
      expect(p.total).toEqual(usd(400_000));
      expect(p.coverage).toEqual({ status: "partial", pricedCount: 2, unpricedCount: 1 });
      expect(p.unpriced.map((line) => line.elementIds)).toEqual([["f"]]);
      expect(p.unpriced[0]?.reason).toContain("rate is by area net; this element has no area net");
    }
  });

  it("is named once, by class, when it has no code", () => {
    const p = price(modelOf([wall("w"), flat("f"), wall("c", coded("W1"), 9000)]), [byArea("W1"), { ...base, classId: "arch.wall", measure: "qto.area_net", per: "m2" }]);
    expect(p.total).toEqual(usd(600_000));
    expect(p.unpriced).toMatchObject([{ system: "class", code: "arch.wall", elementCount: 1, elementIds: ["f"] }]);
  });

  it("follows the code that prices it when it is coded in two systems", () => {
    const S2 = "firm:other";
    const two = { classification: [{ system: SYSTEM, code: "W1" }, { system: S2, code: "X1" }] };
    const x = (measure: CostRate): CostRate => ({ ...measure, classification: { system: S2, code: "X1" } });
    const m = modelOf([wall("w", coded("W1")), wall("o", { classification: [{ system: S2, code: "X1" }] }, 3000), flat("f", two)]);
    // Its length prices it in the second system, so the first doesn't miss it.
    expect(price(m, [byArea("W1"), x(byLength("X1"))]).unpriced).toEqual([]);
    // Neither system has the measurement: one gap, not two.
    expect(price(m, [byArea("W1"), x(byArea("X1"))]).unpriced.map((u) => u.elementIds)).toEqual([["f"]]);
    // Coded in a rated system, it belongs to that code even where a native rate covers its other code's group.
    const native = price(m, [byArea("W1"), x(byArea("X1")), { ...base, classId: "arch.wall", measure: "qto.area_net", per: "m2" }]);
    expect(native.unpriced.map((u) => u.elementIds)).toEqual([["f"]]);
  });

  it("is named, and no longer named, as edits take its height away and give it back", () => {
    let m = modelOf([wall("w", coded("W1")), wall("x", coded("W1"), 5000), flat("f", coded("W1"), 9000)]);
    const named = () => price(m, [byArea("W1")]).unpriced.map((u) => u.elementIds);
    const set = (el: BimElement) => {
      const elements = { ...m.elements, [el.id]: el };
      carryTakeoff(m.elements, elements, [el.id]);
      m = { ...m, elements };
    };
    expect(named()).toEqual([["f"]]);
    set(flat("x", coded("W1")));
    expect(named()).toEqual([["f", "x"]]);
    set(wall("f", coded("W1"), 9000));
    expect(named()).toEqual([["x"]]);
    set(wall("x", coded("W1"), 5000));
    expect(named()).toEqual([]);
  });

  it("is named as demolition when it is taken out, and not at all when it stays", () => {
    const phase = (el: BimElement, extra: Record<string, unknown>) => ({ ...el, phaseCreated: "phase-existing", ...extra }) as unknown as BimElement;
    const gone = { phaseDemolished: "phase-new" };
    const demo = byArea("W1", { work: "demolition" });
    const p = price(modelOf([phase(wall("w", coded("W1")), gone), phase(flat("f", coded("W1")), gone), phase(flat("s", coded("W1"), 9000), {})]), [byArea("W1"), demo]);
    expect(p.unpriced).toMatchObject([{ work: "demolition", elementIds: ["f"] }]);
  });

  it("makes a bid partial only where the bid can't price it, and leaves a change order partial", () => {
    const before = modelOf([]);
    const after = modelOf([wall("w", coded("W1")), flat("f", coded("W1"))]);
    const c = compareCostSources(after, ["a", "b"], READER, { sources: [book([byArea("W1")], "a"), book([byLength("W1")], "b")] });
    expect(c.sources.map((s) => s.partialScopeCodes)).toEqual([[`${SYSTEM}:W1`], []]);
    const deltas = quantityDeltasBetween(before.elements, after.elements, ["w", "f"], { all: true, explain: true });
    const priced = priceQuantityDeltas(deltas, PackSet.create([]), "book", READER, [book([byArea("W1")])]);
    expect(priced.total).toEqual(usd(300_000));
    expect(priced.coverage.status).toBe("partial");
  });
});

describe("a change priced with a rate limited to one type, stage or system", () => {
  const types = [typeRecord("ta", "Type A"), typeRecord("tb", "Type B")];
  const system = { id: asElementId("s1"), kind: "mep_system", version: 1, authoredRev: {}, name: "Supply", systemKind: "supply" } as unknown as BimElement;
  const typed = (id: string, typeId: string, y: number, code = "W1") => wall(id, { typeId: asElementId(typeId), ...coded(code) }, y);
  const rows = (before: readonly BimElement[], after: readonly BimElement[]) => {
    const [a, b] = [modelOf([...types, ...before]), modelOf([...types, ...after])];
    const ids = [...new Set([...before, ...after].map((e) => e.id))];
    return { a, b, deltas: quantityDeltasBetween(a.elements, b.elements, ids, { all: true, explain: true, byWork: true }) };
  };
  /** Prices the change, and checks it against the model's price before and after. */
  const change = (before: readonly BimElement[], after: readonly BimElement[], rates: readonly CostRate[]) => {
    const { a, b, deltas } = rows(before, after);
    const priced = priceQuantityDeltas(deltas, PackSet.create([]), "book", READER, [book(rates)]);
    expect(priced.total.minor).toBe(price(b, rates).total.minor - price(a, rates).total.minor);
    return priced;
  };
  const A = byLength("W1", { typeId: "ta" });
  const B = byLength("W1", { typeId: "tb", unitRate: usd(30_000) });

  it("prices a wall of that type", () => {
    const priced = change([], [typed("w", "ta", 0)], [A]);
    expect(priced.total).toEqual(usd(100_000));
    expect(priced.coverage).toEqual({ status: "complete", pricedCount: 1, unpricedCount: 0 });
    expect(priced.lines[0]?.label).toBe("+33 ft of W1");
  });

  it("prices each type at its own rate, and says which is which", () => {
    const priced = change([], [typed("a", "ta", 0), typed("b", "tb", 5000)], [A, B]);
    expect(priced.lines.map((l) => [l.label, l.amount.minor])).toEqual([["+33 ft of W1 (Type A)", 100_000], ["+33 ft of W1 (Type B)", 300_000]]);
  });

  it("names the type the list has no rate for", () => {
    const priced = change([], [typed("a", "ta", 0), typed("b", "tb", 5000)], [A]);
    expect(priced.coverage.status).toBe("partial");
    expect(priced.noRate.map((l) => l.label)).toContain("+33 ft of W1 (Type B)");
    expect(priced.noRate.some((l) => l.label.includes("Type A"))).toBe(false);
  });

  it("takes a limited rate before the general one", () => {
    const priced = change([], [typed("a", "ta", 0), typed("b", "tb", 5000)], [byLength("W1"), B]);
    expect(priced.total).toEqual(usd(400_000));
    expect(priced.coverage.status).toBe("complete");
  });

  it("prices the two sides of an equal-length type change without changing the signed quantities", () => {
    const before = [typed("w", "ta", 0)];
    const after = [typed("w", "tb", 0)];
    const priced = change(before, after, [A, B]);
    expect(priced.lines.map((line) => [line.quantity, line.amount.minor])).toEqual([[-10, -100_000], [10, 300_000]]);
    expect(priced.coverage.status).toBe("complete");
    const partial = change(before, after, [A]);
    expect(partial.coverage.status).toBe("partial");
    expect(partial.noRate.some((line) => line.label.includes("Type B"))).toBe(true);
    expect(change(before, after, [byLength("W1")]).lines).toEqual([]);
    const { a, b, deltas } = rows(before, after);
    expect(quantityDeltasBetween(a.elements, b.elements, ["w"])).toEqual([]);
    expect(deltaDigest(deltas)).toBe(deltaDigest([]));
  });

  it("keeps the first equally specific rate, including a general rate beside a limited one", () => {
    const first = byLength("W1");
    const second = byLength("W1", { unitRate: usd(20_000) });
    const both = [typed("a", "ta", 0), typed("b", "tb", 5000)];
    expect(change([], both, [first, second, B]).total).toEqual(usd(400_000));
    expect(change([], both, [B, { ...B, unitRate: usd(50_000) }, first]).total).toEqual(usd(400_000));
  });

  it("uses the class rate for the type without its own rate", () => {
    const { classification: _code, ...bare } = B;
    const general = { ...base, classId: "arch.wall", measure: "qto.length", per: "m" };
    const both = [wall("a", { typeId: "ta" }), wall("b", { typeId: "tb" }, 5000)];
    expect(change([], both, [general, bare]).total).toEqual(usd(400_000));
  });

  it("checks a general code rate's group and class together", () => {
    const mismatch = byLength("W1", { groupKey: "type:other" });
    expect(change([], [typed("a", "ta", 0)], [mismatch, B]).coverage.status).toBe("unpriced");
  });

  it("prices a wall that changed type beside a new one", () => {
    const priced = change([typed("a", "ta", 0)], [typed("a", "tb", 0), typed("n", "ta", 5000)], [A, B]);
    expect(priced.total).toEqual(usd(300_000));
  });

  it("matches stage, system, system kind and class as pricing the model does", () => {
    const staged = wall("w", { ...coded("W1"), constructionStageId: "stage-2" });
    expect(change([], [staged], [byLength("W1", { stageId: "stage-2" })]).coverage.status).toBe("complete");
    expect(change([], [staged], [byLength("W1", { stageId: "stage-3" })]).coverage.status).toBe("unpriced");
    const piped = wall("w", { ...coded("W1"), systemId: "s1" });
    expect(change([system], [system, piped], [byLength("W1", { systemId: "s1" })]).total).toEqual(usd(100_000));
    expect(change([system], [system, piped], [byLength("W1", { systemKind: "supply" })]).total).toEqual(usd(100_000));
    expect(change([], [typed("w", "ta", 0)], [{ ...A, classId: "arch.door" }]).total).toEqual(usd(0));
    // No code: the type alone picks the rate.
    const { classification: _code, ...bare } = A;
    expect(change([], [wall("w", { typeId: asElementId("ta") })], [bare]).total).toEqual(usd(100_000));
  });

  it("uses the demolition rate only for what is taken out", () => {
    const old = { ...typed("w", "ta", 0), phaseCreated: "phase-existing" } as unknown as BimElement;
    const gone = { ...old, phaseDemolished: "phase-new" } as unknown as BimElement;
    const demo = { ...A, work: "demolition" as const, unitRate: usd(2_000) };
    expect(change([old], [gone], [A, demo]).total).toEqual(usd(20_000));
    expect(change([old], [gone], [A]).coverage.status).toBe("unpriced");
  });

  it("says a taller wall costs nothing when its type is rated by length", () => {
    const priced = change([typed("w", "ta", 0)], [{ ...typed("w", "ta", 0), height: 4000 } as BimElement], [A]);
    expect(priced.noRate).toEqual([]);
    expect(priced.unchanged.length).toBeGreaterThan(0);
  });

  it("keeps the rows, their labels and the digest, and still names a row that can't say its type", () => {
    const { a, b, deltas } = rows([], [typed("a", "ta", 0), typed("b", "tb", 5000)]);
    const plain = quantityDeltasBetween(a.elements, b.elements, ["a", "b"], { all: true });
    expect(deltas.map((d) => [d.measure, d.label, d.delta])).toEqual(plain.map((d) => [d.measure, d.label, d.delta]));
    expect(deltaDigest(deltas)).toBe(deltaDigest(plain));
    expect(plain.some((d) => d.parts)).toBe(false);
    const priced = priceQuantityDeltas(plain, PackSet.create([]), "book", READER, [book([A])]);
    expect(priced.lines).toEqual([]);
    expect(priced.coverage.status).toBe("unpriced");
  });
});
