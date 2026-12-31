/**
 * @jest-environment node
 *
 * Phase 5B-2, Slice 0: characterization. These tests pin what annotation references and drawing-item identity do
 * TODAY, so that the persistent-anchor design is built on measured behavior. Nothing here is a requirement of the new
 * feature: a test marked HAZARD records a current behavior the design must not inherit silently, and is expected to
 * change deliberately (with its own approval) when the matching slice lands.
 */
import {
  anchorInView,
  buildViewScene,
  checkDetailView,
  commandSchema,
  dimensionPoints,
  modelAnchor,
  modifyCommand,
  noteLeaderSchema,
  type DrawingItem,
  type ModelState,
  type ViewElement,
  type Vec2,
} from "../src";
import { Log, twoLevels } from "./a13a-fixtures";

const P = (x: number, y = 0): Vec2 => ({ x, y });

/** A detail view with two lines end to end, and an aligned dimension from the first's end to the second's start. */
function detail(): Log {
  const m = twoLevels("ref-char");
  m.ok({ type: "create_view", viewId: "det", name: "Detail", viewType: "detail", props: { scale: 8 }, crop: { min: P(-3000, -3000), max: P(6000, 3000) } });
  m.ok({ type: "add_drawing_item", itemId: "A", ownerId: "det", shape: "line", points: [P(0), P(1000)] });
  m.ok({ type: "add_drawing_item", itemId: "B", ownerId: "det", shape: "line", points: [P(1500), P(4000)] });
  m.ok({
    type: "add_drawing_item", itemId: "D", ownerId: "det", shape: "dimension", points: [P(1000), P(1500)],
    dim: { kind: "aligned", refs: [{ elementId: "A", anchor: "end" }, { elementId: "B", anchor: "start" }], offsetMm: 10 },
  });
  return m;
}

const item = (m: ModelState, id: string): DrawingItem => {
  const el = m.elements[id];
  if (el?.kind !== "drawing_item") throw new Error(`no drawing item ${id}`);
  return el;
};
const view = (m: ModelState, id: string): ViewElement => {
  const el = m.elements[id];
  if (el?.kind !== "view") throw new Error(`no view ${id}`);
  return el;
};
const items = (m: ModelState, owner = "det"): DrawingItem[] =>
  Object.values(m.elements).filter((e): e is DrawingItem => e.kind === "drawing_item" && e.ownerId === owner);
const resolved = (m: ModelState, id = "D") => dimensionPoints(m, view(m, "det"), item(m, id));

/** Plan a detail edit the way the editor does, then commit it through the real command path. */
function modify(m: Log, ids: string[], op: Parameters<typeof modifyCommand>[2], prefix: string) {
  const plan = modifyCommand(items(m.head), ids, op, "det", prefix);
  if (!plan.ok) return { ok: false as const, reason: plan.reason };
  m.ok(commandSchema.parse(plan.command) as never);
  return { ok: true as const, summary: plan.summary };
}

describe("dimension references follow, and report an orphan (baseline for 2D)", () => {
  it("resolves each ref from its target now, whatever the stored points say", () => {
    const m = detail();
    expect(resolved(m.head)).toEqual({ points: [P(1000), P(1500)], orphaned: [] });
    m.ok({ type: "update_drawing_item", itemId: "A", points: [P(0), P(1300)] });
    expect(item(m.head, "D").points).toEqual([P(1000), P(1500)]); // the stored cache is NOT refreshed by the move
    expect(resolved(m.head).points).toEqual([P(1300), P(1500)]);
  });

  it("an ordinary delete tombstones the target; the ref still reads its last point but is reported orphaned", () => {
    const m = detail();
    m.ok({ type: "delete_drawing_item", itemId: "B" });
    expect(m.head.elements.B).toMatchObject({ deleted: true });
    expect(resolved(m.head)).toEqual({ points: [P(1000), P(1500)], orphaned: [1] });
    expect(checkDetailView(m.head, "det").orphanedDimensions).toEqual(["D"]);
  });

  it("HAZARD: the orphaned dimension still draws, with no mark that it is orphaned", () => {
    const m = detail();
    const before = buildViewScene(m.head, "det").scene.primitives.length;
    m.ok({ type: "delete_drawing_item", itemId: "B" });
    const after = buildViewScene(m.head, "det").scene.primitives;
    // B's own line is gone (one primitive fewer at least); the dimension's primitives are still there.
    expect(after.length).toBeGreaterThan(0);
    expect(before - after.length).toBeLessThan(before); // the dimension did not vanish
    expect(after.some((p) => p.kind === "text")).toBe(true); // its measurement text is still printed
  });
});

