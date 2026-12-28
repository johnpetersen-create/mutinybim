/**
 * @jest-environment node
 *
 * In a section or elevation, a tag's leader ends on what the view draws of its element: at the element's own height,
 * inside the crop, and where nothing nearer hides it. The same end is used by the drawing, the editor's grips and
 * Spread tags. A tag standing on its element draws no leader.
 *
 * Fails on the previous code: a wall's leader ran to project zero under the middle of the wall whatever level it stood
 * on, and a roof, railing or stair had no point to run to, so no leader was drawn.
 */
import { buildViewScene, planTagSpread, tagLeaderTarget, tagsWithoutLeaderEnd, type ModelState, type TagSpec, type Vec2, type ViewElement } from "../src";
import { element, twoLevels, type Log } from "./a13a-fixtures";

type Raw = Readonly<Record<string, unknown>>;

/** Seen from the south, so a drawing point is model x and elevation. */
const SECTION = { start: { x: 0, y: -3000 }, end: { x: 10_000, y: -3000 }, depthMm: 15_000, direction: 1 };
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

const wall = (m: Log, id: string, levelId: string, x0: number, x1: number, y: number, heightMm = 3000) =>
  m.ok({ type: "create_element", elementId: id, kind: "wall", levelId, placement: { kind: "line", start: { x: x0, y }, end: { x: x1, y } }, size: { heightMm, thicknessMm: 200 } });

/** Two storeys of wall, a railing on the upper floor's edge and a flat roof whose underside is 7.5 m up. */
function building(props: Raw = {}, crop: Raw = { min: { x: -4000, y: -500 }, max: { x: 14_000, y: 12_000 } }): Log {
  const m = twoLevels("elevation-tag-leaders");
  wall(m, "lower", "L1", 1000, 9000, 0);
  wall(m, "upper", "L2", 1000, 9000, 0);
  m.ok({ type: "create_element", elementId: "rail", kind: "architecture.railing", levelId: "L2", placement: { kind: "line", start: { x: 2000, y: -1500 }, end: { x: 5000, y: -1500 } }, size: { heightMm: 1067 }, values: { "architecture.railing_style": "glass" } });
  m.ok({ type: "create_element", elementId: "roof", kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline: rect(500, -500, 9500, 8000) }, size: { thicknessMm: 300 }, values: { "architecture.base_offset_mm": 3500, "architecture.roof_form": "flat" } });
  m.ok({ type: "create_view", viewId: "south", name: "South", viewType: "elevation", crop, props: { scale: 50, section: SECTION, ...props } });
  return m;
}

const viewOf = (m: ModelState): ViewElement => {
  const v = element(m, "south");
  if (v.kind !== "view") throw new Error("not a view");
  return v;
};
const spec = (elementId: string, more: Partial<TagSpec> = {}): TagSpec => ({ elementId, template: "mark", leader: true, ...more });
const end = (m: Log, elementId: string, head: Vec2, more: Partial<TagSpec> = {}) => tagLeaderTarget(m.head, viewOf(m.head), spec(elementId, more), head);
const addTag = (m: Log, elementId: string, head: Vec2, tag: Raw = {}) =>
  m.ok({ type: "add_drawing_item", itemId: `tag-${elementId}`, ownerId: "south", shape: "tag", points: [head], tag: { ...spec(elementId), ...tag } });

/** Where each leader's dot prints, back in drawing millimetres. */
function dots(m: Log): Vec2[] {
  const { frame, scene } = buildViewScene(m.head, "south");
  return scene.primitives.flatMap((p) => {
    if (p.kind !== "fill" || p.points.length !== 10) return [];
    const at = p.points.reduce((s, q) => ({ x: s.x + q.x / 10, y: s.y + q.y / 10 }), { x: 0, y: 0 });
    return [{ x: (at.x - frame.center.x) * frame.scale + frame.modelCenter.x, y: (frame.center.y - at.y) * frame.scale + frame.modelCenter.y }];
  });
}
const within = (p: Vec2 | null | undefined, min: Vec2, max: Vec2) => {
  if (!p) throw new Error("no leader end");
  expect(p.x).toBeGreaterThan(min.x);
  expect(p.x).toBeLessThan(max.x);
  expect(p.y).toBeGreaterThan(min.y);
  expect(p.y).toBeLessThan(max.y);
};

