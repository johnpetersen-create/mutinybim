/**
 * @jest-environment node
 *
 * Showcase sheets G-986 and G-967 (#2286): an inspection checklist for
 * Level 1's dampers, and one narrowed to a construction stage and two grid
 * locations. The live checklist schedule prints the same dampers the
 * checklist read gives, a box per check, and it is drawn from the model each
 * time: an edit changes the print and undo restores it exactly.
 */
import {
  CHECKLIST_BOX, buildSheetSceneFor, checklist, checklistRollup, executeCommand, planCommit, sceneToSvg, sheetDependsOn, sheetProof, withUpgradePolicy,
  type Changeset, type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { CHECKLIST_ROLLUP_SHEET_ID } from "@permitzip/bim-kernel/calc-sheets";
import { createShowcaseDemoModel } from "../src/seed";
import {
  CHECKLIST_ROLLUP_BLOCK, CHECKLIST_ROLLUP_ON, CHECKLIST_ROLLUP_SHEET, CHECKLIST_ROLLUP_TEMPLATE,
  INSPECTION_CHECKLIST_SHEET, INSPECTION_CHECKLIST_TEMPLATE, INSPECTION_CHECKLIST_VIEW,
  STAGE_GRID_CHECKLIST_SHEET, STAGE_GRID_CHECKLIST_TEMPLATE, STAGE_GRID_CHECKLIST_VIEW,
} from "../src/seed/showcase-inspection-checklist";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-inspection-checklist");
}, 300_000);

