/**
 * @jest-environment node
 *
 * Showcase sheet A-1130 (#2289): the design studio's layout constraints, as an assistant reads them before it
 * suggests a layout. The table is a live form schedule: an edit changes the print and undo restores it exactly.
 */
import {
  buildSheetSceneFor, evaluateFormSchedule, planCommit, sceneToSvg, sheetProof, withUpgradePolicy,
  type Changeset, type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { ROOM_CONSTRAINTS_FORM_KIND, roomConstraints } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import {
  ROOM_CONSTRAINTS_SHEET, ROOM_CONSTRAINTS_SPACE, ROOM_CONSTRAINTS_TABLE,
  ROOM_CONSTRAINTS_WASHROOM_SPACE, ROOM_CONSTRAINTS_WASHROOM_TABLE,
} from "../src/seed/showcase-room-constraints";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-room-constraints");
}, 300_000);

const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, ROOM_CONSTRAINTS_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const rows = (m: ModelState, viewId = ROOM_CONSTRAINTS_TABLE) => {
  const view = m.elements[viewId];
  if (view?.kind !== "view" || !view.props?.formSchedule) throw new Error(`no A-1130 table ${viewId}`);
  return evaluateFormSchedule(m, view.props.formSchedule).grid.rows;
};
const actor = { id: "a1130-test", name: "Room constraints test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `a1130-${command.type}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

describe("Showcase A-1130: room constraints for a layout", () => {
  it("is one sheet with a plan and a live table bound to 104", () => {
    expect(model.elements[ROOM_CONSTRAINTS_SHEET]).toMatchObject({ kind: "sheet", number: "A-1130" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "A-1130")).toHaveLength(1);
    const view = model.elements[ROOM_CONSTRAINTS_TABLE];
    // Live: the view stores the room and the template, never rows.
    expect(view?.kind === "view" && view.props?.formSchedule).toMatchObject({ kind: ROOM_CONSTRAINTS_FORM_KIND, elementId: ROOM_CONSTRAINTS_SPACE });
    const washView = model.elements[ROOM_CONSTRAINTS_WASHROOM_TABLE];
    expect(washView?.kind === "view" && washView.props?.formSchedule).toMatchObject({ kind: ROOM_CONSTRAINTS_FORM_KIND, elementId: ROOM_CONSTRAINTS_WASHROOM_SPACE });
  });

  it("reads 102 Restroom's door, high windows, fixtures and keep-clear zones live on A-1130", () => {
    const r = roomConstraints(model, { spaceId: ROOM_CONSTRAINTS_WASHROOM_SPACE });
    expect(r.doors.length).toBeGreaterThanOrEqual(1);
    expect(r.windows.map((w) => w.mark)).toEqual(expect.arrayContaining(["W101", "W102"]));
    expect(r.obstructions.some((o) => o.id === "wc-101")).toBe(true);
    expect(r.obstructions.some((o) => o.id === "lav-101")).toBe(true);
    const washTable = rows(model, ROOM_CONSTRAINTS_WASHROOM_TABLE).map((row) => row.join(" | "));
    expect(washTable.some((line) => line.startsWith("WINDOW | W101"))).toBe(true);
    expect(washTable.some((line) => line.startsWith("KEEP CLEAR | "))).toBe(true);
  });

  it("reads 104's doors, windows, keep-clear zones and what stands on its floor", () => {
    const r = roomConstraints(model, { spaceId: ROOM_CONSTRAINTS_SPACE });
    expect(r.doors.map((d) => [d.mark, d.swing])).toEqual([["D104", "in"], ["D106", "out"]]);
    expect(r.windows.map((w) => w.mark)).toEqual(["W103", "W104"]);
    expect(r.keepOut.filter((k) => k.source !== "part_clearance").map((k) => k.label)).toEqual(["D104 swing", "D104 clear path", "D106 clear path"]);
    expect(r.keepOut.find((k) => k.label === "D106 clear path")?.standing).toEqual(["tbl-studio-4"]);
    expect(r.obstructions.filter((o) => o.kind === "column")).toHaveLength(5);
    // Grade surfaces on Level 1 have no body this read takes: listed, never dropped, so nothing is called complete.
    expect(r.unread.length).toBeGreaterThan(0);
    expect(r.complete).toBe(false);
    // The apron and legs sit under the same 2438 × 914 mm work surface.
    const tableBody = r.obstructions.find(o => o.id === "tbl-studio-1");
    expect(tableBody?.outlines.length).toBeGreaterThan(1);
    expect(tableBody?.insideMm2).toBe(2438 * 914);
    const standing = rows(model).filter(row => row[0] === "KEEP CLEAR").map(row => row[3]);
    expect(standing).not.toContain("clear");
    expect(standing).toContain("not checked");
    const table = rows(model).map((row) => row.join(" | "));
    expect(table).toEqual(expect.arrayContaining(["DOOR | D104 | 3'-6\" wide, swings in | ", "KEEP CLEAR | D106 clear path | clear path in | tbl-studio-4"]));
  });

  it("draws from the model each time: a cabinet in D104's swing is named, and undo restores the print exactly", () => {
    const before = print(model);
    const swing = roomConstraints(model, { spaceId: ROOM_CONSTRAINTS_SPACE }).keepOut.find((k) => k.label === "D104 swing")!;
    const c = swing.outline.reduce((s, p) => ({ x: s.x + p.x / swing.outline.length, y: s.y + p.y / swing.outline.length }), { x: 0, y: 0 });
    const { model: edited, changeset } = commit(model, {
      type: "create_element", elementId: "case-a1130-test", levelId: "L1", kind: "component", category: "casework",
      placement: { kind: "point", position: c }, label: "Test cabinet", size: { widthMm: 300, depthMm: 300, heightMm: 900 },
    });
    expect(rows(edited).map((row) => row.join(" | "))).toContain("KEEP CLEAR | D104 swing | leaf swing | Test cabinet");
    const after = print(edited);
    expect(after).not.toBe(before);
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored)).toBe(before);
  });

  it.each(["imperial", "metric"] as const)("keeps A-1130 legible in %s units", (units) => {
    expect(sheetProof(showcaseInUnits(model, units), ROOM_CONSTRAINTS_SHEET, { projectName: "MutinyBIM Showcase" }).findings).toEqual([]);
  });
});
