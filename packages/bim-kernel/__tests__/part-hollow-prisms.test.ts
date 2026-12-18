/** @jest-environment node */
import { exampleFloorDrain, exampleFoldingLeaves, partClashPrisms, partHollowPrisms, partThroughRings, type PartTypeDefinition, type Sketch } from "../src";

function bore(end: number, offset = 0, operation: "cut" | "join" | "intersect" = "cut"): PartTypeDefinition {
  const circle = (id: string, radius: number, u: number): Sketch => ({
    id, name: id, plane: "base",
    points: [{ id: "center", u, v: 0 }],
    entities: [{ id: "circle", kind: "circle", center: "center", radius }],
    constraints: [{ kind: "fix", point: "center", u, v: 0 }],
  });
  return {
    ...exampleFloorDrain(),
    model: {
      id: "test_hollow", planDisplay: "model", referencePlanes: [], types: [],
      sketches: [circle("outside", 50, 0), circle("inside", 40, offset)],
      features: [
        { id: "stock", name: "Stock", kind: "extrude", sketch: "outside", operation: "join", start: -100, end: 100 },
        { id: "cut", name: "Cut", kind: "extrude", sketch: "inside", operation, start: -101, end },
      ],
    },
  };
}

it("preserves a small circular through-cut even without a mesh provider", () => {
  const def = bore(101);
  const prisms = partHollowPrisms(def);
  expect(partClashPrisms(def)).toBe(prisms);
  expect(prisms?.length).toBeGreaterThan(4);
  expect(partHollowPrisms(def)).toBe(prisms);
  for (const [bottom, top] of prisms!) {
    expect(bottom.every(([,,z]) => z === -100)).toBe(true);
    expect(top.every(([,,z]) => z === 100)).toBe(true);
    // No convex cell spans the bore, including its centre.
    const x = bottom.reduce((s, p) => s + p[0], 0) / bottom.length;
    const y = bottom.reduce((s, p) => s + p[1], 0) / bottom.length;
    expect(Math.hypot(x, y)).toBeGreaterThan(39);
  }
});

it("defers a blind pocket, an edge cut and a non-extrusion to general geometry", () => {
  expect(partClashPrisms(bore(101, 0, "intersect"))).toBeNull();
  expect(partHollowPrisms(bore(99))).toBeNull();
  expect(partHollowPrisms(bore(101, 15))).toBeNull();
  expect(partHollowPrisms(exampleFloorDrain())).toBeNull();
});

it("keeps both circular steps without classifying a solid as a sleeve", () => {
  const def = bore(180, 0, "join");
  const pieces = partClashPrisms(def);
  expect(pieces).toHaveLength(2);
  expect(partClashPrisms(def)).toBe(pieces);
  expect(partThroughRings(pieces!)).toEqual([]);
  expect(partHollowPrisms(def)).toBeNull();
  for (const [i, [bottom, top]] of pieces!.entries()) {
    const radius = i === 0 ? 50 : 40;
    expect(top.every(([,,z]) => z === (i === 0 ? 100 : 180))).toBe(true);
    for (const [x, y] of bottom) expect(Math.hypot(x, y)).toBeCloseTo(radius);
  }
});

it("keeps posed bodies separate and never grants a tunnel through an assembly", () => {
  const door = exampleFoldingLeaves();
  const flat = partClashPrisms(door, { fold_q: 0 });
  const folded = partClashPrisms(door, { fold_q: 1 });
  expect(flat).toHaveLength(3);
  expect(folded).toHaveLength(3);
  expect(folded).toBe(partClashPrisms(door, { fold_q: 1 }));
  const extentY = (pieces: NonNullable<typeof flat>) => Math.max(...pieces.flat(2).map(p => p[1]));
  expect(extentY(flat!)).toBeCloseTo(40);
  expect(extentY(folded!)).toBeCloseTo(1200);
  expect(partHollowPrisms(door)).toBeNull();
  expect(partClashPrisms(bore(99))).toBeNull();
  expect(partClashPrisms(exampleFloorDrain())).toBeNull();
});
