/** @jest-environment node */
import { lineJoinsOf } from "../src";
import { hostSolidBlocks } from "../src/hosting/voids";
import { twoLevels } from "./a13a-fixtures";

function makeTee(ids: readonly string[], reversed: number, rise = 140, stemX = 0) {
  const m = twoLevels();
  for (const [i, outside] of [{ x: -3000, y: -rise }, { x: 3000, y: -rise }, { x: stemX, y: 2000 }].entries()) {
    const tip = { x: 0, y: 0 };
    const [start, end] = reversed & (1 << i) ? [outside, tip] : [tip, outside];
    m.ok({ type: "create_element", kind: "wall", elementId: ids[i]!, levelId: "L1",
      placement: { kind: "line", start, end }, size: { thicknessMm: 100, heightMm: 2700 } });
  }
  return m;
}

function bentTee(ids: readonly string[], reversed: number, rise = 140, stemX = 0) {
  const m = makeTee(ids, reversed, rise, stemX);
  return ids.map(id => {
    const wall = m.head.elements[id]!;
    const { outline } = lineJoinsOf(m.head.elements, id)!;
    expect(hostSolidBlocks(m.head.elements, wall, 2700)).toEqual([{ outline, z0: 0, z1: 2700 }]);
    return outline.filter(p => Math.hypot(p.x, p.y) < 250);
  });
}

describe("three equal walls at a shallow bend", () => {
  it.each(["abc", "acb", "bac", "bca", "cab", "cba"])("meets both stem faces exactly with IDs %s", order => {
    for (let reversed = 0; reversed < 8; reversed++) {
      const corners = bentTee([...order], reversed);
      for (const i of [0, 1]) {
        const x = i ? 50 : -50;
        // Each arm stops at its side of the 100 mm stem. In the old solve
        // the first arm could run nearly 50 mm into the opposite arm.
        expect(corners[i]).toHaveLength(2);
        for (const p of corners[i]!) expect(p.x).toBeCloseTo(x);
        const corner = corners[2]!.find(p => Math.abs(p.x - x) < 0.001)!;
        expect(corner.y).toBeCloseTo(Math.min(...corners[i]!.map(p => p.y)));
      }
    }
  });

  it.each([-280, 280])("fits both corners of an oblique stem at a rise of %i mm", rise => {
    const corners = bentTee(["a", "b", "c"], 5, rise, 500);
    for (const i of [0, 1]) {
      const distance = (p: { x: number; y: number }) => (4 * p.x - p.y) / Math.sqrt(17);
      const side = i ? 50 : -50;
      for (const p of corners[i]!) expect(distance(p)).toBeCloseTo(side);
      const corner = corners[2]!.find(p => Math.abs(distance(p) - side) < 0.001)!;
      expect(corner.y).toBeCloseTo(Math.min(...corners[i]!.map(p => p.y)));
    }
  });

  it("honors disallow join and restores the cuts after re-enabling the end", () => {
    const m = makeTee(["a", "b", "c"], 0);
    const outline = () => lineJoinsOf(m.head.elements, "a")!.outline;
    const before = outline();
    expect(Math.max(...before.map(p => p.x))).toBeCloseTo(-50);
    m.ok({ type: "set_element_values", elementIds: ["c"], values: { "join.disallow_start": true } });
    expect(outline()).not.toEqual(before);
    expect(lineJoinsOf(m.head.elements, "c")!.cleanups[0].style).toBe("free");
    m.ok({ type: "set_element_values", elementIds: ["c"], values: { "join.disallow_start": false } });
    expect(outline()).toEqual(before);
    expect(outline()).toEqual(lineJoinsOf({ ...m.head.elements }, "a")!.outline);
  });

  it("keeps a straight run continuous", () => {
    const corners = bentTee(["b", "c", "a"], 0, 0);
    for (const p of [...corners[0]!, ...corners[1]!]) expect(p.x).toBeCloseTo(0);
    for (const p of corners[2]!) expect(p.y).toBeCloseTo(50);
  });
});
