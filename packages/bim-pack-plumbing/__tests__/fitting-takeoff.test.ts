/**
 * @jest-environment node
 *
 * Pipe fittings are in the takeoff, by size and type, and priced at a rate
 * per fitting. Before: nothing measured them, so they were in no takeoff
 * line, and a rate per fitting left every one unpriced.
 */
import { asElementId, carryTakeoff, measureElement, priceQuantityDeltas, priceTakeoff, quantityDeltasBetween, takeoffTotals, type BimElement, type CostRate, type CostSourceDef, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { PLUMBING_GAS_PACK } from "../src";
import { FT, levelRecord, modelOf } from "../../bim-kernel/__tests__/q7-fixtures";

const set = PackSet.create([PLUMBING_GAS_PACK]);
const READER = "plumb-sub";
const SYSTEM = "firm:cost_codes";
const IN = 25.4;
const usd = (minor: number) => ({ minor, currency: "USD" });
const pipeSize = (inches: number, material = "copper") => ({ shape: "pipe", nominalMm: inches * IN, material });
const base = { version: 1, authoredRev: {}, systemId: asElementId("sys"), levelId: asElementId("lvl-1") };
const record = (r: unknown) => r as BimElement;

const system = (extra: Record<string, unknown> = {}) => record({ ...base, id: "sys", kind: "mep_system", name: "Cold water", systemKind: "domestic_cold_water", domain: "pipe", ...extra });
/** 10 ft long. */
const pipe = (id: string, inches: number) =>
  record({ ...base, id, kind: "run_segment", domain: "pipe", start: { x: 0, y: 0, z: 0 }, end: { x: 10 * FT, y: 0, z: 0 }, size: pipeSize(inches), links: {}, branches: [], flow: 0 });
const fitting = (id: string, fittingType: string, family: string | undefined, sizes: readonly object[], extra: Record<string, unknown> = {}) =>
  record({
    ...base, id, kind: "run_fitting", fittingType, label: fittingType, domain: "pipe", position: { x: 0, y: 0, z: 0 }, ...(family ? { family } : {}),
    ports: sizes.map((size, i) => ({ id: ["a", "b"][i], position: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 }, size })), ...extra,
  });
const elbow = (id: string, inches: number, extra: Record<string, unknown> = {}) => fitting(id, "elbow", "pipe.water.elbow_90", [pipeSize(inches), pipeSize(inches)], { angleDeg: 90, ...extra });
const tee = (id: string, on: string, inches: number) => fitting(id, "tee", "pipe.water.tee", [pipeSize(inches)], { host: { segmentId: on, s: 1000, side: 1 } });

const provenance = { ownedBy: { party: READER }, source: "synthetic", date: "2026-12-01" };
const each = (minor: number, extra: Partial<CostRate> = {}): CostRate => ({ classId: "mep.run_fitting", measure: "qto.count", per: "ea", unitRate: usd(minor), provenance, ...extra });
const perFoot = (minor: number, extra: Partial<CostRate> = {}): CostRate => ({ classId: "mep.pipe", measure: "qto.length", per: "ft", unitRate: usd(minor), provenance, ...extra });
const book = (rates: readonly CostRate[]): CostSourceDef => ({ id: "book", party: { kind: "sub", id: READER, label: "Plumber" }, basis: "estimate", currency: "USD", effectiveDate: "2026-12-01", visibility: { kind: "party_only" }, rates: () => rates });
const price = (m: ModelState, rates: readonly CostRate[]) => withPackSet(set, () => priceTakeoff(m, "book", READER, { sources: [book(rates)] }));
const model = (els: readonly BimElement[]) => modelOf([levelRecord(), system(), ...els]);
const counts = (elements: ModelState["elements"]) =>
  withPackSet(set, () => Object.fromEntries(takeoffTotals(elements).filter((l) => l.classId === "mep.run_fitting").map((l) => [l.sizeGroup, l.value])));

