/**
 * @jest-environment node
 *
 * A sheet's keynote list prints the keys of what its views show. In a section or elevation, an element wholly behind
 * others is not drawn, so its key stays off the list. A gap to see through, a view that shows hidden edges, and a
 * keynote tag placed on the element each keep it.
 *
 * Fails on the previous code: the list read the view's depth and crop only, so it printed keys for things no one can see.
 */
import { buildSheetSceneFor, renderKeynotesTable, sheetKeynoteKeys, type ModelState, type Sheet } from "../src";
import { element, twoLevels, type Log } from "./a13a-fixtures";

type Raw = Readonly<Record<string, unknown>>;
type Vec = { readonly x: number; readonly y: number };

const WALL = { heightMm: 3000, thicknessMm: 200 };
/** Seen from the south: `y` grows away from the viewer. */
const FROM_SOUTH = { start: { x: -1000, y: -1000 }, end: { x: 9000, y: -1000 }, depthMm: 12000, direction: 1 };
const table = { id: "zz:keynote_table:test", revision: 1, name: "Keynotes", keynotes: [{ key: "B", text: "Box." }, { key: "W", text: "Wall." }] };

const wall = (m: Log, id: string, a: Vec, b: Vec, size: Raw = {}) =>
  m.ok({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", placement: { kind: "line", start: a, end: b }, size: { ...WALL, ...size } });
/** A free-standing pier, 1 m wide unless told otherwise. */
const box = (m: Log, id: string, at: Vec, size: { readonly widthMm?: number; readonly heightMm?: number } = {}) => {
  const half = (size.widthMm ?? 1000) / 2;
  wall(m, id, { x: at.x - half, y: at.y }, { x: at.x + half, y: at.y }, { heightMm: size.heightMm ?? 1500, thicknessMm: 600 });
};
const key = (m: Log, id: string, keynote: string) => m.ok({ type: "set_element_values", elementIds: [id], values: { keynote } });
const view = (m: Log, id: string, props: Raw = {}, crop: Raw = { min: { x: -1000, y: -500 }, max: { x: 11000, y: 5000 } }, viewType = "elevation") => {
  m.ok({ type: "create_view", viewId: id, name: id, viewType, crop, props: { scale: 50, ...(viewType === "floor_plan" ? { level: "Level 1" } : { section: FROM_SOUTH }), ...props } });
  m.ok({ type: "place_viewport", viewportId: `vp-${id}`, sheetId: "s1", viewId: id, center: { x: 300, y: 300 } });
};

/** A 6 m wall, a keyed box 2 m behind it, and a sheet whose only view is the wall's elevation. */
function boxBehindWall(opts: { readonly size?: { readonly widthMm?: number; readonly heightMm?: number }; readonly at?: Vec; readonly wall?: boolean } = {}): Log {
  const m = twoLevels("keynotes-behind-others");
  m.ok({ type: "create_sheet", sheetId: "s1", number: "A-201", name: "Elevation" });
  if (opts.wall !== false) wall(m, "front", { x: 0, y: 0 }, { x: 6000, y: 0 });
  box(m, "box", opts.at ?? { x: 3000, y: 2000 }, opts.size);
  key(m, "box", "B");
  return m;
}

const sheetOf = (m: ModelState): Sheet => {
  const s = element(m, "s1");
  if (s.kind !== "sheet") throw new Error("not a sheet");
  return s;
};
const listed = (m: Log) => sheetKeynoteKeys(m.head, sheetOf(m.head));

describe("a keyed element behind others in an elevation", () => {
  it("is off the list, in the printed table and its text alike", () => {
    const m = boxBehindWall();
    key(m, "front", "W");
    view(m, "south");
    expect(listed(m)).toEqual(["W"]);
    m.ok({ type: "add_field_block", itemId: "kn", sheetId: "s1", at: { x: 600, y: 40 }, block: { template: "Keynotes", table: { kind: "keynotes", sheetId: "s1", table } } });
    const printed = buildSheetSceneFor(m.head, "s1", { projectName: "Test" }).primitives.flatMap((p) => (p.kind === "text" && p.noteId === "kn" ? [p.text] : []));
    expect(printed).toContain("W");
    expect(printed).not.toContain("B");
    expect(renderKeynotesTable(m.head, { kind: "keynotes", sheetId: sheetOf(m.head).id, table }).text).toBe("W  Wall.");
  });

  it.each([
    ["taller than the wall", { size: { heightMm: 3200 } }],
    ["past the end of the wall", { at: { x: 6200, y: 2000 } }],
    ["in front of the wall", { at: { x: 3000, y: -600 } }],
    ["with no wall", { wall: false }],
  ] as const)("stays on the list %s", (_what, opts) => {
    const m = boxBehindWall(opts);
    view(m, "south");
    expect(listed(m)).toEqual(["B"]);
  });

  it("is hidden by several walls together, whose ends meet in front of it", () => {
    const m = boxBehindWall({ wall: false });
    wall(m, "left", { x: 0, y: 0 }, { x: 3000, y: 0 });
    wall(m, "right", { x: 3000, y: 0 }, { x: 6000, y: 0 });
    view(m, "south");
    expect(listed(m)).toEqual([]);
  });

  it("stays on the list where only its middle shows through a gap, though none of its edges do", () => {
    const m = boxBehindWall({ wall: false, size: { widthMm: 3000, heightMm: 2500 } });
    wall(m, "left", { x: 0, y: 0 }, { x: 2800, y: 0 });
    wall(m, "right", { x: 3200, y: 0 }, { x: 6000, y: 0 });
    // Closes the gap's foot and head.
    wall(m, "foot", { x: 2700, y: 300 }, { x: 3300, y: 300 }, { heightMm: 800 });
    view(m, "south");
    expect(listed(m)).toEqual(["B"]);
    wall(m, "infill", { x: 2700, y: 600 }, { x: 3300, y: 600 });
    expect(listed(m)).toEqual([]);
  });

  it("is judged inside the crop only", () => {
    const m = boxBehindWall({ at: { x: 6000, y: 2000 } });
    const upTo = (x: number) => ({ min: { x: 0, y: -500 }, max: { x, y: 5000 } });
    // Along the cut, the wall ends 7,000 from its start (100 is half the wall's thickness).
    view(m, "tight", {}, upTo(6900));
    expect(listed(m)).toEqual([]);
    view(m, "wide", {}, upTo(8000));
    expect(listed(m)).toEqual(["B"]);
  });

  it("stays on the list where a sloped crop shows only its foot", () => {
    // The box stands from 3.5 m to 4.5 m along the cut and 1.5 m high. The crop's edge falls to the right.
    const downTo = (x: number) => ({ cropView: true, cropPolygon: [{ x: 0, y: 0 }, { x, y: 0 }, { x: 0, y: 3000 }] });
    const m = boxBehindWall({ wall: false });
    view(m, "past", downTo(3400));
    expect(listed(m)).toEqual([]);
    view(m, "foot", downTo(4000));
    expect(listed(m)).toEqual(["B"]);
  });

  it.each([
    ["wireframe", { visualStyle: "wireframe" }],
    ["hidden edges dashed", { showHiddenLines: true }],
    ["walls' hidden edges dashed", { hiddenLineCategories: ["walls"] }],
  ])("stays on the list when the view still draws it: %s", (_what, props) => {
    const m = boxBehindWall();
    view(m, "south", props);
    const count = (state: ModelState) => buildSheetSceneFor(state, "s1", { projectName: "Test" }).primitives.length;
    const drawn = count(m.head);
    const keys = listed(m);
    m.ok({ type: "delete_elements", ids: ["box"], policy: "disconnect" });
    expect(drawn).toBeGreaterThan(count(m.head));
    expect(keys).toEqual(["B"]);
  });

  it("stays on the list while something else shows the key: another view, or another element", () => {
    const m = boxBehindWall();
    view(m, "south");
    expect(listed(m)).toEqual([]);
    view(m, "plan", {}, { min: { x: -1000, y: -1000 }, max: { x: 9000, y: 5000 } }, "floor_plan");
    expect(listed(m)).toEqual(["B"]);
    m.ok({ type: "remove_viewport", viewportId: "vp-plan" });
    expect(listed(m)).toEqual([]);
    box(m, "second", { x: 8000, y: 0 });
    key(m, "second", "B");
    expect(listed(m)).toEqual(["B"]);
  });

  it("keeps the key of an element someone tagged there, since the tag still prints it", () => {
    const m = boxBehindWall();
    view(m, "south");
    const tagTexts = () => buildSheetSceneFor(m.head, "s1", { projectName: "Test" }).primitives.filter((p) => p.kind === "text" && p.text === "B").length;
    expect(tagTexts()).toBe(0);
    m.ok({ type: "add_drawing_item", itemId: "tag", ownerId: "south", shape: "tag", points: [{ x: 4000, y: 3500 }], tag: { elementId: "box", template: "fields", fields: ["keynote"], leader: true } });
    expect(tagTexts()).toBe(1);
    expect(listed(m)).toEqual(["B"]);
    m.ok({ type: "set_view_properties", viewId: "south", props: { hiddenCategories: ["explicit_tags"] } });
    expect(tagTexts()).toBe(0);
    expect(listed(m)).toEqual([]);
  });

  it("does not count a tag that prints something other than the keynote", () => {
    const m = boxBehindWall();
    view(m, "south");
    m.ok({ type: "add_drawing_item", itemId: "tag", ownerId: "south", shape: "tag", points: [{ x: 4000, y: 3500 }], tag: { elementId: "box", template: "mark", leader: true } });
    expect(listed(m)).toEqual([]);
  });
});

describe("a keyed pipe", () => {
  const pipe = (y: number, detailLevel?: string): Log => {
    const m = boxBehindWall({ at: { x: 3000, y: 2000 } });
    m.ok({ type: "route_run", idPrefix: "p", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 1000, material: "pvc" }, elevationMm: 750, system: { id: "sys", kind: "sanitary", name: "Sanitary" }, points: [{ x: 1500, y }, { x: 4500, y }] });
    key(m, "p-s1", "P");
    view(m, "south", detailLevel ? { detailLevel } : {});
    return m;
  };
  it("is off the list behind the wall, drawn as a line or at its size", () => {
    expect(listed(pipe(1000))).toEqual([]);
    expect(listed(pipe(1000, "fine"))).toEqual([]);
  });
  it("is on the list in front of the wall", () => expect(listed(pipe(-600))).toEqual(["P"]));
  it("hides what is behind it only at its own size: drawn as a line it hides nothing", () => {
    const small = (detailLevel?: string) => {
      const m = pipe(-600, detailLevel);
      m.ok({ type: "delete_elements", ids: ["front", "box"], policy: "disconnect" });
      box(m, "low", { x: 3000, y: 2000 }, { widthMm: 400, heightMm: 900 });
      wall(m, "foot", { x: 0, y: 0 }, { x: 6000, y: 0 }, { heightMm: 600 });
      key(m, "low", "L");
      return listed(m);
    };
    expect(small()).toEqual(["L", "P"]);
    expect(small("fine")).toEqual(["P"]);
  });
});

describe("a keyed ceiling", () => {
  const room = (section: Raw, viewType: string): Log => {
    const m = twoLevels("keynotes-ceiling");
    m.ok({ type: "create_sheet", sheetId: "s1", number: "A-201", name: "Elevation" });
    wall(m, "south-wall", { x: 0, y: 0 }, { x: 6000, y: 0 });
    m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "clg", levelId: "L1", outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }], heightMm: 2700, thicknessMm: 32 }] });
    key(m, "clg", "C");
    view(m, "v", { section: { ...FROM_SOUTH, ...section } }, undefined, viewType);
    return m;
  };
  it("is off an exterior elevation's list, behind the wall", () => expect(listed(room({}, "elevation"))).toEqual([]));
  it("is on the list of a section through its room", () =>
    expect(listed(room({ start: { x: -1000, y: 2000 }, end: { x: 9000, y: 2000 } }, "section"))).toEqual(["C"]));
});

