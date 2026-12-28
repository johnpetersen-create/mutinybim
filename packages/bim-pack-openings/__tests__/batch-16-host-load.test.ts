/** @jest-environment node */
// Batch 16: the add-on's opt-in host load. Its Showcase sheet's commands run in a pack set holding the add-on, and its
// script entry points each have a reference entry whose worked example runs. All values are made up.
import { runPackLint } from "@permitzip/bim-pack";
import { bindModelPacks, unbindModelPacks } from "@permitzip/bim-kernel/packs";
import { buildSheetSceneFor, scheduleV2Paper, type ModelState } from "@permitzip/bim-kernel";
import { DOOR_SCHEDULE, OPENINGS_SCRIPT_ENTRIES, OPENINGS_SHOWCASE_DOORS, OPENINGS_SHOWCASE_SHEET, openings, openingsShowcaseCommands } from "../src";
import { apply, emptyModel, level, openingsSet } from "./helpers/model";

const set = openingsSet();
const showcase = (): ModelState => {
  const base = apply(set, emptyModel("openings-b16-showcase"), [level]);
  return apply(set, base, openingsShowcaseCommands({ levelId: "L1", elements: base.elements }));
};
const el = (m: ModelState, id: string) => m.elements[id] as unknown as Record<string, unknown> & { values?: Record<string, unknown> };

describe("the Showcase sheet", () => {
  const m = showcase();

  it("adds sheet OP-101 with the door hardware schedule on it", () => {
    expect(el(m, "op-sheet")).toMatchObject({ kind: "sheet", number: OPENINGS_SHOWCASE_SHEET.number });
    expect(JSON.stringify(el(m, "op-sheet"))).toContain(OPENINGS_SHOWCASE_SHEET.name);
    expect(el(m, "op-view-door-hardware")).toMatchObject({ kind: "view", viewType: "schedule" });
    expect((el(m, "op-view-door-hardware").props as Record<string, unknown>).scheduleV2).toStrictEqual(DOOR_SCHEDULE.item.definition);
    expect(el(m, "op-vp-door-hardware")).toMatchObject({ kind: "viewport", sheetId: "op-sheet", viewId: "op-view-door-hardware" });
  });

  it("prints the model's hardware fields without an ambient add-on scope", () => {
    bindModelPacks(m.modelId, set);
    try {
      const paper = scheduleV2Paper(m, DOOR_SCHEDULE.item.definition);
      if (paper.kind !== "list") throw new Error("Expected a list schedule");
      expect(paper.table.evaluated.headings).toEqual(expect.arrayContaining(["HARDWARE SET", "EXIT"]));
      expect(paper.table.evaluated.rows.flat()).toContain("op-hw-stair");
      const sheet = buildSheetSceneFor(m, "op-sheet", { projectName: "Openings" });
      expect(JSON.stringify(sheet.primitives)).toContain("op-hw-stair");
    } finally {
      unbindModelPacks(m.modelId);
    }
  });

  it("adds the doors it names: three in one wall, and the plan-overlap door in its own", () => {
    const doors = Object.values(m.elements).filter((e) => e.kind === "opening") as unknown as { mark: string; hostId: string }[];
    expect(doors.map((d) => d.mark).sort()).toStrictEqual(Object.keys(OPENINGS_SHOWCASE_DOORS));
    expect(Object.fromEntries(doors.map((d) => [d.mark, d.hostId]))).toStrictEqual({ "OP-1": "op-wall", "OP-2": "op-wall", "OP-3": "op-wall", "OP-4": "op-wall-swing", "OP-5": "op-wall", "OP-6": "op-wall" });
  });

  it("OP-4 shows the plan-overlap warning for the cabinet in its swing, and not for the one past its hinge", () => {
    const overlap = runPackLint(m, set).filter((f) => f.rule === "openings.door_swing_plan_overlap");
    expect(overlap.map((f) => [f.severity, [...f.elementIds].sort()])).toStrictEqual([["warning", ["op-casework-in-swing", "op-door-4"]]]);
    expect(overlap[0]?.message).toContain("height not checked");
  });

  it("each door raises the findings the sheet is there to show", () => {
    const found = runPackLint(m, set).filter((f) => f.rule.startsWith("openings."));
    const rulesOf = (id: string) => [...new Set(found.filter((f) => f.elementIds.includes(id)).map((f) => f.rule))].sort();
    expect(rulesOf("op-door-1")).toContain("openings.lib_not_assignable");
    expect(rulesOf("op-door-1")).toContain("openings.lib_egress_review");
    expect(rulesOf("op-door-1")).not.toContain("openings.exit_clear_width");
    expect(rulesOf("op-door-2")).toContain("openings.lib_electrified_review");
    expect(rulesOf("op-door-3")).toContain("openings.lib_weathering_state_unrecorded");
    expect(rulesOf("op-door-3")).toContain("openings.lib_weathering_review");
  });

  it("a second copy with its own prefix and origin sits beside the first", () => {
    const two = apply(set, m, openingsShowcaseCommands({ levelId: "L1", origin: { x: 0, y: 6000 }, idPrefix: "op2", elements: m.elements }));
    expect(el(two, "op2-sheet")).toBeDefined();
    expect(el(two, "op-sheet")).toBeDefined();
  });
});

describe("script entry points", () => {
  const m = showcase();

  it("every entry point has one reference entry, and every entry names an entry point", () => {
    expect(OPENINGS_SCRIPT_ENTRIES.map((e) => e.name).sort()).toStrictEqual(Object.keys(openings).map((k) => `openings.${k}`).sort());
    for (const e of OPENINGS_SCRIPT_ENTRIES) {
      expect(e.summary.length).toBeGreaterThan(20);
      expect(e.signature.startsWith(e.name.slice("openings.".length) + "(")).toBe(true);
      expect(e.topics.length).toBeGreaterThan(0);
    }
  });

  // Batch 18: each worked example's returned value is asserted in batch-18-worked-examples.test.ts.

  it("checkDoor reads a door's library fields, and is null for anything else", () => {
    expect(openings.checkDoor(m, "op-door-3")?.results.find((r) => r.gate === "weathering_state_unrecorded")?.level).toBe("unknown");
    expect(openings.checkDoor(m, "op-wall")).toBeNull();
    expect(openings.checkDoor(m, "no-such-element")).toBeNull();
  });

  it("records finds a code in any table, read as the workbook reads codes", () => {
    expect(openings.records(" wt-hm-ext-normal ").map((h) => h.table)).toStrictEqual(["WEATHERING_SETS"]);
    expect(openings.records("NOT-A-CODE")).toStrictEqual([]);
  });
});
