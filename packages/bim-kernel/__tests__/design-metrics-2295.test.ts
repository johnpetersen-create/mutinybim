/**
 * @jest-environment node
 *
 * Live design metrics (#2295): gross floor area by use and level, counts by
 * kind and a cost under the reader's own basis, carried edit by edit. The
 * expected areas are worked by hand from the drawn outlines (feet), not read
 * back from the code.
 */
import {
  asElementId,
  DEFAULT_SETTINGS,
  designMetrics,
  designMetricsChange,
  designMetricsCost,
  designMetricsOptionsProblem,
  designMetricsRatesProblem,
  designMetricsWork,
  executeCommand,
  MEASURE_RULE_POINT,
  slabClassMeasureRule,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type DesignMetricsRates,
  type ModelState,
  type PricedTakeoff,
  type Revision,
} from "../src";
import { carryRevision } from "../src/revision-carry";
import { contribute, definePack, PackSet, withPackSet } from "../src/packs";

const FT = 304.8;
const SF = FT * FT * 1e-6; // m² in one ft²
const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });
const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0 * FT, y: y0 * FT },
  { x: x1 * FT, y: y0 * FT },
  { x: x1 * FT, y: y1 * FT },
  { x: x0 * FT, y: y1 * FT },
];
const sf = (m: { value: number }) => Math.round(m.value / SF);

function runner(start: ModelState) {
  let m = start;
  const run = (c: Record<string, unknown>) => {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c as unknown as Command));
    if (!r.ok) throw new Error(r.error.message);
    m = r.model;
    return m;
  };
  return { run, now: () => m };
}

function massing(modelId = "metrics-test"): ModelState {
  const { run, now } = runner({ modelId, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  run({ type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3600 });
  run({ type: "create_phase", phaseId: "ph-1", name: "Phase 1", after: "phase-new" });
  const floor = (id: string, level: string, outline: ReturnType<typeof rect>, values: Record<string, unknown>) =>
    run({ type: "create_element", elementId: id, kind: "slab", levelId: level, placement: { kind: "area", outline }, size: { thicknessMm: 250 }, values });
  floor("res-1", "L1", rect(0, 0, 100, 100), { "struct.occupancy": "residential" }); // 10,000 sf
  floor("res-2", "L2", rect(0, 0, 100, 50), { "struct.occupancy": "residential" }); // 5,000 sf
  floor("off-2", "L2", rect(0, 50, 100, 100), { "struct.occupancy": "office_space" }); // 5,000 sf
  floor("untagged", "L1", rect(120, 0, 130, 10), {}); // 100 sf, no use
  floor("old", "L1", rect(200, 0, 210, 10), { "struct.occupancy": "residential" }); // 100 sf, demolished below
  run({ type: "set_element_phases", ids: ["old"], phaseDemolished: "ph-1" });
  return now();
}

/** A floor whose outline gives no area (a sliver), written straight into the record: the commands refuse a bad outline. */
function withSliver(m: ModelState): ModelState {
  const like = m.elements["res-1"] as BimElement;
  const sliver = { ...like, id: asElementId("sliver"), outline: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 2000, y: 0 }] } as unknown as BimElement;
  return { ...m, elements: { ...m.elements, sliver } };
}

const RATES: DesignMetricsRates = { currency: "USD", uses: { residential: { hardCost: { amount: usd(200), per: "ft2" } } } };

