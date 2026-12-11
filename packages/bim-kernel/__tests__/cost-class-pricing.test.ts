/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  asElementId,
  auditPricingIntegrity,
  capturePricingBaseline,
  carryTakeoff,
  compareCostSources,
  priceQuantityDeltas,
  priceTakeoff,
  takeoffTotals,
  type BimElement,
  type CostRate,
  type CostSourceDef,
} from "../src";
import { PackSet } from "../src/packs";
import { commit, FT, levelRecord, modelOf, threeOffices, typeRecord, wallRecord } from "./q7-fixtures";

const usd = (minor: number) => ({ minor, currency: "USD" });
const reader = "org-estimator";
const prov = { ownedBy: { party: reader }, source: "synthetic-book", date: "2026-12-10" };

function makeSource(id: string, label: string, rates: readonly CostRate[]): CostSourceDef {
  return {
    id,
    party: { kind: "gc", id: reader, label },
    basis: "estimate",
    currency: "USD",
    effectiveDate: "2026-12-10",
    visibility: { kind: "party_only" },
    rates: () => rates,
  };
}

function systemRecord(id: string, name: string, systemKind: string): BimElement {
  const r: unknown = {
    id: asElementId(id),
    kind: "mep_system",
    version: 1,
    authoredRev: {},
    name,
    systemKind,
    domain: "pipe",
    entryId: asElementId(`${id}-entry`),
  };
  return r as BimElement;
}

function runRecord(id: string, systemId: string, lengthFt: number, nominalMm = 25.4, material = "copper"): BimElement {
  const r: unknown = {
    id: asElementId(id),
    kind: "run_segment",
    version: 1,
    authoredRev: {},
    domain: "pipe",
    systemId: asElementId(systemId),
    levelId: asElementId("lvl-1"),
    start: { x: 0, y: 0, z: 0 },
    end: { x: lengthFt * FT, y: 0, z: 0 },
    size: { shape: "pipe", nominalMm, material },
    links: {},
    branches: [],
    flow: 0,
  };
  return r as BimElement;
}

