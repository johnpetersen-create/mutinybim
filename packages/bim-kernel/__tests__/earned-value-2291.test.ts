/**
 * @jest-environment node
 *
 * #2291 later step 2: Earned value (BAC, PV, EV, SV, SPI) from priced
 * installed quantities using one party's private price book in memory.
 * No money is ever stored in the model, and unpriced elements are reported
 * transparently rather than fabricated as $0.
 */
import {
  CostAccessError,
  DEFAULT_SETTINGS,
  asRevision,
  commandSchema,
  earnedValue,
  executeCommand,
  withUpgradePolicy,
  type BimElement,
  type CostSourceDef,
  type ModelState,
} from "../src";

function run(model: ModelState, raw: Record<string, unknown>): ModelState {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(raw)));
  if (!res.ok) throw new Error(`Command ${String(raw.type)} failed: ${res.error.message}`);
  return res.model;
}

function makeWallRateBook(partyId = "gc-1", visibility: CostSourceDef["visibility"] = { kind: "party_only" }): CostSourceDef {
  return {
    id: "gc-walls",
    party: { kind: "gc", id: partyId, label: "General Contractor" },
    basis: "internal_unit_rates",
    currency: "USD",
    effectiveDate: "2027-01-01",
    visibility,
    rates: () => [
      {
        classId: "arch.wall",
        measure: "qto.length",
        per: "m",
        unitRate: { minor: 10000, currency: "USD" }, // $100.00 / m
        description: "Wall framing ($100/m)",
        provenance: { ownedBy: { party: partyId }, source: "gc-walls", date: "2027-01-01" },
      },
    ],
  };
}

