/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** Ground cut by a 3D view's crop prints in its own material's color, not in the gray of a surface with none. */
import { buildViewScene, DEFAULT_SETTINGS, executeCommand, parseHexColor, registeredMaterialById, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";

installFirstPartyAddOns();

const edit = (model: ModelState, command: unknown): ModelState => {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command as Command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
};
const channels = (color: number) => [color >> 16, (color >> 8) & 0xff, color & 0xff];

test.each(["shaded", "shaded_edges", "realistic"])("a cropped %s view prints a grading surface as turf", (visualStyle) => {
  const empty: ModelState = { modelId: "ground-color", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  let model = edit(empty, { type: "create_level", levelId: "L1", name: "Ground", elevationMm: 0 });
  model = edit(model, {
    type: "civil.build_grading_surface", id: "grade", name: "Park", role: "proposed", levelId: "L1",
    spotPoints: [[0, 0, 1000], [20000, 0, 3000], [20000, 20000, 3000], [0, 20000, 1000]].map(([xMm, yMm, elevationMm]) => ({ xMm, yMm, elevationMm })),
  });
  const cropBox = { center: { x: 10000, y: 10000, z: 2000 }, halfSize: { x: 8000, y: 8000, z: 1500 }, rotationDeg: 0 };
  model = edit(model, { type: "create_3d_view", viewId: "v", name: "Slope", cropBox, lookFrom: "south_east" });
  model = edit(model, { type: "set_view_properties", viewId: "v", props: { visualStyle, discipline: "civil" } });

  const turf = channels(parseHexColor(registeredMaterialById("civil.turf_lawn")!.color)!);
  const printed = buildViewScene(model, "v").scene.primitives.flatMap((p) => (p.kind === "fill" ? [channels(parseInt((p.color ?? "#000000").slice(1), 16))] : []));
  expect(printed.length).toBeGreaterThan(0);
  for (const fill of printed) {
    // The turf's own color, darker only for the way it faces the light.
    const lit = fill.map((c, i) => c / turf[i]!);
    expect(Math.max(...lit) - Math.min(...lit)).toBeLessThan(0.03);
    expect(lit[0]).toBeGreaterThan(0.6);
    expect(lit[0]).toBeLessThanOrEqual(1);
  }
});
