/**
 * @jest-environment node
 *
 * Phase 5B-2: a 2D note's leader may name what it points at (`NoteLeader.ref`, the dimension `AnchorRef`). It follows
 * the target, falls back to its cached position when the target is gone, says so in the working view, stops a sheet
 * from printing or issuing, and survives the edits that used to detach it silently (copy, split, mirror).
 */
import {
  analyzeAnnotationConflicts,
  annotationReferenceProblems,
  buildSheetSceneFor,
  buildViewScene,
  checkDetailView,
  commandSchema,
  dimensionPoints,
  gatedRecordFeatures,
  leadersOf,
  modifyCommand,
  noteContentFingerprint,
  noteIn2dView,
  noteAutoShoulderPaper,
  noteLeadersAfterMove,
  layoutNote,
  resolveReference,
  sheetAnnotationReferenceProblems,
  sheetBaseSceneStats,
  sheetDependsOn,
  UNRESOLVED_LEADER_COLOR,
  type DrawingItem,
  type ModelState,
  type Vec2,
  type ViewElement,
} from "../src";
import { Log, twoLevels } from "./a13a-fixtures";

const P = (x: number, y = 0): Vec2 => ({ x, y });
const NOTE = (id: string, leaders: readonly object[], owner = "det") => ({
  type: "create_text_note", itemId: id, ownerId: owner, at: P(2000, 1500), width: 40, paragraphs: [{ runs: [{ text: "SEAL" }] }], leaders,
});

function detail(): Log {
  const m = twoLevels("leader-refs");
  m.ok({ type: "create_view", viewId: "det", name: "Detail", viewType: "detail", props: { scale: 8 }, crop: { min: P(-3000, -3000), max: P(6000, 3000) } });
  m.ok({ type: "add_drawing_item", itemId: "A", ownerId: "det", shape: "line", points: [P(0), P(1000)] });
  m.ok({ type: "add_drawing_item", itemId: "B", ownerId: "det", shape: "line", points: [P(1500), P(4000)] });
  return m;
}
const item = (m: ModelState, id: string): DrawingItem => {
  const el = m.elements[id];
  if (el?.kind !== "drawing_item") throw new Error(`no item ${id}`);
  return el;
};
const view = (m: ModelState, id = "det"): ViewElement => {
  const el = m.elements[id];
  if (el?.kind !== "view") throw new Error(`no view ${id}`);
  return el;
};
const first = (m: ModelState, id: string) => leadersOf(item(m, id).note)[0];
const items = (m: ModelState, owner = "det") => Object.values(m.elements).filter((e): e is DrawingItem => e.kind === "drawing_item" && e.ownerId === owner && !e.deleted);
const OLDER = (f: string) => f !== "annotation:leader_refs";

/** A detail with a note whose leader follows A's end. */
function noted(): Log {
  const m = detail();
  m.ok(NOTE("N", [{ to: P(0), ref: { elementId: "A", anchor: "end" } }]));
  return m;
}
/** The primitives a note's drawing owns: the leader's tip is the end of its last line. */
const marks = (m: ModelState) => buildViewScene(m, "det").scene.primitives.filter((p) => p.kind === "circle" && "color" in p && p.color === UNRESOLVED_LEADER_COLOR);

