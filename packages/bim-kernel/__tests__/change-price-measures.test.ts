/**
 * @jest-environment node
 *
 * A change is priced by whichever measure the price list rates, not only the
 * one a change list leads with. Before: a wall made taller had no row (its
 * length is unchanged), so a list that prices walls by face area read $0 and
 * "complete"; with every measure listed, the measures nobody rates read as
 * unpriced. And a frozen gate's cost left out codes with no rate silently.
 */
import { asElementId, deltaDigest, priceQuantityDeltas, priceTakeoff, quantityDeltasBetween, type BimElement, type CostRate, type CostSourceDef } from "../src";
import { compareGates, gateQuantityTotals } from "../src/lifecycle/freeze";
import type { GateBody } from "../src/lifecycle/records";
import { PackSet } from "../src/packs";
import { modelOf, openingRecord, wallRecord } from "./q7-fixtures";

const READER = "org-estimator";
const SYSTEM = "firm:cost_codes";
const usd = (minor: number) => ({ minor, currency: "USD" });
const rate = (code: string, measure: string, per: string, minor: number): CostRate => ({ classification: { system: SYSTEM, code }, measure, per, unitRate: usd(minor), provenance: { ownedBy: { party: READER }, source: "synthetic", date: "2026-12-01" } });
const book = (rates: readonly CostRate[]): CostSourceDef => ({ id: "book", party: { kind: "gc", id: READER, label: "Estimator" }, basis: "estimate", currency: "USD", effectiveDate: "2026-12-01", visibility: { kind: "party_only" }, rates: () => rates });
/** 10 m long, coded. */
const wall = (id: string, code: string, heightMm: number, y = 0): BimElement => wallRecord(id, { x: 0, y }, { x: 10_000, y }, { height: heightMm, classification: [{ system: SYSTEM, code }] });

const BY_AREA = rate("TEST-0100", "qto.area_net", "m2", 10_000);
const BY_LENGTH = rate("TEST-0100", "qto.length", "m", 10_000);

function change(before: readonly BimElement[], after: readonly BimElement[], ids: readonly string[], rates: readonly CostRate[]) {
  const deltas = quantityDeltasBetween(modelOf(before).elements, modelOf(after).elements, ids, { all: true, explain: true });
  return priceQuantityDeltas(deltas, PackSet.create([]), "book", READER, [book(rates)]);
}

