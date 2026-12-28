/**
 * @jest-environment node
 *
 * Showcase sheet G-986 (#2286): an inspection checklist for Level 1's
 * dampers. The live checklist schedule prints the same dampers the
 * checklist read gives, a box per check, and it is drawn from the model each
 * time: an edit changes the print and undo restores it exactly.
 */
import {
  CHECKLIST_BOX, buildSheetSceneFor, checklist, planCommit, sceneToSvg, withUpgradePolicy,
  type Changeset, type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { INSPECTION_CHECKLIST_SHEET, INSPECTION_CHECKLIST_TEMPLATE, INSPECTION_CHECKLIST_VIEW } from "../src/seed/showcase-inspection-checklist";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-inspection-checklist");
}, 300_000);

const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, INSPECTION_CHECKLIST_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const words = (m: ModelState) => buildSheetSceneFor(m, INSPECTION_CHECKLIST_SHEET, { projectName: "Showcase" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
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
