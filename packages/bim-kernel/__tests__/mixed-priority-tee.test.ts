/** @jest-environment node */
import { lineJoinsOf } from "../src";
import { hostSolidBlocks } from "../src/hosting/voids";
import { twoLevels } from "./a13a-fixtures";

function junction(left: number, right: number, stem: number, reversed = false, offset = 0, skew = 0, leftLength = 3000, leftShift = 0) {
  const m = twoLevels();
  const wall = (elementId: string, x: number, y: number, u: number, v: number, thicknessMm: number) => {
    const a = { x, y }, b = { x: u, y: v };
    m.ok({ type: "create_element", kind: "wall", elementId, levelId: "L1",
      placement: { kind: "line", start: reversed ? b : a, end: reversed ? a : b }, size: { thicknessMm, heightMm: 2700 } });
  };
  wall("left", -leftLength, 0, leftShift, 0, left);
  wall("right", 0, 0, 3000, 0, right);
  wall("stem", offset + skew, -2000, offset, 0, stem);
  const outline = (id: string) => lineJoinsOf(m.head.elements, id)!.outline;
  const bounds = () => {
    return {
      leftEnd: Math.max(...outline("left").map(p => p.x)),
      rightStart: Math.min(...outline("right").map(p => p.x)),
      stemEnd: Math.max(...outline("stem").map(p => p.y)),
    };
  };
  return { m, bounds, outline, wall };
}

describe("a partition meeting two walls end to end", () => {
  it.each([false, true])("gives the full junction to the wider wall just once (reversed: %s)", reversed => {
    // Both arms used to extend across the 100 mm stem, sharing 100 × 100 mm of floor.
    expect(junction(100, 150, 100, reversed).bounds()).toEqual({ leftEnd: -50, rightStart: -50, stemEnd: -75 });
    expect(junction(150, 100, 100, reversed).bounds()).toEqual({ leftEnd: 50, rightStart: 50, stemEnd: -75 });
  });

  it("meets on the same sloped face when the stem is oblique", () => {
    const { outline } = junction(100, 150, 100, false, 0, -1500);
    // The stem runs along (3, 4). The shared face sits 50 mm left of that axis.
    for (const id of ["left", "right"]) {
      const corners = outline(id).filter(p => Math.abs(p.x) < 200);
      expect(corners).toHaveLength(2);
      for (const p of corners) expect((4 * p.x - 3 * p.y) / 5).toBeCloseTo(-50);
    }
  });

  it.each([false, true])("keeps both arms square if a sloped cut consumes one face (reversed: %s)", reversed => {
    // The stem face crosses y = ±100 at x = −50 and −200. A cut there
    // would turn one edge of the 160 mm wall back through its free end.
    const { m, bounds, outline } = junction(200, 300, 200, reversed, 0, -1500, 160);
    expect(bounds()).toEqual({ leftEnd: 0, rightStart: 0, stemEnd: -150 });
    for (const id of ["left", "right"]) {
      const wall = m.head.elements[id]!;
      const { faces } = lineJoinsOf(m.head.elements, id)!;
      expect(faces.endLeft).toBeGreaterThan(faces.startLeft);
      expect(faces.endRight).toBeGreaterThan(faces.startRight);
      expect(hostSolidBlocks(m.head.elements, wall, 2700)).toEqual([{ outline: outline(id), z0: 0, z1: 2700 }]);
    }
  });

  it.each([false, true])("closes a short snapped arm on the same square plane across a gap or overshoot (reversed: %s)", reversed => {
    for (const shift of [-10, 10]) {
      const { m, bounds, outline } = junction(200, 300, 200, reversed, 0, -1500, 160, shift);
      expect(bounds()).toEqual({ leftEnd: 0, rightStart: 0, stemEnd: -150 });
      const left = m.head.elements.left!;
      expect(hostSolidBlocks(m.head.elements, left, 2700)).toEqual([{ outline: outline("left"), z0: 0, z1: 2700 }]);
      expect(outline("left").map(p => p.x).sort((a, b) => a - b)).toEqual([-160, -160, 0, 0]);
    }
  });

  it("uses the square stem for both arms when a fourth wall meets an oblique tee", () => {
    const { bounds, outline, wall } = junction(100, 150, 100, false, 0, -1500);
    wall("upper", 0, 0, 0, 2000, 120);
    expect(bounds()).toEqual({ leftEnd: -60, rightStart: -60, stemEnd: -75 });
    expect(Math.min(...outline("upper").map(p => p.y))).toBe(75);
  });

  it("honors explicit priority and a disallowed join after the first read", () => {
    const { m, bounds } = junction(100, 100, 100);
    expect(bounds()).toEqual({ leftEnd: 0, rightStart: 0, stemEnd: -50 });
    m.ok({ type: "set_element_values", elementIds: ["right"], values: { "join.priority": 400 } });
    expect(bounds()).toEqual({ leftEnd: -50, rightStart: -50, stemEnd: -50 });
    m.ok({ type: "set_element_values", elementIds: ["stem"], values: { "join.disallow_end": true } });
    expect(bounds()).toEqual({ leftEnd: 0, rightStart: 0, stemEnd: 0 });
  });

  it("keeps a higher-priority stem and a tee away from the step unchanged", () => {
    expect(junction(150, 150, 200).bounds()).toEqual({ leftEnd: -100, rightStart: 100, stemEnd: 75 });
    expect(junction(100, 150, 100, false, 500).bounds()).toEqual({ leftEnd: 0, rightStart: 0, stemEnd: -75 });
  });
});

it.each([false, true])("keeps positive faces and shared cuts when both ends trim the same short arm (reversed: %s)", reversed => {
  for (const length of [160, 200, 240]) {
    const { m, wall, outline } = junction(200, 300, 200, reversed, 0, 0, length);
    wall("outer", -3000, 0, -length, 0, 300);
    expect(Math.min(...outline("right").map(p => p.x))).toBe(-100);
    wall("up", -length, 0, -length, 2000, 200);
    const [a, b] = length > 200 ? [-length + 100, -100] : [-length, 0];
    for (const [id, low, high] of [["outer", -3000, a], ["left", a, b], ["right", b, 3000]] as const) {
      const { faces } = lineJoinsOf(m.head.elements, id)!;
      expect(faces.endLeft).toBeGreaterThan(faces.startLeft);
      expect(faces.endRight).toBeGreaterThan(faces.startRight);
      const xs = outline(id).map(p => p.x);
      expect([Math.min(...xs), Math.max(...xs)]).toEqual([low, high]);
      expect(hostSolidBlocks(m.head.elements, m.head.elements[id]!, 2700)).toEqual([{ outline: outline(id), z0: 0, z1: 2700 }]);
    }
  }
});
