/**
 * @jest-environment node
 *
 * A change order shows and prices demolition. Before: marking a wall as
 * demolished changed no quantity, so the order had no row and nothing to
 * price, and changing an existing wall was charged at the new-work rate. Now a
 * change costs what the model's price moves by, whatever phase it touches.
 */
import { deltaDigest, priceQuantityDeltas, priceTakeoff, quantityDeltaFromReads, quantityDeltasBetween, readForQuantityDelta, type BimElement, type CostRate, type CostSourceDef, type ModelState } from "../src";
import { PackSet } from "../src/packs";
import { commit, levelRecord, modelOf, openingRecord, wallRecord } from "./q7-fixtures";

const READER = "org-estimator";
const S = "firm:codes";
const usd = (minor: number) => ({ minor, currency: "USD" });
const rate = (minor: number, extra: Partial<CostRate> = {}): CostRate => ({ classification: { system: S, code: "W1" }, measure: "qto.length", per: "m", unitRate: usd(minor), provenance: { ownedBy: { party: READER }, source: "synthetic", date: "2026-12-01" }, ...extra });
const NEW = rate(10_000);
const DEMO = rate(2_000, { work: "demolition" });
const book = (rates: readonly CostRate[]): CostSourceDef => ({ id: "book", party: { kind: "gc", id: READER, label: "Estimator" }, basis: "estimate", currency: "USD", effectiveDate: "2026-12-01", visibility: { kind: "party_only" }, rates: () => rates });
/** 10 m long: $1,000 new, $200 to take out. */
const wall = (id: string, y: number, extra: Record<string, unknown> = {}) => wallRecord(id, { x: 0, y }, { x: 10_000, y }, { classification: [{ system: S, code: "W1" }], ...extra });
const OPTIONS = { all: true, explain: true, byWork: true } as const;

const changedIds = (a: ModelState, b: ModelState) => [...new Set([...Object.keys(a.elements), ...Object.keys(b.elements)])].filter((id) => a.elements[id] !== b.elements[id]);
const rowsOf = (a: ModelState, b: ModelState) => quantityDeltasBetween(a.elements, b.elements, changedIds(a, b), OPTIONS);
const lengths = (a: ModelState, b: ModelState) => rowsOf(a, b).filter((d) => d.measure === "qto.length").map((d) => [d.work ?? "new", d.delta]);
const priced = (a: ModelState, b: ModelState, rates: readonly CostRate[] = [NEW, DEMO]) => priceQuantityDeltas(rowsOf(a, b), PackSet.create([]), "book", READER, [book(rates)]);
const modelPrice = (m: ModelState) => priceTakeoff(m, "book", READER, { sources: [book([NEW, DEMO])] }).total.minor;
const edit = (m: ModelState, el: BimElement): ModelState => ({ ...m, elements: { ...m.elements, [el.id]: el } });
const longer = (m: ModelState, id: string): ModelState => edit(m, { ...m.elements[id]!, end: { x: 12_000, y: 0 }, start: { x: 0, y: 0 } } as BimElement);

const building = commit(modelOf([levelRecord(), wall("old", 0), wall("stays", 5000)]), { type: "set_element_phases", ids: ["old", "stays"], phaseCreated: "phase-existing" });
const demolished = commit(building, { type: "demolish_elements", ids: ["old"], phaseId: "phase-new" });

