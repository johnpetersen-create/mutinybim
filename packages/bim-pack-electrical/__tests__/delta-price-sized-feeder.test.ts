/**
 * @jest-environment node
 *
 * A change order prices a sized feeder change with the code's rate: a new
 * 100 ft three-pole feeder with a neutral of #1 CU coded EL-2610 adds 400 ft
 * of conductor, $2,000 at $5/ft, the same as the full takeoff, and the row
 * still reads as "#1 CU".
 *
 * Fails before the fix: the feeder's row is grouped `code:<system>:EL-2610|#1 CU`
 * and the delta pricer read the code as `EL-2610|#1 CU`, so the row had no price.
 */
import { asElementId, priceQuantityDeltas, priceTakeoff, quantityDeltasBetween, type BimElement, type CostRate, type CostSourceDef } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { ELECTRICAL_PACK } from "../src";
import { modelOf } from "../../bim-kernel/__tests__/q7-fixtures";

const SYSTEM = "firm:cost_codes";
const CODE = "EL-2610";
const MEASURE = "qto.conductor_length";

function feeder(id: string): BimElement {
  const r: unknown = {
    id: asElementId(id),
    kind: "service_link",
    version: 1,
    authoredRev: {},
    trade: "electrical",
    role: "feeder",
    source: { elementId: asElementId("mdp"), port: "bus", positions: [2, 4, 6] },
    members: [{ elementId: asElementId("t1") }],
    description: "",
    electrical: { ratingA: 125, lengthFt: 100, conductors: { sets: 1, phaseSize: "1", neutralSize: "1", groundSize: "6", material: "cu" } },
    classification: [{ system: SYSTEM, code: CODE }],
  };
  return r as BimElement;
}

const rate: CostRate = {
  classification: { system: SYSTEM, code: CODE },
  unitRate: { minor: 500, currency: "USD" },
  measure: MEASURE,
  per: "ft",
  provenance: { ownedBy: { party: "gc-acme" }, source: "gc test rates", date: "2026-10-01" },
};
const BOOK: CostSourceDef = {
  id: "book.gc",
  party: { kind: "gc", id: "gc-acme", label: "GC" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2026-10-01",
  visibility: { kind: "party_only" },
  rates: () => [rate],
};

describe("delta-price-sized-feeder", () => {
  it("prices +400 ft of #1 CU conductor at the code's rate, the same as the full takeoff", () => {
    const set = PackSet.create([ELECTRICAL_PACK]);
    const before = modelOf([]);
    const after = modelOf([feeder("f1")]);
    withPackSet(set, () => {
      const takeoff = priceTakeoff(after, "book.gc", "gc-acme", { sources: [BOOK] });
      expect(takeoff.total).toEqual({ minor: 200_000, currency: "USD" });

      const deltas = quantityDeltasBetween(before.elements, after.elements, ["f1"], { system: SYSTEM }).filter((d) => d.measure === MEASURE);
      expect(deltas).toHaveLength(1);
      expect(deltas[0]).toMatchObject({ group: `code:${SYSTEM}:${CODE}|#1 CU`, classification: { system: SYSTEM, code: CODE } });

      const priced = priceQuantityDeltas(deltas, set, "book.gc", "gc-acme", [BOOK]);
      expect(priced.noRate).toEqual([]);
      expect(priced.total).toEqual(takeoff.total);
      expect(priced.lines[0]).toMatchObject({ group: deltas[0]?.group, label: deltas[0]?.label, per: "ft" });
      expect(priced.lines[0]?.quantity).toBeCloseTo(400, 6);
    });
  });
});