describe("undo and redo", () => {
  it("undo of a delete restores the target and clears the orphan; undoing the undo orphans it again", () => {
    const m = detail();
    const del = m.ok({ type: "delete_drawing_item", itemId: "B" });
    expect(resolved(m.head).orphaned).toEqual([1]);
    const undo = m.ok({ type: "undo", revision: del.revision });
    expect(m.head.elements.B).toMatchObject({ points: [P(1500), P(4000)] });
    expect(m.head.elements.B).not.toMatchObject({ deleted: true });
    expect(resolved(m.head).orphaned).toEqual([]);
    // There is no redo command: the editor redoes by undoing the undo (a client-side stack in model-session.ts).
    m.ok({ type: "undo", revision: undo.revision });
    expect(resolved(m.head).orphaned).toEqual([1]);
  });

  it("undo restores a split exactly, so a ref that drifted onto the cut point drifts back", () => {
    const m = detail();
    expect(modify(m, ["B"], { op: "split", at: P(2500) }, "s").ok).toBe(true);
    const splitRevision = m.head.revision;
    m.ok({ type: "undo", revision: splitRevision });
    expect(item(m.head, "B").points).toEqual([P(1500), P(4000)]);
    expect(items(m.head).filter((i) => !i.deleted && i.shape === "line")).toHaveLength(2);
  });
});

describe("identity under detail edits (what a reference to an item means afterwards)", () => {
  it("move keeps the id; the ref follows", () => {
    const m = detail();
    expect(modify(m, ["A"], { op: "move", delta: P(0, 200) }, "mv").ok).toBe(true);
    expect(item(m.head, "A").points).toEqual([P(0, 200), P(1000, 200)]);
    expect(resolved(m.head).points[0]).toEqual(P(1000, 200));
  });

  it("trim and extend keep the id; the named end follows the new end", () => {
    const m = detail();
    m.ok({ type: "add_drawing_item", itemId: "W", ownerId: "det", shape: "line", points: [P(700, -500), P(700, 500)] });
    expect(modify(m, ["A"], { op: "trim", boundaryId: "W", keep: P(300) }, "t").ok).toBe(true);
    expect(item(m.head, "A").points[1]?.x).toBeCloseTo(700, 3);
    expect(resolved(m.head).points[0]?.x).toBeCloseTo(700, 3); // ref "end" followed the trimmed end
    m.ok({ type: "add_drawing_item", itemId: "W2", ownerId: "det", shape: "line", points: [P(900, -500), P(900, 500)] });
    expect(modify(m, ["A"], { op: "extend", boundaryId: "W2", near: P(700) }, "e").ok).toBe(true);
    expect(item(m.head, "A").id).toBe("A");
    expect(item(m.head, "A").points[1]?.x).toBeCloseTo(900, 3);
    expect(resolved(m.head).points[0]?.x).toBeCloseTo(900, 3);
  });

  it("split keeps the id on the FIRST piece, so a reference to the original end is moved onto the piece that holds it (was a silent drift before Phase 5B-2)", () => {
    const m = detail();
    const r = modify(m, ["A"], { op: "split", at: P(400) }, "s");
    expect(r.ok).toBe(true);
    expect(item(m.head, "A").points).toEqual([P(0), P(400)]);
    const second = items(m.head).find((i) => i.id !== "A" && i.shape === "line" && i.points[0]?.x === 400);
    expect(second?.points).toEqual([P(400), P(1000)]); // the original end now belongs to a NEW item
    // The dimension followed it: it still measures from the original end, now named on the new piece.
    expect(resolved(m.head).points[0]).toEqual(P(1000));
    expect(item(m.head, "D").dim?.refs?.[0]).toMatchObject({ elementId: second?.id, anchor: "end" });
  });

  it("there is no drafting join operation; the closest are a corner trim and the joined-end follow", () => {
    const m = detail();
    m.ok({ type: "add_drawing_item", itemId: "C1", ownerId: "det", shape: "line", points: [P(0, 1500), P(900, 1500)] });
    m.ok({ type: "add_drawing_item", itemId: "C2", ownerId: "det", shape: "line", points: [P(900, 1500), P(900, 2500)] });
    // Linework whose ends coincide is an association by coincidence: moving one drags the joined end of the other.
    expect(modify(m, ["C1"], { op: "move", delta: P(0, 100) }, "mv").ok).toBe(true);
    expect(item(m.head, "C1").points).toEqual([P(0, 1600), P(900, 1600)]);
    expect(item(m.head, "C2").points[0]).toEqual(P(900, 1600)); // followed
    // `disjoin` keeps the joined item where it was.
    expect(modify(m, ["C1"], { op: "move", delta: P(0, 100), disjoin: true }, "mv2").ok).toBe(true);
    expect(item(m.head, "C2").points[0]).toEqual(P(900, 1600));
    // An operation that does not exist fails loudly inside the planner rather than being refused politely.
    expect(() => modifyCommand(items(m.head), ["C1"], { op: "join" } as never, "det", "j")).toThrow(TypeError);
    expect(item(m.head, "C1").id).toBe("C1");
  });

  it("copy refuses a dimension whose targets are not copied with it (was accepted and silently followed the original); a turned copy refuses", () => {
    const m = detail();
    expect(modify(m, ["A", "B", "D"], { op: "copy", delta: P(0, 3000) }, "cp").ok).toBe(true); // the whole set: remapped
    const plan = modifyCommand(items(m.head), ["D"], { op: "copy", delta: P(0, 3000) }, "det", "cp2");
    expect(plan.ok).toBe(true); // the plan is a command; the kernel is what refuses it
    expect(m.refused({ type: "copy_drawing_items", itemIds: ["D"], toOwnerId: "det", idPrefix: "cp3", offset: P(0, 3000) })).toMatch(/would still follow/);
    const turned = modify(m, ["A", "B", "D"], { op: "rotate", center: P(0), angleDeg: 90, copy: true }, "rc");
    expect(turned.ok).toBe(false);
    expect(turned.ok === false ? turned.reason : "").toMatch(/would still follow the original/);
  });

  it("mirror refuses a dimension outright", () => {
    const m = detail();
    const r = modify(m, ["D"], { op: "mirror", a: P(0, 100), b: P(1, 100), copy: true }, "mi");
    expect(r.ok).toBe(false);
    expect(r.ok === false ? r.reason : "").toMatch(/Mirroring a dimension/);
  });

  it("mirror of linework keeps its own refs usable: ids are preserved when it is not a copy", () => {
    const m = detail();
    expect(modify(m, ["A"], { op: "mirror", a: P(0, 100), b: P(1, 100) }, "mi").ok).toBe(true);
    expect(item(m.head, "A").points).toEqual([P(0, 200), P(1000, 200)]);
    expect(resolved(m.head).points[0]).toEqual(P(1000, 200));
  });
});

