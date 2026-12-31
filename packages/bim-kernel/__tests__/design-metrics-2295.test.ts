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
  designMetricsAtHistory,
  designMetricsCarbon,
  designMetricsChange,
  designMetricsCost,
  designMetricsEnergy,
  designMetricsOptionsProblem,
  designMetricsRatesProblem,
  designMetricsWork,
  executeCommand,
  materialQuantitiesWork,
  MEASURE_RULE_POINT,
  slabClassMeasureRule,
  withUpgradePolicy,
  type BimElement,
  type CarbonFactorSourceDef,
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

  describe("floors that were there before the job", () => {
    const cost = (m: ModelState, rates = RATES) => {
      const c = designMetricsCost(designMetrics(m), { rates });
      if (c.state !== "priced") throw new Error("expected a price");
      return c;
    };

    it("count in every area, and rates price only what the job builds", () => {
      const { run, now } = runner(massing());
      const before = designMetrics(now());
      const m = run({ type: "set_element_phases", ids: ["res-1"], phaseCreated: "phase-existing" });
      const d = designMetrics(m);
      expect(d.grossArea.total).toEqual(before.grossArea.total);
      expect(d.grossArea.byLevel).toEqual(before.grossArea.byLevel);
      expect(d.grossArea.byUse.map((u) => [u.use, sf(u.area), u.floors, sf(u.existing.area), u.existing.floors])).toEqual([
        ["office_space", 5_000, 1, 0, 0],
        ["residential", 15_000, 2, 10_000, 1],
      ]);
      expect(d.grossArea.existing).toMatchObject({ count: 1, elementIds: ["res-1"], message: expect.stringMatching(/^1 floor was there before the job/) });
      expect(sf(d.grossArea.existing.area)).toBe(10_000);
      // The carried figures equal a fresh read.
      expect(d).toEqual(designMetrics({ ...m, elements: { ...m.elements } }));
      // 5,000 sf of new residential at $200, not 15,000.
      const c = cost(m);
      expect(c.total).toEqual(usd(1_000_000));
      expect(c.byUse.map((u) => [u.use, sf(u.area)])).toEqual([["residential", 5_000]]);
      expect(c.message).toMatch(/1 floor was there before the job and adds no cost\.$/);
    });

    it("need no rate and no use: a use or an untagged floor that is all existing is not missing a price", () => {
      const { run } = runner(massing());
      run({ type: "set_element_phases", ids: ["off-2"], phaseCreated: "phase-existing" });
      expect(cost(run({ type: "set_element_phases", ids: ["untagged"], phaseCreated: "phase-existing" }))).toMatchObject({ coverage: "complete", unpriced: [], total: usd(3_000_000) });
      const none = cost(run({ type: "set_element_phases", ids: ["res-1", "res-2"], phaseCreated: "phase-existing" }));
      expect(none).toMatchObject({ coverage: "complete", total: usd(0), byUse: [] });
      expect(none.message).toMatch(/^The job builds no floor, so there is nothing to price\./);
    });

    it("follow the order of the phases, not a phase's name, and a demolished one is left out as before", () => {
      const { run } = runner(massing());
      run({ type: "create_phase", phaseId: "ph-0", name: "1960 wing", after: null });
      run({ type: "update_phase", phaseId: "phase-existing", name: "As found" });
      run({ type: "set_element_phases", ids: ["res-1"], phaseCreated: "ph-0" });
      const m = run({ type: "set_element_phases", ids: ["old", "off-2"], phaseCreated: "phase-existing" });
      const d = designMetrics(m);
      expect(d.grossArea.existing.elementIds).toEqual(["off-2", "res-1"]);
      expect(d.demolished.elementIds).toEqual(["old"]);
      expect(cost(m).total).toEqual(usd(1_000_000));
      // New construction moved before Existing: the floors that name no phase are in it, and move with it.
      const moved = run({ type: "update_phase", phaseId: "phase-new", after: null });
      expect(designMetrics(moved).grossArea.existing.count).toBe(4);
      expect(cost(moved).total).toEqual(usd(0));
    });

    it("leave the new floors' cost exactly as it is without them, however the areas fall", () => {
      for (const [a, b] of [[33.37, 10.01], [7.77, 91.13], [0.1, 0.2], [123.456, 65.43]] as const) {
        const { run, now } = runner({ modelId: "split", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
        run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
        const floor = (id: string, y: number, w: number) => run({ type: "create_element", elementId: id, kind: "slab", levelId: "L1", placement: { kind: "area", outline: rect(0, y, 50 + w, y + 10) }, size: { thicknessMm: 250 }, values: { "struct.occupancy": "residential" } });
        for (let i = 0; i < 7; i++) floor(`new-${i}`, i * 20, a);
        const alone = cost(now());
        for (let i = 0; i < 5; i++) floor(`old-${i}`, 200 + i * 20, b);
        const both = cost(run({ type: "set_element_phases", ids: [0, 1, 2, 3, 4].map((i) => `old-${i}`), phaseCreated: "phase-existing" }));
        expect(both.total).toEqual(alone.total);
        expect(both.byUse).toEqual(alone.byUse);
      }
    });

    it("add no embodied carbon and need no factor; the count is of elements, not of their materials", () => {
      const { run, now } = runner({ modelId: "carbon-existing", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
      run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
      run({ type: "save_catalog_entry", entry: { type: "material", id: "project.conc", name: "Concrete", color: "#999999", densityKgPerM3: 2400 } });
      run({ type: "save_catalog_entry", entry: { type: "material", id: "project.old", name: "Old brick", color: "#994433" } });
      run({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.ls", name: "Old wall", layers: [{ materialId: "project.old", thicknessMm: 100, function: "structure" }, { materialId: "project.conc", thicknessMm: 100, function: "structure" }] } });
      const square = [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 10_000 }, { x: 0, y: 10_000 }];
      for (const id of ["new", "stays", "goes"]) run({ type: "create_element", elementId: id, kind: "slab", levelId: "L1", placement: { kind: "area", outline: square }, size: { thicknessMm: 200 }, values: { "material.id": "project.conc" } });
      run({ type: "create_element", elementId: "old-wall", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 10_000, y: 0 } }, size: { thicknessMm: 200, heightMm: 3000 }, values: { "material.layer_set": "project.ls" } });
      const source: CarbonFactorSourceDef = { id: "t", name: "Test", version: "1", factors: () => [{ id: "f", materialId: "project.conc", declaredUnit: "kg", kgCo2ePerUnit: 0.15, source: "Test", sourceVersion: "1" }] };
      const read = (m: ModelState) => {
        const c = designMetricsCarbon(m, source);
        if (c.state !== "estimated") throw new Error("expected an estimate");
        return c;
      };
      // Each slab: 20 m3 x 2,400 kg/m3 x 0.15 = 7,200. The wall's concrete layer: 3 m3 = 1,080.
      expect(read(now())).toMatchObject({ totalKgCo2e: 22_680, coverage: "partial", existingElementCount: 0 });
      const builds = materialQuantitiesWork().builds;
      run({ type: "set_element_phases", ids: ["stays", "goes", "old-wall"], phaseCreated: "phase-existing" });
      const m = run({ type: "set_element_phases", ids: ["goes"], phaseDemolished: "phase-new" });
      const c = read(m);
      expect(materialQuantitiesWork().builds).toBe(builds);
      expect(c).toMatchObject({ totalKgCo2e: 7_200, coverage: "complete", notEstimated: [], estimatedElementCount: 1, existingElementCount: 2 });
      expect(c.message).toBe("Every measured physical element the job builds is estimated (A1–A3) with Test. 2 elements were there before the job and add no carbon.");
      expect(c).toEqual(read({ ...m, elements: { ...m.elements } }));
      const none = read(run({ type: "set_element_phases", ids: ["new"], phaseCreated: "phase-existing" }));
      expect(none).toMatchObject({ totalKgCo2e: 0, coverage: "complete", byMaterial: [], existingElementCount: 3 });
      expect(none.message).toMatch(/^The job builds nothing that is measured/);
      // Back to new: the first figure again.
      run({ type: "set_element_phases", ids: ["new", "stays", "old-wall"], phaseCreated: "phase-new" });
      expect(read(run({ type: "set_element_phases", ids: ["goes"], phaseCreated: "phase-new", phaseDemolished: null })).totalKgCo2e).toBe(22_680);
    });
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

  it("estimates A1-A3 embodied carbon incrementally from the edit spine, separates biogenic/Module D, and names uncovered groups", () => {
    const { run, now } = runner({ modelId: "carbon-2295", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
    run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    run({
      type: "save_catalog_entry",
      entry: { type: "material", id: "project.conc", name: "Concrete 30MPa", color: "#999999", densityKgPerM3: 2400 },
    });
    run({
      type: "save_catalog_entry",
      entry: { type: "material", id: "project.wood", name: "CLT Timber", color: "#b88a55", densityKgPerM3: 500 },
    });
    run({
      type: "save_catalog_entry",
      entry: { type: "material", id: "project.nodensity", name: "Mystery Finish", color: "#cccccc" },
    });
    run({
      type: "save_catalog_entry",
      entry: {
        type: "material_layer_set",
        id: "project.ls_wall",
        name: "CLT Wall",
        layers: [
          { materialId: "project.wood", thicknessMm: 100, function: "structure" },
          { materialId: "project.nodensity", thicknessMm: 20, function: "air_gap" }, // air_gap skipped!
        ],
      },
    });
    // 10m x 10m x 0.2m concrete slab -> 20 m³ * 2400 kg/m³ = 48,000 kg -> * 0.15 = 7,200 kgCO2e
    const mRect = (wM: number, dM: number) => [
      { x: 0, y: 0 },
      { x: wM * 1000, y: 0 },
      { x: wM * 1000, y: dM * 1000 },
      { x: 0, y: dM * 1000 },
    ];
    run({
      type: "create_element",
      elementId: "slab-conc",
      kind: "slab",
      levelId: "L1",
      placement: { kind: "area", outline: mRect(10, 10) },
      size: { thicknessMm: 200 },
      values: { "struct.occupancy": "residential", "material.id": "project.conc" },
    });
    // 10m x 3m wall with 100mm CLT layer -> 3 m³ * 500 kg/m³ = 1,500 kg -> * 0.40 = 600 kgCO2e; biogenic = -2,100; modD = -300
    run({
      type: "create_element",
      elementId: "wall-clt",
      kind: "wall",
      levelId: "L1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 10_000, y: 0 } },
      size: { thicknessMm: 120, heightMm: 3000 },
      values: { "material.layer_set": "project.ls_wall" },
    });
    // Unassigned slab -> reported honestly in notEstimated, never 0!
    run({
      type: "create_element",
      elementId: "slab-unassigned",
      kind: "slab",
      levelId: "L1",
      placement: { kind: "area", outline: mRect(5, 5) },
      size: { thicknessMm: 200 },
      values: { "struct.occupancy": "residential" },
    });
    // Element with material missing density -> reported in notEstimated for per-kg factor
    run({
      type: "create_element",
      elementId: "slab-nodensity",
      kind: "slab",
      levelId: "L1",
      placement: { kind: "area", outline: mRect(2, 2) },
      size: { thicknessMm: 100 },
      values: { "material.id": "project.nodensity" },
    });

    const source: CarbonFactorSourceDef = {
      id: "test-a1a3",
      name: "Test A1-A3",
      version: "1.0",
      illustrative: true,
      factors: () => [
        { id: "f-conc", materialId: "project.conc", declaredUnit: "kg", kgCo2ePerUnit: 0.15, source: "Test EPD", sourceVersion: "2026" },
        { id: "f-wood", materialId: "project.wood", declaredUnit: "kg", kgCo2ePerUnit: 0.4, biogenicKgCo2ePerUnit: -1.4, moduleDKgCo2ePerUnit: -0.2, source: "Test EPD", sourceVersion: "2026" },
        { id: "f-nodens", materialId: "project.nodensity", declaredUnit: "kg", kgCo2ePerUnit: 0.5, source: "Test EPD", sourceVersion: "2026" },
      ],
    };

    const m0 = now();
    expect(designMetricsCarbon(m0, undefined)).toMatchObject({ state: "not_bound" });
    const c0 = designMetricsCarbon(m0, source);
    if (c0.state !== "estimated") throw new Error("expected carbon estimate");
    // 7,200 + 600 = 7,800 kgCO2e; biogenic (-2,100) and Module D (-300) NOT netted into A1-A3!
    expect(c0.totalKgCo2e).toBe(7_800);
    expect(c0.biogenicKgCo2e).toBe(-2_100);
    expect(c0.moduleDKgCo2e).toBe(-300);
    expect(c0.coverage).toBe("partial");
    expect(c0.notEstimated.map((u) => u.what)).toEqual(expect.arrayContaining(["Mystery Finish", "slab (no material)"]));

    // Edit ONE slab: grows from 10x10 (100 m²) to 10x15 (150 m²) -> +3,600 kgCO2e without a full rebuild!
    const workBefore = materialQuantitiesWork();
    const m1 = run({
      type: "set_element_placement",
      elementId: "slab-conc",
      placement: { kind: "area", levelId: "L1", offsetMm: 0, outline: mRect(10, 15) },
    });
    const c1 = designMetricsCarbon(m1, source);
    const workAfter = materialQuantitiesWork();
    expect(workAfter.builds).toBe(workBefore.builds);
    expect(workAfter.elementsMeasured - workBefore.elementsMeasured).toBeLessThanOrEqual(2);
    if (c1.state !== "estimated") throw new Error("expected carbon estimate");
    expect(c1.totalKgCo2e).toBe(11_400);

    // Like-for-like carbon delta
    const delta = designMetricsChange({ ...designMetrics(m0), carbon: c0 }, { ...designMetrics(m1), carbon: c1 });
    expect(delta.carbon).toEqual({ kgCo2e: 3_600 });

    // Different factor source -> carbon delta withheld
    const otherSource: CarbonFactorSourceDef = { ...source, version: "2.0" };
    const c1Other = designMetricsCarbon(m1, otherSource);
    expect(designMetricsChange({ ...designMetrics(m0), carbon: c0 }, { ...designMetrics(m1), carbon: c1Other }).carbon).toHaveProperty("withheld");

    // Undo back -> exact original total
    const m2 = run({
      type: "set_element_placement",
      elementId: "slab-conc",
      placement: { kind: "area", levelId: "L1", offsetMm: 0, outline: mRect(10, 10) },
    });
    const c2 = designMetricsCarbon(m2, source);
    if (c2.state !== "estimated") throw new Error("expected carbon estimate");
    expect(c2.totalKgCo2e).toBe(c0.totalKgCo2e);
  });

  it("tracks recorded energy run freshness: current on unrelated edits, stale on watched envelope edits, current again when reverted", () => {
    const { run, now } = runner({ modelId: "energy-2295", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
    run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    run({
      type: "create_element",
      elementId: "w-ext",
      kind: "wall",
      levelId: "L1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 8000, y: 0 } },
      size: { thicknessMm: 200, heightMm: 3000 },
    });
    run({
      type: "create_sheet",
      sheetId: "sheet-1",
      number: "A-101",
      name: "PLAN",
      discipline: "architecture",
      group: "Architectural",
      sortOrder: 1,
      titleBlock: "ansi_b_mutinybim",
    });

    // No energy run yet
    expect(designMetricsEnergy(now())).toMatchObject({ state: "none" });

    // Save an energy simulation result watching walls & openings
    run({
      type: "save_analysis_result",
      subjectId: "L1",
      analysis: "energy.annual",
      source: "simulation",
      engine: "EnergyPlus",
      engineVersion: "26.1",
      ranAt: "2026-12-20T12:00:00.000Z",
      watchedIds: ["w-ext"],
      watchedKinds: ["wall", "opening", "space"],
      values: [
        { key: "building", mode: "annual", quantity: "site_eui", value: 142.5, unit: "kWh/m2" },
        { key: "building", mode: "annual", quantity: "annual_energy", value: 85_000, unit: "kWh" },
      ],
    });

    const fresh = designMetricsEnergy(now());
    expect(fresh).toMatchObject({
      state: "recorded",
      freshness: "current",
      engine: "EnergyPlus",
      siteEui: { value: 142.5, unit: "kWh/m2" },
      annualEnergy: { value: 85_000, unit: "kWh" },
    });

    // Unrelated annotation/text-note edit on a sheet leaves energy indicator current!
    run({
      type: "create_text_note",
      itemId: "note-1",
      ownerId: "sheet-1",
      at: { x: 20, y: 20 },
      width: 100,
      textSize: 2.5,
      paragraphs: [{ runs: [{ text: "Unrelated note" }] }],
    });
    expect(designMetricsEnergy(now())).toMatchObject({ state: "recorded", freshness: "current" });

    // Editing a watched envelope wall marks energy indicator Stale immediately!
    const wallBefore = now().elements["w-ext"]!;
    const origPlacement = (wallBefore as unknown as { placement: object }).placement;
    run({
      type: "set_element_placement",
      elementId: "w-ext",
      placement: { ...origPlacement, end: { x: 10_000, y: 0 } },
    });
    expect(designMetricsEnergy(now())).toMatchObject({ state: "recorded", freshness: "stale" });

    // Reverting the wall back restores Current!
    run({
      type: "set_element_placement",
      elementId: "w-ext",
      placement: origPlacement,
    });
    expect(designMetricsEnergy(now())).toMatchObject({ state: "recorded", freshness: "current" });
  });

  it("reconstructs a saved version's metrics in O(|changedIds|) via designMetricsAtHistory without rebuilding", () => {
    const { run, now } = runner(massing());
    const saved = now();
    const savedMetrics = designMetrics(saved);
    const editedRaw = run({
      type: "set_element_placement",
      elementId: "res-2",
      placement: { kind: "area", levelId: "L2", offsetMm: 0, outline: rect(0, 0, 100, 70) },
    });
    const edited: ModelState = { ...editedRaw, revision: (saved.revision + 1) as Revision };
    // Warm current metrics
    const currentMetrics = designMetrics(edited);
    const beforeWork = designMetricsWork();
    const reconstructed = designMetricsAtHistory(edited, {
      revision: saved.revision,
      changedIds: ["res-2"],
      before: { "res-2": saved.elements["res-2"] ?? null },
    });
    const afterWork = designMetricsWork();
    expect(afterWork.builds).toBe(beforeWork.builds);
    expect(reconstructed.metrics.grossArea).toEqual(savedMetrics.grossArea);
    expect(reconstructed.metrics.counts).toEqual(savedMetrics.counts);
    const ch = designMetricsChange(reconstructed.metrics, currentMetrics);
    if ("withheld" in ch.grossArea) throw new Error("expected area change");
    expect(sf(ch.grossArea.total)).toBe(2_000);
  });
});