describe("a wall marked for demolition", () => {
  it("has its own row, though no quantity of the model changed", () => {
    expect(quantityDeltasBetween(building.elements, demolished.elements, ["old"], { all: true, explain: true })).toEqual([]);
    const length = rowsOf(building, demolished).find((d) => d.measure === "qto.length");
    expect(length).toMatchObject({ work: "demolition", delta: 10, label: "+33 ft of W1 to demolish" });
    expect(length?.contributors).toEqual([expect.objectContaining({ elementId: "old", before: 0, after: 10, existsBefore: true, existsAfter: true })]);
    expect(rowsOf(building, demolished).every((d) => d.work === "demolition")).toBe(true);
  });

  it("is priced at the demolition rate, and taken off again when it is kept after all", () => {
    expect(priced(building, demolished)).toMatchObject({ total: usd(20_000), coverage: { status: "complete" }, lines: [{ work: "demolition" }] });
    expect(priced(demolished, building).total).toEqual(usd(-20_000));
  });

  it("is named, never given the new-work rate, when the list has no demolition rate", () => {
    const p = priced(building, demolished, [NEW]);
    expect(p.lines).toEqual([]);
    expect(p.coverage.status).toBe("unpriced");
    expect(p.noRate).toContainEqual({ work: "demolition", group: `code:${S}:W1`, label: "+33 ft of W1 to demolish" });
  });

  it("does not cancel against a new wall with the same code", () => {
    const swapped = edit(demolished, wall("new", 9000));
    expect(lengths(building, swapped)).toEqual([["new", 10], ["demolition", 10]]);
    expect(priced(building, swapped).total).toEqual(usd(120_000));
  });

  it("counts doors in plain words", () => {
    const door = { ...openingRecord("d", "stays", "door", 900, 2100), phaseCreated: "phase-existing" } as BimElement;
    const a = edit(building, door);
    const b = commit(a, { type: "demolish_elements", ids: ["d"], phaseId: "phase-new" });
    expect(rowsOf(a, b).map((d) => d.label)).toContain("+1 door to demolish");
  });
});

describe("a change to what is already there and stays", () => {
  it("is listed without a price, and is not a missing price", () => {
    const b = longer(building, "stays");
    expect(lengths(building, b)).toEqual([["existing", 2]]);
    const p = priced(building, b);
    expect([p.total, p.lines, p.noRate, p.coverage.status]).toEqual([usd(0), [], [], "complete"]);
    expect(p.existing).toContainEqual({ group: `code:${S}:W1`, label: "+6.6 ft of existing W1" });
  });

  it("gives no credit when an existing wall is deleted instead of demolished", () => {
    const { old: _gone, ...elements } = building.elements;
    expect(priced(building, { ...building, elements }).total).toEqual(usd(0));
  });
});

