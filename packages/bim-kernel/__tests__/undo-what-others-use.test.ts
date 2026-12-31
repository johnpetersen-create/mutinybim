/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// Undo is refused when something else still needs what it would take away, and only then.
import { organizationOf, validateModel } from "../src";
import { twoLevels } from "./a13a-fixtures";

const wall = (id: string, levelId: string) => ({ type: "create_element", elementId: id, kind: "wall", levelId, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
const level = { type: "create_level", levelId: "roof", name: "Roof", elevationMm: 9000 };
const phase = { type: "create_phase", phaseId: "ph-a", name: "Phase A", after: "phase-new" };
const assign = (id: string) => ({ type: "set_element_phases", ids: [id], phaseCreated: "ph-a" });
type Log = ReturnType<typeof twoLevels>;
const undo = (revision: number) => ({ type: "undo", revision });
/** Run one command and give its revision. */
const did = (m: Log, command: Parameters<Log["ok"]>[0]) => { m.ok(command); return m.head.revision; };

describe("a new level", () => {
  it("stays while a wall added since stands on it", () => {
    const m = twoLevels("undo-level"), made = did(m, level);
    m.ok(wall("w", "roof"));
    expect(m.refused(undo(made))).toMatch(/1 other element now uses what this change added/);
    expect(m.head.elements.roof).toBeDefined();
  });

  it("stays while a wall added since only runs up to it", () => {
    const m = twoLevels("undo-level-top"), made = did(m, level);
    m.ok(wall("w", "L1"));
    m.ok({ type: "set_element_placement", elementId: "w", placement: { kind: "line", levelId: "L1", startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, topLevelId: "roof", topOffsetMm: 0 } });
    expect(m.refused(undo(made))).toMatch(/1 other element now uses/);
  });

  it("goes when nothing uses it, and when what used it goes with it", () => {
    const m = twoLevels("undo-level-ok"), made = did(m, level);
    m.ok(wall("w", "L1"));
    m.ok(undo(made));
    expect(m.head.elements.roof).toBeUndefined();
    const both = did(m, { type: "batch_edits", commands: [level, wall("w2", "roof")] });
    m.ok(undo(both));
    expect([m.head.elements.roof, m.head.elements.w2]).toEqual([undefined, undefined]);
    expect(validateModel(m.head)).toEqual([]);
  });
});

describe("a new phase", () => {
  it("made and used in one save is undone in one step", () => {
    const m = twoLevels("undo-phase");
    m.ok(wall("w", "L1"));
    const made = did(m, { type: "batch_edits", commands: [phase, assign("w")] });
    m.ok(undo(made));
    expect(m.head.elements["ph-a"]).toBeUndefined();
    expect(m.head.elements.w).not.toHaveProperty("phaseCreated");
    expect(validateModel(m.head)).toEqual([]);
  });

  it("that every model has takes its own name back, whoever is in it", () => {
    const m = twoLevels("undo-phase-renamed");
    m.ok(wall("w", "L1"));
    m.ok({ type: "set_element_phases", ids: ["w"], phaseCreated: "phase-existing" });
    m.ok(undo(did(m, { type: "update_phase", phaseId: "phase-existing", name: "As found" })));
    expect(organizationOf(m.head).phases.map((p) => p.entry.name)).toContain("Existing");
    expect(m.head.elements.w).toMatchObject({ phaseCreated: "phase-existing" });
  });

  it("stays while another element put in it since still is", () => {
    const m = twoLevels("undo-phase-used");
    m.ok(wall("w", "L1"));
    m.ok(wall("other", "L1"));
    const made = did(m, { type: "batch_edits", commands: [phase, assign("w")] });
    m.ok(assign("other"));
    expect(m.refused(undo(made))).toMatch(/1 element or view now uses the group, phase or filter/);
  });
});
