/**
 * @jest-environment node
 *
 * Showcase S-536: note leaders that follow what they point at. The sheet prints with every leader resolved; deleting
 * a followed line marks the leader in the working view and stops the sheet from printing until it is repaired.
 */
import { annotationReferencePrintRefusal, buildSheetSceneFor, documentIndex, executeCommand, resolveReference, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { LEADER_FOLLOWS_ITEMS as I, LEADER_FOLLOWS_SHEET } from "../src/seed/showcase-leader-follows";

const scene = (m: ModelState) => buildSheetSceneFor(m, LEADER_FOLLOWS_SHEET, { projectName: "Sample" });
const m0 = createShowcaseDemoModel("showcase-s536");
const note = (m: ModelState, id: string) => (documentIndex(m).itemsByOwner.get(ownerOf(id)) ?? []).find((i) => i.id === id);
const ownerOf = (id: string) => (id === I.splitNote ? "view-s536-split" : id === I.movedNote ? "view-s536-moved" : "view-s536-detached");
const del = (m: ModelState, itemId: string): ModelState => {
  const out = executeCommand(m, { type: "delete_drawing_item", itemId });
  if (!out.ok) throw new Error(JSON.stringify(out.error));
  return out.model;
};

describe("Showcase S-536", () => {
  it("two leaders follow a line's end and one was detached on purpose", () => {
    expect(note(m0, I.splitNote)?.note?.leader).toMatchObject({ ref: { elementId: I.splitSecond, anchor: "end" } });
    expect(note(m0, I.movedNote)?.note?.leader).toMatchObject({ ref: { elementId: I.movedLine, anchor: "end" } });
    expect(note(m0, I.detachedNote)?.note?.leader?.ref).toBeUndefined();
    const view = m0.elements["view-s536-split"];
    if (view?.kind !== "view") throw new Error("no view");
    expect(resolveReference(m0, view, { elementId: I.splitSecond, anchor: "end" })).toMatchObject({ state: "ok", at: { x: 1200, y: 0 } });
    const moved = m0.elements["view-s536-moved"];
    if (moved?.kind !== "view") throw new Error("no view");
    expect(resolveReference(m0, moved, { elementId: I.movedLine, anchor: "end" })).toMatchObject({ state: "ok", at: { x: 900, y: 150 } });
    expect(note(m0, I.movedNote)?.note?.leader?.to).toEqual({ x: 900, y: 0 });
  });

  it("is allowed to print while every target is there", () => {
    expect(m0.elements[LEADER_FOLLOWS_SHEET]).toMatchObject({ number: "S-536" });
    expect(scene(m0).annotationRefProblems).toBeUndefined();
    expect(annotationReferencePrintRefusal(scene(m0).annotationRefProblems)).toBeNull();
  });

  it("deleting a followed line blocks printing; deleting the detached one's line does not", () => {
    expect(annotationReferencePrintRefusal(scene(del(m0, I.movedLine)).annotationRefProblems)).toMatch(/Repair the reference/);
    expect(scene(del(m0, I.detachedLine)).annotationRefProblems).toBeUndefined();
  });
});