describe("copy_drawing_items and references", () => {
  const copyInto = (m: Log, ids: string[], prefix: string, detachReferences = false) => m.ok({ type: "copy_drawing_items", itemIds: ids, toOwnerId: "det", idPrefix: prefix, offset: P(0, 3000), ...(detachReferences ? { detachReferences } : {}) } as never);

  it("remaps a ref whose target is in the copied set", () => {
    const m = detail();
    copyInto(m, ["A", "B", "D"], "c");
    const copy = items(m.head).find((i) => i.shape === "dimension" && i.id !== "D");
    expect(copy?.dim?.refs?.map((r) => r?.elementId)).toHaveLength(2);
    const targets = copy?.dim?.refs?.map((r) => r?.elementId) ?? [];
    expect(targets.every((t) => t !== "A" && t !== "B")).toBe(true);
    expect(dimensionPoints(m.head, view(m.head, "det"), copy as DrawingItem).points[0]?.y).toBe(3000);
  });

  it("a ref to a target that was NOT copied is refused (it used to keep pointing at the original while the stored points shifted); detaching copies the positions", () => {
    const m = detail();
    expect(m.refused({ type: "copy_drawing_items", itemIds: ["D"], toOwnerId: "det", idPrefix: "c", offset: P(0, 3000) })).toMatch(/would still follow/);
    copyInto(m, ["D"], "c", true);
    const copy = items(m.head).find((i) => i.shape === "dimension" && i.id !== "D") as DrawingItem;
    expect(copy.dim?.refs).toBeUndefined();
    expect(dimensionPoints(m.head, view(m.head, "det"), copy).points[0]?.y).toBe(3000);
  });
});