describe("authoring", () => {
  it("stores the reference and sets the cached position to where it resolves", () => {
    const m = noted();
    expect(first(m.head, "N")).toMatchObject({ to: P(1000), ref: { elementId: "A", anchor: "end" } });
  });

  it("the leader follows its target, and the cache is a fallback that a move does not refresh", () => {
    const m = noted();
    m.ok({ type: "update_drawing_item", itemId: "A", points: [P(0), P(1300)] });
    expect(first(m.head, "N")?.to).toEqual(P(1000));
    const drawn = noteIn2dView(m.head, view(m.head), item(m.head, "N"));
    expect(leadersOf(drawn.note)[0]?.to).toEqual(P(1300));
    expect(marks(m.head)).toHaveLength(0);
  });

  it.each([[1000, 4000], [4000, 1000]])("keeps the preview shoulder after the target moves from %i to %i and the note is nudged", (before, after) => {
    const m = detail();
    m.ok({ type: "update_drawing_item", itemId: "A", points: [P(0), P(before)] });
    const ref = { elementId: "A", anchor: "end" };
    m.ok(NOTE("N", [{ to: P(before), elbow: P(1900, 1500), ref }]));
    m.ok({ type: "update_drawing_item", itemId: "A", points: [P(0), P(after)] });
    expect(first(m.head, "N")?.to).toEqual(P(before));
    const drawn = noteIn2dView(m.head, view(m.head), item(m.head, "N"));
    const paper = (p: Vec2) => P(p.x / 8, p.y / 8);
    const stored = (p: Vec2) => P(p.x * 8, p.y * 8);
    const at = P(2016, 1500);
    const layout = layoutNote([{ runs: [{ text: "SEAL" }] }], { width: 40, height: null, size: 2.5 });
    const block = { itemId: drawn.id, origin: paper(at), rotation: 0, layout };
    const preview = noteAutoShoulderPaper(block, paper(P(after)));
    const leaders = noteLeadersAfterMove(drawn, block, paper, stored);
    m.ok({ type: "move_text_note", itemId: "N", at, leaders });
    const saved = first(JSON.parse(JSON.stringify(m.head)), "N");
    expect(saved).toMatchObject({ ref, to: P(after) });
    expect(saved?.elbow?.x).toBeCloseTo(stored(preview).x, 3);
    expect(saved?.elbow?.y).toBeCloseTo(stored(preview).y, 3);
  });

  it.each([
    ["a sheet", () => { const m = detail(); m.ok({ type: "create_sheet", sheetId: "sh", number: "A1", name: "S" }); return [m, "sh"] as const; }, /Only a note in a plan/],
    ["a missing target", () => [detail(), "det"] as const, /doesn't exist/],
  ])("refuses a ref on %s", (_n, make, why) => {
    const [m, owner] = make();
    const command = { ...NOTE("X", [{ to: P(0), ref: { elementId: owner === "det" ? "NOPE" : "A", anchor: "end" } }], owner), at: owner === "det" ? P(2000, 1500) : P(40, 40) };
    expect(m.refused(command)).toMatch(why);
  });

  it("refuses a ref with an anchor name this version does not know, and a point the item does not have", () => {
    const m = detail();
    expect(m.refused(NOTE("X", [{ to: P(0), ref: { elementId: "A", anchor: "teleport" } }]))).toMatch(/not a point this version can attach to/);
    expect(m.refused(NOTE("X", [{ to: P(0), ref: { elementId: "A", anchor: "start", index: 5 } }]))).toMatch(/does not exist on that line/);
  });

  it("refuses a drawing item of another view", () => {
    const m = detail();
    m.ok({ type: "create_view", viewId: "det2", name: "Other", viewType: "detail", props: { scale: 8 }, crop: { min: P(-3000, -3000), max: P(6000, 3000) } });
    expect(m.refused(NOTE("X", [{ to: P(0), ref: { elementId: "A", anchor: "end" } }], "det2"))).toMatch(/only in its own view/);
  });

  it("an older peer is refused with words, and the feature is one every peer of this release advertises", () => {
    const m = detail();
    expect(m.refused(NOTE("X", [{ to: P(0), ref: { elementId: "A", anchor: "end" } }]), OLDER)).toContain("older version");
    expect(gatedRecordFeatures()).toContain("annotation:leader_refs");
  });

  it("a note without a reference is stored exactly as before", () => {
    const m = detail();
    m.ok(NOTE("P", [{ to: P(50, 50) }]));
    expect(first(m.head, "P")).toEqual({ to: P(50, 50) });
    expect(noteIn2dView(m.head, view(m.head), item(m.head, "P"))).toBe(item(m.head, "P"));
  });
});

describe("states", () => {
  it("ok, orphaned, invalid and unresolved in view are told apart", () => {
    const m = detail();
    const v = view(m.head);
    expect(resolveReference(m.head, v, { elementId: "A", anchor: "end" })).toEqual({ state: "ok", at: P(1000) });
    expect(resolveReference(m.head, v, { elementId: "GONE", anchor: "end" })).toEqual({ state: "orphaned", elementId: "GONE" });
    expect(resolveReference(m.head, v, { elementId: "A", anchor: "nope" })).toMatchObject({ state: "invalid" });
    m.ok({ type: "delete_drawing_item", itemId: "B" });
    expect(resolveReference(m.head, view(m.head), { elementId: "B", anchor: "start" })).toEqual({ state: "orphaned", elementId: "B" });
  });

  it("a view that hides an element cannot place it; a room a section does not cut cannot be placed either", () => {
    const m = twoLevels("states");
    m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: [P(0), P(4000)], closed: false, size: { thicknessMm: 200, heightMm: 3000 } });
    m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 50 }, crop: { min: P(-2000, -2000), max: P(6000, 2000) } });
    expect(resolveReference(m.head, view(m.head, "plan"), { elementId: "w-1", anchor: "mid" })).toMatchObject({ state: "ok" });
    m.ok({ type: "set_view_properties", viewId: "plan", props: { hiddenElementIds: ["w-1"] } });
    expect(resolveReference(m.head, view(m.head, "plan"), { elementId: "w-1", anchor: "mid" })).toMatchObject({ state: "unresolved_in_view" });
  });
});

