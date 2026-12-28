/**
 * @jest-environment node
 *
 * A level hides in one section or elevation by the rule every other element there follows (`elementLook`): its id in
 * the view's hidden elements, or its category switched off.
 *
 * Fails on the previous code: every level's line and head printed whatever the view hid, with no message.
 */
import { buildViewScene, elementLook, type ModelState, type Primitive, type ViewElement } from "../src";
import { element, twoLevels, type Log } from "./a13a-fixtures";

type Raw = Readonly<Record<string, unknown>>;

function addView(m: Log, viewId: string, props: Raw = {}, viewType = "section"): void {
  m.ok({
    type: "create_view", viewId, name: viewId, viewType, crop: { min: { x: 0, y: -3000 }, max: { x: 10_000, y: 7000 } },
    props: { scale: 50, section: { start: { x: 0, y: 0 }, end: { x: 10_000, y: 0 }, depthMm: 3000, direction: 1 }, ...props },
  });
}

/** Level 1 (0), Level 2 (4 m) and any others, in an empty view 10 m high. */
function section(props: Raw = {}, levels: Readonly<Record<string, number>> = {}, viewType = "section"): Log {
  const m = twoLevels("levels-hidden-in-views");
  for (const [levelId, elevationMm] of Object.entries(levels)) m.ok({ type: "create_level", levelId, name: levelId, elevationMm });
  addView(m, "sec", props, viewType);
  return m;
}

const hide = (m: Log, ids: readonly string[]) => m.ok({ type: "set_view_properties", viewId: "sec", props: { hiddenElementIds: [...ids] } });
const prims = (m: ModelState, viewId = "sec"): readonly Primitive[] => buildViewScene(m, viewId).scene.primitives;
const words = (m: ModelState) => prims(m).flatMap((p) => (p.kind === "text" ? [p.text] : []));
/** The level names on the heads. */
const heads = (m: ModelState, viewId = "sec") => prims(m, viewId).flatMap((p, i, all) => {
  const name = all[i - 1];
  return p.kind === "text" && p.text.startsWith("EL. ") && name?.kind === "text" ? [name.text] : [];
});
/** The dashed datum lines. */
const datums = (m: ModelState) => prims(m).flatMap((p) => (p.kind === "line" && p.dash?.join() === "8,2,1.5,2" ? [p] : []));

describe("levels hidden in one section or elevation", () => {
  it.each(["section", "elevation"])("a level hidden in one %s loses its line and head there, and nowhere else", (viewType) => {
    const m = section({}, { Joists: 2000 }, viewType);
    addView(m, "other", {}, viewType);
    const before = prims(m.head);
    expect(heads(m.head)).toHaveLength(3);
    expect(datums(m.head)).toHaveLength(3);

    hide(m, ["Joists"]);
    expect(heads(m.head)).toEqual(["LEVEL 1", "LEVEL 2"]);
    expect(datums(m.head)).toHaveLength(2);
    expect(heads(m.head, "other")).toHaveLength(3);

    hide(m, []);
    expect(prims(m.head)).toEqual(before);
  });

  it("follows the view's Levels category as other elements follow theirs", () => {
    const m = section({ categoryOverrides: { "gen.level": { visible: false } } });
    expect(elementLook(m.head, element(m.head, "sec") as ViewElement, element(m.head, "L1")).visible).toBe(false);
    expect(heads(m.head)).toEqual([]);
    expect(datums(m.head)).toEqual([]);
  });

  it("prints no stand-in level when every level is hidden, whether or not the view names one", () => {
    for (const props of [{}, { level: "Level 1" }, { level: "Level 2" }]) {
      const m = section(props);
      hide(m, ["L1", "L2"]);
      expect(words(m.head)).toEqual([]);
      expect(datums(m.head)).toEqual([]);
    }
  });

  it("still prints the view's own floor when no level in the model stands for it", () => {
    const m = section({ level: "Mezzanine", levelElevationMm: 2000 });
    hide(m, ["L1", "L2"]);
    expect(heads(m.head)).toEqual(["MEZZANINE"]);
    const view = element(m.head, "sec") as ViewElement;
    const { level: _level, levelElevationMm: _elevation, ...props } = view.props ?? {};
    expect(heads({ ...m.head, elements: { sec: { ...view, props } } })).toEqual(["LEVEL"]);
  });

  it("makes no room for a hidden level's head: the one it crowded goes back to its own height", () => {
    const m = section({}, { Ledge: 4050 });
    const alone = prims(section().head);
    expect(datums(m.head)[0]!.b.x).toBeLessThan(datums(section().head)[0]!.b.x);
    hide(m, ["Ledge"]);
    expect(prims(m.head)).toEqual(alone);
  });
});