const print = (m: ModelState, sheet = INSPECTION_CHECKLIST_SHEET) => sceneToSvg(buildSheetSceneFor(m, sheet, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const words = (m: ModelState, sheet = INSPECTION_CHECKLIST_SHEET) => buildSheetSceneFor(m, sheet, { projectName: "Showcase" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
const actor = { id: "g986-test", name: "Checklist test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `g986-${command.type}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

describe("Showcase G-986: inspection checklist from the model", () => {
  it("is one sheet with one live schedule that stores the template, not rows", () => {
    expect(model.elements[INSPECTION_CHECKLIST_SHEET]).toMatchObject({ kind: "sheet", number: "G-986" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-986")).toHaveLength(1);
    const view = model.elements[INSPECTION_CHECKLIST_VIEW];
    expect(view?.kind === "view" && view.props?.scheduleV2?.source.kind).toBe("classes");
  });

  it("reads Level 1's dampers, one row per damper per check, with room and sheet", () => {
    const list = checklist(model.elements, INSPECTION_CHECKLIST_TEMPLATE);
    expect(list.elements.map((e) => e.tag).sort()).toEqual(["FD-1", "P-VD1", "P-VD2", "P-VD3", "P-VD4", "P-VD5", "P-VD6", "VD-1", "VD-203"]);
    expect(list.rows).toHaveLength(9 * 4);
    const fd1 = list.elements.find((e) => e.tag === "FD-1")!;
    expect(fd1.room?.label).toMatch(/RECEPTION/);
    // The mechanical plan first, not the architectural one.
    expect(fd1.sheet?.number).toMatch(/^M-/);
    expect(list.problems).toEqual([]);
  });

  it("prints the dampers with a box per check", () => {
    const w = words(model);
    expect(w).toEqual(expect.arrayContaining(["FD-1", "VD-203", "INITIALS /", "DATE"]));
    expect(w.filter((t) => t === CHECKLIST_BOX)).toHaveLength(9 * 4);
    expect(print(model)).toContain("LEVEL 1 ABOVE-CEILING CHECKLIST — DAMPERS");
  });

  it("draws from the model each time: an edit changes the print and undo restores it exactly", () => {
    const before = print(model);
    const roomId = checklist(model.elements, INSPECTION_CHECKLIST_TEMPLATE).elements.find((e) => e.tag === "FD-1")!.room!.id;
    // The room FD-1 stands in is deleted: its row now says it is in no room.
    const { model: edited, changeset } = commit(model, { type: "delete_elements", ids: [roomId], policy: "disconnect" });
    const after = print(edited);
    expect(after).not.toBe(before);
    expect(after).not.toContain("RECEPTION");
    const row = checklist(edited.elements, INSPECTION_CHECKLIST_TEMPLATE).elements.find((e) => e.tag === "FD-1")!;
    expect(row.room).toBeNull();
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored)).toBe(before);
  });
});

describe("Showcase G-967: a checklist by construction stage and grid location", () => {
  const read = (m: ModelState) => checklist(m.elements, STAGE_GRID_CHECKLIST_TEMPLATE);

  it("is one sheet with one live schedule that stores the stage id and the crossings, not rows", () => {
    expect(model.elements[STAGE_GRID_CHECKLIST_SHEET]).toMatchObject({ kind: "sheet", number: "G-967" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-967")).toHaveLength(1);
    const view = model.elements[STAGE_GRID_CHECKLIST_VIEW];
    const def = view?.kind === "view" ? view.props?.scheduleV2 : undefined;
    expect(def?.filters).toEqual(expect.arrayContaining([
      { path: "construction_stage_id", op: "in", value: ["stage-campus-b-mep"] },
      { path: "grid_location", op: "in", value: ["D3/DC", "D3/DD"] },
    ]));
  });

  it("reads Building B's units in the MEP stage at D3/DC and D3/DD, with their grid location", () => {
    const list = read(model);
    expect(list.elements.map((e) => [e.tag, e.grid])).toEqual(expect.arrayContaining([["CRAH-2", "D3/DC"], ["CRAH-3", "D3/DC"], ["CDU-1", "D3/DD"], ["CDU-2", "D3/DD"], ["CH-1", "D3/DD"]]));
    expect(list.elements).toHaveLength(5);
    expect(new Set(list.elements.map((e) => e.stage?.id))).toEqual(new Set(["stage-campus-b-mep"]));
    expect(list.problems).toEqual([]);
    const w = words(model, STAGE_GRID_CHECKLIST_SHEET);
    expect(w).toEqual(expect.arrayContaining(["CRAH-2", "CH-1", "D3/DC", "D3/DD", "GRID"]));
    expect(w.filter((t) => t === CHECKLIST_BOX)).toHaveLength(5 * 4);
  });

  it("prints every equipment type in full in both unit systems", () => {
    const metric = executeCommand(model, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" });
    if (!metric.ok) throw new Error(metric.error.message);
    for (const head of [model, metric.model]) {
      const proof = sheetProof(head, STAGE_GRID_CHECKLIST_SHEET, { projectName: "MutinyBIM Showcase" });
      expect(proof.findings.filter(f => f.kind === "value_mismatch")).toEqual([]);
      expect(proof.counts.viewport_overhang).toBe(0);
    }
  });

  it("follows a move to another bay, and undo restores the print exactly", () => {
    const before = print(model, STAGE_GRID_CHECKLIST_SHEET);
    // CRAH-2 moves 20 ft east, nearer D4: it leaves the D3 walk.
    const { model: moved, changeset } = commit(model, { type: "move_elements", ids: ["dc-crah-2"], delta: { x: 20 * 304.8, y: 0 } });
    expect(read(moved).elements.map((e) => e.tag)).not.toContain("CRAH-2");
    expect(words(moved, STAGE_GRID_CHECKLIST_SHEET)).not.toContain("CRAH-2");
    expect(print(moved, STAGE_GRID_CHECKLIST_SHEET)).not.toBe(before);
    const { model: restored } = commit(moved, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored, STAGE_GRID_CHECKLIST_SHEET)).toBe(before);
  });
});

describe("Showcase G-968: inspection checklist rollup by level and construction stage", () => {
  it("stores only the template and cutoff day, and prints cleanly with zero sheetProof findings", () => {
    expect(model.elements[CHECKLIST_ROLLUP_SHEET]).toMatchObject({ kind: "sheet", number: "G-968" });
    const block = model.elements[CHECKLIST_ROLLUP_BLOCK];
    if (block?.kind !== "drawing_item" || block.shape !== "field_block") throw new Error("G-968 has no live block");
    expect(block.block?.calc?.template).toBe(CHECKLIST_ROLLUP_SHEET_ID);
    expect(block.block?.calc?.options?.on).toBe(CHECKLIST_ROLLUP_ON);

    const rollup = checklistRollup(model.elements, CHECKLIST_ROLLUP_TEMPLATE, { on: CHECKLIST_ROLLUP_ON });
    expect(rollup.overall.elements).toBeGreaterThan(0);
    expect(rollup.overall.installed).toBeGreaterThan(0);
    expect(rollup.overall.inspected).toBeGreaterThan(0);
    expect(rollup.byLevel.length).toBeGreaterThanOrEqual(1);
    expect(rollup.byStage).toHaveLength(2);
    expect(rollup.problems).toEqual([]);

    const svg = print(model, CHECKLIST_ROLLUP_SHEET);
    expect(svg).toContain(`CHECKLIST ROLLUP AS OF ${CHECKLIST_ROLLUP_ON} (LIVE)`);
    expect(svg).toContain("BY LEVEL");
    expect(svg).toContain("BY CONSTRUCTION STAGE");
    expect(svg).not.toMatch(/NaN|undefined/i);
    expect(sheetProof(model, CHECKLIST_ROLLUP_SHEET, { projectName: "MutinyBIM Showcase" }).findings).toEqual([]);
  });

  it("redraws when an element is recorded installed, and undo restores the identical print", () => {
    const before = print(model, CHECKLIST_ROLLUP_SHEET);
    const list = checklist(model.elements, CHECKLIST_ROLLUP_TEMPLATE);
    const target = list.elements.find((e) => e.installStatus === "not_started")?.elementId;
    expect(target).toBeDefined();
    expect(sheetDependsOn(model, CHECKLIST_ROLLUP_SHEET)(target!, model.elements[target!])).toBe(true);

    const { model: edited, changeset } = commit(model, { type: "set_install_status", elementIds: [target!], status: "installed", on: "2026-12-18", by: "QC test" } as Command);
    expect(checklistRollup(edited.elements, CHECKLIST_ROLLUP_TEMPLATE, { on: CHECKLIST_ROLLUP_ON }).overall.installed)
      .toBe(checklistRollup(model.elements, CHECKLIST_ROLLUP_TEMPLATE, { on: CHECKLIST_ROLLUP_ON }).overall.installed + 1);
    expect(print(edited, CHECKLIST_ROLLUP_SHEET)).not.toBe(before);

    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored, CHECKLIST_ROLLUP_SHEET)).toBe(before);
  });
});