describe("orphans: visible in the working view, blocking on a sheet", () => {
  it("a deleted target leaves the arrow where it last pointed, marked, and the check names the note", () => {
    const m = noted();
    m.ok({ type: "delete_drawing_item", itemId: "A" });
    const drawn = noteIn2dView(m.head, view(m.head), item(m.head, "N"));
    expect(leadersOf(drawn.note)[0]?.to).toEqual(P(1000));
    expect(marks(m.head)).toHaveLength(1);
    expect(annotationReferenceProblems(m.head, view(m.head))).toMatchObject([{ itemId: "N", state: "orphaned", elementId: "A", fallback: P(1000) }]);
    expect(checkDetailView(m.head, "det")).toMatchObject({ unresolvedNoteLeaders: ["N"], clean: false });
  });

  it("a healthy drawing reports nothing and its report has no new field", () => {
    const m = noted();
    expect(annotationReferenceProblems(m.head, view(m.head))).toEqual([]);
    expect(Object.keys(checkDetailView(m.head, "det"))).not.toContain("unresolvedNoteLeaders");
  });

  it("a sheet that shows the view names the problem; one that does not has none", () => {
    const m = noted();
    m.ok({ type: "create_sheet", sheetId: "sh", number: "A1", name: "S" });
    m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "sh", viewId: "det", center: P(300, 250) });
    expect(sheetAnnotationReferenceProblems(m.head, "sh")).toBeNull();
    m.ok({ type: "delete_drawing_item", itemId: "A" });
    expect(sheetAnnotationReferenceProblems(m.head, "sh")?.[0]).toMatch(/note leader that no longer points at anything/);
  });

  it("undo of the delete clears the orphan, and the ref was never lost", () => {
    const m = noted();
    const del = m.ok({ type: "delete_drawing_item", itemId: "A" });
    expect(annotationReferenceProblems(m.head, view(m.head))).toHaveLength(1);
    m.ok({ type: "undo", revision: del.revision });
    expect(annotationReferenceProblems(m.head, view(m.head))).toEqual([]);
    expect(first(m.head, "N")?.ref).toEqual({ elementId: "A", anchor: "end" });
  });
});

describe("a reference is not dropped silently", () => {
  it("replacing the leaders with plain ones is refused; moving the note keeps the reference", () => {
    const m = noted();
    expect(m.refused({ type: "move_text_note", itemId: "N", leaders: [{ to: P(50, 50) }] })).toMatch(/follows A/);
    expect(m.refused({ type: "move_text_note", itemId: "N", leader: P(50, 50) })).toMatch(/follows A/);
    m.ok({ type: "move_text_note", itemId: "N", at: P(2500, 1500) });
    expect(first(m.head, "N")?.ref).toEqual({ elementId: "A", anchor: "end" });
  });

  it("removing the leader is a plain delete and is allowed", () => {
    const m = noted();
    m.ok({ type: "move_text_note", itemId: "N", leaders: [] });
    expect(leadersOf(item(m.head, "N").note)).toEqual([]);
  });

  it("detaching keeps where the arrow points now, or where it last pointed when the target is gone, and undo puts the reference back", () => {
    const m = noted();
    m.ok({ type: "update_drawing_item", itemId: "A", points: [P(0), P(1300)] });
    const d = m.ok({ type: "detach_drawing_item_references", itemIds: ["N"] });
    expect(first(m.head, "N")).toEqual({ to: P(1300) });
    m.ok({ type: "undo", revision: d.revision });
    expect(first(m.head, "N")?.ref).toBeDefined();
    m.ok({ type: "delete_drawing_item", itemId: "A" });
    m.ok({ type: "detach_drawing_item_references", itemIds: ["N"] });
    expect(first(m.head, "N")).toEqual({ to: P(1000) });
    expect(annotationReferenceProblems(m.head, view(m.head))).toEqual([]);
    expect(m.refused({ type: "detach_drawing_item_references", itemIds: ["N"] })).toMatch(/nothing to detach/);
  });

  it("detaching a dimension turns its references into the points they resolve to", () => {
    const m = detail();
    m.ok({ type: "add_drawing_item", itemId: "D", ownerId: "det", shape: "dimension", points: [P(1000), P(1500)], dim: { kind: "aligned", refs: [{ elementId: "A", anchor: "end" }, { elementId: "B", anchor: "start" }], offsetMm: 10 } });
    m.ok({ type: "update_drawing_item", itemId: "A", points: [P(0), P(1300)] });
    m.ok({ type: "detach_drawing_item_references", itemIds: ["D"] });
    expect(item(m.head, "D").dim?.refs).toBeUndefined();
    expect(item(m.head, "D").points).toEqual([P(1300), P(1500)]);
  });
});

