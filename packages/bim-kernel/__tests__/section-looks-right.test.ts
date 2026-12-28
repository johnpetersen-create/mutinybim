/**
 * @jest-environment node
 *
 * A section or elevation that looks to the right of its cut line
 * (`direction` -1) printed mirrored: the picture ran from start to end while
 * the viewer, who had turned round, has the end at the left. Its mark on the
 * plan pointed the right way.
 *
 * Fails on the old drawing: the door near the north end prints at the right of
 * a view looking east, and the two ways of asking for one view disagree.
 */
import { DEFAULT_SETTINGS, anchorInView, buildViewPickIndex, buildViewScene, hostAreaOutlinesInView, paperToDrawing, seenCut, viewMapping, viewOnPaper, type ModelState, type Primitive, type Rect, type Vec2, type ViewElement } from "../src";
import { elementInCrop } from "../src/drawing/element-in-crop";
import { sectionProjector } from "../src/drawing/projection";
import { coveredInSection } from "../src/drawing/section-covered";
import { resolveUnderlayFrame } from "../src/spaces/underlay-plane";
import { Log } from "./a13a-fixtures";

const LENGTH = 10_000;
/** The door's middle, along the west wall from its south end. */
const DOOR = 8500;
const DOOR_WIDTH = 900;
const DOOR_HEIGHT = 2100;
type Cut = NonNullable<NonNullable<ViewElement["props"]>["section"]>;

/** A synthetic room 5 m x 10 m: four walls, a floor, a door near the north end of the west wall, a grid line and a duct. */
function room(): Log {
  const m = new Log({ modelId: "section-looks-right", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  const corners: Vec2[] = [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: LENGTH }, { x: 0, y: LENGTH }];
  m.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m.ok({ type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 });
  m.ok({ type: "create_element", elementId: "floor", levelId: "L1", kind: "slab", placement: { kind: "area", outline: corners }, size: { thicknessMm: 200 } });
  m.ok({
    type: "add_architecture", levelId: "L1", rooms: [], casework: [],
    walls: [
      { wallId: "west", start: { x: 0, y: 0 }, end: { x: 0, y: LENGTH }, thicknessMm: 200, heightMm: 3000 },
      { wallId: "south", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 }, thicknessMm: 200, heightMm: 3000 },
      { wallId: "north", start: { x: 0, y: LENGTH }, end: { x: 5000, y: LENGTH }, thicknessMm: 200, heightMm: 2000 },
    ],
    openings: [{ openingId: "door", wallId: "west", kind: "door", offsetMm: DOOR, widthMm: DOOR_WIDTH, heightMm: DOOR_HEIGHT, mark: "D1" }],
  });
  m.ok({ type: "create_space", spaces: [{ spaceId: "north-room", levelId: "L1", number: "101", name: "NORTH", outline: [{ x: 0, y: 7000 }, { x: 5000, y: 7000 }, { x: 5000, y: LENGTH }, { x: 0, y: LENGTH }] }] });
  m.ok({ type: "create_element", elementId: "grid-1", levelId: "L1", kind: "grid", label: "1", placement: { kind: "line", start: { x: -2000, y: 2000 }, end: { x: 7000, y: 2000 } } });
  m.ok({ type: "route_run", idPrefix: "duct", levelId: "L1", domain: "duct", size: { shape: "rect", width: 400, height: 250 }, elevationMm: 2600, system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [{ x: 3000, y: 3000 }, { x: 3000, y: 6000 }] });
  return m;
}

function add(m: Log, viewId: string, section: Cut, viewType: "section" | "elevation" = "section", crop?: Rect): ViewElement {
  m.ok({ type: "create_view", viewId, name: viewId, viewType, ...(crop ? { crop } : {}), props: { level: "Level 1", scale: 48, section } });
  const v = m.head.elements[viewId];
  if (v?.kind !== "view") throw new Error(`no view ${viewId}`);
  return v;
}

/** Looking east at the west wall from 1 m outside it, drawn south to north and north to south. */
const OUTSIDE_RIGHT: Cut = { start: { x: -1000, y: 0 }, end: { x: -1000, y: LENGTH }, direction: -1, depthMm: 3000 };
const OUTSIDE_LEFT: Cut = { start: OUTSIDE_RIGHT.end, end: OUTSIDE_RIGHT.start, direction: 1, depthMm: 3000 };
/** The same through the middle of the room, 200 mm past each end wall's centre. */
const INSIDE_RIGHT: Cut = { start: { x: 2500, y: -300 }, end: { x: 2500, y: LENGTH + 700 }, direction: -1, depthMm: 3000 };
const INSIDE_LEFT: Cut = { start: INSIDE_RIGHT.end, end: INSIDE_RIGHT.start, direction: 1, depthMm: 3000 };

/** Where the door's two jambs print across the view, mm from the left end of the cut: the plumb lines as tall as the door. */
function jambs(m: Log, view: ViewElement): number[] {
  const { scene, frame } = buildViewScene(m.head, view.id);
  const on = viewOnPaper(m.head, view, frame);
  const tall = scene.primitives.flatMap((p) => {
    if (p.kind !== "line") return [];
    const [a, b] = [paperToDrawing(on, p.a), paperToDrawing(on, p.b)];
    return Math.abs(a.x - b.x) < 1 && Math.abs(Math.abs(a.y - b.y) - DOOR_HEIGHT) < 1 ? [Math.round(a.x)] : [];
  });
  return [...new Set(tall)].sort((a, b) => a - b);
}