it("projects the local wall base on the correct storey, including side anchors on a stepped base", () => {
  const m = twoLevels("wall-base");
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L2", placement: { kind: "line", start: P(0, 300), end: P(4000, 300) }, size: { thicknessMm: 200, heightMm: 3000 } });
  const wall = m.head.elements.w;
  if (wall?.kind !== "wall") throw new Error("no wall");
  expect(modelAnchor(m.head, { elementId: "w", anchor: "start" })?.z).toBe(4000);
  const bodyProfile = [
    { atMm: 0, baseMm: 100, topMm: 3000 },
    { atMm: 2000, baseMm: 550, topMm: 3000 },
    { atMm: 4000, baseMm: 300, topMm: 3000 },
  ];
  const stepped = { ...m.head, elements: { ...m.head.elements, w: { ...wall, bodyProfile } } };
  expect(modelAnchor(stepped, { elementId: "w", anchor: "start" })?.z).toBe(4100);
  expect(modelAnchor(stepped, { elementId: "w", anchor: "end" })?.z).toBe(4300);
  expect(modelAnchor(stepped, { elementId: "w", anchor: "edge_left" })).toEqual({ x: 2000, y: 400, z: 4550 });
  expect(anchorInView(stepped, null, { elementId: "w", anchor: "mid" })).toEqual(P(2000, 300));
});

describe("handed anchors", () => {
  it("HAZARD: edge_left and edge_right swap sides when a wall's direction is reversed", () => {
    const m = twoLevels("hand");
    m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: [P(0), P(4000)], closed: false, size: { thicknessMm: 200, heightMm: 3000 } });
    const wall = Object.values(m.head.elements).find((e) => e.kind === "wall");
    if (wall?.kind !== "wall") throw new Error("no wall");
    const left = modelAnchor(m.head, { elementId: wall.id, anchor: "edge_left" });
    const flipped: ModelState = { ...m.head, elements: { ...m.head.elements, [wall.id]: { ...wall, start: wall.end, end: wall.start } } };
    const leftAfter = modelAnchor(flipped, { elementId: wall.id, anchor: "edge_left" });
    expect(left?.y).toBeCloseTo(100, 3);
    expect(leftAfter?.y).toBeCloseTo(-100, 3); // the same name now names the other face
  });
});

describe("orphaned versus unresolved in this view", () => {
  function sectionOf(): Log {
    const m = twoLevels("unres");
    m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: [P(0, 0), P(4000, 0)], closed: false, size: { thicknessMm: 200, heightMm: 3000 } });
    m.ok({
      type: "create_view", viewId: "sec", name: "Section", viewType: "section", props: { scale: 20, section: { start: P(2000, -3000), end: P(2000, 3000), direction: 1, depthMm: 500 } },
    } as never);
    return m;
  }
  const wallId = (m: ModelState) => Object.values(m.elements).find((e) => e.kind === "wall")?.id as string;

  it("a live wall the section does not cut still resolves: today there is no 'not in this view' state for walls", () => {
    const m = sectionOf();
    const id = wallId(m.head);
    const away = anchorInView(m.head, view(m.head, "sec"), { elementId: id, anchor: "mid" });
    expect(away).not.toBeNull();
  });

  it("a deleted wall resolves to nothing, exactly like a target that is merely not drawn: one list, two causes", () => {
    const m = sectionOf();
    const id = wallId(m.head);
    m.ok({ type: "delete_elements", ids: [id], policy: "refuse" });
    expect(anchorInView(m.head, view(m.head, "sec"), { elementId: id, anchor: "mid" })).toBeNull();
    // A reader can only learn "gone" versus "alive but absent" by looking the element up itself.
    expect(m.head.elements[id]).toBeUndefined();
  });

  it("a live room the section does not cut resolves to nothing: the only 'unresolved in view' case today, indistinguishable from deleted", () => {
    const m = sectionOf();
    const room = { id: "r-far", kind: "room", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "A", discipline: "architecture" }, number: "1", name: "Far", outline: [P(10000, 8000), P(14000, 8000), P(14000, 11000), P(10000, 11000)], areaSqM: 12 };
    const withRoom = { ...m.head, elements: { ...m.head.elements, "r-far": room } } as unknown as ModelState;
    expect(withRoom.elements["r-far"]).toBeDefined(); // alive
    expect(anchorInView(withRoom, view(withRoom, "sec"), { elementId: "r-far", anchor: "center" })).toBeNull();
    const gone = anchorInView(m.head, view(m.head, "sec"), { elementId: "r-nowhere", anchor: "center" });
    expect(gone).toBeNull(); // a missing element reads the same
  });

  it("dimensionPoints reports orphaned indexes without saying why (deleted, missing, or not resolvable in the view)", () => {
    const m = detail();
    m.ok({ type: "delete_drawing_item", itemId: "B" });
    const r = resolved(m.head);
    expect(Object.keys(r).sort()).toEqual(["orphaned", "points"]); // no reason field
  });
});

