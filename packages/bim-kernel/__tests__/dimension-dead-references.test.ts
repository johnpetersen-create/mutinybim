/** @jest-environment node */
/** A dimension follows a point its element has. A new reference to one it lacks is refused in words; one stored already still opens, draws and can be edited. */
import { asElementId, asRevision, buildViewScene, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type AnchorRef, type Command, type ModelState } from "../src";

const run = (m: ModelState, command: Command) => withUpgradePolicy(() => true, () => executeCommand(m, command));
function ok(m: ModelState, ...commands: Command[]): ModelState {
  for (const command of commands) {
    const done = run(m, command);
    if (!done.ok) throw new Error(`${command.type}: ${done.error.message}`);
    m = { ...done.model, revision: asRevision(m.revision + 1) };
  }
  return m;
}
const CUT = { start: { x: -1000, y: 1000 }, end: { x: 7000, y: 1000 }, direction: 1 as const, depthMm: 5000 };
const model = (): ModelState =>
  ok(
    { modelId: "dead-refs", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element", kind: "wall", elementId: "w", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 2000 }, end: { x: 6000, y: 2000 } }, values: {} },
    { type: "create_element", kind: "column", elementId: "c", levelId: "L1", placement: { kind: "point", position: { x: 3000, y: 3000 }, rotationDeg: 0 }, values: {} },
    { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: -1000, y: -1000 }, max: { x: 7000, y: 5000 } }, props: { level: "Level 1", scale: 50 } },
    { type: "create_view", viewId: "cut", name: "Section", viewType: "section", crop: { min: { x: 0, y: -500 }, max: { x: 8000, y: 4000 } }, props: { scale: 50, section: CUT } },
    { type: "add_drawing_item", itemId: "line", ownerId: "plan", shape: "line", points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }] },
  );
const dimension = (ownerId: string, refs: (AnchorRef | null)[], itemId = "d"): Command => ({ type: "add_drawing_item", itemId, ownerId, shape: "dimension", points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }], dim: { kind: "linear", direction: "horizontal", offsetMm: 8, refs } });
const refused = (m: ModelState, command: Command) => {
  const done = run(m, command);
  return done.ok ? null : done.error.message;
};

it("refuses a level's point, and says how to place that end instead", () => {
  for (const view of ["plan", "cut"]) for (const anchor of ["center", "start"] as const) expect(refused(model(), dimension(view, [{ elementId: "L1", anchor }, null]))).toMatch(/can't follow a level yet.*Leave its reference out/);
});

it("refuses a plan side of an element that has none, and lists the points it has", () => {
  expect(refused(model(), dimension("plan", [null, { elementId: "w", anchor: "edge_minx" }]))).toBe('A wall has no "edge_minx" for a dimension to follow. It has start, end, mid, center, insertion, edge_left, edge_right.');
  expect(refused(model(), dimension("plan", [{ elementId: "line", anchor: "start", index: 7 }, null]))).toBe("That line has 2 points, so it has no point 7. Points count from 0.");
});

it("checks indexed drawing anchors exactly where the resolver uses the index", () => {
  const m = model();
  for (const anchor of ["insertion", "edge_left", "edge_minx"] as const) {
    expect(refused(m, dimension("plan", [{ elementId: "line", anchor, index: 7 }, null]))).toMatch(/no point 7/);
    expect(refused(m, dimension("plan", [{ elementId: "line", anchor, index: 1 }, null]))).toBeNull();
  }
  for (const anchor of ["end", "center", "mid"] as const) {
    expect(refused(m, dimension("plan", [{ elementId: "line", anchor, index: 7 }, null]))).toBeNull();
  }
});

it("takes every point the element has", () => {
  const good: AnchorRef[] = [{ elementId: "w", anchor: "start" }, { elementId: "w", anchor: "edge_left" }, { elementId: "c", anchor: "edge_maxx" }, { elementId: "c", anchor: "center" }, { elementId: "line", anchor: "start", index: 1 }, { elementId: "line", anchor: "end" }];
  for (const ref of good) expect([ref, refused(model(), dimension("plan", [ref, null]))]).toEqual([ref, null]);
});

/** A model saved before references were checked. */
function saved(): ModelState {
  const m = ok(model(), dimension("cut", [null, { elementId: "w", anchor: "end" }]));
  const item = m.elements["d"];
  if (item?.kind !== "drawing_item" || !item.dim) throw new Error("no dimension");
  return { ...m, elements: { ...m.elements, [asElementId("d")]: { ...item, dim: { ...item.dim, refs: [{ elementId: "L1", anchor: "center" }, { elementId: "w", anchor: "end" }] } } } };
}

it("still draws a stored dimension with a dead reference, and lets it change", () => {
  const m = saved();
  expect(buildViewScene(m, "cut").scene.primitives.some((p) => p.kind === "text" && p.noteId === "d")).toBe(true);
  const item = m.elements["d"];
  if (item?.kind !== "drawing_item" || !item.dim) throw new Error("no dimension");
  const change = (refs: NonNullable<typeof item.dim>["refs"]): Command => ({ type: "update_drawing_item", itemId: "d", dim: { ...item.dim!, offsetMm: 20, ...(refs ? { refs } : {}) } });
  expect(refused(m, change(item.dim.refs))).toBeNull();
  const dead = { elementId: "L1", anchor: "center" } as const;
  expect(refused(m, change([dead, dead]))).toMatch(/can't follow a level yet/);
  expect(refused(m, change([null, dead]))).toMatch(/can't follow a level yet/);
  // A different dead reference is new, so it is refused.
  expect(refused(m, change([{ elementId: "L1", anchor: "mid" }, { elementId: "w", anchor: "end" }]))).toMatch(/can't follow a level yet/);
});

it("lets a dimension change after its element was deleted", () => {
  const m = ok(model(), dimension("plan", [{ elementId: "c", anchor: "center" }, null]), { type: "delete_elements", ids: ["c"], policy: "refuse" });
  const item = m.elements["d"];
  if (item?.kind !== "drawing_item" || !item.dim || item.deleted) throw new Error("the dimension went with its element");
  expect(refused(m, { type: "update_drawing_item", itemId: "d", dim: { ...item.dim, offsetMm: 20 } })).toBeNull();
});