/** A drawing's strokes, fills and words without their order's or view's own identity. */
const picture = (m: Log, view: ViewElement): readonly Primitive[] => buildViewScene(m.head, view.id).scene.primitives;

describe("a section that looks to the right of its cut line", () => {
  it("looking east, prints a door near the north end near the left edge", () => {
    const m = room();
    const right = add(m, "east-view", OUTSIDE_RIGHT, "elevation");
    expect(jambs(m, right)).toEqual([LENGTH - DOOR - DOOR_WIDTH / 2, LENGTH - DOOR + DOOR_WIDTH / 2]);
  });

  it("looking west, still prints that door near the right edge (control)", () => {
    const m = room();
    const left = add(m, "west-view", { start: { x: 1000, y: 0 }, end: { x: 1000, y: LENGTH }, direction: 1, depthMm: 3000 }, "elevation");
    expect(jambs(m, left)).toEqual([DOOR - DOOR_WIDTH / 2, DOOR + DOOR_WIDTH / 2]);
  });

  it.each([["outside", OUTSIDE_RIGHT, OUTSIDE_LEFT], ["through the room", INSIDE_RIGHT, INSIDE_LEFT]] as const)("%s, prints exactly what the same cut drawn the other way round prints", (_, right, left) => {
    const m = room();
    const a = picture(m, add(m, "right", right));
    const b = picture(m, add(m, "left", left));
    expect(a.length).toBeGreaterThan(20);
    expect(a).toEqual(b);
  });

  it("puts anchors, room areas, picks, crops and covering in the picture's own frame", () => {
    const m = room();
    const right = add(m, "right", INSIDE_RIGHT);
    const left = add(m, "left", INSIDE_LEFT);
    const duct = Object.keys(m.head.elements).find((id) => m.head.elements[id]?.kind === "run_segment") ?? "";
    // 700 mm from the cut's north end to the north wall.
    expect(anchorInView(m.head, right, { elementId: duct, anchor: "mid" })?.x).toBeCloseTo(700 + LENGTH - 4500, 0);
    const space = m.head.elements["north-room"]!;
    expect(hostAreaOutlinesInView(m.head, right, space)).toEqual(hostAreaOutlinesInView(m.head, left, space));
    expect(anchorInView(m.head, right, { elementId: "north-room", anchor: "mid" })?.x).toBeCloseTo(700 + 1500, 0);
    expect(buildViewPickIndex(m.head, right).footprints.get(duct)).toEqual(buildViewPickIndex(m.head, left).footprints.get(duct));

    const all = Object.values(m.head.elements);
    const [hiddenRight, hiddenLeft] = [coveredInSection(m.head, right, all), coveredInSection(m.head, left, all)];
    expect(all.map(hiddenRight)).toEqual(all.map(hiddenLeft));

    // The left 3 m of the drawing holds the north wall and not the south one.
    const north = add(m, "north-end", INSIDE_RIGHT, "section", { min: { x: 0, y: -500 }, max: { x: 3000, y: 3500 } });
    const shown = elementInCrop(m.head, north);
    expect([shown(m.head.elements["north"]!), shown(m.head.elements["south"]!)]).toEqual([true, false]);
  });

  it("turns a point or a drag on the drawing into the model where it is drawn", () => {
    const m = room();
    const map = viewMapping(m.head, add(m, "right", INSIDE_RIGHT));
    const p = { x: 3200, y: 8000, z: 1200 };
    const at = map.toDrawing(p);
    const drawn = sectionProjector(INSIDE_RIGHT.start, INSIDE_RIGHT.end, -1, 3000).project(p);
    expect([at.u, at.v, at.depth]).toEqual([drawn.u, drawn.v, drawn.near]);
    expect(at.u).toBeCloseTo(700 + LENGTH - 8000, 6);
    const back = map.toModel({ x: at.u, y: at.v }, map.depthOf(p));
    expect([back?.x, back?.y, back?.z].map((v) => Math.round(v ?? NaN))).toEqual([3200, 8000, 1200]);
    // Dragged right on the drawing, looking east: south.
    expect(map.deltaToModel({ x: 100, y: 0 })?.y).toBeCloseTo(-100, 6);
  });

  it("reads a drawing hosted on its plane from the front", () => {
    const m = room();
    const view = add(m, "right", INSIDE_RIGHT);
    const underlay = { placement: { kind: "view_plane", viewId: view.id } } as Parameters<typeof resolveUnderlayFrame>[1];
    const frame = resolveUnderlayFrame(m.head.elements, underlay)!;
    // Right crossed with up faces the viewer, who stands to the west.
    const facing = frame.uAxis.y * frame.vAxis.z - frame.uAxis.z * frame.vAxis.y;
    expect([facing, frame.normal.x]).toEqual([-1, -1]);
    expect(frame.origin.y).toBe(INSIDE_RIGHT.end.y);
  });

  it("keeps the stored cut, so the mark on the plan stays where it was drawn", () => {
    const m = room();
    expect(add(m, "right", INSIDE_RIGHT).props?.section).toEqual(INSIDE_RIGHT);
    expect(seenCut(INSIDE_RIGHT)).toEqual(INSIDE_LEFT);
    expect(seenCut(INSIDE_LEFT)).toBe(INSIDE_LEFT);
  });
});