describe("a keynote tag on a hidden box, and the list", () => {
  /** Whether the box's key prints on its tag, and whether it is on the list. The tag is the only place the sheet prints it. */
  function printedAndListed(at: Vec, props: Raw, scale?: number): { tag: boolean; list: boolean } {
    const m = boxBehindWall();
    view(m, "south", props);
    if (scale) m.ok({ type: "set_viewport_scale", viewportId: "vp-south", scale });
    m.ok({ type: "add_drawing_item", itemId: "t", ownerId: "south", shape: "tag", points: [at], tag: { elementId: "box", template: "fields", fields: ["keynote"], leader: false } });
    const texts = buildSheetSceneFor(m.head, "s1", { projectName: "Test" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    return { tag: texts.includes("B"), list: listed(m).includes("B") };
  }
  const shown = { tag: true, list: true };
  const gone = { tag: false, list: false };
  /** The crop ends 5 m up; at 1:50, 10 mm of paper is 0.5 m. */
  const cropped = (offsetMm: number, more: Raw = {}) => ({ cropView: true, annotationCrop: true, annotationCropOffsetMm: offsetMm, ...more });
  /** The crop with its top right corner, past x 3 m and over 4 m up, cut away. */
  const NOTCHED = [{ x: -1000, y: -500 }, { x: 11_000, y: -500 }, { x: 11_000, y: 4000 }, { x: 3000, y: 4000 }, { x: 3000, y: 5000 }, { x: -1000, y: 5000 }];

  it.each([
    ["above the crop", { x: 4000, y: 6000 }, cropped(0), gone],
    ["inside the crop", { x: 4000, y: 3500 }, cropped(0), shown],
    ["above the crop, with no annotation crop", { x: 4000, y: 6000 }, { cropView: true }, shown],
    ["within the offset past the crop", { x: 4000, y: 5400 }, cropped(10), shown],
    ["beyond the offset past the crop", { x: 4000, y: 5600 }, cropped(10), gone],
    ["in the corner a crop polygon cuts away", { x: 8000, y: 4600 }, cropped(0, { cropPolygon: NOTCHED }), gone],
    ["inside the crop polygon", { x: 8000, y: 3500 }, cropped(0, { cropPolygon: NOTCHED }), shown],
    ["within the offset past the crop polygon", { x: 8000, y: 4400 }, cropped(10, { cropPolygon: NOTCHED }), shown],
    ["hidden by its own ID", { x: 4000, y: 3500 }, { hiddenElementIds: ["t"] }, gone],
    ["with placed tags switched off", { x: 4000, y: 3500 }, { hiddenCategories: ["explicit_tags"] }, gone],
  ] as const)("agree when the tag is %s", (_what, at, props, expected) => {
    expect(printedAndListed(at, props)).toEqual(expected);
  });

  it("measures the offset at the viewport's own scale", () => {
    expect(printedAndListed({ x: 4000, y: 5600 }, cropped(10), 100)).toEqual(shown);
  });
});