describe("class/type/system CostRate pricing and honest PricingCoverage", () => {
  it("never reports coverage.status === 'complete' when unclassified measured QTO lines exist", () => {
    const model = threeOffices();
    // Classification-only price book against an unclassified model
    const csiOnly = makeSource("book-csi", "CSI Book", [
      { classification: { system: "firm:csi_2018", code: "09 29 00" }, measure: "qto.length", per: "ft", unitRate: usd(10_000), provenance: prov },
    ]);
    const pricedCsi = priceTakeoff(model, "book-csi", reader, { sources: [csiOnly] });
    expect(pricedCsi.lines).toHaveLength(0);
    expect(pricedCsi.total).toEqual(usd(0));
    expect(pricedCsi.unpriced.length).toBeGreaterThanOrEqual(2); // walls + doors
    expect(pricedCsi.unpriced.every((u) => /Not classified in firm:csi_2018/.test(u.reason))).toBe(true);
    expect(pricedCsi.coverage.status).toBe("unpriced");
    expect(pricedCsi.coverage.pricedCount).toBe(0);
    expect(pricedCsi.coverage.unpricedCount).toBe(pricedCsi.unpriced.length);

    // Empty price book against a model with measured elements
    const emptyBook = makeSource("book-empty", "Empty Book", []);
    const pricedEmpty = priceTakeoff(model, "book-empty", reader, { sources: [emptyBook] });
    expect(pricedEmpty.lines).toHaveLength(0);
    expect(pricedEmpty.unpriced.length).toBeGreaterThanOrEqual(2);
    expect(pricedEmpty.coverage.status).toBe("unpriced");

    // Truly empty model (only non-measured helper records: level + element_type)
    const emptyModel = modelOf([levelRecord(), typeRecord("t-1hr", "1-hour wall")]);
    const pricedNothing = priceTakeoff(emptyModel, "book-csi", reader, { sources: [csiOnly] });
    expect(pricedNothing.lines).toHaveLength(0);
    expect(pricedNothing.unpriced).toHaveLength(0);
    expect(pricedNothing.coverage).toEqual({ status: "complete", pricedCount: 0, unpricedCount: 0 });
  });

  it("prices unclassified models by classId, typeId, and groupKey with exact specificity precedence", () => {
    const base = threeOffices();
    let m: typeof base = {
      ...base,
      elements: { ...base.elements, "t-2hr": typeRecord("t-2hr", "2-hour wall") },
    };
    m = commit(m, { type: "set_element_type", elementIds: ["W-14", "W-15"], typeId: "t-2hr" });
    m = commit(m, { type: "add_construction_stage", stageId: "st-a", name: "Stage A" });
    m = commit(m, { type: "set_construction_stage", elementIds: ["W-11"], stageId: "st-a" });

    // W-11: 15 ft (t-1hr, st-a) -> stageId+typeId rate ($150/ft) beats typeId ($120/ft) and classId ($100/ft)
    // W-12..W-13: 30 ft (t-1hr, no stage) -> typeId rate ($120/ft) beats classId ($100/ft)
    // W-14..W-15: 30 ft (t-2hr, no stage) -> classId fallback ($100/ft)
    // D-12..D-14: 3 doors -> classId "arch.door" ($500/ea)
    const book = makeSource("book-class", "Native Class Book", [
      { classId: "arch.wall", measure: "qto.length", per: "ft", unitRate: usd(10_000), provenance: prov },
      { classId: "arch.wall", typeId: "t-1hr", measure: "qto.length", per: "ft", unitRate: usd(12_000), provenance: prov },
      { classId: "arch.wall", typeId: "t-1hr", stageId: "st-a", measure: "qto.length", per: "ft", unitRate: usd(15_000), provenance: prov },
      { classId: "arch.door", measure: "qto.count", per: "ea", unitRate: usd(50_000), provenance: prov },
    ]);

    const priced = priceTakeoff(m, "book-class", reader, { sources: [book] });
    expect(priced.coverage).toEqual({ status: "complete", pricedCount: 4, unpricedCount: 0 });
    expect(priced.unpriced).toEqual([]);
    expect(priced.noRate).toEqual([]);
    // 15*150 + 30*120 + 30*100 + 3*500 = 2250 + 3600 + 3000 + 1500 = $10,350.00
    expect(priced.total).toEqual(usd(1_035_000));
    expect(priced.lines.find((l) => l.code === "arch.door")?.amount).toEqual(usd(150_000));

    // Exact groupKey beats everything else (e.g. groupKey "type:t-2hr" overrides classId "arch.wall")
    const groupKeyBook = makeSource("book-gk", "GroupKey Book", [
      { classId: "arch.wall", measure: "qto.length", per: "ft", unitRate: usd(10_000), provenance: prov },
      { groupKey: "type:t-2hr", measure: "qto.length", per: "ft", unitRate: usd(20_000), provenance: prov },
    ]);
    const pGk = priceTakeoff(m, "book-gk", reader, { sources: [groupKeyBook] });
    // W-11..W-13 (45 ft @ $100) + W-14..W-15 (30 ft @ $200) = $10,500; doors have noRate!
    expect(pGk.total).toEqual(usd(1_050_000));
    expect(pGk.noRate).toHaveLength(1);
    expect(pGk.noRate[0]).toMatchObject({ system: "class", code: "arch.door", elementCount: 3 });
    expect(pGk.coverage).toEqual({ status: "partial", pricedCount: 3, unpricedCount: 1 });
  });

  it("separates takeoffTotals by systemId and systemKind while keeping non-system keys stable", () => {
    const dcwSys = systemRecord("sys-dcw", "Domestic Cold Water", "domestic_cold_water");
    const refSys = systemRecord("sys-ref", "Refrigerant Liquid", "refrigerant_liquid");
    const m = modelOf([
      levelRecord(),
      wallRecord("W-1", { x: 0, y: 0 }, { x: 10 * FT, y: 0 }),
      dcwSys,
      refSys,
      runRecord("R-1", "sys-dcw", 20),
      runRecord("R-2", "sys-dcw", 10),
      runRecord("R-3", "sys-ref", 25),
    ]);

    const totals = takeoffTotals(m.elements);
    const wallLine = totals.find((t) => t.classId === "arch.wall" && t.measure.key === "qto.length")!;
    expect(wallLine.systemId).toBeNull();
    expect(wallLine.systemKind).toBeNull();
    // Non-system key has the exact 5-part format with no trailing systemId segment
    expect(wallLine.key.split("\u0000")).toHaveLength(5);

    const dcwLine = totals.find((t) => t.systemId === "sys-dcw" && t.measure.key === "qto.length")!;
    const refLine = totals.find((t) => t.systemId === "sys-ref" && t.measure.key === "qto.length")!;
    expect(dcwLine.systemKind).toBe("domestic_cold_water");
    expect(dcwLine.elementCount).toBe(2);
    expect(dcwLine.value).toBeCloseTo((30 * FT) / 1000, 6);
    expect(refLine.systemKind).toBe("refrigerant_liquid");
    expect(refLine.elementCount).toBe(1);
    expect(refLine.value).toBeCloseTo((25 * FT) / 1000, 6);
    expect(dcwLine.key).not.toBe(refLine.key);

    // carryTakeoff stays consistent when a system record's systemKind changes
    const nextElements: Record<string, BimElement> = {
      ...m.elements,
      "sys-ref": systemRecord("sys-ref", "Condensate Drain", "condensate"),
    };
    carryTakeoff(m.elements, nextElements, ["sys-ref"]);
    const carried = takeoffTotals(nextElements).find((t) => t.systemId === "sys-ref" && t.measure.key === "qto.length")!;
    const fresh = takeoffTotals({ ...nextElements }).find((t) => t.systemId === "sys-ref" && t.measure.key === "qto.length")!;
    expect(carried.systemKind).toBe("condensate");
    expect(fresh.systemKind).toBe("condensate");

    // Price separately by systemKind + systemId specificity
    const sysBook = makeSource("book-sys", "System Book", [
      { classId: "mep.pipe", measure: "qto.length", per: "ft", unitRate: usd(1_000), provenance: prov },
      { classId: "mep.pipe", systemKind: "domestic_cold_water", measure: "qto.length", per: "ft", unitRate: usd(2_500), provenance: prov },
      { classId: "mep.pipe", systemId: "sys-ref", measure: "qto.length", per: "ft", unitRate: usd(4_000), provenance: prov },
      { classId: "arch.wall", measure: "qto.length", per: "ft", unitRate: usd(5_000), provenance: prov },
    ]);
    const priced = priceTakeoff(m, "book-sys", reader, { sources: [sysBook] });
    expect(priced.coverage).toEqual({ status: "complete", pricedCount: 3, unpricedCount: 0 });
    // DCW 30 ft @ $25 = $750; Ref 25 ft @ $40 = $1,000; Wall 10 ft @ $50 = $500 -> $2,250
    expect(priced.total).toEqual(usd(225_000));
    expect(priced.lines.find((l) => l.systemId === "sys-dcw")).toMatchObject({ systemKind: "domestic_cold_water", amount: usd(75_000) });
    expect(priced.lines.find((l) => l.systemId === "sys-ref")).toMatchObject({ systemKind: "refrigerant_liquid", amount: usd(100_000) });

    // Diagnostic unpriced reason when only one systemKind is rated
    const dcwOnlyBook = makeSource("book-dcw-only", "DCW Only", [
      { classId: "mep.pipe", systemKind: "domestic_cold_water", measure: "qto.length", per: "ft", unitRate: usd(2_500), provenance: prov },
      { classId: "arch.wall", measure: "qto.length", per: "ft", unitRate: usd(5_000), provenance: prov },
    ]);
    const pDcwOnly = priceTakeoff(m, "book-dcw-only", reader, { sources: [dcwOnlyBook] });
    expect(pDcwOnly.coverage).toEqual({ status: "partial", pricedCount: 2, unpricedCount: 1 });
    expect(pDcwOnly.unpriced[0]).toMatchObject({
      systemId: "sys-ref",
      systemKind: "refrigerant_liquid",
      reason: expect.stringMatching(/system kind domestic_cold_water.*refrigerant_liquid/i),
    });
  });

  it("handles mixed classification + native selector books without double-counting classified elements", () => {
    let m = threeOffices();
    // Classify only W-11..W-13; leave W-14..W-15 and doors D-12..D-14 unclassified
    m = commit(m, { type: "set_classification", elementIds: ["W-11", "W-12", "W-13"], system: "firm:csi_2018", code: "09 29 00" });

    const mixedBook = makeSource("book-mixed", "Mixed CSI + Class Book", [
      { classification: { system: "firm:csi_2018", code: "09 29 00" }, measure: "qto.length", per: "ft", unitRate: usd(12_000), provenance: prov },
      { classId: "arch.wall", measure: "qto.length", per: "ft", unitRate: usd(10_000), provenance: prov },
      { classId: "arch.door", measure: "qto.count", per: "ea", unitRate: usd(50_000), provenance: prov },
    ]);

    const priced = priceTakeoff(m, "book-mixed", reader, { sources: [mixedBook] });
    // W-11..W-13 (45 ft @ $120 = $5,400) + W-14..W-15 (30 ft @ $100 = $3,000) + 3 doors (@ $500 = $1,500) = $9,900
    expect(priced.coverage).toEqual({ status: "complete", pricedCount: 3, unpricedCount: 0 });
    expect(priced.total).toEqual(usd(990_000));
    expect(priced.lines.filter((l) => l.system === "firm:csi_2018")).toHaveLength(1);
    expect(priced.lines.filter((l) => l.system === "class" && l.code === "arch.wall")).toHaveLength(1);

    // Also test 2 classification systems + native selector rates without double-counting
    m = commit(m, { type: "set_classification", elementIds: ["W-14"], system: "firm:uniformat_ii", code: "C10" });
    const multiMixedBook = makeSource("book-multi-mixed", "Multi-System + Class Book", [
      { classification: { system: "firm:csi_2018", code: "09 29 00" }, measure: "qto.length", per: "ft", unitRate: usd(12_000), provenance: prov },
      { classification: { system: "firm:uniformat_ii", code: "C10" }, measure: "qto.length", per: "ft", unitRate: usd(14_000), provenance: prov },
      { classId: "arch.wall", measure: "qto.length", per: "ft", unitRate: usd(10_000), provenance: prov },
      { classId: "arch.door", measure: "qto.count", per: "ea", unitRate: usd(50_000), provenance: prov },
    ]);
    const pMulti = priceTakeoff(m, "book-multi-mixed", reader, { sources: [multiMixedBook] });
    // 45*$120 ($5,400) + 15*$140 ($2,100) + 15*$100 ($1,500) + 3*$500 ($1,500) = $10,500
    expect(pMulti.total).toEqual(usd(1_050_000));
    expect(pMulti.coverage).toEqual({ status: "complete", pricedCount: 4, unpricedCount: 0 });
  });

  it("supports compareCostSources, capturePricingBaseline/auditPricingIntegrity, and priceQuantityDeltas on class-based books", () => {
    let m = threeOffices();
    const bidA = makeSource("bid-a", "GC Bid A", [
      { classId: "arch.wall", measure: "qto.length", per: "ft", unitRate: usd(10_000), provenance: prov },
      { classId: "arch.door", measure: "qto.count", per: "ea", unitRate: usd(50_000), provenance: prov },
    ]);
    const bidB = makeSource("bid-b", "GC Bid B (Missing Doors)", [
      { classId: "arch.wall", measure: "qto.length", per: "ft", unitRate: usd(9_000), provenance: prov },
    ]);

    const cmp = compareCostSources(m, ["bid-a", "bid-b"], reader, { sources: [bidA, bidB] });
    expect(cmp.scopeGaps).toEqual([{ system: "class", code: "arch.door", stageId: null, missingInSources: ["bid-b"] }]);
    expect(cmp.lines.find((l) => l.code === "arch.wall")?.lowestSourceId).toBe("bid-b");

    // Pricing baseline & drift audit on class-priced model
    const priced = priceTakeoff(m, "bid-a", reader, { sources: [bidA] });
    const baseline = capturePricingBaseline(m, priced);
    expect(auditPricingIntegrity(m, baseline, { sources: [bidA], reader }).status).toBe("clean");

    m = commit(m, { type: "delete_elements", ids: ["W-15"], policy: "cascade" });
    const stale = auditPricingIntegrity(m, baseline, { sources: [bidA], reader });
    expect(stale.status).toBe("stale");
    expect(stale.visualDiff.deletedIds).toEqual(["W-15"]);
    expect(stale.repriced?.costDelta).toEqual(usd(-150_000));

    // priceQuantityDeltas with general classId rate
    const deltaPriced = priceQuantityDeltas(
      [{ group: "class:arch.wall", label: "+10 ft of Walls", measure: "qto.length", unit: "m", delta: (10 * FT) / 1000 }],
      PackSet.create([]),
      "bid-a",
      reader,
      [bidA],
    );
    expect(deltaPriced.coverage).toEqual({ status: "complete", pricedCount: 1, unpricedCount: 0 });
    expect(deltaPriced.total).toEqual(usd(100_000));
  });
});
