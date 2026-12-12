/** @jest-environment node */
import { exampleFloorDrain, partHollowPrisms, type PartTypeDefinition, type Sketch } from "../src";

function bore(end: number, offset = 0): PartTypeDefinition {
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
        { id: "cut", name: "Cut", kind: "extrude", sketch: "inside", operation: "cut", start: -101, end },
      ],
    },
  };
}

it("preserves a small circular through-cut even without a mesh provider", () => {
  const def = bore(101);
  const prisms = partHollowPrisms(def);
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
  expect(partHollowPrisms(bore(99))).toBeNull();
  expect(partHollowPrisms(bore(101, 15))).toBeNull();
  expect(partHollowPrisms(exampleFloorDrain())).toBeNull();
});