/**
 * Fails on the previous code: a beam or column drawn from its own outline had end caps that share no corner with its
 * sides, so it was taken for an open sheet with no cut face. Cut through and running on past the view's depth, it gave
 * the leader nothing to end on, and the tag printed without one or a word about it.
 */
describe("a tag's leader on a body the section cuts, whose far end is past the view", () => {
  const CHANNEL = [[0, 0], [60, 0], [60, -6], [6, -6], [6, -194], [60, -194], [60, -200], [0, -200]];
  // The same channel with a corner halfway along its back, which its caps have no use for.
  const SPARE_CORNER = [...CHANNEL, [0, -100]];
  const points = (ring: readonly (readonly number[])[]) => ring.map(([x = 0, y = 0]) => ({ x, y }));
  const TUBE = { sectionOutline: points([[-100, 0], [-100, -200], [100, -200], [100, 0]]), sectionHole: points([[-90, -10], [90, -10], [90, -190], [-90, -190]]) };
  const cutBeam = (section: Raw, more: Raw = {}) => {
    const m = building();
    m.ok({ type: "create_element", elementId: "b", kind: "beam", levelId: "L2", placement: { kind: "line", start: { x: 11_000, y: -6000 }, end: { x: 11_000, y: 20_000 }, ...more }, baseOffsetMm: 3000, ...section });
    return m;
  };
  const HEAD = { x: 12_000, y: 8000 };

  it.each([
    ["a channel", { sectionOutline: points(CHANNEL) }],
    ["a channel drawn with a spare corner", { sectionOutline: points(SPARE_CORNER) }],
    ["a tube", TUBE],
    ["a thin rod", { sectionOutline: Array.from({ length: 48 }, (_, i) => ({ x: 6 * Math.cos((i * Math.PI) / 24), y: -100 + 6 * Math.sin((i * Math.PI) / 24) })) }],
    ["a plain beam", { size: { widthMm: 200, depthMm: 200 } }],
  ])("ends on %s", (_what, section) => {
    const m = cutBeam(section);
    within(end(m, "b", HEAD), { x: 10_890, y: 6795 }, { x: 11_110, y: 7005 });
    addTag(m, "b", HEAD);
    expect(dots(m)).toHaveLength(1);
    expect(tagsWithoutLeaderEnd(m.head, viewOf(m.head))).toEqual([]);
  });

  it("lists the tags that print without their leader, and no others", () => {
    const m = building({}, { min: { x: 0, y: 0 }, max: { x: 9500, y: 6000 } });
    for (const id of ["upper", "rail"]) addTag(m, id, { x: 500, y: 5500 });
    addTag(m, "roof", { x: 5000, y: 4500 });
    const missing = () => tagsWithoutLeaderEnd(m.head, viewOf(m.head)).map((item) => item.id);
    expect(missing()).toEqual(["tag-roof"]);
    // A tag with no leader, or one the view doesn't print, has none to miss.
    m.ok({ type: "set_view_properties", viewId: "south", props: { hiddenElementIds: ["tag-roof"] } });
    expect(missing()).toEqual([]);
    const plain = building({}, { min: { x: 0, y: 0 }, max: { x: 9500, y: 6000 } });
    addTag(plain, "roof", { x: 5000, y: 4500 }, { leader: false });
    expect(tagsWithoutLeaderEnd(plain.head, viewOf(plain.head))).toEqual([]);
  });
});

