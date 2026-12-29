/** @jest-environment node */
import { builtinCalcRegistry, PERMITZIP_DESIGN_CRITERIA } from "@permitzip/bim-calc";
import { asElementId, GLOBAL_PARTITION, withUpgradePolicy, type DeterminationElement, type ModelState } from "@permitzip/bim-kernel";
import { activePackSet, PACK_READ_POINT, WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-kernel/packs";
import { referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { compareRacewayCosts } from "../src";

function fixture(lengthMm = 5000): ModelState {
  const b = referenceDistribution();
  withUpgradePolicy(() => true, () => b.ok({
    type: "route_run", domain: "conduit", levelId: "lvl-1", system: { id: "power", kind: "power", name: "Power" },
    size: { shape: "conduit", conduitType: "emt", tradeSizeMm: 12.7 }, idPrefix: "trial", elevationMm: 2500,
    points: [{ x: 0, y: 0 }, { x: lengthMm, y: 0 }],
  }));
  const nec: DeterminationElement = {
    id: asElementId("nec"), kind: "determination", version: 1, authoredRev: {}, partition: GLOBAL_PARTITION,
    determination: { subject: { kind: "model" }, key: "code_of_record.electrical", value: "NEC", edition: "2023",
      status: "recorded", reasoning: "Fixture", decidedBy: "Test", confidence: "high", inputs: [] },
  };
  return { ...b.head, elements: { ...b.head.elements, nec } };
}
const ids = ["A", "B", "C", "D"];
const group = (names: string[], size: string, metric: number) => ({
  segmentIds: ["trial-s1"], metric, circuits: names.map(id => ({ id, size })),
});
const bundled = { id: "bundled", hardwareMinor: 400, laborMinor: 500, groups: [group(ids, "12", 27)] };
const upsized = { ...bundled, id: "upsized", groups: [group(ids, "10", 27)] };
const split = { id: "split", hardwareMinor: 600, laborMinor: 900, groups: [group(["A", "B"], "12", 16), group(["C", "D"], "12", 16)] };
const study = {
  currency: "USD", rateSource: "Test only", wastePct: 10,
  ambientC: 40, terminalC: 60, maxDropPct: 3,
  circuits: ids.map(id => ({ id, loadA: 12, breakerA: 20, volts: 120, powerFactor: 1 })),
  wire: [
    { size: "12", materialMinorPerM: 100, laborMinorPerM: 50 },
    { size: "10", materialMinorPerM: 200, laborMinorPerM: 60 },
  ],
  emt: [
    { metric: 16, materialMinorPerM: 200, laborMinorPerM: 100 },
    { metric: 27, materialMinorPerM: 400, laborMinorPerM: 150 },
  ],
  alternatives: [bundled, upsized, split],
};
function run(overrides: object = {}, model = fixture()) {
  const report = compareRacewayCosts(model, { ...study, ...overrides });
  if ("refused" in report) throw new Error(report.refused);
  return report;
}

it("excludes #12 at 70% even though it fits, prices full-size grounds and applies waste only to materials", () => {
  const report = run();
  expect(report.winner).toBe("split");
  const [bad, large, two] = report.alternatives;
  expect(bad).toMatchObject({ total: null, groups: [{ lengthM: 5, fill: "within_limit", currentCarrying: 8 }] });
  expect(bad!.groups[0]!.circuits[0]!.allowableA).toBeCloseTo(19.11);
  expect(large!.total).toEqual({ minor: 20650, currency: "USD" });
  // 60 m of wire plus 10 m of EMT. Material 66*100 + 11*200, labor 60*50 + 10*100, fixed 1500.
  expect(two!.total).toEqual({ minor: 14300, currency: "USD" });
  expect(two!.groups[0]!.circuits[0]).toMatchObject({ adjustment: 0.8, allowableA: 20 });
  expect(run({ alternatives: [upsized, { ...split, laborMinor: 8000 }] }).winner).toBe("upsized");
});

it("rejects excessive fill and excessive drop even for the least expensive option", () => {
  const narrow = { ...upsized, groups: [group(ids, "10", 16)] };
  const result = run({ alternatives: [narrow, split] });
  expect(result.alternatives[0]).toMatchObject({ total: null, groups: [{ fill: "over_limit" }] });
  const long = run({}, fixture(200000));
  expect(long.winner).toBeNull();
  expect(long.alternatives[2]!.issues.join()).toMatch(/voltage drop/);
});

it("never awards incomplete pricing, vanishing circuits or unmeasured paths", () => {
  const choices = [
    { ...split, id: "no fixed rate", laborMinor: undefined },
    { ...split, id: "missing", groups: split.groups.slice(0, 1) },
    { ...split, id: "overlap", groups: [...split.groups, ...split.groups] },
    { ...upsized, id: "absent", groups: [{ ...upsized.groups[0], segmentIds: ["none"] }] },
    { ...upsized, id: "duplicate", groups: [{ ...upsized.groups[0], segmentIds: ["trial-s1", "trial-s1"] }] },
    upsized,
  ];
  const result = run({ alternatives: choices, wire: [{ size: "10", materialMinorPerM: 2 }, study.wire[0]] });
  expect(result.winner).toBeNull();
  expect(result.alternatives.every(a => a.total === null && a.issues.length)).toBe(true);
  expect(run({ emt: [study.emt[1]] }).winner).toBe("upsized");
});

it("requires complete reads and recorded NEC, and gives the same result through the registered read", () => {
  const model = fixture();
  const read = activePackSet().items(PACK_READ_POINT).find(r => r.id === "electrical.raceway_cost")!;
  expect(read.run(model, study, WHOLE_MODEL_READ_SCOPE)).toEqual(run({}, model));
  expect(read.run(model, study, { complete: false, holdsAll: k => k === "run_segment" })).toHaveProperty("refused");
  expect(compareRacewayCosts(referenceDistribution().head, study)).toHaveProperty("refused");
});

it.each([
  { currency: "usd" }, { alternatives: [split, split] }, { circuits: [...study.circuits, ...study.circuits] },
  { emt: [{ metric: 16, currency: "EUR" }] }, { wire: [{ size: "10", materialMinorPerM: -10 }] },
  { wire: [{ size: "12", materialMinorPerM: Number.MAX_SAFE_INTEGER, laborMinorPerM: 1 }] },
  { wire: [...study.wire, ...study.wire] }, { ambientC: Number.NaN },
])("refuses ambiguous, invalid and overflowing input %#", overrides => {
  expect(compareRacewayCosts(fixture(), { ...study, ...overrides })).toHaveProperty("refused");
});

it("preserves half-cent ties when pricing three wires and ranks the actual cheaper option", () => {
  // Each #10 circuit costs 3 × 1.005 m × 100 = 301.5 cents, rounded to 302 per line.
  // Truncating that to 301 reverses the ranking against a 1206 cent fixed quote.
  const result = run({
    wastePct: 0,
    wire: [{ size: "10", materialMinorPerM: 100, laborMinorPerM: 0 }, { size: "12", materialMinorPerM: 0, laborMinorPerM: 0 }],
    emt: [16, 27].map(metric => ({ metric, materialMinorPerM: 0, laborMinorPerM: 0 })),
    alternatives: [{ ...upsized, hardwareMinor: 0, laborMinor: 0 }, { ...split, hardwareMinor: 1206, laborMinor: 0 }],
  }, fixture(1005));
  expect(result.winner).toBe("split");
  expect(result.alternatives[0]?.total?.minor).toBe(1208);
});

it("refuses a voltage that overflows the percentage drop without throwing", () => {
  expect(compareRacewayCosts(fixture(), { ...study, circuits: study.circuits.map(c => ({ ...c, volts: Number.MIN_VALUE })) })).toHaveProperty("refused");
});

it("keeps the cheaper split at exactly 3% voltage drop but excludes it a millimetre later", () => {
  // NEC Ch. 9 Table 9, #12 copper in steel at unity PF: 2 ohms per 1000 ft.
  // At 75 ft one-way, 2 x 12 A x 2 x 75/1000 = 3.6 V out of 120 V.
  const edge = run({}, fixture(22860));
  const pair = edge.alternatives.find(a => a.id === "split");
  expect(pair?.groups[0]?.circuits[0]?.dropPct).toBeCloseTo(3, 12);
  expect(edge.winner).toBe("split");
  expect(pair?.issues).toEqual([]);
  expect(pair?.total?.minor).toBe(60022);

  const beyond = run({}, fixture(22861));
  const over = beyond.alternatives.find(a => a.id === "split");
  expect(over?.groups[0]?.circuits[0]?.dropPct).toBeGreaterThan(3);
  expect(over?.issues.join()).toMatch(/voltage drop/);
  expect(over?.total).toBeNull();
  expect(beyond.winner).toBe("upsized");
});

it.each([
  { volts: 120, loadA: 12, target: 3 },
  { volts: 277, loadA: 12, target: 360 / 277 },
  { volts: 120, loadA: 1.2e-9, target: 3e-10 },
])("applies the same inclusive $target% limit to pricing, warnings and conductor selection", ({ volts, loadA, target }) => {
  const registry = builtinCalcRegistry();
  const criteria = {
    ...PERMITZIP_DESIGN_CRITERIA,
    electrical: { ...PERMITZIP_DESIGN_CRITERIA.electrical, branchVoltageDropPct: target },
  };
  // Same #12 copper, 75 ft, unity PF case as above. Scaling the load and
  // limit together must still detect an extra millimetre.
  for (const mm of [22860, 22861]) {
    const over = mm > 22860;
    const report = run({ circuits: study.circuits.map(c => ({ ...c, volts, loadA })), maxDropPct: target }, fixture(mm));
    expect(report.winner).toBe(over ? "upsized" : "split");
    const common = { system: "1ph_2w", voltage_v: volts, length_ft: mm / 304.8, power_factor: 1 };
    const check = registry.run({ calc: "nec.voltage_drop", necEdition: "2023", criteria, inputs: { ...common, size: "12", load_a: loadA } });
    if (!check.ok) throw new Error(check.reason);
    expect(check.run.issues.some(issue => issue.severity === "warning")).toBe(over);
    const sizing = registry.run({ calc: "nec.size_circuit", necEdition: "2023", criteria, inputs: { ...common, circuit: "branch", noncontinuous_load_a: loadA, ocpd_a: 20 } });
    if (!sizing.ok) throw new Error(sizing.reason);
    expect(sizing.run.values.find(v => v.key === "conductor")?.value).toBe(over ? "#10" : "#12");
  }
});
