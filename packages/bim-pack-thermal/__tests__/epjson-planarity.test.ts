// SPDX-License-Identifier: Apache-2.0

import { validateEpJsonDocument } from "../src/epjson/schema-check";

function floor(z1: number, z2: number, z3: number, z4: number) {
  const vertices = [[0, 0, z1], [4, 0, z2], [4, 4, z3], [0, 4, z4]].map(([x, y, z]) => ({
    vertex_x_coordinate: x, vertex_y_coordinate: y, vertex_z_coordinate: z,
  }));
  const result = validateEpJsonDocument({ "BuildingSurface:Detailed": { floor: { vertices } } });
  return {
    errors: result.errors.filter((issue) => issue.code === "polygon_non_planar"),
    warnings: result.warnings.filter((issue) => issue.code === "polygon_non_planar"),
  };
}

describe("EnergyPlus surface planarity", () => {
  it("reports a warped floor and identifies the vertex before running the solver", () => {
    const result = floor(0, 0, 0.4, 0);
    expect(result.errors).toEqual([expect.objectContaining({
      path: "BuildingSurface:Detailed.floor.vertices", message: expect.stringMatching(/Vertex [1-4] is 0\.099751 m off the surface plane/),
    })]);
    expect(result.warnings).toEqual([]);
  });

  it("uses the perpendicular distance to the plane, even for a sloped floor", () => {
    expect(floor(3, 4, 6, 5)).toEqual({ errors: [], warnings: [] });
  });

  it("distinguishes solver tolerances on both sides of a horizontal mean plane", () => {
    const saddle = (d: number) => floor(d, -d, d, -d);
    expect(saddle(0.0001)).toEqual({ errors: [], warnings: [] });
    expect(saddle(0.0002).warnings).toHaveLength(1);
    expect(saddle(0.01).warnings).toHaveLength(1);
    expect(saddle(0.01).errors).toEqual([]);
    expect(saddle(0.011).errors).toHaveLength(1);
  });

  it("checks numbered opening coordinates too", () => {
    const result = validateEpJsonDocument({
      "FenestrationSurface:Detailed": {
        pane: {
          vertex_1_x_coordinate: 0, vertex_1_y_coordinate: 0, vertex_1_z_coordinate: 0,
          vertex_2_x_coordinate: 1, vertex_2_y_coordinate: 0, vertex_2_z_coordinate: 0,
          vertex_3_x_coordinate: 1, vertex_3_y_coordinate: 0.2, vertex_3_z_coordinate: 1,
          vertex_4_x_coordinate: 0, vertex_4_y_coordinate: 0, vertex_4_z_coordinate: 1,
        },
      },
    });
    expect(result.errors).toContainEqual(expect.objectContaining({
      code: "polygon_non_planar", path: "FenestrationSurface:Detailed.pane",
    }));
  });
});