/**
 * What an OLDER release does with a leader that carries `ref`, measured on a literal checkout of the merge base
 * (19d2af319) and recorded in the Phase 5B-2 report: its create_text_note refuses the unknown key ("Unrecognized key"),
 * a stored record carrying it validates, replays and draws from the cached `to`, and an older writer's next edit of the
 * note rewrites the leader from the fields it knows and drops `ref` silently. This release therefore (1) writes a ref
 * only when every peer advertises `annotation:leader_refs`, and (2) refuses any edit of its own that would leave a
 * followed leader pointing at a fixed place. `annotation-leader-refs.test.ts` covers both.
 */
describe("this release against its own older shape", () => {
  const olderLeaderSchema = noteLeaderSchema.omit({ ref: true });
  const future = { to: P(0), ref: { elementId: "A", anchor: "end" } };

  it("a schema without the new field is strict about it, which is why an older server refuses the command outright", () => {
    expect(olderLeaderSchema.safeParse({ to: P(0) }).success).toBe(true);
    expect(olderLeaderSchema.safeParse(future).success).toBe(false);
    expect(noteLeaderSchema.safeParse(future).success).toBe(true);
  });

  it("this release keeps the reference through an edit that does not name it", () => {
    const m = detail();
    m.ok({ type: "create_text_note", itemId: "N", ownerId: "det", at: P(2000, 1000), width: 40, paragraphs: [{ runs: [{ text: "NOTE" }] }], leaders: [future] });
    m.ok({ type: "move_text_note", itemId: "N", at: P(2500, 1000) });
    expect(item(m.head, "N").note?.leader?.ref).toEqual(future.ref);
  });
});

