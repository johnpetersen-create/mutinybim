/** @jest-environment node */
import { canonicalJson, measuredValue, outlineCrossesItself, validateModel, type Vec2 } from "../src";
import { element, twoLevels, type Log } from "./a13a-fixtures";

/** Two triangles that meet at (4000, 3000)-ish: 10 m² in all, which the corners' signed sum reads as 6. */
const CROSSED: Vec2[] = [{ x: 0, y: 0 }, { x: 6000, y: 4000 }, { x: 6000, y: 0 }, { x: 0, y: 2000 }];
/** Two equal triangles, whose signed sum is nothing at all. */
const BOW_TIE: Vec2[] = [{ x: 0, y: 0 }, { x: 6000, y: 4000 }, { x: 6000, y: 0 }, { x: 0, y: 4000 }];
const L_SHAPE: Vec2[] = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 2000 }, { x: 3000, y: 2000 }, { x: 3000, y: 4000 }, { x: 0, y: 4000 }];
/** Its left edge lies along the notch's own edge: it touches itself and crosses nowhere. */
const TOUCHING: Vec2[] = [{ x: 3000, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 2000 }, { x: 3000, y: 2000 }, { x: 3000, y: 3000 }, { x: 2000, y: 3000 }, { x: 2000, y: 4000 }, { x: 3000, y: 4000 }];
const WORDS = "The outline crosses itself. Click the corners in order around the floor";

const create = (outline: readonly Vec2[], holes: readonly Vec2[][] = []) => ({ type: "create_element", elementId: "floor", kind: "slab", levelId: "L1", placement: { kind: "area", outline, holes }, size: { thicknessMm: 200 } });
const place = (outline: readonly Vec2[], more: object = {}) => ({ type: "set_element_placement", elementId: "floor", placement: { kind: "area", levelId: "L1", outline, offsetMm: 0, vertical: "top", ...more } });
const turned = (outline: readonly Vec2[], deg: number): Vec2[] => {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  const mm = (v: number) => Math.round(v * 1000) / 1000;
  return outline.map((p) => ({ x: mm(p.x * c - p.y * s + 12_345.678), y: mm(p.x * s + p.y * c - 9876.543) }));
};
const outlineOf = (m: Log): readonly Vec2[] => {
  const floor = element(m.head, "floor");
  if (floor.kind !== "slab") throw new Error("Expected a slab");
  return floor.outline;
};
/** A model saved with a crossed floor, before one was refused. */
function savedCrossed(): Log {
  const m = twoLevels("crossed-saved");
  m.ok(create(L_SHAPE));
  const floor = element(m.head, "floor");
  if (floor.kind !== "slab" || floor.placement?.kind !== "area") throw new Error("Expected a placed slab");
  m.head = { ...m.head, elements: { ...m.head.elements, floor: { ...floor, outline: CROSSED, placement: { ...floor.placement, outline: CROSSED } } } };
  return m;
}

describe("a floor whose outline crosses itself", () => {
  it.each([["unequal triangles", CROSSED], ["a bow tie with no net area", BOW_TIE], ["turned off the axes", turned(CROSSED, 33.3)]])("isn't drawn: %s", (_name, outline) => {
    const m = twoLevels("crossed");
    const before = canonicalJson(m.head);
    expect(m.refused(create(outline))).toBe(WORDS);
    expect(m.refused(create(outline, [[{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 200 }]]))).toBe(WORDS);
    expect(canonicalJson(m.head)).toBe(before);
  });

  it("is refused in the words a ceiling is", () => {
    const m = twoLevels("crossed");
    const ceiling = m.refused({ type: "create_ceiling", ceilings: [{ ceilingId: "c", levelId: "L1", outline: CROSSED, heightMm: 2700 }] });
    expect(m.refused(create(CROSSED))).toBe(ceiling.replace("ceiling", "floor"));
  });

  it("isn't made by editing a good one, which stays as it was", () => {
    const m = twoLevels("crossed");
    m.ok(create(L_SHAPE));
    const before = canonicalJson(m.head);
    for (const outline of [CROSSED, BOW_TIE]) expect(m.refused(place(outline))).toBe(WORDS);
    expect(canonicalJson(m.head)).toBe(before);
  });

  it("still opens when it was saved before, and takes every edit but another crossed outline", () => {
    const m = savedCrossed();
    expect(validateModel(m.head)).toEqual([]);
    expect(measuredValue(m.head.elements, "floor", "qto.area")).toBe(6);
    m.ok({ type: "set_element_thickness", elementIds: ["floor"], thicknessMm: 250 });
    m.ok(place(CROSSED, { offsetMm: -50 }));
    expect(outlineOf(m)).toEqual(CROSSED);
    m.ok({ type: "move_elements", ids: ["floor"], delta: { x: 1000, y: 0 } });
    expect(outlineOf(m)).toEqual(CROSSED.map((p) => ({ x: p.x + 1000, y: p.y })));
    expect(m.refused(place(BOW_TIE))).toBe(WORDS);
    const fixed = m.ok(place(L_SHAPE));
    expect(measuredValue(m.head.elements, "floor", "qto.area")).toBe(18);
    m.ok({ type: "undo", revision: fixed.revision });
    expect(outlineOf(m)[0]).toEqual({ x: 1000, y: 0 });
  });
});

describe("a floor that doesn't cross itself is drawn and edited as before", () => {
  it.each([["an L", L_SHAPE], ["the other way round", [...L_SHAPE].reverse()], ["closed on its first corner", [...L_SHAPE, L_SHAPE[0]!]], ["lying along its own edge", TOUCHING]])("%s", (_name, outline) => {
    const m = twoLevels("good");
    m.ok(create(outline));
    expect(outlineOf(m)).toEqual(outline);
    m.ok(place([{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }]));
    m.ok(place(outline));
    expect(outlineOf(m)).toEqual(outline);
  });

  it("closing click a hair past the first corner is that corner, as for a ceiling", () => {
    const m = twoLevels("good");
    const outline = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0.4, y: 4000 }, { x: 0.4, y: -0.4 }];
    m.ok(create(outline));
    expect(outlineOf(m)).toEqual(outline);
  });

  it("touching is not crossing at any angle, though corners are kept to 0.001 mm", () => {
    for (let deg = 0; deg < 360; deg += 0.7) {
      expect(outlineCrossesItself(turned(TOUCHING, deg))).toBe(false);
      expect(outlineCrossesItself(turned(CROSSED, deg))).toBe(true);
    }
  });
});

it.each([1, 1000])("checks a notch past a boundary with %i segments on the far edge", (count) => {
  const outline = (depth: number): Vec2[] => [
    { x: 0, y: 0 }, { x: 6000, y: 0 },
    ...Array.from({ length: count }, (_, i) => ({ x: 6000, y: (i + 1) * 4000 / count })),
    { x: 3500, y: 4000 }, { x: 3000, y: -depth }, { x: 2500, y: 4000 }, { x: 0, y: 4000 },
  ];
  expect(outlineCrossesItself(outline(0.005))).toBe(false);
  expect(outlineCrossesItself(outline(0.015))).toBe(true);
});
