/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_LINT_CONFIG, LintEngine, activeLintRules } from "@permitzip/bim-lint";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinFormTemplate, elementsOfKind, evaluateFormSchedule, fieldText, measureElement, takeoffElementLines, withUpgradePolicy } from "@permitzip/bim-kernel";
import { deriveCircuitGraphics } from "../src/annotation/circuit-graphics";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import {
  branchWireSettingsCommand, branchWireSettingsSchema, DEFAULT_BRANCH_WIRE_SETTINGS,
  readBranchWireSettings, reviewBranchWires,
} from "../src/circuiting/wire-settings";

beforeAll(() => { installFirstPartyAddOns(); });

const defaults = DEFAULT_BRANCH_WIRE_SETTINGS;
function sample(ratingA = 20, lengthFt = 100, load = 180) {
  const b = new Building();
  b.place("panel", "panel208", { panel_name: "P" });
  b.place("outlet", "receptacle", { voltage: 120, load_va: load });
  b.ok({ type: "create_service_link", linkId: "branch", sourceId: "panel", positions: [1],
    members: [{ elementId: "outlet" }], electrical: { ratingA, lengthFt } });
  b.ok({ type: "create_service_link", linkId: "spare", sourceId: "panel", positions: [3],
    members: [], electrical: { ratingA: 20 } });
  return b;
}
function save(b: Building, id: string, size: string, dropPct = 3) {
  withUpgradePolicy(() => true, () => b.ok(branchWireSettingsCommand(b.head.elements, { copper: { ...defaults.copper, 20: size }, dropPct }, {
    id, decidedBy: "Designer", decidedAt: "2026-01-01T12:30:00Z", reasoning: "Project standard",
  })));
}
function size(b: Building) {
  return fieldText(b.head.elements, "branch", "wire", { rules: "nec-2020" });
}

test.each([[15, "14"], [20, "12"], [30, "10"]] as const)("default %i A on copper", (amps, gauge) => {
  const b = sample(amps);
  expect(size(b)).toBe(`2#${gauge}, #${gauge} G`);
  expect(reviewBranchWires(b.head)).toMatchObject([{ baseline: gauge, actual: gauge }]);
});

test("invalid copper settings and drop targets cannot be recorded", () => {
  for (const copper of [{ 20: "14" }, { 30: "12" }, { 15: "16" }, { 15: "#8" }]) {
    expect(branchWireSettingsSchema.safeParse({ ...defaults, copper: { ...defaults.copper, ...copper } }).success).toBe(false);
  }
  for (const dropPct of [0, -1, 11, NaN]) expect(branchWireSettingsSchema.safeParse({ ...defaults, dropPct }).success).toBe(false);
});

test("a superseding decision changes the schedule and quantities together without rewriting links", () => {
  const b = sample();
  const old = b.head;
  save(b, "first", "10");
  expect(size(b)).toBe("2#10, #10 G");
  expect(measureElement(b.head.elements, b.head.elements.branch!)?.sizeGroup).toBe("#10 CU");
  save(b, "second", "8");
  expect(size(b)).toBe("2#8, #8 G");
  expect(readBranchWireSettings(old.elements)).toEqual(defaults);
  expect(b.head.elements.branch).toEqual(old.elements.branch);
});

test("check connected VA at one-way length, never assume full breaker load or auto-upsize", () => {
  const b = sample(20, 100, 180);
  expect(reviewBranchWires(b.head)[0]?.dropPct).toBeCloseTo(0.494, 3);
  save(b, "strict", "12", 0.4);
  expect(reviewBranchWires(b.head)[0]?.issues.join()).toContain("exceeds");
  expect(size(b)).toBe("2#12, #12 G");
  const heavy = sample(20, 100, 1440);
  expect(reviewBranchWires(heavy.head)[0]?.dropPct).toBeCloseTo(3.95, 2);
  expect(reviewBranchWires(heavy.head)[0]?.issues.join()).toContain("exceeds");
});

test("explicit conductors are preserved and a larger or smaller size gets a review", () => {
  const b = sample();
  b.ok({ type: "edit_service_link", linkId: "branch", electrical: { conductors: {
    material: "cu", sets: 1, phaseSize: "8", groundSize: "8", neutralSize: "8",
  } } });
  expect(reviewBranchWires(b.head)[0]?.issues.join()).toContain("Larger");
  save(b, "minimum", "6");
  expect(reviewBranchWires(b.head)[0]?.issues.join()).toContain("Below");
  expect(size(b)).toBe("2#8, #8 G");
});

test("a project minimum follows the current breaker and leaves the adjacent unwired spare blank", () => {
  const b = sample();
  save(b, "upsize", "10");
  const rows = () => evaluateFormSchedule(b.head, {
    kind: "panel", elementId: "panel", template: builtinFormTemplate("panel"), rules: "nec-2023",
  }).grid.rows;
  expect(rows()[0]?.slice(3, 7)).toEqual(["2#10, #10 G", "CU", "20", "1"]);
  expect(rows()[1]?.slice(3, 7)).toEqual(["", "", "20", "1"]);
  expect(measureElement(b.head.elements, b.el("spare"))?.sizeGroup).toBeNull();
  withUpgradePolicy(() => true, () => b.ok({ type: "edit_service_link", linkId: "branch",
    design: { electrical: { ratingA: 15, lengthFt: 50 } } }));
  expect(rows()[0]?.slice(3, 7)).toEqual(["2#14, #14 G", "CU", "15", "1"]);
  expect(measureElement(b.head.elements, b.el("branch"))?.sizeGroup).toBe("#14 CU");
  expect(reviewBranchWires(b.head)).toMatchObject([{ linkId: "branch", ratingA: 15, actual: "14" }]);
});