describe("pipe fittings in the takeoff", () => {
  it("counts them by size and type, a tee by the pipe it is cut into and its outlet", () => {
    const m = model([
      pipe("main", 2), elbow("e1", 1), elbow("e2", 1), elbow("e3", 2), tee("t1", "main", 1), tee("t2", "main", 2),
      fitting("r", "transition", "pipe.water.reducer", [pipeSize(1), pipeSize(2)]),
      fitting("v", "accessory", "pipe.valve.ball", [], { host: { segmentId: "main", s: 500, side: 1 } }),
    ]);
    expect(counts(m.elements)).toEqual({
      '1" copper 90° elbow, short radius': 2,
      '2" copper 90° elbow, short radius': 1,
      '2" copper x 1" copper Tee': 1,
      '2" copper Tee': 1,
      '2" copper x 1" copper Reducer': 1,
      '2" copper Ball valve, full port': 1,
    });
  });

  it("does not count a field bend, which is part of its tube", () => {
    const m = model([fitting("b", "elbow", "pipe.water.pex_bend_90", [pipeSize(1, "pex"), pipeSize(1, "pex")], { angleDeg: 90 })]);
    expect(counts(m.elements)).toEqual({});
  });

  it("leaves other runs' bends to their own add-ons", () => {
    const conduit = { shape: "conduit", tradeSizeMm: 19.05, conduitType: "emt" };
    const m = model([fitting("c", "elbow", undefined, [conduit, conduit], { domain: "conduit" })]);
    expect(withPackSet(set, () => measureElement(m.elements, m.elements.c!))).toBeNull();
  });

  it("follows the pipe a tee is cut into and the system's own fitting type", () => {
    const m = model([pipe("main", 2), tee("t", "main", 1), fitting("e", "elbow", undefined, [pipeSize(1), pipeSize(1)], { angleDeg: 90 })]);
    withPackSet(set, () => {
      const before = counts(m.elements);
      expect(before['2" copper x 1" copper Tee']).toBe(1);
      const elements = { ...m.elements, main: pipe("main", 3), sys: system({ fittingDefaults: { pipe_elbow_90: { family: "pipe.water.elbow_90_lr" } } }) };
      carryTakeoff(m.elements, elements, ["main", "sys"]);
      expect(counts(elements)).toEqual({ '3" copper x 1" copper Tee': 1, '1" copper 90° elbow, long radius': 1 });
      expect(counts({ ...elements })).toEqual(counts(elements));
    });
  });
});

describe("a price for pipe fittings", () => {
  const m = model([pipe("main", 2), elbow("e1", 1), elbow("e2", 1), tee("t", "main", 1)]);

  it("uses the rate for a size and type first, then the rate for any fitting", () => {
    const p = price(m, [perFoot(1_000), each(2_000), each(500, { sizeGroup: '1" copper 90° elbow, short radius' })]);
    // 10 ft at $10, two elbows at $5 and a tee at $20.
    expect(p.total).toEqual(usd(10_000 + 1_000 + 2_000));
    expect(p.coverage).toEqual({ status: "complete", pricedCount: 3, unpricedCount: 0 });
    expect(p.pricedTwice).toBeUndefined();
  });

  it("names fittings no rate covers, so the total is partial and never counts them as zero", () => {
    const p = price(m, [perFoot(1_000)]);
    expect(p.total).toEqual(usd(10_000));
    expect(p.coverage).toEqual({ status: "partial", pricedCount: 1, unpricedCount: 2 });
    expect(p.lines.map((l) => l.classId)).toEqual(["mep.pipe"]);
    expect(p.unpriced).toEqual([]);
    expect(p.noRate.map((l) => [l.code, l.sizeGroup, l.elementCount])).toEqual([["mep.run_fitting", '1" copper 90° elbow, short radius', 2], ["mep.run_fitting", '2" copper x 1" copper Tee', 1]]);
  });

  it("names a coded fitting once, with what its code's rate is missing, or prices it", () => {
    const code = { system: SYSTEM, code: "PL-1" };
    const coded = model([{ ...pipe("main", 2), classification: [code] } as BimElement, elbow("e", 1, { classification: [code] })]);
    const length: CostRate = { classification: code, measure: "qto.length", per: "ft", unitRate: usd(1_000), provenance };
    const p = price(coded, [length]);
    expect(p.total).toEqual(usd(10_000));
    expect(p.unpriced.map((u) => [u.code, u.elementCount, u.reason])).toEqual([["PL-1", 1, "The book's PL-1 rate is by length; this element has no length"]]);
    const both = price(coded, [length, each(500, { classification: code })]);
    expect(both.total).toEqual(usd(10_500));
    expect(both.coverage.status).toBe("complete");
  });

  it("prices the fittings a change adds and takes out", () => {
    withPackSet(set, () => {
      const without = (...ids: string[]) => Object.fromEntries(Object.entries(m.elements).filter(([id]) => !ids.includes(id)));
      const after = { ...without("e1", "e2"), n: elbow("n", 2) };
      for (const all of [false, true]) {
        const deltas = quantityDeltasBetween(m.elements, after, ["e1", "e2", "n"], { explain: true, all });
        expect(deltas.map((d) => d.label)).toEqual(['-2 1" copper 90° elbow, short radius fittings', '+1 2" copper 90° elbow, short radius fitting']);
        const p = priceQuantityDeltas(deltas, set, "book", READER, [book([each(2_000), each(500, { sizeGroup: '1" copper 90° elbow, short radius' })])]);
        expect(p.total).toEqual(usd(2_000 - 1_000));
        expect(p.coverage.status).toBe("complete");
        const unrated = priceQuantityDeltas(deltas, set, "book", READER, [book([perFoot(1_000)])]);
        expect(unrated.noRate).toHaveLength(2);
        expect(unrated.coverage.status).toBe("unpriced");
      }
    });
  });
});
