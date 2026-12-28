/**
 * @jest-environment node
 *
 * annotation-leader-unresolved: a note leader that follows an element or drawing item (Phase 5B-2). When the target is
 * deleted or the view can't place it, the working view draws the arrow where it last pointed with a mark, and the sheet
 * can't be printed or issued; this check names each note so the person can repair, detach or delete it.
 */
import { type ModelState } from "@permitzip/bim-kernel";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { commit } from "../../bim-kernel/__tests__/c7c-fixtures";
import { config, engineFor } from "./fixtures";

const P = (x: number, y = 0) => ({ x, y });

function followed(): ModelState {
  let m = createDemoModel();
  m = commit(m, { type: "create_view", viewId: "det", name: "Detail", viewType: "detail", props: { scale: 8 }, crop: { min: P(-3000, -3000), max: P(6000, 3000) } });
  m = commit(m, { type: "add_drawing_item", itemId: "A", ownerId: "det", shape: "line", points: [P(0), P(1000)] });
  return commit(m, {
    type: "create_text_note", itemId: "N", ownerId: "det", at: P(2000, 1500), width: 40,
    paragraphs: [{ runs: [{ text: "SEAL" }] }], leaders: [{ to: P(1000), ref: { elementId: "A", anchor: "end" } }],
  });
}

const found = (m: ModelState) => engineFor(m).check({ config: config({ ruleset: "documents" }) }).filter((f) => f.rule === "annotation-leader-unresolved");

describe("annotation-leader-unresolved", () => {
  it("near miss: a leader whose target is there raises nothing", () => {
    expect(found(followed())).toEqual([]);
  });

  it("fires once for the note whose target was deleted, and names the target and the consequence", () => {
    const m = commit(followed(), { type: "delete_drawing_item", itemId: "A" });
    const f = found(m);
    expect(f).toHaveLength(1);
    expect(f[0]?.severity).toBe("error");
    expect(f[0]?.elementIds).toEqual(expect.arrayContaining(["N", "det", "A"]));
    expect(f[0]?.message).toMatch(/can't be printed or issued/);
  });

  it("clears once the leader is detached on purpose", () => {
    let m = commit(followed(), { type: "delete_drawing_item", itemId: "A" });
    m = commit(m, { type: "detach_drawing_item_references", itemIds: ["N"] });
    expect(found(m)).toEqual([]);
  });

  it("keeps a deleted dimension anchor separate from an unresolved note leader", () => {
    let m = followed();
    m = commit(m, { type: "add_drawing_item", itemId: "B", ownerId: "det", shape: "line", points: [P(1500), P(4000)] });
    m = commit(m, { type: "add_drawing_item", itemId: "D", ownerId: "det", shape: "dimension", points: [P(1000), P(1500)], dim: { kind: "aligned", refs: [{ elementId: "A", anchor: "end" }, { elementId: "B", anchor: "start" }], offsetMm: 10 } });
    m = commit(m, { type: "delete_drawing_item", itemId: "B" });
    expect(found(m)).toEqual([]);
  });
});