function findings(b: Building) {
  const engine = new LintEngine(activeLintRules().filter(r => r.id === "branch-wire-review"));
  engine.build(b.head, []);
  return engine.check({ config: DEFAULT_LINT_CONFIG });
}

test("the 120 V review and warning allow exactly 3% but flag another millimeter of run", () => {
  // Solve the two-wire copper drop for 415 VA on #12 (6530 circular mils).
  const feet = 3 * 6530 * 120 * 120 / (200 * 12.9 * 415);
  const exact = sample(20, feet, 415);
  const row = reviewBranchWires(exact.head)[0];
  expect(row?.dropPct).toBeCloseTo(3, 12);
  expect(row?.issues).toEqual([]);
  expect(findings(exact)).toHaveLength(0);
  const over = sample(20, feet + 1 / 304.8, 415);
  expect(reviewBranchWires(over.head)[0]?.issues.join()).toContain("exceeds");
  expect(findings(over)).toMatchObject([{ message: expect.stringMatching(/3[.]0000[1-9]\d*% \(target 3%\)/) }]);
});

test("a tiny positive voltage drop target still flags a real excess", () => {
  const b = sample(20, 1e-8, 415);
  save(b, "small", "12", 1e-12);
  expect(reviewBranchWires(b.head)[0]?.issues.join()).toContain("exceeds");
  expect(findings(b)).toMatchObject([{ message: expect.not.stringContaining("estimate 0.00%") }]);
});

test("native checks warn on changed project rules and long runs without creating spare warnings", () => {
  const b = sample();
  expect(findings(b)).toHaveLength(0);
  save(b, "tight", "12", 0.4);
  expect(findings(b)).toMatchObject([{ rule: "branch-wire-review", severity: "warning", elementIds: ["branch"], message: expect.stringContaining("0.49%") }]);
  b.ok({ type: "edit_service_link", linkId: "branch", electrical: { conductors: {
    material: "cu", sets: 1, phaseSize: "8", groundSize: "8", neutralSize: "8",
  } } });
  expect(findings(b)).toMatchObject([{ elementIds: ["branch"], message: expect.stringContaining("#8 Cu") }]);
});

test("a warm takeoff follows the first wire decision, its replacement and undo", () => {
  const b = sample();
  const group = () => takeoffElementLines(b.head.elements, "branch").find(line => line.measure.key === "qto.conductor_length")?.sizeGroup;
  expect(group()).toBe("#12 CU");
  save(b, "first", "10");
  expect(group()).toBe("#10 CU");
  save(b, "second", "8");
  expect(group()).toBe("#8 CU");
  withUpgradePolicy(() => true, () => b.ok({ type: "undo", revision: b.head.revision }));
  expect(group()).toBe("#10 CU");
});

test.each(["#12", "12 AWG"])("the equivalent explicit size %s is not a departure", phaseSize => {
  const b = sample();
  b.ok({ type: "edit_service_link", linkId: "branch", electrical: { conductors: {
    material: "cu", sets: 1, phaseSize, groundSize: "12", neutralSize: "12",
  } } });
  expect(reviewBranchWires(b.head)).toMatchObject([{ actual: "12", issues: [] }]);
  expect(size(b)).toBe("2#12, #12 G");
  expect(measureElement(b.head.elements, b.el("branch"))?.sizeGroup).toBe("#12 CU");
  expect(b.el("branch")).toMatchObject({ electrical: { conductors: { phaseSize } } });
});

test("the electrical adapter's current breaker and run drive takeoff and plan labels", () => {
  const b = sample();
  withUpgradePolicy(() => true, () => b.ok({ type: "edit_service_link", linkId: "branch",
    design: { electrical: { ratingA: 15, lengthFt: 50 } } }));
  save(b, "first", "10");
  expect(size(b)).toBe("2#14, #14 G");
  const takeoff = measureElement(b.head.elements, b.el("branch"));
  expect(takeoff?.sizeGroup).toBe("#14 CU");
  expect(takeoff?.values["qto.length"]).toBeCloseTo(15.24);
  b.ok({ type: "create_view", viewId: "v", name: "Power", viewType: "floor_plan",
    crop: { min: { x: -12000, y: -8000 }, max: { x: 12000, y: 12000 } },
    props: { level: "Level 1", scale: 48, discipline: "electrical", circuitGraphics: { style: "chamfered" } } });
  const v = b.el("v");
  if (v.kind !== "view") throw new Error("missing view");
  const shown = new Map(elementsOfKind(b.head.elements, "part").map(p => [p.id, p]));
  const label = () => deriveCircuitGraphics(b.head, v, shown, 48).find(g => g.homeRun?.memberId === "outlet")?.homeRun?.label;
  expect(label()).toBeDefined();
  expect(label()).not.toContain("#10");
  withUpgradePolicy(() => true, () => b.ok({ type: "edit_service_link", linkId: "branch",
    design: { electrical: { ratingA: 20, lengthFt: 50 } } }));
  expect(label()).toContain("#10 CU");
});
