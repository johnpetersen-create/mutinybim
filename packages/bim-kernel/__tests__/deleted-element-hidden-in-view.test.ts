/**
 * @jest-environment node
 *
 * A view that hides an element stops listing it once the element is deleted
 * (#1314). Before, the id stayed in `hiddenElementIds`, validation said
 * nothing, and a new element created later with the same id was hidden in
 * that view from the start.
 */
import { DEFAULT_SETTINGS, commandSchema, executeCommand, planCommit, validateModel, withUpgradePolicy, type Changeset, type Command, type ModelState, type ViewElement } from "../src";

const FT = 304.8;
const actor = { id: "avery", name: "Avery", kind: "human" as const };

function run(head: ModelState, c: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(head, c));
  if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
  return r.model;
}

let seq = 0;
function commit(head: ModelState, command: unknown, history: readonly Changeset[] = []): { model: ModelState; changeset: Changeset } {
  seq += 1;
  const d = withUpgradePolicy(() => true, () => planCommit(head, [], { idempotencyKey: `hidden-delete-${seq}`, baseRevision: head.revision, actor, command: commandSchema.parse(command) }, () => "2026-12-17T00:00:00.000Z", history));
  if (!d.ok) throw new Error(d.error.message);
  return { model: d.model, changeset: d.changeset };
}

const wall = (id: string, y: number): Command => ({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y }, end: { x: 20 * FT, y } } });
const hiddenIn = (model: ModelState, viewId: string) => (model.elements[viewId] as ViewElement).props?.hiddenElementIds;

/** Two plan views: v-a hides w-1 alone, v-b hides w-1 and w-2. */
function model(): ModelState {
  let head: ModelState = { modelId: "hidden", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  head = run(head, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  head = run(head, wall("w-1", 0));
  head = run(head, wall("w-2", 10 * FT));
  head = run(head, { type: "create_view", viewId: "v-a", name: "Level 1 A", viewType: "floor_plan", props: { level: "Level 1" } });
  head = run(head, { type: "create_view", viewId: "v-b", name: "Level 1 B", viewType: "floor_plan", props: { level: "Level 1" } });
  head = run(head, { type: "set_view_properties", viewId: "v-a", props: { hiddenElementIds: ["w-1"] } });
  head = run(head, { type: "set_view_properties", viewId: "v-b", props: { hiddenElementIds: ["w-1", "w-2"] } });
  return head;
}

describe("delete_elements and a view that hides the deleted element", () => {
  it.each(["refuse", "disconnect", "cascade"] as const)("drops the deleted id from every view's hidden list (policy %s)", (policy) => {
    const r = withUpgradePolicy(() => true, () => executeCommand(model(), { type: "delete_elements", ids: ["w-1"], policy }));
    if (!r.ok) throw new Error(r.error.message);
    expect(r.model.elements["w-1"]).toBeUndefined();
    expect(hiddenIn(r.model, "v-a")).toBeUndefined();
    expect(hiddenIn(r.model, "v-b")).toEqual(["w-2"]);
    expect(r.changedIds).toEqual(expect.arrayContaining(["v-a", "v-b"]));
    expect(validateModel(r.model)).toEqual([]);
  });

  it("leaves a view alone when it hides nothing that was deleted", () => {
    const before = model();
    const r = withUpgradePolicy(() => true, () => executeCommand(before, { type: "delete_elements", ids: ["w-2"], policy: "refuse" }));
    if (!r.ok) throw new Error(r.error.message);
    expect(r.model.elements["v-a"]).toBe(before.elements["v-a"]);
    expect(r.changedIds).not.toContain("v-a");
    expect(hiddenIn(r.model, "v-b")).toEqual(["w-1"]);
  });

  it("draws a new element that reuses the deleted id", () => {
    let head = run(model(), { type: "delete_elements", ids: ["w-1"], policy: "refuse" });
    head = run(head, wall("w-1", 20 * FT));
    expect(hiddenIn(head, "v-a")).toBeUndefined();
    expect(hiddenIn(head, "v-b")).toEqual(["w-2"]);
  });

  it("brings the element back still hidden when the delete is undone", () => {
    const deleted = commit(model(), { type: "delete_elements", ids: ["w-1"], policy: "refuse" });
    const undone = commit(deleted.model, { type: "undo", revision: deleted.changeset.revision }, [deleted.changeset]);
    expect(undone.model.elements["w-1"]).toBeDefined();
    expect(hiddenIn(undone.model, "v-a")).toEqual(["w-1"]);
    expect(hiddenIn(undone.model, "v-b")).toEqual(["w-1", "w-2"]);
  });
});