function buildEarnedValueModel(): ModelState {
  let m: ModelState = { modelId: "ev-2291", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  const mkWall = (elementId: string, y: number, lenMm: number) => ({
    type: "create_element",
    elementId,
    kind: "wall",
    levelId: "lvl-1",
    placement: { kind: "line", start: { x: 0, y }, end: { x: lenMm, y } },
    size: { thicknessMm: 200, heightMm: 3000 },
  });
  // Stage 1 (due done by 2027-01-15): 6 m wall (installed) + 2 m wall (not installed) -> 75% by length/value, 50% by count!
  m = run(m, mkWall("w-s1-6m", 0, 6000));
  m = run(m, mkWall("w-s1-2m", 3000, 2000));
  // Stage 2 (50% through on 2027-01-20: Jan 10 to Jan 30): 4 m wall (installed Jan 18) + 4 m wall (installed Jan 25, AFTER on!) + 1 unpriced column
  m = run(m, mkWall("w-s2-4m-a", 6000, 4000));
  m = run(m, mkWall("w-s2-4m-b", 9000, 4000));
  m = run(m, { type: "create_element", elementId: "col-unpriced", kind: "column", levelId: "lvl-1", placement: { kind: "point", position: { x: 8000, y: 6000 } }, size: { widthMm: 300, depthMm: 300, heightMm: 3000 } });
  // Stage 3 (future: Feb 1 to Feb 20): 5 m wall (not started)
  m = run(m, mkWall("w-s3-5m", 12000, 5000));
  // Unstaged installed wall (in no stage, should appear in unstagedInstalled, never silently in stage EV).
  m = run(m, mkWall("w-unstaged", 15000, 3000));

  m = run(m, { type: "add_construction_stage", stageId: "st-1", name: "Stage 1", order: 1, plannedStart: "2027-01-01", plannedFinish: "2027-01-15" });
  m = run(m, { type: "add_construction_stage", stageId: "st-2", name: "Stage 2", order: 2, plannedStart: "2027-01-10", plannedFinish: "2027-01-30" });
  m = run(m, { type: "add_construction_stage", stageId: "st-3", name: "Stage 3", order: 3, plannedStart: "2027-02-01", plannedFinish: "2027-02-20" });
  m = run(m, { type: "set_construction_stage", elementIds: ["w-s1-6m", "w-s1-2m"], stageId: "st-1" });
  m = run(m, { type: "set_construction_stage", elementIds: ["w-s2-4m-a", "w-s2-4m-b", "col-unpriced"], stageId: "st-2" });
  m = run(m, { type: "set_construction_stage", elementIds: ["w-s3-5m"], stageId: "st-3" });

  m = run(m, { type: "set_install_status", elementIds: ["w-s1-6m"], status: "installed", on: "2027-01-10", by: "Crew A" });
  m = run(m, { type: "set_install_status", elementIds: ["w-s1-6m"], status: "inspected", on: "2027-01-12", by: "Inspector" });
  m = run(m, { type: "set_install_status", elementIds: ["w-s2-4m-a"], status: "installed", on: "2027-01-18", by: "Crew B" });
  m = run(m, { type: "set_install_status", elementIds: ["w-s2-4m-b"], status: "installed", on: "2027-01-25", by: "Crew B" });
  m = run(m, { type: "set_install_status", elementIds: ["w-unstaged"], status: "installed", on: "2027-01-14", by: "Crew C" });
  return m;
}

describe("earnedValue from priced installed quantities (#2291)", () => {
  it("prices the elapsed days before rounding the displayed percentage", () => {
    const book = makeWallRateBook();
    const report = earnedValue(buildEarnedValueModel(), book.id, "gc-1", { on: "2027-01-02", sources: [book], stageIds: ["st-1"] });
    // One of fourteen days on an $800 stage. Pricing the rounded 7.1% would give $56.80.
    expect(report.stages[0]?.plannedPercent).toBe(7.1);
    expect(report.stages[0]?.pv?.minor).toBe(5714);
    expect(report.totals.pv?.minor).toBe(5714);
  });

  it("computes exact BAC, PV, EV, SV, SPI by priced installed quantity (not element count) and reports unpriced work transparently", () => {
    const model = buildEarnedValueModel();
    const book = makeWallRateBook();
    const beforeJson = JSON.stringify(model);

    const report = earnedValue(model, book.id, "gc-1", { on: "2027-01-20", sources: [book] });

    // Pure read: model untouched and carries zero money.
    expect(JSON.stringify(model)).toBe(beforeJson);
    expect(beforeJson).not.toContain("gc-walls");

    const s1 = report.stages.find((s) => s.stageId === "st-1")!;
    // Stage 1: 8 m total ($800 BAC), 100% planned ($800 PV), 6 m installed ($600 EV) -> SV = -$200, SPI = 0.75, 75% earned!
    expect(s1.plannedPercent).toBe(100);
    expect(s1.bac).toEqual({ minor: 80000, currency: "USD" });
    expect(s1.pv).toEqual({ minor: 80000, currency: "USD" });
    expect(s1.ev).toEqual({ minor: 60000, currency: "USD" });
    expect(s1.sv).toEqual({ minor: -20000, currency: "USD" });
    expect(s1.spi).toBe(0.75);
    expect(s1.percentEarned).toBe(75);
    expect(s1.coverage.status).toBe("complete");

    const s2 = report.stages.find((s) => s.stageId === "st-2")!;
    // Stage 2: 8 m walls ($800 BAC) + 1 unpriced column; 50% planned ($400 PV); only 4 m installed by Jan 20 ($400 EV; Jan 25 wall NOT counted!)
    expect(s2.plannedPercent).toBe(50);
    expect(s2.bac).toEqual({ minor: 80000, currency: "USD" });
    expect(s2.pv).toEqual({ minor: 40000, currency: "USD" });
    expect(s2.ev).toEqual({ minor: 40000, currency: "USD" });
    expect(s2.sv).toEqual({ minor: 0, currency: "USD" });
    expect(s2.spi).toBe(1);
    expect(s2.percentEarned).toBe(50);
    expect(s2.coverage.status).toBe("partial");
    expect(s2.noRate).toHaveLength(1);
    expect(s2.noRate[0]?.stageId).toBe("st-2");

    const s3 = report.stages.find((s) => s.stageId === "st-3")!;
    // Stage 3: future -> 0% planned ($0 PV), $0 EV, SV = $0, SPI = null (no divide-by-zero!)
    expect(s3.plannedPercent).toBe(0);
    expect(s3.bac).toEqual({ minor: 50000, currency: "USD" });
    expect(s3.pv).toEqual({ minor: 0, currency: "USD" });
    expect(s3.ev).toEqual({ minor: 0, currency: "USD" });
    expect(s3.sv).toEqual({ minor: 0, currency: "USD" });
    expect(s3.spi).toBeNull();

    // Overall totals: BAC $2100, PV $1200, EV $1000, SV -$200, SPI = 1000/1200 = 0.833.
    expect(report.totals.bac).toEqual({ minor: 210000, currency: "USD" });
    expect(report.totals.pv).toEqual({ minor: 120000, currency: "USD" });
    expect(report.totals.ev).toEqual({ minor: 100000, currency: "USD" });
    expect(report.totals.sv).toEqual({ minor: -20000, currency: "USD" });
    expect(report.totals.spi).toBe(0.833);
    expect(report.totals.coverage.status).toBe("partial");
    expect(report.totals.undatedStages).toEqual([]);
    expect(report.unstagedInstalled).toEqual(["w-unstaged"]);
    expect(report.problems).toEqual([]);

    // Moving valuation date to 2027-01-26 counts the Jan 25 wall in Stage 2 EV ($800 EV vs $640 PV -> ahead of schedule, SPI = 1.25!).
    const later = earnedValue(model, book.id, "gc-1", { on: "2027-01-26", stageIds: ["st-2"], sources: [book] });
    expect(later.stages).toHaveLength(1);
    expect(later.stages[0]!.plannedPercent).toBe(80);
    expect(later.stages[0]!.pv).toEqual({ minor: 64000, currency: "USD" });
    expect(later.stages[0]!.ev).toEqual({ minor: 80000, currency: "USD" });
    expect(later.stages[0]!.sv).toEqual({ minor: 16000, currency: "USD" });
    expect(later.stages[0]!.spi).toBe(1.25);
    expect(later.unstagedInstalled).toEqual([]);
  });

  it("handles undated stages and unreadable install records honestly without fabricating values", () => {
    let model = buildEarnedValueModel();
    model = run(model, { type: "add_construction_stage", stageId: "st-undated", name: "Undated work", order: 4 });
    model = run(model, { type: "set_construction_stage", elementIds: ["w-unstaged"], stageId: "st-undated" });
    // Corrupt one wall's installStatus record.
    model = {
      ...model,
      elements: {
        ...model.elements,
        "w-s1-2m": { ...model.elements["w-s1-2m"]!, installStatus: { installed: { on: "bad-date" } } } as unknown as BimElement,
      },
    };
    const book = makeWallRateBook();
    const report = earnedValue(model, book.id, "gc-1", { on: "2027-01-20", sources: [book] });
    const undated = report.stages.find((s) => s.stageId === "st-undated")!;
    expect(undated.plannedPercent).toBeNull();
    expect(undated.pv).toBeNull();
    expect(undated.sv).toBeNull();
    expect(undated.spi).toBeNull();
    expect(undated.ev).toEqual({ minor: 30000, currency: "USD" });
    // Overall PV/SV/SPI stays null because an active stage with elements is undated!
    expect(report.totals.undatedStages).toEqual(["st-undated"]);
    expect(report.totals.pv).toBeNull();
    expect(report.totals.sv).toBeNull();
    expect(report.totals.spi).toBeNull();
    // Unreadable record named in problems, not counted as installed.
    expect(report.problems).toEqual([{ elementId: "w-s1-2m", message: expect.stringMatching(/date/) }]);
  });

  it("enforces party privacy on private price books and rejects bad dates or unknown stages", () => {
    const model = buildEarnedValueModel();
    const book = makeWallRateBook("gc-1", { kind: "party_only" });
    expect(() => earnedValue(model, book.id, "other-party", { on: "2027-01-20", sources: [book] })).toThrow(CostAccessError);
    expect(() => earnedValue(model, book.id, "gc-1", { on: "not-a-date", sources: [book] })).toThrow(/YYYY-MM-DD/);
    expect(() => earnedValue(model, book.id, "gc-1", { on: "2027-01-20", stageIds: ["no-such-stage"], sources: [book] })).toThrow(/no construction stage/i);
  });
});
