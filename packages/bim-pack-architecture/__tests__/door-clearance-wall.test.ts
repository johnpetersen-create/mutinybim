// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DOOR_CLEARANCE_RULES } from "../src";

beforeAll(() => installFirstPartyAddOns());

function fixture({ x = 2050, level = "L1", exterior = false, across = false, cut = false } = {}) {
  const m = twoLevels("wall-at-door");
  const wall = (id: string, levelId: string, x0: number, y0: number, x1: number, y1: number) =>
    m.ok({ type: "create_element", elementId: id, kind: "wall", levelId, size: { thicknessMm: 120, heightMm: 2800 },
      placement: { kind: "line", start: { x: x0, y: y0 }, end: { x: x1, y: y1 } } });
  wall("host", "L1", 0, 0, 4000, 0);
  m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "host", mark: "D", s: 2000, side: 1,
    size: { widthMm: 900, heightMm: 2100 }, values: { "architecture.is_external": exterior } });
  if (across) wall("other", level, 0, -600, 4000, -600);
  else wall("other", level, x, 0, x, 2400);
  if (cut) m.ok({ type: "create_hosted", elementId: "cut", kind: "opening", openingType: "opening", hostId: "other", mark: "Passage", s: 2000, side: 1,
    size: { widthMm: 1200, heightMm: 2300 }, values: { "opening.sill_mm": 0 } });
  return m;
}

const options = { config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" as const }, onlyRules: DOOR_CLEARANCE_RULES };

function check(args?: Parameters<typeof fixture>[0]) {
  const m = fixture(args);
  const engine = new LintEngine();
  engine.build(m.head);
  return engine.check(options);
}

it("identifies the wall dividing the opening and its door once, excluding the host", () => {
  expect(check()).toMatchObject([{ rule: "architecture.door_clearance", elementIds: ["door", "other"] }]);
});

it("uses the exterior finding when a wall blocks the landing", () => {
  expect(check({ exterior: true, across: true })).toMatchObject([{ rule: "architecture.exterior_door_landing", elementIds: ["door", "other"] }]);
});

it("respects a passage cut through the other wall", () => {
  expect(check({ across: true, cut: true })).toEqual([]);
});

it("catches a wall projecting 9.5 mm past a jamb but ignores contact or the next floor", () => {
  // The right jamb is at 2450 mm. The wall extends 60 mm from its centerline.
  expect(check({ x: 2500.5 })).toMatchObject([{ rule: "architecture.door_clearance", elementIds: ["door", "other"] }]);
  expect(check({ x: 2510 })).toEqual([]);
  expect(check({ level: "L2" })).toEqual([]);
});

it.each([
  ["a future passage", "phase-later", undefined],
  ["a demolished passage", "phase-existing", "phase-new"],
  ["a passage removed later", "phase-new", "phase-later"],
] as const)("does not let %s clear the door while the wall still blocks it", (_, phaseCreated, phaseDemolished) => {
  const m = fixture({ across: true, cut: true });
  m.ok({ type: "create_phase", phaseId: "phase-later", name: "Later" });
  m.ok({ type: "set_element_phases", ids: ["cut"], phaseCreated, ...(phaseDemolished ? { phaseDemolished } : {}) });
  const engine = new LintEngine();
  engine.build(m.head);
  expect(engine.check(options)).toMatchObject([{ rule: "architecture.door_clearance", elementIds: ["door", "other"] }]);
});

it("ignores a wall removed before the door is installed", () => {
  const m = fixture({ across: true });
  m.ok({ type: "set_element_phases", ids: ["other"], phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
  const engine = new LintEngine();
  engine.build(m.head);
  expect(engine.check(options)).toEqual([]);
});

it("rechecks a passage as it is cut and filled in again", () => {
  const m = fixture({ across: true, exterior: true });
  const engine = new LintEngine();
  engine.build(m.head);
  const blocked = [{ rule: "architecture.exterior_door_landing", elementIds: ["door", "other"] }];
  expect(engine.check(options)).toMatchObject(blocked);
  m.ok({ type: "create_hosted", elementId: "cut", kind: "opening", openingType: "opening", hostId: "other", mark: "Passage", s: 2000, side: 1,
    size: { widthMm: 1200, heightMm: 2300 }, values: { "opening.sill_mm": 0 } });
  engine.advance(m.head, ["cut"]);
  expect(engine.check(options)).toEqual([]);
  m.ok({ type: "delete_elements", ids: ["cut"], policy: "refuse" });
  engine.advance(m.head, ["cut"]);
  expect(engine.check(options)).toMatchObject(blocked);
});

it("accepts a passage cut in time for a new door and reports only once when it closes", () => {
  const m = fixture({ across: true, cut: true });
  m.ok({ type: "create_phase", phaseId: "phase-later", name: "Later" });
  m.ok({ type: "set_element_phases", ids: ["other"], phaseCreated: "phase-existing" });
  const engine = new LintEngine();
  engine.build(m.head);
  expect(engine.check(options)).toEqual([]);
  m.ok({ type: "delete_elements", ids: ["cut"], policy: "refuse" });
  engine.advance(m.head, ["cut"]);
  expect(engine.check(options)).toMatchObject([{ rule: "architecture.door_clearance", elementIds: ["door", "other"] }]);
});

it.each([
  ["bows away from the landing", -600, 0.5, false],
  ["bows into the landing from outside the index box", -1900, -0.65, true],
] as const)("uses the wall path when it %s", (_, y, bulge, blocked) => {
  const m = fixture({ across: true });
  m.ok({ type: "set_element_placement", elementId: "other", placement: { kind: "path", levelId: "L1", start: { x: 0, y },
    segments: [{ kind: "arc", to: { x: 4000, y }, bulge }], offsetMm: 0, lateral: "center" } });
  const engine = new LintEngine();
  engine.build(m.head);
  expect(engine.check(options)).toMatchObject(blocked ? [{ rule: "architecture.door_clearance", elementIds: ["door", "other"] }] : []);
});

it("reports uncertain clearance where a curved wall has a hosted cut", () => {
  const m = fixture({ across: true, cut: true, exterior: true });
  m.ok({ type: "set_element_placement", elementId: "other", placement: { kind: "path", levelId: "L1", start: { x: 0, y: -600 },
    segments: [{ kind: "arc", to: { x: 4000, y: -600 }, bulge: 0.05 }], offsetMm: 0, lateral: "center" } });
  const engine = new LintEngine();
  engine.build(m.head);
  expect(engine.check(options)).toMatchObject([{ severity: "warning", elementIds: ["door", "other"],
    message: expect.stringContaining("manual check"), fix: { hint: expect.stringContaining("unverified") } }]);
});
