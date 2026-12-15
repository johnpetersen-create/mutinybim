/**
 * @jest-environment node
 *
 * #779: +40 ft of 2" copper coded PL-2210 prices the same in a change order
 * (`priceQuantityDeltas`) as in the full takeoff (`priceTakeoff`): $600.00 at
 * the code's $15.00/ft rate. The plumbing add-on's measure rule sums pipe by
 * size, so the change's row is `code:firm:cost_codes:PL-2210|2" copper`.
 *
 * Fails on main: the row lands in `noRate` and the change prices at $0.
 */
import { asElementId, priceQuantityDeltas, priceTakeoff, quantityDeltasBetween, type BimElement, type CostSourceDef } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { PLUMBING_GAS_PACK } from "../src";
import { FT, levelRecord, modelOf } from "../../bim-kernel/__tests__/q7-fixtures";

const system = "firm:cost_codes";
const code = "PL-2210";

const stored = {
  id: asElementId("p1"),
  kind: "run_segment" as const,
  version: 1,
  authoredRev: {},
  domain: "pipe" as const,
  systemId: asElementId("sys"),
  levelId: asElementId("lvl-1"),
  start: { x: 0, y: 0, z: 0 },
  end: { x: 40 * FT, y: 0, z: 0 },
  size: { shape: "pipe", nominalMm: 50.8, material: "copper" } as const,
  links: {},
  branches: [],
  flow: 0,
  classification: [{ system, code }],
};
// A stored record carries `classification` beside its typed fields (resolveClassification reads it);
// assigning the value, not the literal, keeps every typed field checked without a cast.
const pipe: BimElement = stored;

const book: CostSourceDef = {
  id: "book.gc",
  party: { kind: "gc", id: "gc-acme", label: "GC" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2026-10-01",
  visibility: { kind: "party_only" },
  rates: () => [{
    classification: { system, code },
    measure: "qto.length",
    per: "ft",
    unitRate: { minor: 1_500, currency: "USD" },
    provenance: { ownedBy: { party: "gc-acme" }, source: "test", date: "2026-10-01" },
  }],
};

it("prices +40 ft of 2\" copper at the code's rate, as the takeoff does", () => {
  const set = PackSet.create([PLUMBING_GAS_PACK]);
  const before = modelOf([levelRecord()]);
  const after = modelOf([levelRecord(), pipe]);
  withPackSet(set, () => {
    expect(priceTakeoff(after, "book.gc", "gc-acme", { sources: [book] }).total).toEqual({ minor: 60_000, currency: "USD" });
    const deltas = quantityDeltasBetween(before.elements, after.elements, ["p1"], { system });
    expect(deltas.map((d) => d.group)).toEqual([`code:${system}:${code}|2" copper`]);
    const priced = priceQuantityDeltas(deltas, set, "book.gc", "gc-acme", [book]);
    expect(priced.noRate).toEqual([]);
    expect(priced.total).toEqual({ minor: 60_000, currency: "USD" });
    expect(priced.lines[0]?.label).toBe(deltas[0]?.label);
  });
});

it("carries the run's code apart from its size, so an unrated code 'PL|2210' never takes PL's rate", () => {
  const set = PackSet.create([PLUMBING_GAS_PACK]);
  const literalStored = { ...stored, classification: [{ system, code: "PL|2210" }] };
  const literal: BimElement = literalStored;
  const prefixOnly: CostSourceDef = { ...book, rates: () => book.rates().map((r) => ({ ...r, classification: { system, code: "PL" } })) };
  const before = modelOf([levelRecord()]);
  const after = modelOf([levelRecord(), literal]);
  withPackSet(set, () => {
    const deltas = quantityDeltasBetween(before.elements, after.elements, ["p1"], { system });
    expect(deltas.map((d) => d.classification)).toEqual([{ system, code: "PL|2210" }]);
    const priced = priceQuantityDeltas(deltas, set, "book.gc", "gc-acme", [prefixOnly]);
    expect(priced.lines).toEqual([]);
    expect(priced.noRate).toHaveLength(1);
  });
});