describe("a tag's leader in an elevation", () => {
  it.each([
    ["a wall on the upper level", "upper", { x: 11_000, y: 5500 }, { x: 8800, y: 4000 }, { x: 9000, y: 7000 }],
    ["a wall on the lower level", "lower", { x: 11_000, y: 1500 }, { x: 8800, y: 0 }, { x: 9000, y: 3000 }],
    ["a roof", "roof", { x: 5000, y: 10_000 }, { x: 500, y: 7500 }, { x: 9500, y: 7800 }],
    ["a railing", "rail", { x: 500, y: 3000 }, { x: 1900, y: 4000 }, { x: 5100, y: 5100 }],
  ])("ends on %s", (_what, id, head, min, max) => {
    const m = building();
    within(end(m, id, head), min, max);
    addTag(m, id, head);
    const printed = dots(m);
    expect(printed).toHaveLength(1);
    within(printed[0], min, max);
  });

  it("runs the short way, level with the head when it can", () => {
    expect(end(building(), "upper", { x: 11_000, y: 5500 })?.y).toBeCloseTo(5500, 0);
  });

  it("is not drawn when the head stands on its element", () => {
    const m = building();
    addTag(m, "upper", { x: 7000, y: 5500 });
    expect(dots(m)).toEqual([]);
  });

  it("ends where the element shows, not behind what stands in front of it", () => {
    const m = building();
    wall(m, "screen", "L2", 6000, 9500, -1000, 3200);
    within(end(m, "upper", { x: 11_000, y: 5500 }), { x: 5000, y: 4000 }, { x: 6000, y: 7000 });
    // Drawn as wireframe, nothing hides it.
    const w = building({ visualStyle: "wireframe" });
    wall(w, "screen", "L2", 6000, 9500, -1000, 3200);
    within(end(w, "upper", { x: 11_000, y: 5500 }), { x: 8800, y: 4000 }, { x: 9000, y: 7000 });
  });

  it("ends at the element's place when all of it is hidden", () => {
    const m = building();
    wall(m, "screen", "L2", 0, 10_000, -2000, 3400);
    within(end(m, "upper", { x: 11_000, y: 5500 }), { x: 8800, y: 4000 }, { x: 9000, y: 7000 });
  });

  it("stays inside the crop, and has nowhere to go when the crop leaves the element out", () => {
    const crop = { min: { x: 0, y: 0 }, max: { x: 7000, y: 5000 } };
    const m = building({}, crop);
    within(end(m, "upper", { x: 11_000, y: 8000 }), { x: 6800, y: 4000 }, { x: 7000, y: 5000 });
    expect(end(m, "roof", { x: 5000, y: 4500 })).toBeNull();
  });

  it("keeps the dot on the visible wall below a sloping crop as the head moves", () => {
    const cropPolygon = [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 0, y: 3000 }];
    const m = building({ cropPolygon });
    for (const y of [900, 2300, 2500, 2800]) {
      const target = end(m, "lower", { x: 200, y });
      within(target, { x: 1000, y: 0 }, { x: 5000, y: 2400 });
      expect((target?.x ?? Infinity) * 0.6 + (target?.y ?? Infinity)).toBeLessThan(3000);
    }
    addTag(m, "lower", { x: 200, y: 2800 });
    const printed = dots(m);
    expect(printed).toHaveLength(1);
    within(printed[0], { x: 1000, y: 0 }, { x: 5000, y: 2400 });
  });

  describe("inside a sloped crop", () => {
    const HEADS = [-2000, 200, 1500, 4000, 7000, 12_000].flatMap((x) => [-1000, 100, 1400, 2800, 6000].map((y) => ({ x, y })));
    const cropped = (outline: readonly (readonly [number, number])[]) => {
      const cropPolygon = outline.map(([x, y]) => ({ x, y }));
      const max = { x: Math.max(...cropPolygon.map((q) => q.x)), y: Math.max(...cropPolygon.map((q) => q.y)) };
      return { m: building({ cropView: true, cropPolygon }, { min: { x: 0, y: 0 }, max }), cropPolygon };
    };
    /** Counts the outline's crossings to the right of a point. */
    const holds = (outline: readonly Vec2[], p: Vec2) =>
      outline.filter((a, i) => {
        const b = outline[(i + 1) % outline.length] ?? a;
        return a.y > p.y !== b.y > p.y && p.x < a.x + ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y);
      }).length % 2 === 1;

    // The lower wall runs from x 1 m to 9 m and is 3 m high, with nothing in front of it.
    it.each([
      ["a triangle that only reaches the wall lower down", [[0, 0], [5000, 0], [0, 3000]]],
      ["two sloped edges", [[0, 0], [6000, 0], [3000, 2900], [0, 1000]]],
      ["a notch cut down into it", [[0, 0], [9500, 0], [9500, 2900], [5000, 300], [0, 3000]]],
      ["a wedge 10 mm wide at its foot", [[0, 0], [1010, 0], [0, 3000]]],
      ["a wedge 10 mm wide at its head", [[0, 0], [1010, 3000], [0, 3000]]],
      ["a wedge 10 mm wide and half the wall tall, narrowing upward", [[0, 0], [1010, 0], [990, 3000], [0, 3000]]],
      ["a wedge 40 mm wide and most of the wall tall, narrowing upward", [[0, 0], [1040, 0], [998, 3000], [0, 3000]]],
      ["a wedge 100 mm wide and most of the wall tall, narrowing upward", [[0, 0], [1100, 0], [995, 3000], [0, 3000]]],
      ["198 teeth of different heights, more than one face is looked at", [[0, 0], [9000, 0], ...Array.from({ length: 198 }, (_, i) => [9000 - i * 45, (i % 2 ? 1500 : 100) + i * 7] as const)]],
    ] as const)("ends on the wall that shows, wherever the head is: %s", (_what, outline) => {
      const { m, cropPolygon } = cropped(outline);
      for (const head of HEADS) {
        const at = end(m, "lower", head);
        within(at, { x: 1000, y: 0 }, { x: 9000, y: 3000 });
        expect({ head, at, inside: holds(cropPolygon, at ?? head) }).toMatchObject({ inside: true });
      }
    });

    it("has nowhere to go only when the crop leaves out all of the wall", () => {
      const { m } = cropped([[0, 0], [990, 0], [0, 3000]]);
      for (const head of HEADS) expect(end(m, "lower", head)).toBeNull();
    });
  });

  it("ends on the part of a sloped roof a plain crop leaves in, below a head level with the part it cuts off", () => {
    const m = building({}, { min: { x: 0, y: 0 }, max: { x: 3000, y: 14_000 } });
    m.ok({ type: "create_element", elementId: "shed", kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline: rect(1000, -900, 9000, 7000) }, size: { thicknessMm: 300 }, values: { "architecture.base_offset_mm": 4500, "architecture.roof_form": "shed", "architecture.slope_rise": 0.5, "architecture.slope_direction_deg": 0 } });
    within(end(m, "shed", { x: 2500, y: 12_500 }), { x: 1000, y: 8000 }, { x: 3000, y: 10_000 });
  });

  it("follows a crop that is only being tried out, before the model is saved with it", () => {
    const m = building();
    const saved = viewOf(m.head);
    const head = { x: 11_000, y: 5000 };
    within(tagLeaderTarget(m.head, saved, spec("upper"), head), { x: 8800, y: 4900 }, { x: 9000, y: 5100 });
    within(tagLeaderTarget(m.head, { ...saved, cropMax: { x: 7000, y: 12_000 } }, spec("upper"), head), { x: 6800, y: 4900 }, { x: 7000, y: 5100 });
  });

  it("ends in the same place when the cut line was drawn the other way and looks right of it", () => {
    const head = { x: 11_000, y: 5000 };
    const other = building({ section: { ...SECTION, start: SECTION.end, end: SECTION.start, direction: -1 } });
    for (const id of ["upper", "roof", "rail"]) expect(end(other, id, head)).toEqual(end(building(), id, head));
  });

  it("bends at a hand-placed elbow and still ends on the element", () => {
    const m = building();
    addTag(m, "upper", { x: 11_000, y: 9000 }, { elbow: { x: 10_000, y: 6000 } });
    const [dot] = dots(m);
    within(dot, { x: 8800, y: 5900 }, { x: 9000, y: 6100 });
  });

  it("spreads tags beside their elements, not at project zero", () => {
    const m = building();
    addTag(m, "upper", { x: 5000, y: 5500 });
    addTag(m, "roof", { x: 5000, y: 7650 });
    const { updates, kept } = planTagSpread(m.head, "south", ["tag-upper", "tag-roof"]);
    expect(kept).toEqual([]);
    expect(updates).toHaveLength(2);
    for (const u of updates) expect(u.at.y).toBeGreaterThan(3000);
  });
});
