/** @jest-environment node */
import { canonicalJson, areaOf, measuredValue, type ModelState, type Vec2 } from "../src";
import { twoLevels } from "./a13a-fixtures";

const rectangle = (x: number, y: number, width: number, height = width): Vec2[] => [
  { x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height },
];
const outer = rectangle(0, 0, 10_000);
const hole = rectangle(4000, 4000, 1000);
const concave = [
  { x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 10_000 },
  { x: 6000, y: 10_000 }, { x: 6000, y: 3000 }, { x: 4000, y: 3000 },
  { x: 4000, y: 10_000 }, { x: 0, y: 10_000 },
];
const create = (outline: Vec2[], holes: Vec2[][]) => ({
  type: "create_element", elementId: "floor", kind: "slab", levelId: "L1",
  placement: { kind: "area", outline, holes }, size: { thicknessMm: 200 },
});
const update = (outline: Vec2[], holes: Vec2[][]) => ({
  type: "set_element_placement", elementId: "floor",
  placement: { kind: "area", levelId: "L1", outline, holes, offsetMm: 0, vertical: "top" },
});

function floorPlacement(model: ModelState) {
  const floor = model.elements.floor;
  if (floor?.kind !== "slab") throw new Error("Expected floor to be a slab");
  return floor.placement;
}

const invalid: Array<[string, Vec2[], Vec2[][], RegExp]> = [
  ["wholly outside", outer, [rectangle(15_000, 4000, 1000)], /hole 1.*inside/i],
  ["duplicate", outer, [hole, hole], /holes 1 and 2/i],
  ["same hole reversed and rotated", outer, [hole, [...hole.slice(1), hole[0]!].reverse()], /holes 1 and 2/i],
  ["overlapping", outer, [hole, rectangle(4500, 4500, 1000)], /holes 1 and 2/i],
  ["nested", outer, [rectangle(2000, 2000, 5000), hole], /holes 1 and 2/i],
  ["touching holes at one vertex", outer, [hole, rectangle(5000, 5000, 1000)], /holes 1 and 2/i],
  ["touching holes along an edge", outer, [hole, rectangle(5000, 4000, 1000)], /holes 1 and 2/i],
  ["touching outline along an edge", outer, [rectangle(0, 4000, 1000)], /hole 1.*inside/i],
  ["touching outline at one vertex", outer, [[{ x: 0, y: 5000 }, { x: 1000, y: 4000 }, { x: 1000, y: 6000 }]], /hole 1.*inside/i],
  ["crossing outline", outer, [rectangle(9500, 4000, 1000)], /hole 1.*inside/i],
  ["leaving a concave outline between interior vertices", concave, [rectangle(3000, 6000, 4000, 1000)], /hole 1.*inside/i],
  ["crossing itself with positive signed area", outer, [[{ x: 1000, y: 1000 }, { x: 4000, y: 4000 }, { x: 1000, y: 4000 }, { x: 3000, y: 1000 }]], /hole 1.*cross|hole 1.*touch/i],
  ["zero area", outer, [[{ x: 1000, y: 1000 }, { x: 2000, y: 1000 }, { x: 3000, y: 1000 }]], /hole 1.*area/i],
  ["backtracking adjacent edges", outer, [[{ x: 1000, y: 1000 }, { x: 4000, y: 1000 }, { x: 3000, y: 1000 }, { x: 3000, y: 3000 }, { x: 1000, y: 3000 }]], /hole 1.*cross|hole 1.*touch/i],
];

describe("area placements keep holes inside and separate", () => {
  it("subtracts a sleeve from the slab quantity only when the sleeve is inside", () => {
    const m = twoLevels("slab-sleeve");
    const slab = rectangle(0, 0, 4000, 3000);
    const netArea = () => measuredValue(m.head.elements, "floor", "qto.area");
    m.ok(create(slab, []));
    expect(netArea()).toBe(12);

    const before = canonicalJson(m.head);
    expect(m.refused(update(slab, [rectangle(5000, 1000, 500)]))).toMatch(/hole 1.*inside/i);
    expect(canonicalJson(m.head)).toBe(before);
    expect(netArea()).toBe(12);

    m.ok(update(slab, [rectangle(1000, 1000, 500)]));
    expect(netArea()).toBe(11.75);
  });

  it.each(invalid)("create refuses %s without changing the model", (_name, outline, holes, message) => {
    const m = twoLevels("synthetic-holes");
    const before = canonicalJson(m.head);
    expect(m.refused(create(outline, holes))).toMatch(message);
    expect(canonicalJson(m.head)).toBe(before);
  });

  it.each(invalid)("placement update refuses %s without changing the model", (_name, outline, holes, message) => {
    const m = twoLevels("synthetic-holes");
    m.ok(create(outer, [hole]));
    const before = canonicalJson(m.head);
    expect(m.refused(update(outline, holes))).toMatch(message);
    expect(canonicalJson(m.head)).toBe(before);
  });

  it("valid separated holes keep their area, either winding, and undo restores the placement", () => {
    const m = twoLevels("synthetic-holes");
    m.ok(create(outer, [hole, rectangle(1000, 1000, 500).reverse()]));
    let p = floorPlacement(m.head);
    expect(p?.kind).toBe("area");
    if (p?.kind !== "area") throw new Error("Expected an area placement");
    expect(p.holes).toHaveLength(2);
    expect(areaOf(p).planAreaMm2).toBe(98_750_000);
    const before = canonicalJson(floorPlacement(m.head));
    const change = m.ok(update([...outer].reverse(), [rectangle(1000, 1000, 2000)]));
    p = floorPlacement(m.head);
    if (p?.kind !== "area") throw new Error("Expected an area placement");
    expect(areaOf(p).planAreaMm2).toBe(96_000_000);
    m.ok({ type: "undo", revision: change.revision });
    expect(canonicalJson(floorPlacement(m.head))).toBe(before);
  });

  it("valid concave outlines and concave holes remain usable", () => {
    const m = twoLevels("synthetic-holes");
    const inside = [{ x: 1000, y: 4000 }, { x: 3000, y: 4000 }, { x: 3000, y: 5000 }, { x: 2000, y: 5000 }, { x: 2000, y: 6000 }, { x: 1000, y: 6000 }];
    m.ok(create(concave, [inside]));
    expect(floorPlacement(m.head)).toMatchObject({ holes: [inside] });
  });

  it("an optional repeated closing point and forward collinear edges do not change validity", () => {
    const m = twoLevels("synthetic-holes");
    const closedHole = [hole[0]!, { x: 4500, y: 4000 }, ...hole.slice(1), hole[0]!];
    m.ok(create([...outer, outer[0]!], [closedHole]));
    expect(floorPlacement(m.head)).toMatchObject({ holes: [closedHole] });
  });

  it("checks the rounded create geometry, so a hole rounded onto the boundary is refused", () => {
    const m = twoLevels("synthetic-holes");
    expect(m.refused(create(outer, [rectangle(0.0004, 4000, 1000)]))).toMatch(/hole 1.*inside/i);
  });

  it("a collapsed hole after create rounding is refused", () => {
    const m = twoLevels("synthetic-holes");
    expect(m.refused(create(outer, [rectangle(4000, 4000, 0.0004)]))).toMatch(/hole 1/i);
  });
});