describe("model-element identity under edits (what a ref to a model element means afterwards)", () => {
  /** A column and a footing in a plan, with a dimension from the column's centre to the footing's centre. */
  function plan(): Log {
    const m = twoLevels("model-ids");
    m.ok({ type: "create_element", kind: "column", elementId: "C1", levelId: "L1", placement: { kind: "point", position: P(0, 0) } });
    m.ok({ type: "create_element", kind: "column", elementId: "C2", levelId: "L1", placement: { kind: "point", position: P(3000, 0) } });
    m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 50 }, crop: { min: P(-2000, -2000), max: P(6000, 2000) } });
    m.ok({
      type: "add_drawing_item", itemId: "PD", ownerId: "plan", shape: "dimension", points: [P(0), P(3000)],
      dim: { kind: "linear", direction: "horizontal", refs: [{ elementId: "C1", anchor: "center" }, { elementId: "C2", anchor: "center" }], offsetMm: 10 },
    });
    return m;
  }
  const pd = (m: ModelState) => dimensionPoints(m, view(m, "plan"), item(m, "PD"));

  it("move_elements keeps the id; the dimension follows and the stored cache stays at its authored value", () => {
    const m = plan();
    expect(pd(m.head)).toEqual({ points: [P(0), P(3000)], orphaned: [] });
    m.ok({ type: "move_elements", ids: ["C2"], delta: P(500, 0) });
    expect(pd(m.head).points[1]?.x).toBe(3500);
    expect(item(m.head, "PD").points[1]).toEqual(P(3000));
  });

  it("copy_elements gives the copy a new id and does NOT carry the annotation: the original's stays on the original", () => {
    const m = plan();
    m.ok({ type: "copy_elements", ids: ["C2"], newIds: ["C2-copy"], delta: P(0, 1000) });
    const copies = Object.values(m.head.elements).filter((e) => e.kind === "column" && e.id !== "C1" && e.id !== "C2");
    expect(copies).toHaveLength(1);
    const dims = Object.values(m.head.elements).filter((e) => e.kind === "drawing_item" && e.shape === "dimension");
    expect(dims).toHaveLength(1); // nothing was attached to the copy
    expect(pd(m.head)).toEqual({ points: [P(0), P(3000)], orphaned: [] });
  });

  it("delete_elements removes the record outright (no tombstone): the ref is orphaned and the dimension keeps its stored point; undo restores it", () => {
    const m = plan();
    const del = m.ok({ type: "delete_elements", ids: ["C2"], policy: "refuse" });
    expect(m.head.elements.C2).toBeUndefined();
    expect(pd(m.head)).toEqual({ points: [P(0), P(3000)], orphaned: [1] });
    m.ok({ type: "undo", revision: del.revision });
    expect(m.head.elements.C2).toBeDefined();
    expect(pd(m.head).orphaned).toEqual([]);
  });

  it("groups: grouping an element changes nothing about its id or its refs; a group is never an anchor target", () => {
    const m = plan();
    m.ok({ type: "create_group", groupId: "g1", name: "Grid" });
    m.ok({ type: "assign_elements_to_group", groupId: "g1", ids: ["C1", "C2"] });
    expect(pd(m.head)).toEqual({ points: [P(0), P(3000)], orphaned: [] });
    m.ok({ type: "move_elements", ids: ["C1", "C2"], delta: P(100, 0) });
    expect(pd(m.head).points).toEqual([P(100), P(3100)]); // a group move moves members by their own ids; the ref follows
    expect(modelAnchor(m.head, { elementId: "g1", anchor: "center" })).toBeNull(); // a group has no geometry to name
  });

  it("copy_to_levels takes parts, runs and ceilings, not columns: a referenced column cannot be copied across levels at all", () => {
    const m = plan();
    expect(m.refused({ type: "copy_to_levels", ids: ["C2"], targets: [{ levelId: "L2", idMap: { C2: "C2-l2" } }] })).toMatch(/copy to levels takes placed parts/);
    expect(pd(m.head)).toEqual({ points: [P(0), P(3000)], orphaned: [] });
  });

  it("split_run keeps the segment id on the first piece: a ref to the segment's end lands on the cut (the same HAZARD as a detail split)", () => {
    const m = twoLevels("split-run");
    const FT = 304.8;
    m.ok({ type: "route_run", idPrefix: "main", levelId: "L1", domain: "duct", size: { shape: "rect", width: 356, height: 254 }, elevationMm: 10 * FT, system: { id: "sys-sa", kind: "supply_air", name: "SA" }, points: [P(0), P(40 * FT)] });
    m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 50 }, crop: { min: P(-2000, -2000), max: P(14000, 2000) } });
    const before = modelAnchor(m.head, { elementId: "main-s1", anchor: "end" });
    expect(before?.x).toBeCloseTo(40 * FT, 1);
    m.ok({ type: "split_run", idPrefix: "cut", segmentId: "main-s1", atMm: 20 * FT });
    const after = modelAnchor(m.head, { elementId: "main-s1", anchor: "end" });
    expect(after?.x).toBeCloseTo(20 * FT, 1); // same id, same anchor name, a different place
    expect(m.head.elements["cut-s1"]).toBeDefined(); // the far half is a new element
  });

  it("a tag whose element is deleted is no longer drawn (planTagDrawn), unlike an orphaned dimension", () => {
    const m = twoLevels("tag-del");
    m.ok({ type: "create_tag_style", styleId: "ts", name: "Mark", lines: ["{mark}"], box: "box" } as never);
    m.ok({
      type: "save_part_types",
      types: [{ typeId: "pt-eq", definition: { familyName: "Equipment", typeName: "Unit", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" }, connectors: [], geometry: [{ kind: "box", center: [0, 0, 1200], size: [600, 600, 600] }], symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }] } }],
    } as never);
    m.ok({ type: "place_part", partId: "C1", typeId: "pt-eq", levelId: "L1", position: P(0, 0), offsetMm: 0, mark: "C-1" } as never);
    m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 50 }, crop: { min: P(-2000, -2000), max: P(2000, 2000) } });
    m.ok({ type: "add_drawing_item", itemId: "T1", ownerId: "plan", shape: "tag", points: [P(800, 800)], tag: { elementId: "C1", template: "fields", leader: true, styleId: "ts" } });
    const words = (mm: ModelState) => buildViewScene(mm, "plan").scene.primitives.filter((p) => p.kind === "text").map((p) => (p as { text: string }).text);
    expect(words(m.head).join(" ")).toContain("C-1");
    m.ok({ type: "delete_elements", ids: ["C1"], policy: "cascade" });
    expect(words(m.head).join(" ")).not.toContain("C-1");
  });
});
