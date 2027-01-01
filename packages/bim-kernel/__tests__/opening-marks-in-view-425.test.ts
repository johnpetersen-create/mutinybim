/** @jest-environment node */
// One door's or window's own mark moved or hidden in one plan (#425).
import { buildViewScene, canonicalJson, resolveViewProps, validateModel, type Command, type OpeningMarkPlacement } from "../src";
import { ALL, K15Model } from "./k15-fixtures";

const SCALE = 50;
function site(turn?: { readonly orientation: "working_angle"; readonly workingAngleDeg: number }) {
  const m = new K15Model();
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "lvl-1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, size: { heightMm: 3000, thicknessMm: 150 } } as Command);
  for (const [id, s] of [["d1", 1500], ["d2", 3500]] as const) m.ok({ type: "create_hosted", elementId: id, kind: "opening", openingType: "door", hostId: "w", s, side: 1, mark: id.toUpperCase(), size: { widthMm: 900, heightMm: 2100 } } as Command);
  for (const viewId of ["a", "b"]) m.ok({ type: "create_view", viewId, name: viewId, viewType: "floor_plan", crop: { min: { x: -2000, y: -3000 }, max: { x: 8000, y: 3000 } }, props: { level: "lvl-1", scale: SCALE, ...turn } } as Command);
  return m;
}
const set = (openingMarks: Record<string, OpeningMarkPlacement>, viewId = "a"): Command => ({ type: "set_view_properties", viewId, props: { openingMarks } }) as Command;
const texts = (m: K15Model, viewId = "a") => buildViewScene(m.head, viewId, []).scene.primitives.flatMap((p) => (p.kind === "text" ? [[p.text, p.at.x, p.at.y] as const] : []));
const at = (m: K15Model, mark: string, viewId = "a") => texts(m, viewId).filter(([t]) => t === mark).map(([, x, y]) => ({ x, y }));

it("moves one mark on paper, in one view, and leaves the door, its mark and the other view alone", () => {
  const m = site();
  const [was] = at(m, "D1");
  const other = texts(m, "b");
  const door = m.head.elements.d1;
  if (!was) throw new Error("the plan prints no D1");
  m.ok(set({ d1: { move: { x: 4, y: 6 } } }));
  const now = at(m, "D1");
  expect(now).toHaveLength(1);
  expect(now[0]?.x).toBeCloseTo(was.x + 4, 6);
  expect(now[0]?.y).toBeCloseTo(was.y - 6, 6);
  expect(texts(m, "b")).toEqual(other);
  expect(m.head.elements.d1).toEqual(door);
  expect(validateModel(m.head)).toEqual([]);
});

it("moves right and up on the page on a turned plan", () => {
  const m = site({ orientation: "working_angle", workingAngleDeg: 30 });
  const [was] = at(m, "D1");
  if (!was) throw new Error("the plan prints no D1");
  m.ok(set({ d1: { move: { x: 5, y: 3 } } }));
  expect(at(m, "D1")[0]?.x).toBeCloseTo(was.x + 5, 6);
  expect(at(m, "D1")[0]?.y).toBeCloseTo(was.y - 3, 6);
});

it("hides one mark but not its door, and prints it again", () => {
  const m = site();
  const before = buildViewScene(m.head, "a", []).scene.primitives;
  m.ok(set({ d1: { hidden: true } }));
  const hidden = buildViewScene(m.head, "a", []).scene.primitives;
  expect([at(m, "D1").length, at(m, "D2").length]).toEqual([0, 1]);
  // Only the text went: the door's lines are all there.
  expect(hidden).toEqual(before.filter((p) => !(p.kind === "text" && p.text === "D1")));
  m.ok(set({}));
  expect(buildViewScene(m.head, "a", []).scene.primitives).toEqual(before);
  expect(m.head.elements.a?.kind === "view" && m.head.elements.a.props).not.toHaveProperty("openingMarks");
});

it("the category switch still turns every mark off, moved or not", () => {
  const m = site();
  m.ok(set({ d1: { move: { x: 4, y: 0 } } }));
  m.ok({ type: "set_view_properties", viewId: "a", props: { categoryOverrides: { opening_tags: { visible: false } } } } as Command);
  expect(at(m, "D1").length + at(m, "D2").length).toBe(0);
});

it("a placed tag prints in place of the mark, moved or hidden, and never beside it", () => {
  for (const mark of [{ move: { x: 4, y: 0 } }, { hidden: true as const }]) {
    const m = site();
    m.ok(set({ d1: mark }));
    m.ok({ type: "add_drawing_item", itemId: "t1", ownerId: "a", shape: "tag", points: [{ x: 1500, y: 1500 }], tag: { elementId: "d1", template: "mark", leader: false } } as Command);
    expect(at(m, "D1")).toHaveLength(1);
  }
});

it("keeps the marks through save, reopen, undo and a copied view", () => {
  const m = site();
  const before = m.head;
  const made = m.ok(set({ d1: { hidden: true }, d2: { move: { x: 0, y: -4 } } }));
  const reopened = JSON.parse(canonicalJson(m.head)) as typeof m.head;
  expect(buildViewScene(reopened, "a", []).scene.primitives).toEqual(buildViewScene(m.head, "a", []).scene.primitives);
  m.ok({ type: "undo", revision: made.revision });
  expect(canonicalJson(m.head.elements.a?.kind === "view" ? m.head.elements.a.props : null)).toBe(canonicalJson(before.elements.a?.kind === "view" ? before.elements.a.props : null));
});

it("refuses what prints no such mark, and an older server that can't keep it", () => {
  const m = site();
  expect(m.refused(set({ w: { hidden: true } }))).toMatch(/isn't a door, window or opening/);
  expect(m.refused(set({ gone: { hidden: true } }))).toMatch(/isn't in this model/);
  expect(m.refused(set({ d1: {} }))).toMatch(/how far to move/);
  m.ok({ type: "create_view", viewId: "e", name: "e", viewType: "elevation", crop: { min: { x: 0, y: 0 }, max: { x: 5000, y: 3000 } }, props: { scale: SCALE, section: { start: { x: 0, y: -1000 }, end: { x: 6000, y: -1000 }, depthMm: 2000, direction: 1 } } } as Command);
  expect(m.refused(set({ d1: { hidden: true } }, "e"))).toMatch(/Only a floor or ceiling plan/);
  expect(m.refused(set({ d1: { hidden: true } }), (f) => f !== "views:opening_marks" && ALL(f))).toMatch(/older version/);
});

it("a mark kept from a deleted door doesn't stop the next one from moving", () => {
  const m = site();
  m.ok(set({ d1: { hidden: true } }));
  m.ok({ type: "delete_elements", ids: ["d1"], policy: "cascade" } as Command);
  m.ok(set({ d1: { hidden: true }, d2: { move: { x: 2, y: 0 } } }));
  const view = m.head.elements.a;
  expect(view?.kind === "view" && resolveViewProps(m.head.elements, view).props.openingMarks?.d2).toEqual({ move: { x: 2, y: 0 } });
});
