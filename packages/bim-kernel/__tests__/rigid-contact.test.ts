import { describe, expect, it } from "@jest/globals";
import { firstRigidContact } from "../src/part-model/rigid-contact";
import type { Vec3 } from "../src/parts";

const box = (min: Vec3, max: Vec3): Vec3[] => [
  [min[0], min[1], min[2]], [max[0], min[1], min[2]],
  [max[0], max[1], min[2]], [min[0], max[1], min[2]],
  [min[0], min[1], max[2]], [max[0], min[1], max[2]],
  [max[0], max[1], max[2]], [min[0], max[1], max[2]],
];

const obstacle = (id: string, min: Vec3, max: Vec3) => ({ id, vertices: box(min, max) });
const movingBox = box([0, 0, 0], [10, 10, 10]);

describe("firstRigidContact", () => {
  it("brackets a thin hit between coarse pose samples during translation", () => {
    // The occupied interval falls strictly between samples 90 and 91 of 180.
    const result = firstRigidContact(box([0, 0, 0], [0.02, 10, 10]), { kind: "slide", delta: [100, 0, 0] }, [
      obstacle("thin", [50.25, -1, -1], [50.27, 11, 11]),
    ]);
    expect(result.kind).toBe("contact-bracket");
    if (result.kind === "contact-bracket") {
      expect(result.obstacleId).toBe("thin");
      expect(100 * result.clearT + 0.02).toBeLessThan(50.25);
      expect(100 * result.contactT + 0.02).toBeGreaterThan(50.25);
      expect(100 * result.contactT).toBeLessThan(50.27);
    }
  });

  it("reports the first swing contact even if the moving part clears later", () => {
    const leaf = box([0, -1, 0], [100, 1, 10]);
    const result = firstRigidContact(leaf, { kind: "hinge", origin: [0, 0, 0], axis: [0, 0, 1], angleDeg: 180 }, [
      obstacle("post", [45, 45, -1], [55, 55, 11]),
    ]);
    expect(result.kind).toBe("contact-bracket");
    if (result.kind === "contact-bracket") {
      // The upper edge of the leaf first reaches the lower-right corner.
      const distance = (t: number) => 45 * Math.cos(t * Math.PI) - 55 * Math.sin(t * Math.PI);
      expect(distance(result.clearT)).toBeGreaterThan(1);
      expect(distance(result.contactT)).toBeLessThan(1);
      expect(result.contactT).toBeLessThan(0.25);
    }
  });

  it("chooses earliest contact independent of obstacle order", () => {
    const near = obstacle("near", [25, -1, -1], [26, 11, 11]);
    const far = obstacle("far", [75, -1, -1], [76, 11, 11]);
    const motion = { kind: "slide" as const, delta: [100, 0, 0] as Vec3 };
    const a = firstRigidContact(movingBox, motion, [near, far]);
    const b = firstRigidContact(movingBox, motion, [far, near]);
    expect(a).toEqual(b);
    expect(a.kind === "contact-bracket" && a.obstacleId).toBe("near");
  });

  it("fails closed for obstacles without supported geometry", () => {
    expect(firstRigidContact(movingBox, { kind: "slide", delta: [100, 0, 0] }, [{ id: "opaque" }]).kind)
      .toBe("not-checked");
  });

  it("does not treat a broad-phase bounds box as the obstacle solid", () => {
    const result = firstRigidContact(movingBox, { kind: "slide", delta: [10, 0, 0] }, [
      { id: "bounds-only", bounds: { min: [13, 0, 0], max: [16, 10, 10] } },
    ]);
    expect(result.kind).toBe("not-checked");
  });

  it("does not call an initially penetrating pose a clear-side contact bracket", () => {
    expect(firstRigidContact(movingBox, { kind: "slide", delta: [10, 0, 0] }, [
      obstacle("initial", [5, 5, 5], [15, 15, 15]),
    ]).kind).toBe("not-checked");
  });

  it("rejects malformed obstacle vertices", () => {
    expect(firstRigidContact(movingBox, { kind: "slide", delta: [10, 0, 0] }, [
      { id: "malformed", vertices: [[Number.NaN, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]] },
    ]).kind).toBe("not-checked");
  });

  it("does not claim first contact when an earlier interval is unsupported", () => {
    const result = firstRigidContact(movingBox, { kind: "slide", delta: [100, 0, 0] }, [
      { id: "opaque" }, obstacle("later", [75, -1, -1], [76, 11, 11]),
    ]);
    expect(result.kind).toBe("not-checked");
  });

  it("reports clear only when every obstacle has supported bounds and no hit", () => {
    expect(firstRigidContact(movingBox, { kind: "slide", delta: [10, 0, 0] }, [
      obstacle("clear", [100, 100, 100], [110, 110, 110]),
    ])).toEqual({ kind: "clear" });
  });
});