describe("the change and the model's price", () => {
  const phased = (() => {
    let m = commit(building, { type: "create_phase", phaseId: "phase-2", name: "Phase 2" });
    m = edit(m, wall("one", 9000));
    return m;
  })();
  const cases: Record<string, readonly [ModelState, ModelState]> = {
    "demolish in place": [building, demolished],
    "a new wall": [building, edit(building, wall("n", 9000))],
    "a new wall removed": [edit(building, wall("n", 9000)), building],
    "a new wall marked existing": [phased, commit(phased, { type: "set_element_phases", ids: ["one"], phaseCreated: "phase-existing" })],
    "built, then taken out in a later phase": [phased, commit(phased, { type: "demolish_elements", ids: ["one"], phaseId: "phase-2" })],
    "temporary work": [phased, commit(phased, { type: "demolish_elements", ids: ["one"], phaseId: "phase-new" })],
    "a demolished wall made longer": [demolished, longer(demolished, "old")],
    "an existing wall made longer": [building, longer(building, "stays")],
  };
  it.each(Object.entries(cases))("agree: %s", (_name, [a, b]) => {
    expect(priced(a, b).total.minor).toBe(modelPrice(b) - modelPrice(a));
    expect(priced(b, a).total.minor).toBe(modelPrice(a) - modelPrice(b));
  });

  it("agree when a phase moves before Existing and the walls in it are untouched", () => {
    const a = edit(phased, wall("two", 9000, { phaseCreated: "phase-2" }));
    const phase = a.elements["phase-2"] as BimElement & { entry: Record<string, unknown> };
    const b = edit(a, { ...phase, entry: { ...phase.entry, order: -1e6 } } as unknown as BimElement);
    expect(modelPrice(b)).toBeLessThan(modelPrice(a));
    expect(priced(a, b).total.minor).toBe(modelPrice(b) - modelPrice(a));
  });

  describe("between two older versions, when a later edit makes each read return its own copy of a wall", () => {
    const start = edit(edit(phased, wall("two", 9000, { phaseCreated: "phase-2" })), wall("three", 12_000, { phaseCreated: "phase-2" }));
    const phase = start.elements["phase-2"] as BimElement & { entry: Record<string, unknown> };
    const moved = edit(start, { ...phase, entry: { ...phase.entry, order: -1e6 } } as unknown as BimElement);
    const movedAndEdited = longer(moved, "three");
    /** `two` is lengthened only after the range, so it is read at both ends; every answer is parsed on its own, as from a server. */
    const fromHistory = async (a: ModelState, b: ModelState) => {
      const ids = changedIds(a, b);
      const answer = async (end: "from" | "to", want: readonly string[]) =>
        JSON.parse(JSON.stringify(Object.fromEntries(want.map((id) => [id, (end === "from" ? a : b).elements[id] ?? null])))) as Record<string, BimElement | null>;
      const reads = await readForQuantityDelta(ids, answer, { headNow: longer(b, "two").elements, laterChanged: ["two"] });
      return { ids, reads, rows: quantityDeltaFromReads(reads, ids, OPTIONS) };
    };
    const total = (rows: ReturnType<typeof rowsOf>) => priceQuantityDeltas(rows, PackSet.create([]), "book", READER, [book([NEW, DEMO])]).total.minor;

    it.each([
      ["the phase moves", start, moved],
      ["the phase moves back", moved, start],
      ["the phase moves and another wall in it is edited", start, movedAndEdited],
      ["the phase moves back and that edit is undone", movedAndEdited, start],
    ])("agree: %s", async (_name, a, b) => {
      const { ids, reads, rows } = await fromHistory(a, b);
      expect(ids).not.toContain("two");
      expect(reads.from.two).toEqual(reads.to.two);
      expect(reads.from.two).not.toBe(reads.to.two);
      expect(rows).toEqual(rowsOf(a, b));
      expect(total(rows)).toBe(modelPrice(b) - modelPrice(a));
      expect(total(rows)).not.toBe(0);
    });

    it("add nothing when no phase moved", async () => {
      const { rows } = await fromHistory(start, edit(start, { ...phase, name: "Phase two" } as BimElement));
      expect(rows).toEqual([]);
    });
  });
});

describe("what does not change", () => {
  it("the rows and digest an order signs", () => {
    const b = edit(demolished, wall("new", 9000));
    const signed = quantityDeltasBetween(building.elements, b.elements, changedIds(building, b));
    expect(signed).toHaveLength(1);
    expect(signed[0]).toMatchObject({ measure: "qto.length", delta: 10 });
    expect(signed[0]).not.toHaveProperty("work");
    expect(deltaDigest(signed)).toBe(deltaDigest([{ measure: "qto.length", group: `code:${S}:W1`, delta: 10, unit: "m", label: "" }]));
  });

  it("a model that uses no phases", () => {
    const a = modelOf([levelRecord(), wall("a", 0)]);
    const b = edit(a, wall("b", 5000));
    expect(rowsOf(a, b)).toEqual(quantityDeltasBetween(a.elements, b.elements, ["b"], { all: true, explain: true }));
  });

  it.each([true, false])("the answer from sparse reads (head in memory: %s)", async (inMemory) => {
    let a = commit(building, { type: "create_phase", phaseId: "phase-2", name: "Phase 2" });
    a = edit(a, wall("n", 9000));
    const b = commit(a, { type: "demolish_elements", ids: ["old"], phaseId: "phase-2" });
    const ids = changedIds(a, b);
    const reads = await readForQuantityDelta(ids, async (end, want) => Object.fromEntries(want.map((id) => [id, (end === "from" ? a : b).elements[id] ?? null])), inMemory ? { headNow: b.elements } : {});
    expect(quantityDeltaFromReads(reads, ids, OPTIONS)).toEqual(rowsOf(a, b));
    expect(rowsOf(a, b)).not.toEqual([]);
  });
});