describe("copy", () => {
  const dim = { type: "add_drawing_item", itemId: "D", ownerId: "det", shape: "dimension", points: [P(1000), P(1500)], dim: { kind: "aligned", refs: [{ elementId: "A", anchor: "end" }, { elementId: "B", anchor: "start" }], offsetMm: 10 } };

  it("refuses a dimension or a note whose target is not copied with it", () => {
    const m = noted();
    m.ok(dim);
    expect(m.refused({ type: "copy_drawing_items", itemIds: ["D"], toOwnerId: "det", idPrefix: "c", offset: P(0, 3000) })).toMatch(/would still follow/);
    expect(m.refused({ type: "copy_drawing_items", itemIds: ["N"], toOwnerId: "det", idPrefix: "c", offset: P(0, 3000) })).toMatch(/would still follow A/);
  });

  it("copies together with its targets: the copies follow the copies", () => {
    const m = noted();
    m.ok(dim);
    m.ok({ type: "copy_drawing_items", itemIds: ["A", "B", "D", "N"], toOwnerId: "det", idPrefix: "c", offset: P(0, 3000) });
    expect(first(m.head, "c-N")?.ref).toEqual({ elementId: "c-A", anchor: "end" });
    expect(item(m.head, "c-D").dim?.refs?.map((r) => r?.elementId)).toEqual(["c-A", "c-B"]);
    expect(dimensionPoints(m.head, view(m.head), item(m.head, "c-D")).points[0]).toEqual(P(1000, 3000));
  });

  it("detachReferences copies the positions the references resolve to and follows nothing", () => {
    const m = noted();
    m.ok(dim);
    m.ok({ type: "copy_drawing_items", itemIds: ["D", "N"], toOwnerId: "det", idPrefix: "c", offset: P(0, 3000), detachReferences: true });
    expect(item(m.head, "c-D").dim?.refs).toBeUndefined();
    expect(item(m.head, "c-D").points).toEqual([P(1000, 3000), P(1500, 3000)]);
    expect(first(m.head, "c-N")).toEqual({ to: P(1000, 3000) });
    expect(first(m.head, "N")?.ref).toBeDefined();
  });

  /** The note's detail, and a plan with a wall in it that a note there follows. */
  const withPlan = () => {
    const m = noted();
    m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: [P(0), P(4000)], closed: false, size: { thicknessMm: 200, heightMm: 3000 } });
    m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 50 }, crop: { min: P(-2000, -2000), max: P(6000, 2000) } });
    m.ok(NOTE("OUT", [{ to: P(0), ref: { elementId: "w-1", anchor: "start" } }], "plan"));
    return m;
  };
  it("onto a sheet, where nothing can be followed, it is refused with nothing written, or let go of", () => {
    const m = withPlan();
    m.ok({ type: "create_sheet", sheetId: "S", number: "S-1", name: "S" });
    for (const itemIds of [["N"], ["A", "N"]]) expect(m.refused({ type: "copy_drawing_items", itemIds, toOwnerId: "S", idPrefix: "s", offset: P(0) })).toMatch(/sheet can't follow anything.*detachReferences/);
    expect(m.refused({ type: "copy_drawing_items", itemIds: ["OUT"], toOwnerId: "S", idPrefix: "s", offset: P(0) })).toMatch(/sheet can't follow anything/);
    expect(items(m.head, "S")).toEqual([]);
    m.ok({ type: "copy_drawing_items", itemIds: ["A", "N"], toOwnerId: "S", idPrefix: "s", offset: P(0), detachReferences: true });
    expect(first(m.head, "s-N")).toEqual({ to: P(1000) });
  });

  it("into another view, it follows the model only where that view can place the target", () => {
    const m = withPlan();
    const at = first(m.head, "OUT")?.to;
    m.ok({ type: "create_view", viewId: "hides", name: "No walls", viewType: "floor_plan", props: { level: "Level 1", scale: 50, hiddenElementIds: ["w-1"] }, crop: { min: P(-2000, -2000), max: P(6000, 2000) } });
    expect(m.refused({ type: "copy_drawing_items", itemIds: ["OUT"], toOwnerId: "hides", idPrefix: "o", offset: P(0) })).toMatch(/can't follow w-1 \(start\) in "No walls"/);
    expect(items(m.head, "hides")).toEqual([]);
    m.ok({ type: "copy_drawing_items", itemIds: ["OUT"], toOwnerId: "hides", idPrefix: "o", offset: P(0), detachReferences: true });
    expect(first(m.head, "o-OUT")).toEqual({ to: at });
    m.ok({ type: "duplicate_view", viewId: "plan", newViewId: "plan2", name: "Plan two" });
    m.ok({ type: "copy_drawing_items", itemIds: ["OUT"], toOwnerId: "plan2", idPrefix: "p", offset: P(0) });
    expect(first(m.head, "p-OUT")).toEqual({ to: at, ref: { elementId: "w-1", anchor: "start" } });
  });

  it("a duplicated view's notes and dimensions follow the duplicate's own items, and keep what they follow in the model", () => {
    const m = withPlan();
    m.ok(dim);
    const made = m.ok({ type: "duplicate_view", viewId: "det", newViewId: "det2", name: "Detail two" });
    // Undone, the duplicate is gone and the original is as it was; made again, it is the same.
    const before = items(m.head), copied = items(m.head, "det2");
    const undone = m.ok({ type: "undo", revision: made.revision });
    expect([items(m.head, "det2"), items(m.head)]).toEqual([[], before]);
    m.ok({ type: "undo", revision: undone.revision });
    expect(items(m.head, "det2")).toEqual(copied);
    // Saved and opened again, nothing it follows is lost.
    const opened = JSON.parse(JSON.stringify(m.head)) as ModelState;
    expect(annotationReferenceProblems(opened, view(opened, "det2"))).toEqual([]);
    m.ok({ type: "duplicate_view", viewId: "plan", newViewId: "plan2", name: "Plan two" });
    const [line, other, note, dimension] = [["A"], ["B"], ["N"], ["D"]].map(([id]) => items(m.head, "det2").find((i) => i.id.includes(`~${id}`) || i.id.endsWith(id!))!);
    expect(leadersOf(note!.note)[0]?.ref).toEqual({ elementId: line!.id, anchor: "end" });
    expect(dimension!.dim?.refs?.map((r) => r?.elementId)).toEqual([line!.id, other!.id]);
    expect(leadersOf(items(m.head, "plan2")[0]!.note)[0]?.ref).toEqual({ elementId: "w-1", anchor: "start" });
    // Each copy moves with its own line, and only that.
    m.ok({ type: "update_drawing_item", itemId: line!.id, points: [P(0, 400), P(1200, 400)] });
    expect(leadersOf(noteIn2dView(m.head, view(m.head, "det2"), item(m.head, note!.id)).note)[0]?.to).toEqual(P(1200, 400));
    expect(leadersOf(noteIn2dView(m.head, view(m.head), item(m.head, "N")).note)[0]?.to).toEqual(P(1000));
    expect(first(m.head, "N")?.ref?.elementId).toBe("A");
    // Deleting the original's line breaks the original's note alone.
    m.ok({ type: "delete_drawing_item", itemId: "A" });
    expect(annotationReferenceProblems(m.head, view(m.head, "det2"))).toEqual([]);
    expect(annotationReferenceProblems(m.head, view(m.head)).length).toBeGreaterThan(0);
  });

  it("the modify copy operation carries the choice; rotate and mirror copies of a followed note refuse", () => {
    const m = noted();
    m.ok(dim);
    const plain = modifyCommand(items(m.head), ["D"], { op: "copy", delta: P(0, 3000) }, "det", "k");
    if (!plain.ok) throw new Error(plain.reason);
    expect(m.refused(commandSchema.parse(plain.command) as never)).toMatch(/would still follow/);
    const detached = modifyCommand(items(m.head), ["D"], { op: "copy", delta: P(0, 3000), detachReferences: true }, "det", "k");
    if (!detached.ok) throw new Error(detached.reason);
    m.ok(commandSchema.parse(detached.command) as never);
    expect(item(m.head, "k-D").dim?.refs).toBeUndefined();
    const turned = modifyCommand(items(m.head), ["A", "N"], { op: "rotate", center: P(0), angleDeg: 90, copy: true }, "det", "r");
    expect(turned).toMatchObject({ ok: false });
    expect(turned.ok === false ? turned.reason : "").toMatch(/leader would still follow/);
  });
});

describe("split", () => {
  it("keeps an indexed end on the original endpoint for leaders and dimensions", () => {
    const m = detail();
    const end = { elementId: "A", anchor: "end", index: 0 };
    m.ok(NOTE("N", [{ to: P(0), ref: end }]));
    m.ok({ type: "add_drawing_item", itemId: "D", ownerId: "det", shape: "dimension", points: [P(0), P(1000)], dim: { kind: "aligned", refs: [{ elementId: "A", anchor: "start", index: 0 }, end], offsetMm: 10 } });
    const positions = () => [
      leadersOf(noteIn2dView(m.head, view(m.head), item(m.head, "N")).note)[0]?.to,
      ...dimensionPoints(m.head, view(m.head), item(m.head, "D")).points,
    ];
    expect(positions()).toEqual([P(1000), P(0), P(1000)]);
    const plan = modifyCommand(items(m.head), ["A"], { op: "split", at: P(400) }, "det", "s");
    if (!plan.ok) throw new Error(plan.reason);
    m.ok({ ...plan.command });
    expect(positions()).toEqual([P(1000), P(0), P(1000)]);
  });

  it.each(["mid", "center"])("refuses a split through an indexed %s reference on a line", (anchor) => {
    const m = detail();
    m.ok(NOTE("N", [{ to: P(0), ref: { elementId: "A", anchor, index: 1 } }]));
    expect(first(m.head, "N")?.to).toEqual(P(500));
    const plan = modifyCommand(items(m.head), ["A"], { op: "split_gap", at: P(500), gap: 100 }, "det", "s");
    expect(plan).toMatchObject({ ok: false, reason: expect.stringMatching(/follows the middle/) });
  });

  it("keeps the arc center on the first piece and moves its indexed last point to the second", () => {
    const m = detail();
    m.ok({ type: "add_drawing_item", ownerId: "det", itemId: "arc", shape: "arc", points: [P(0), P(1000), P(0, 1000)], ccw: true });
    const center = { elementId: "arc", anchor: "center", index: 2 };
    const endpoint = { elementId: "arc", anchor: "start", index: 2 };
    m.ok(NOTE("N", [{ to: P(0), ref: center }, { to: P(0, 1000), ref: endpoint }]));
    const plan = modifyCommand(items(m.head), ["arc"], { op: "split", at: P(600, 800) }, "det", "s");
    if (!plan.ok) throw new Error(plan.reason);
    m.ok({ ...plan.command });
    expect(leadersOf(item(m.head, "N").note).map((leader) => leader.ref)).toEqual([center, { ...endpoint, elementId: "s-arc" }]);
  });

  it("a reference to the original end follows it onto the piece that now holds it", () => {
    const m = noted();
    const plan = modifyCommand(items(m.head), ["A"], { op: "split", at: P(400) }, "det", "s");
    if (!plan.ok) throw new Error(plan.reason);
    m.ok(commandSchema.parse(plan.command) as never);
    expect(item(m.head, "A").points).toEqual([P(0), P(400)]);
    expect(first(m.head, "N")?.ref).toMatchObject({ elementId: "s-A", anchor: "end" });
    const drawn = noteIn2dView(m.head, view(m.head), item(m.head, "N"));
    expect(leadersOf(drawn.note)[0]?.to).toEqual(P(1000));
  });

  it("a dimension to the original end follows it too, and a reference to the start stays", () => {
    const m = detail();
    m.ok({ type: "add_drawing_item", itemId: "D", ownerId: "det", shape: "dimension", points: [P(0), P(1000)], dim: { kind: "aligned", refs: [{ elementId: "A", anchor: "start" }, { elementId: "A", anchor: "end" }], offsetMm: 10 } });
    const plan = modifyCommand(items(m.head), ["A"], { op: "split", at: P(400) }, "det", "s");
    if (!plan.ok) throw new Error(plan.reason);
    m.ok(commandSchema.parse(plan.command) as never);
    expect(item(m.head, "D").dim?.refs).toMatchObject([{ elementId: "A", anchor: "start" }, { elementId: "s-A", anchor: "end" }]);
    expect(dimensionPoints(m.head, view(m.head), item(m.head, "D")).points).toEqual([P(0), P(1000)]);
  });

  it("refuses when something follows the middle, which a split removes", () => {
    const m = detail();
    m.ok(NOTE("M", [{ to: P(0), ref: { elementId: "A", anchor: "mid" } }]));
    const plan = modifyCommand(items(m.head), ["A"], { op: "split", at: P(400) }, "det", "s");
    expect(plan).toMatchObject({ ok: false });
    expect(plan.ok === false ? plan.reason : "").toMatch(/follows the middle/);
  });

  it("undo of a split puts back the reference and the geometry", () => {
    const m = noted();
    const plan = modifyCommand(items(m.head), ["A"], { op: "split", at: P(400) }, "det", "s");
    if (!plan.ok) throw new Error(plan.reason);
    const done = m.ok(commandSchema.parse(plan.command) as never);
    m.ok({ type: "undo", revision: done.revision });
    expect(first(m.head, "N")?.ref).toEqual({ elementId: "A", anchor: "end" });
    expect(item(m.head, "A").points).toEqual([P(0), P(1000)]);
  });
});

describe("mirror", () => {
  it("mirroring an item swaps the handed anchors that follow it, because a mirror reverses handedness", () => {
    const m = detail();
    m.ok({ type: "add_drawing_item", itemId: "D", ownerId: "det", shape: "dimension", points: [P(500, 500), P(1500, 500)], dim: { kind: "aligned", refs: [{ elementId: "A", anchor: "edge_left" }, { elementId: "B", anchor: "start" }], offsetMm: 10 } });
    const plan = modifyCommand(items(m.head), ["A"], { op: "mirror", a: P(0, 100), b: P(1, 100) }, "det", "mi");
    if (!plan.ok) throw new Error(plan.reason);
    m.ok(commandSchema.parse(plan.command) as never);
    expect(item(m.head, "D").dim?.refs?.[0]?.anchor).toBe("edge_right");
    expect(item(m.head, "D").dim?.refs?.[1]?.anchor).toBe("start");
  });

  it("an anchor that is not handed is left as it was, and a mirrored dimension is still refused", () => {
    const m = noted();
    const plan = modifyCommand(items(m.head), ["A"], { op: "mirror", a: P(0, 100), b: P(1, 100) }, "det", "mi");
    if (!plan.ok) throw new Error(plan.reason);
    m.ok(commandSchema.parse(plan.command) as never);
    expect(first(m.head, "N")?.ref).toEqual({ elementId: "A", anchor: "end" });
  });
});

describe("collision analysis", () => {
  it("a leader that ends on what its reference names is intentional, and the finding says which reference", () => {
    const m = noted();
    const r = analyzeAnnotationConflicts(m.head, "det", { extended: true, includePermitted: true });
    const ended = r.conflicts.filter((c) => c.type === "leader_geometry" && c.classification === "intentional");
    expect(ended.length).toBeGreaterThan(0);
    expect(ended.some((c) => c.targetRef?.elementId === "A")).toBe(true);
    expect(r.analyzed.anchoredLeaders).toBe(1);
    expect(r.excluded.anchoredTerminations).toBeGreaterThan(0);
  });

  it("a view with no referenced leader reports exactly what it did before", () => {
    const m = detail();
    m.ok(NOTE("P", [{ to: P(1000) }]));
    const r = analyzeAnnotationConflicts(m.head, "det", { extended: true });
    expect(r.analyzed).not.toHaveProperty("anchoredLeaders");
    expect(r.excluded).not.toHaveProperty("anchoredTerminations");
  });
});

describe("older writers: no write of a followed note reaches a peer that would drop the reference", () => {
  it.each([
    ["moving the note", (_m: ModelState) => ({ type: "move_text_note", itemId: "N", at: P(2500, 1500) })],
    ["editing its words", (m: ModelState) => ({ type: "edit_text_note", itemId: "N", expectedContent: noteContentFingerprint(item(m, "N")), paragraphs: [{ runs: [{ text: "SEAL ALL" }] }] })],
    ["resizing it", (_m: ModelState) => ({ type: "resize_text_note", itemId: "N", width: 60 })],
  ])("refuses %s while a peer can't read followed leaders, and allows it once every peer can", (_what, make) => {
    const m = noted();
    const command = make(m.head);
    expect(m.refused(command, OLDER)).toMatch(/older version that would drop what the leader follows/);
    expect(first(m.head, "N")?.ref).toMatchObject({ elementId: "A", anchor: "end" });
    m.ok(command);
    expect(first(m.head, "N")?.ref).toMatchObject({ elementId: "A", anchor: "end" });
  });

  it("refuses a split whose remap would rewrite the follower", () => {
    const m = noted();
    const plan = modifyCommand(items(m.head), ["A"], { op: "split", at: P(400) }, "det", "s");
    if (!plan.ok) throw new Error(plan.reason);
    expect(m.refused(commandSchema.parse(plan.command) as never, OLDER)).toMatch(/older version/);
  });

  it("still allows deleting the note, detaching it on purpose, moving its target, undo, and every coordinate-only note", () => {
    const m = noted();
    m.ok({ type: "update_drawing_item", itemId: "A", points: [P(0, 200), P(1000, 200)] }, OLDER);
    const moved = m.ok({ type: "move_text_note", itemId: "N", at: P(2600, 1500) });
    m.ok({ type: "undo", revision: moved.revision }, OLDER);
    m.ok(NOTE("plain", [{ to: P(0) }]), OLDER);
    m.ok({ type: "move_text_note", itemId: "plain", at: P(2800, 1500) }, OLDER);
    m.ok({ type: "detach_drawing_item_references", itemIds: ["N"] }, OLDER);
    expect(first(m.head, "N")?.ref).toBeUndefined();
    m.ok({ type: "move_text_note", itemId: "N", at: P(2700, 1500) }, OLDER);
    m.ok({ type: "delete_text_note", itemId: "N" }, OLDER);
  });
});

describe("a sheet showing a detail whose note points at the model", () => {
  /** A sheet with only a detail on it, which shows no level: just the leaders say what it follows. */
  const placed = (leaders: readonly object[]): Log => {
    const m = detail();
    for (const [id, y] of [["W1", 0], ["W2", 2000], ["W3", 5000]] as const) m.ok({ type: "create_element", kind: "wall", elementId: id, levelId: "L1", placement: { kind: "line", start: P(0, y), end: P(3000, y) } });
    m.ok(NOTE("N", leaders));
    m.ok({ type: "create_sheet", sheetId: "sh", number: "A-501", name: "Details" });
    m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "sh", viewId: "det", center: P(300, 250), scale: 8 });
    return m;
  };
  const to = (id: string) => ({ to: P(0), ref: { elementId: id, anchor: "end" } });
  const stretch = (m: Log, id: string) => m.ok({ type: "move_wall", wallId: id, delta: P(600) });
  const drawn = (m: ModelState) => JSON.stringify(buildSheetSceneFor(m, "sh", { projectName: "T" }).primitives);
  /** The same model with nothing kept from an earlier drawing. */
  const fresh = (m: ModelState) => drawn({ ...m, elements: { ...m.elements } });

  it.each([
    ["its first leader", [to("W1")], ["W1"]],
    ["another leader", [to("W1"), to("W2")], ["W1", "W2"]],
  ] as const)("is drawn again, and counts as changed, when the target of %s moves", (_name, leaders, followed) => {
    for (const id of ["W1", "W2"]) {
      if (!(followed as readonly string[]).includes(id)) continue;
      const m = placed(leaders), before = drawn(m.head), depends = sheetDependsOn(m.head, "sh");
      stretch(m, id);
      expect(drawn(m.head)).toBe(fresh(m.head));
      expect(drawn(m.head)).not.toBe(before);
      // The print panel counts its unsaved edits with the same rule.
      expect(depends(id, m.head.elements[id])).toBe(true);
    }
  });

  it("is left alone when a wall no leader points at moves", () => {
    const m = placed([to("W1"), to("W2")]);
    drawn(m.head);
    const { builds } = sheetBaseSceneStats(), depends = sheetDependsOn(m.head, "sh");
    stretch(m, "W3");
    drawn(m.head);
    expect(sheetBaseSceneStats().builds).toBe(builds);
    expect(depends("W3", m.head.elements.W3)).toBe(false);
  });

  it("tracks the room that gives a space its leader point", () => {
    const m = detail();
    m.ok({ type: "add_architecture", levelId: "L1", rooms: [{ roomId: "R1", number: "101", name: "Office", outline: [P(0), P(1200), P(1200, 800), P(0, 800)] }], walls: [], openings: [], casework: [] });
    m.ok({ type: "make_spaces_from_rooms", roomIds: ["R1"] });
    m.ok(NOTE("N", [{ to: P(0), ref: { elementId: "space:R1", anchor: "center" } }]));
    m.ok({ type: "create_sheet", sheetId: "sh", number: "A-501", name: "Details" });
    m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "sh", viewId: "det", center: P(300, 250), scale: 8 });
    const before = drawn(m.head), depends = sheetDependsOn(m.head, "sh");
    expect(sheetAnnotationReferenceProblems(m.head, "sh")).toBeNull();
    m.ok({ type: "delete_elements", ids: ["R1"], policy: "disconnect" });
    expect(m.head.elements["space:R1"]?.kind).toBe("space");
    expect(sheetAnnotationReferenceProblems(m.head, "sh")?.[0]).toMatch(/note leader/);
    expect(drawn(m.head)).toBe(fresh(m.head));
    expect(drawn(m.head)).not.toBe(before);
    expect(depends("R1", m.head.elements.R1)).toBe(true);
  });
});
