/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { Elevations } from "../src/linked-ifc/elevations";
import { OccurrenceFaces } from "../src/linked-ifc/faces";

/** A 1 m square slab face at `z`, as two triangles over four corners. */
const square = (z: number) => Float64Array.of(0, 0, z, 1000, 0, z, 1000, 1000, z, 0, 1000, z);
const TWO_TRIANGLES = [0, 1, 2, 0, 2, 3];

describe("elevations under plan points", () => {
  it("keeps each point's own hits, apart from a point outside the face", () => {
    const samples = new Elevations([{ xMm: 500, yMm: 500 }, { xMm: 5000, yMm: 500 }, { xMm: 750, yMm: 250 }]);
    samples.add(1, "lower", "IFCSLAB", square(0), TWO_TRIANGLES);
    samples.add(2, "upper", "IFCSLAB", square(3000), TWO_TRIANGLES);
    const both = [{ globalId: "lower", ifcClass: "IFCSLAB", zMm: [0] }, { globalId: "upper", ifcClass: "IFCSLAB", zMm: [3000] }];
    expect(samples.columns).toEqual([{ hits: both, partial: false }, { hits: [], partial: false }, { hits: both, partial: false }]);
  });

  it("uses sequential vertices only for unindexed geometry, never for missing or fractional corners", () => {
    const triangle = square(5).slice(0, 9);
    const sparse = [0, 1, 2];
    Reflect.deleteProperty(sparse, 1);
    for (const indices of [undefined, Uint32Array.of(0, 1, 2), sparse, [0, 1 / 3, 2]]) {
      const samples = new Elevations([{ xMm: 500, yMm: 250 }]);
      const faces = new OccurrenceFaces(100);
      samples.add(1, "slab", "IFCSLAB", triangle, indices);
      faces.add(triangle, indices);
      if (!indices || indices instanceof Uint32Array) {
        expect(samples.columns).toEqual([{ hits: [{ globalId: "slab", ifcClass: "IFCSLAB", zMm: [5] }], partial: false }]);
        expect(faces.trianglesMm).toEqual(Array.from(triangle));
      } else {
        expect(samples.columns).toEqual([{ hits: [], partial: true }]);
        expect(faces.trianglesMm).toBeUndefined();
      }
    }
  });

  it("calls every column partial when a triangle names a corner the mesh doesn't have, and keeps the sound hits", () => {
    const samples = new Elevations([{ xMm: 500, yMm: 250 }, { xMm: 5000, yMm: 500 }]);
    samples.add(1, "damaged", "IFCSLAB", square(0), [0, 1, 2, 0, 2, 9]);
    expect(samples.columns).toEqual([{ hits: [{ globalId: "damaged", ifcClass: "IFCSLAB", zMm: [0] }], partial: true }, { hits: [], partial: true }]);
  });
});

describe("faces of an occurrence", () => {
  it("lists each triangle's corners, and nothing at all when an index has no corner", () => {
    const sound = new OccurrenceFaces(1000);
    sound.add(square(5), [0, 1, 2]);
    expect(sound.trianglesMm).toEqual([0, 0, 5, 1000, 0, 5, 1000, 1000, 5]);
    const damaged = new OccurrenceFaces(1000);
    damaged.add(square(5), [0, 1, 4]);
    expect(damaged.trianglesMm).toBeUndefined();
  });
});