describe("a change priced by the measure the list rates", () => {
  const low = wall("w", "TEST-0100", 3000);
  const tall = wall("w", "TEST-0100", 4000);

  it("prices a taller wall by face area, equal to the change in the model's price", () => {
    const priced = change([low], [tall], ["w"], [BY_AREA]);
    expect(priced.total).toEqual(usd(100_000));
    expect(priced.coverage).toEqual({ status: "complete", pricedCount: 1, unpricedCount: 0 });
    expect(priced.unchanged).toEqual([]);
    const whole = (w: BimElement) => priceTakeoff(modelOf([w]), "book", READER, { sources: [book([BY_AREA])] }).total.minor;
    expect(whole(tall) - whole(low)).toBe(priced.total.minor);
  });

  it("says why a taller wall costs nothing when the list prices walls by length", () => {
    const priced = change([low], [tall], ["w"], [BY_LENGTH]);
    expect(priced.total).toEqual(usd(0));
    expect(priced.lines).toEqual([]);
    expect(priced.noRate).toEqual([]);
    expect(priced.unchanged.length).toBeGreaterThan(0);
    for (const row of priced.unchanged) expect(row.ratedBy).toEqual(["qto.length"]);
  });

  it("adds a taller wall and a new wall rated by different measures", () => {
    const priced = change([low], [tall, wall("n", "TEST-0200", 3000, 9000)], ["w", "n"], [BY_AREA, rate("TEST-0200", "qto.length", "m", 5_000)]);
    expect(priced.total).toEqual(usd(150_000));
    expect(priced.coverage.status).toBe("complete");
  });

  it("prices the face a new door takes from its wall, and names the door", () => {
    const priced = change([low], [low, openingRecord("d", "w", "door", 1000, 2000)], ["d"], [BY_AREA]);
    expect(priced.total).toEqual(usd(-20_000));
    expect(priced.noRate.map((r) => r.label)).toContain("+1 door");
    expect(priced.coverage.status).toBe("partial");
  });

  it("still names an element the code's rate can't measure", () => {
    const door = { ...openingRecord("d", "w", "door", 1000, 2000), classification: [{ system: SYSTEM, code: "TEST-0100" }] } as BimElement;
    const alone = change([], [door], ["d"], [BY_LENGTH]);
    expect(alone.unchanged).toEqual([]);
    expect(alone.coverage.status).toBe("unpriced");
    // Beside a wall of the same code that the length rate does price, the door is still not priced.
    const both = change([], [low, door], ["w", "d"], [BY_LENGTH]);
    expect(both.total).toEqual(usd(100_000));
    expect(both.coverage.status).toBe("partial");
  });

  it("charges a rate for one class only to that class", () => {
    const door = { ...openingRecord("d", "w", "door", 1000, 2000), classification: [{ system: SYSTEM, code: "TEST-0100" }] } as BimElement;
    const perDoor = { ...rate("TEST-0100", "qto.count", "ea", 5_000), classId: "arch.door" };
    // One code for both: the wall by length, the door by count. The wall is not charged for a door.
    const wallOnly = change([], [low], ["w"], [BY_LENGTH, perDoor]);
    expect(wallOnly.total).toEqual(usd(100_000));
    expect(wallOnly.coverage.status).toBe("complete");
    const doorOnly = change([low], [low, door], ["d"], [BY_LENGTH, perDoor]);
    expect(doorOnly.total).toEqual(usd(5_000));
  });

  it("prices two classes added or removed in the same change under one code", () => {
    const door = { ...openingRecord("d", "w", "door", 1000, 2000), classification: [{ system: SYSTEM, code: "TEST-0100" }] } as BimElement;
    const count = rate("TEST-0100", "qto.count", "ea", 5_000);
    const perDoor = { ...count, classId: "arch.door" };
    for (const records of [[low, door], [door, low]]) {
      const ids = records.map((r) => r.id);
      const added = change([], records, ids, [BY_LENGTH, perDoor]);
      expect(added.total).toEqual(usd(105_000));
      expect(added.coverage.status).toBe("complete");
      expect(change(records, [], ids, [BY_LENGTH, perDoor]).total).toEqual(usd(-105_000));
      const doorOnly = change([], records, ids, [perDoor]);
      expect(doorOnly.total).toEqual(usd(5_000));
      expect(doorOnly.coverage.status).toBe("partial");
      expect(change([], records, ids, [count]).total).toEqual(usd(10_000));
    }
  });

  it("does not cancel a removed door against a new window sharing its code", () => {
    const classification = [{ system: SYSTEM, code: "TEST-0100" }];
    const door = { ...openingRecord("d", "w", "door", 1000, 2000), classification } as BimElement;
    const window = { ...openingRecord("n", "w", "window", 1000, 2000), classification } as BimElement;
    const perDoor = { ...rate("TEST-0100", "qto.count", "ea", 5_000), classId: "arch.door" };
    const before = modelOf([low, door]).elements;
    const after = modelOf([low, window]).elements;
    const plain = quantityDeltasBetween(before, after, ["d", "n"], { all: true });
    const explained = quantityDeltasBetween(before, after, ["d", "n"], { all: true, explain: true });
    expect(deltaDigest(explained)).toBe(deltaDigest(plain));
    const priced = change([low, door], [low, window], ["d", "n"], [perDoor]);
    expect(priced.total).toEqual(usd(-5_000));
    expect(priced.coverage.status).toBe("partial");
  });

  it("keeps the rows and digest an order signs", () => {
    const after = modelOf([low, wall("n", "TEST-0100", 3000, 9000)]).elements;
    const signed = quantityDeltasBetween(modelOf([low]).elements, after, [asElementId("n")]);
    expect(signed.map((d) => d.measure)).toEqual(["qto.length"]);
    expect(signed[0]).not.toHaveProperty("alsoMeasured");
    expect(deltaDigest(quantityDeltasBetween(modelOf([low]).elements, after, ["n"], { explain: true }))).toBe(deltaDigest(signed));
  });
});

describe("two gates priced with a list that misses a code", () => {
  const gate = (records: readonly BimElement[]) => ({ stageId: "s", revision: 1, lineageId: "main", totals: { quantities: { lines: gateQuantityTotals(modelOf(records).elements) } } }) as unknown as GateBody;
  const pricing = { sourceId: "book", reader: READER, extra: [book([BY_LENGTH])] };
  const rated = wall("w", "TEST-0100", 3000);

  it("does not charge a door rate for a frozen code total without class evidence", () => {
    const count = rate("TEST-0100", "qto.count", "ea", 5_000);
    const compare = (r: CostRate) => compareGates(gate([]), gate([rated]), { ...pricing, extra: [book([r])] }, PackSet.create([]));
    const scoped = compare({ ...count, classId: "arch.door" });
    expect(scoped.cost).toEqual([]);
    expect(scoped.unpriced).toEqual(["TEST-0100"]);
    expect(compare(count).cost).toMatchObject([{ after: 5_000 }]);
    const { classification: _code, ...bare } = count;
    expect(compare({ ...bare, groupKey: `code:${SYSTEM}:TEST-0100` }).cost).toMatchObject([{ after: 5_000 }]);
  });

  it("names what the cost leaves out, and nothing when every group is priced", () => {
    const cmp = compareGates(gate([rated]), gate([rated, wall("n", "TEST-0200", 3000, 9000)]), pricing, PackSet.create([]));
    expect(cmp.cost).toEqual([{ basis: "not_recorded", currency: "USD", before: 100_000, after: 100_000 }]);
    expect(cmp.unpriced).toEqual(["TEST-0200"]);
    expect(compareGates(gate([rated]), gate([rated]), pricing, PackSet.create([]))).not.toHaveProperty("unpriced");
  });
});
