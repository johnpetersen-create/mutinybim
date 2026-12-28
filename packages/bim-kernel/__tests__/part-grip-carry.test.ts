/** @jest-environment node */
import { carryGrips, gripsToCarry, partDefinition, type CarryReach, type GripBox, type PartInteraction, type PartTypeDefinition } from "../src";

type Point = readonly [number, number, number];
/** A box over a point of its base. */
const box = ([x, y, z]: Point, [w, d, h]: Point): GripBox => ({ min: [x - w / 2, y - d / 2, z], max: [x + w / 2, y + d / 2, z + h] });
const type = (pieces: readonly GripBox[], interactions: PartInteraction[] = []): PartTypeDefinition => partDefinition("Things", {
  typeName: "Thing", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], symbol: [], tagFields: [], source: { kind: "builtin", libraryVersion: "test" },
  geometry: pieces.map(({ min, max }) => ({ kind: "box", center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2], size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] })), interactions,
});
const ROUND: CarryReach = { up: [0, 0, 1], ahead: [0, 1, 0] };
const bag = [box([0, 0, 0], [450, 230, 240]), box([-130, 0, 240], [30, 30, 90]), box([130, 0, 240], [30, 30, 90]), box([0, 0, 330], [290, 30, 30])];
const WIDE = 450, LONG = 6096;
const ladder = [
  ...[-1, 1].map((s) => box([s * (WIDE / 2 - 15), 0, 0], [30, 75, LONG])),
  ...Array.from({ length: 19 }, (_, i) => box([0, 0, 290 + 305 * i], [WIDE - 60, 32, 30])),
];

describe("how a person takes along something its type says nothing of", () => {
  it.each<[string, Point]>([["from its side", [0, 1, 0]], ["from its end", [1, 0, 0]], ["from the other side, a little askew", [0.2, -1, 0]]])("closes one hand round a handle over its middle, which then runs ahead: %s", (_, ahead) => {
    const held = carryGrips(type(bag), {}, { ...ROUND, ahead });
    expect(held).toMatchObject({ left: null, beside: true, right: { kind: "bar", at: [0, 0, 345], out: [0, 0, 1], thicknessMm: 30, depthMm: 30 } });
    expect(held?.right?.along?.map(Math.abs)).toEqual([1, 0, 0]);
    expect(held?.ahead.map(Math.abs)).toEqual([1, 0, 0]);
  });

  it("takes both sides instead when it needs two hands, when the handle isn't over its middle, or when no fingers go under it", () => {
    const sides = { beside: false, left: { kind: "carry", out: [-1, 0, 0] }, right: { kind: "carry", out: [1, 0, 0] } };
    expect(carryGrips(type(bag), {}, { ...ROUND, both: true })).toMatchObject(sides);
    expect(carryGrips(type([box([150, 0, 0], [600, 230, 240]), ...bag.slice(1)]), {}, ROUND)).toMatchObject(sides);
    expect(carryGrips(type([bag[0] ?? box([0, 0, 0], [1, 1, 1]), box([0, 0, 250], [290, 30, 30])]), {}, ROUND)).toMatchObject(sides);
  });

  it.each<[string, readonly number[], Point]>([["on one edge", [1, 0, 0], [0, 0, 1]], ["on the other", [-1, 0, 0], [0, 0, 1]], ["with its foot ahead", [1, 0, 0], [0, 0, -1]]])("closes both hands round the upper rail of something long, clear of its rungs: %s", (_, up, ahead) => {
    const held = carryGrips(type(ladder), {}, { up: [up[0] ?? 0, 0, 0], ahead, along: [880, 1180] });
    for (const [grip, back] of [[held?.left, 880], [held?.right, 1180]] as const) {
      expect(grip).toMatchObject({ kind: "bar", out: [up[0], 0, 0].map((n) => expect.closeTo(n ?? 0)), thicknessMm: 75, depthMm: 30 });
      const [x, y, z] = (grip?.at ?? []).map(Number);
      expect(x).toBeCloseTo((up[0] ?? 0) * (WIDE / 2 - 15));
      expect(y).toBeCloseTo(0);
      expect(Math.abs((ahead[2] > 0 ? LONG - (z ?? 0) : z ?? 0) - back)).toBeLessThan(110);
      // A hand is 90 mm wide and the rungs 30.
      for (let i = 0; i < 19; i++) expect(Math.abs((z ?? 0) - (305 + 305 * i))).toBeGreaterThanOrEqual(59.9);
    }
  });

  it("has a small thing flat on one hand, and nothing of nothing", () => {
    expect(gripsToCarry({ pieces: [box([0, 0, 0], [120, 40, 12])] })).toMatchObject({ left: null, beside: true, right: { kind: "carry", at: [0, 0, 0], out: [0, 0, -1] } });
    expect(gripsToCarry({ pieces: [] })).toBeNull();
    expect(carryGrips(type([]), {}, ROUND)).toBeNull();
    // Its type has no boxes of its own, so it goes by what is drawn.
    expect(carryGrips(type([]), {}, { ...ROUND, drawn: bag })?.right?.kind).toBe("bar");
  });
});

it("a type's own grips come first, each on the hand at its side, with a formula worked out", () => {
  const own = (id: string, x: number, more: object = {}): PartInteraction => ({ id, name: id, trigger: "carry", grip: { kind: "bar", at: [x, 0, 100], out: [Math.sign(x) || 1, 0, 0], thicknessMm: { formula: "15 * 2" }, ...more } });
  const two = carryGrips(type(bag, [own("a", 240), own("b", -240)]), {}, ROUND);
  expect(two).toMatchObject({ beside: false, left: { at: [-240, 0, 100], thicknessMm: 30 }, right: { at: [240, 0, 100] } });
  // Seen from behind, the other hand has each.
  expect(carryGrips(type(bag, [own("a", 240), own("b", -240)]), {}, { ...ROUND, ahead: [0, -1, 0] })?.left?.at).toEqual([240, 0, 100]);
  expect(carryGrips(type(bag, [own("a", 0, { depthMm: { formula: "9 * 2" } })]), {}, ROUND)).toMatchObject({ left: null, beside: false, right: { depthMm: 18 } });
});
