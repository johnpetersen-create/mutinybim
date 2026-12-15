/**
 * @jest-environment node
 *
 * A change order prices a sized duct change with the code's rate: +50 ft of
 * 12"x8" duct coded MH-3110 is $1,100 at $22/ft, the same as the full takeoff.
 *
 * Fails before the fix: the duct's row is grouped `code:<system>:MH-3110|12"x8"`
 * and the delta pricer read the code as `MH-3110|12"x8"`, so the row had no price.
 */
import { asElementId, priceQuantityDeltas, priceTakeoff, quantityDeltasBetween, type BimElement, type CostSourceDef } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { MECHANICAL_PACK } from "../src";
import { FT, modelOf, levelRecord } from "../../bim-kernel/__tests__/q7-fixtures";

const IN = 25.4;
const SYSTEM = "firm:cost_codes";
const CODE = "MH-3110";

function duct(id: string, lengthFt: number): BimElement {
  const record: unknown = {
    id: asElementId(id),
    kind: "run_segment",
    version: 1,
    authoredRev: {},
    domain: "duct",
    systemId: asElementId("sys"),
    levelId: asElementId("lvl-1"),
    start: { x: 0, y: 0, z: 0 },
    end: { x: lengthFt * FT, y: 0, z: 0 },
    size: { shape: "rect", width: 12 * IN, height: 8 * IN },
    links: {},
    branches: [],
    flow: 0,
    classification: [{ system: SYSTEM, code: CODE }],
  };
  return record as BimElement;
}

const BOOK: CostSourceDef = {
  id: "book.gc",
  party: { kind: "gc", id: "gc-acme", label: "GC" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2026-10-01",
  visibility: { kind: "party_only" },
  rates: () => [{
    classification: { system: SYSTEM, code: CODE },
    unitRate: { minor: 2_200, currency: "USD" },
    measure: "qto.length",
    per: "ft",
    provenance: { ownedBy: { party: "gc-acme" }, source: "gc test rates", date: "2026-10-01" },
  }],
};

describe("delta-price-sized-duct", () => {
  it("prices +50 ft of 12\"x8\" duct at the code's rate, the same as the full takeoff", () => {
    const set = PackSet.create([MECHANICAL_PACK]);
    const before = modelOf([levelRecord()]);
    const after = modelOf([levelRecord(), duct("d1", 50)]);
    withPackSet(set, () => {
      const takeoff = priceTakeoff(after, "book.gc", "gc-acme", { sources: [BOOK] });
      expect(takeoff.total).toEqual({ minor: 110_000, currency: "USD" });

      const deltas = quantityDeltasBetween(before.elements, after.elements, ["d1"], { system: SYSTEM });
      expect(deltas.map((d) => d.group)).toEqual([`code:${SYSTEM}:${CODE}|12"x8"`]);
      const priced = priceQuantityDeltas(deltas, set, "book.gc", "gc-acme", [BOOK]);
      expect(priced.noRate).toEqual([]);
      expect(priced.lines.map((l) => l.label)).toEqual([`+50 ft of 12"x8" ${CODE}`]);
      expect(priced.total).toEqual(takeoff.total);
    });
  });
});