describe("design metrics (#2295)", () => {
  it("sums floor area by use and level; reports a floor with no use, no area or demolished instead of dropping it", () => {
    const m = withSliver(massing());
    const d = designMetrics(m);
    expect(d.occupancyKey).toBe("struct.occupancy");
    // 10,000 + 5,000 + 5,000 + 100 (untagged); the demolished floor and the sliver are out.
    expect(sf(d.grossArea.total)).toBe(20_100);
    expect(d.grossArea.floors).toBe(4);
    expect(d.grossArea.byUse.map((u) => [u.use, sf(u.area), u.floors])).toEqual([
      ["office_space", 5_000, 1],
      ["residential", 15_000, 2],
    ]);
    expect(d.grossArea.untagged).toMatchObject({ count: 1, elementIds: ["untagged"] });
    expect(sf(d.grossArea.untagged.area)).toBe(100);
    expect(d.grossArea.byLevel.map((l) => [l.levelId, l.level, sf(l.area)])).toEqual([
      ["L1", "Level 1", 10_100],
      ["L2", "Level 2", 10_000],
    ]);
    expect(d.notMeasured).toMatchObject({ count: 1, elementIds: ["sliver"] });
    expect(d.notMeasured.message).toMatch(/not counted as zero/);
    expect(d.demolished).toMatchObject({ count: 1, elementIds: ["old"] });
    expect(d.counts.byKind.slab).toBe(6);
    expect(d.counts.byKind.level).toBe(2);
    expect(d.counts.total).toBe(Object.keys(m.elements).length);
  });

  it("an edit measures only the floor it touched, and the carried figures equal a fresh read", () => {
    const { run, now } = runner(massing());
    designMetrics(now());
    const before = designMetricsWork();
    // Grow res-2 to 100 x 60 ft: +1,000 sf.
    const edited = run({ type: "set_element_placement", elementId: "res-2", placement: { kind: "area", levelId: "L2", offsetMm: 0, outline: rect(0, 0, 100, 60) } });
    const d = designMetrics(edited);
    const after = designMetricsWork();
    expect(after.builds).toBe(before.builds);
    expect(after.floorsMeasured - before.floorsMeasured).toBeLessThanOrEqual(2);
    expect(sf(d.grossArea.total)).toBe(21_100);
    const fresh = designMetrics({ ...edited, elements: { ...edited.elements } });
    expect(designMetricsWork().builds).toBe(after.builds + 1);
    expect(d).toEqual(fresh);
  });

  it("an edit and its undo give back identical figures (whole mm², not drifting floats)", () => {
    const start = massing();
    const { run } = runner(start);
    const first = designMetrics(start);
    const grown = run({ type: "set_element_placement", elementId: "res-1", placement: { kind: "area", levelId: "L1", offsetMm: 0, outline: rect(0, 0, 100.37, 100.11) } });
    expect(designMetrics(grown).grossArea.total.value).not.toBe(first.grossArea.total.value);
    const back = run({ type: "set_element_placement", elementId: "res-1", placement: { kind: "area", levelId: "L1", offsetMm: 0, outline: rect(0, 0, 100, 100) } });
    const again = designMetrics(back);
    expect(again.grossArea).toEqual(first.grossArea);
    expect(again.counts).toEqual(first.counts);
  });

  it("a use change, a deleted floor and a renamed level all show at once", () => {
    const { run, now } = runner(massing());
    designMetrics(now());
    run({ type: "set_element_values", elementIds: ["untagged"], values: { "struct.occupancy": "office_space" } });
    run({ type: "delete_elements", ids: ["off-2"] });
    const m = run({ type: "update_level", levelId: "L2", name: "Second floor" });
    const d = designMetrics(m);
    expect(d.grossArea.byUse.map((u) => [u.use, sf(u.area)])).toEqual([
      ["office_space", 100],
      ["residential", 15_000],
    ]);
    expect(d.grossArea.untagged.count).toBe(0);
    expect(d.grossArea.byLevel.find((l) => l.levelId === "L2")?.level).toBe("Second floor");
    expect(d.counts.byKind.slab).toBe(4);
    expect(d).toEqual(designMetrics({ ...m, elements: { ...m.elements } }));
  });

  it("follows the add-ons in force: a class rule that says a slab is no floor takes it out", () => {
    const m = massing();
    const plain = designMetrics(m);
    // A pack that measures every slab but counts none as floor area.
    const notFloor = slabClassMeasureRule({ classId: "zz.deck", label: "Deck", primary: "area", countsAsFloorArea: false });
    const set = PackSet.create([definePack({ id: "zz", name: "Decks", version: "1.0.0", kernel: "^1.0.0" }, [contribute(MEASURE_RULE_POINT, [{ ...notFloor, classes: [], kinds: ["slab"] }])])]);
    const other = withPackSet(set, () => designMetrics(m));
    expect(sf(plain.grossArea.total)).toBe(20_100);
    expect(other.grossArea.floors).toBe(0);
    // Back in the built-in set, the first answer stands.
    expect(designMetrics(m)).toEqual(plain);
  });

  it("reads a use from another key when asked; an empty key or an unknown option is refused", () => {
    const m = massing();
    const d = designMetrics(m, { occupancyKey: "zz.program" });
    expect(d.occupancyKey).toBe("zz.program");
    expect(d.grossArea.byUse).toEqual([]);
    expect(d.grossArea.untagged.count).toBe(4);
    expect(designMetricsOptionsProblem({})).toBeNull();
    expect(designMetricsOptionsProblem({ occupancyKey: "  " })).toMatch(/occupancyKey/);
    expect(designMetricsOptionsProblem({ occupancy: "x" })).toMatch(/isn't an option/);
    expect(() => designMetrics(m, { occupancyKey: "" })).toThrow(/occupancyKey/);
  });

  it("prices each use with the reader's rates; a use or a floor without a rate is named, never priced as zero", () => {
    const d = designMetrics(massing());
    expect(designMetricsCost(d, undefined)).toMatchObject({ state: "not_bound" });
    const c = designMetricsCost(d, { rates: RATES });
    if (c.state !== "priced") throw new Error("expected a price");
    // 15,000 sf of residential at $200.
    expect(c.basisKey).toMatch(/^rates:sha384:[0-9a-f]{96}$/);
    expect(c.total).toEqual(usd(3_000_000));
    expect(c.coverage).toBe("partial");
    expect(c.unpriced.map((u) => [u.what, u.elementCount])).toEqual([
      ["office_space", 1],
      ["floors with no use", 1],
    ]);
    // Empty uses: nothing priced, everything named.
    const none = designMetricsCost(d, { rates: { currency: "USD", uses: {} } });
    expect(none).toMatchObject({ state: "priced", coverage: "unpriced", total: usd(0) });
  });

  it("refuses rates in words: wrong currency, a non-area unit, an unknown key", () => {
    expect(designMetricsRatesProblem(RATES)).toBeNull();
    expect(designMetricsRatesProblem({ currency: "usd", uses: {} })).toMatch(/three-letter/);
    expect(designMetricsRatesProblem({ currency: "USD", uses: { r: { hardCost: { amount: { minor: 1, currency: "EUR" }, per: "ft2" } } } })).toMatch(/EUR, not USD/);
    expect(designMetricsRatesProblem({ currency: "USD", uses: { r: { hardCost: { amount: usd(1), per: "unit" } } } })).toMatch(/area unit/);
    expect(designMetricsRatesProblem({ currency: "USD", uses: {}, capRate: 0.05 })).toMatch(/capRate/);
    expect(() => designMetricsCost(designMetrics(massing()), { rates: { currency: "USD", uses: { r: { rent: 1 } } } as unknown as DesignMetricsRates })).toThrow(/rent/);
  });

  it("takes a priced takeoff's total and names what it couldn't price", () => {
    const priced = {
      source: { id: "firm:budget", party: { kind: "owner", id: "o", label: "Owner" }, basis: "estimate", currency: "USD", effectiveDate: "2026-12-01" },
      rateSnapshot: "rates-1", lines: [], unpriced: [{ takeoffKey: "k", groupLabel: "Walls", measure: "qto.area", reason: "no rate", elementCount: 3 }],
      noRate: [], total: usd(1_234), coverage: { status: "partial", pricedCount: 1, unpricedCount: 1 }, totalProvenance: { lines: [] },
    } as unknown as PricedTakeoff;
    const c = designMetricsCost(designMetrics(massing()), { priced });
    expect(c).toMatchObject({ state: "priced", from: "price_list", total: usd(1_234), coverage: "partial", unpriced: [{ what: "Walls", elementCount: 3 }] });
    const metrics = designMetrics(massing());
    const read = (p: PricedTakeoff) => ({ ...metrics, cost: designMetricsCost(metrics, { priced: p }) });
    const first = read(priced);
    const delta = (p: PricedTakeoff) => designMetricsChange(first, read(p)).cost;
    expect(delta({ ...priced, total: usd(1_235) })).toEqual({ amount: usd(1) });
    expect(delta({ ...priced, rateSnapshot: "rates-2" })).toHaveProperty("withheld");
    // Old snapshots remain readable. Without a snapshot the total still displays,
    // but no delta can be attributed to a design change.
    const { rateSnapshot: _snapshot, ...historical } = priced;
    expect(read(historical).cost).toMatchObject({ state: "priced", total: usd(1_234) });
    expect(delta(historical)).toHaveProperty("withheld");
    expect(delta({ ...priced, source: { ...priced.source, currency: "EUR" } })).toHaveProperty("withheld");
    expect(delta({ ...priced, unpriced: priced.unpriced.map(u => ({ ...u, groupLabel: "Exterior walls" })) })).toEqual({ amount: usd(0) });
    expect(delta({ ...priced, unpriced: priced.unpriced.map(u => ({ ...u, stageId: "stage-2" })) })).toHaveProperty("withheld");
    const missing = (stageId: string) => read({ ...priced, unpriced: [], noRate: [{ system: "sys", code: "W", stageId, groupLabel: "Walls", elementCount: 3 }] });
    expect(designMetricsChange(missing("a"), missing("b")).cost).toHaveProperty("withheld");
  });

  it("compares like with like: the change is withheld across models, use keys or cost bases", () => {
    const { run, now } = runner(massing());
    const a = designMetrics(now());
    const b = designMetrics(run({ type: "set_element_placement", elementId: "res-2", placement: { kind: "area", levelId: "L2", offsetMm: 0, outline: rect(0, 0, 100, 60) } }));
    const priced = (m: typeof a, rates = RATES) => ({ ...m, cost: designMetricsCost(m, { rates }) });
    const ch = designMetricsChange(priced(a), priced(b));
    if ("withheld" in ch.grossArea || "withheld" in ch.cost) throw new Error("expected a change");
    expect(sf(ch.grossArea.total)).toBe(1_000);
    expect(ch.grossArea.byUse.map((u) => [u.use, sf(u.area)])).toEqual([["residential", 1_000]]);
    expect(ch.cost.amount).toEqual(usd(200_000));
    expect(ch.counts).toEqual({ total: 0, byKind: {} });
    // Another rate: not a change in the design.
    const dearer: DesignMetricsRates = { currency: "USD", uses: { residential: { hardCost: { amount: usd(250), per: "ft2" } } } };
    expect(designMetricsChange(priced(a), priced(b, dearer)).cost).toMatchObject({ withheld: expect.stringMatching(/different bases/) });
    expect(designMetricsChange(a, b).cost).toMatchObject({ withheld: expect.stringMatching(/both sides/) });
    expect(designMetricsChange(priced(a), priced({ ...a, occupancyKey: "program.use" })).cost).toMatchObject({ withheld: expect.stringMatching(/program.use/) });
    expect(designMetricsChange(a, designMetrics(now(), { occupancyKey: "zz.program" })).grossArea).toMatchObject({ withheld: expect.stringMatching(/zz.program/) });
    expect(designMetricsChange(a, designMetrics(massing("another"))).grossArea).toMatchObject({ withheld: expect.stringMatching(/two models/) });
  });

  it("design_metrics.one_edit.250k: one floor grows, the metrics carry instead of rebuilding", () => {
    const elements: Record<string, BimElement> = {};
    const STOREYS = 50;
    for (let s = 0; s < STOREYS; s++) {
      elements[`lvl-${s}`] = { id: asElementId(`lvl-${s}`), kind: "level", version: 1, authoredRev: {}, name: `Level ${s + 1}`, elevationMm: s * 4000 } as unknown as BimElement;
      for (let f = 0; f < 100; f++) {
        const id = `slab-${s}-${f}`;
        elements[id] = { id: asElementId(id), kind: "slab", version: 1, authoredRev: {}, levelId: `lvl-${s}`, partition: { level: `Level ${s + 1}`, zone: "Z1", discipline: "architecture" }, outline: rect(f * 30, 0, f * 30 + 30, 30), thickness: 200, values: { "struct.occupancy": f % 2 ? "residential" : "office_space" } } as unknown as BimElement;
      }
      for (let w = 0; w < 4_900; w++) {
        const id = `w-${s}-${w}`;
        elements[id] = { id: asElementId(id), kind: "wall", version: 1, authoredRev: {}, partition: { level: `Level ${s + 1}`, zone: "Z1", discipline: "architecture" }, start: { x: w * FT, y: 0 }, end: { x: w * FT, y: 10 * FT }, thickness: 150, height: 3000, wallType: "W" } as unknown as BimElement;
      }
    }
    const count = Object.keys(elements).length;
    expect(count).toBeGreaterThanOrEqual(250_000);
    const m: ModelState = { modelId: "metrics-250k", revision: 0 as Revision, elements, connections: [], settings: DEFAULT_SETTINGS };
    const t0 = performance.now();
    const cold = designMetrics(m);
    const coldMs = performance.now() - t0;
    const samples: number[] = [];
    let from: ModelState["elements"] = m.elements;
    for (let k = 0; k < 11; k++) {
      const id = `slab-${k}-${k}`;
      const slab = from[id] as unknown as { outline: { x: number; y: number }[]; version: number };
      const to = { ...from, [id]: { ...slab, outline: rect(k * 30, 0, k * 30 + 30, 31), version: slab.version + 1 } as unknown as BimElement };
      const t = performance.now();
      carryRevision(from, to, [id]);
      designMetrics({ ...m, elements: to });
      samples.push(performance.now() - t);
      from = to;
    }
    const sorted = samples.slice(1).sort((a, b) => a - b);
    const p50 = sorted[Math.floor(sorted.length / 2)] ?? 0;
    process.stderr.write(`[design_metrics.one_edit.250k] ${count} elements; cold read ${coldMs.toFixed(0)} ms; one edit p50 ${p50.toFixed(2)} ms\n`);
    const carried = designMetrics({ ...m, elements: from });
    // 11 floors each grew by 30 sf; the carried figures equal a fresh build.
    expect(sf(carried.grossArea.total) - sf(cold.grossArea.total)).toBe(330);
    expect(carried).toEqual(designMetrics({ ...m, elements: { ...from } }));
    expect(p50).toBeLessThan(coldMs / 5);
  });
});
