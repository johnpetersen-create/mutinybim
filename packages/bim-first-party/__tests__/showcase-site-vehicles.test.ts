// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase G-446: detailed machines on a printed sheet. Their bolts and
 * treads are for walking up to; on paper they are specks that made one
 * sheet 12 MB. The sheet's own 3D view leaves them out, and has a limit.
 */
import { MeshCache } from "@permitzip/bim-geometry";
import { drawingCaps, asElementId, asRevision, buildSheetSceneFor, buildViewScene, DEFAULT_SETTINGS, executeCommand, sceneToSvg, setPartMeshProvider, withUpgradePolicy, type Command, type ModelState, type Primitive } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { showcaseSiteVehiclesSheet } from "../src/seed/showcase-site-vehicles";

const PRINTED = "view-g446-site-vehicles-printed";
const MACHINES = ["lift", "lift-up", "mezzanine", "call", "dock", "truck"].map((id) => `showcase-vehicle-${id}`);
/** What one machine may add to a printed sheet, in lines and filled faces. Mark more of it `fine` or `near` before raising this. */
const MOST = 4000;

let model: ModelState;
const after = (from: ModelState, command: Command): ModelState => {
  const result = withUpgradePolicy(() => true, () => executeCommand(from, command));
  if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
  return result.model;
};
beforeAll(async () => {
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  const empty: ModelState = { modelId: "g446", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  model = [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command, ...showcaseSiteVehiclesSheet()].reduce(after, empty);
}, 60_000);
afterAll(() => setPartMeshProvider(null));

const drawn = (primitives: readonly Primitive[]) => primitives.filter((p) => p.kind === "line" || p.kind === "fill").length;

it.each(MACHINES)("%s stays within what one machine may add to the sheet", (id) => {
  const without = after(model, { type: "delete_elements", ids: [id] } as Command);
  const adds = drawn(buildViewScene(model, PRINTED).scene.primitives) - drawn(buildViewScene(without, PRINTED).scene.primitives);
  expect(adds).toBeGreaterThan(0);
  expect(adds).toBeLessThan(MOST);
});

it("prints the whole sheet in under 1.5 MB, and leaves the detail to the view people walk in", () => {
  const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-g446-site-vehicles", { projectName: "Showcase" }));
  expect(svg.length).toBeLessThan(1_500_000);
  expect(svg.replace(/\u00a0/g, " ")).toContain(drawingCaps("Run check-scissor-lift to replay."));
  for (const outcome of ["CLEAR", "BLOCKED"]) expect(svg).toContain(outcome);
  expect(drawn(buildViewScene(model, "view-g446-site-vehicles-3d").scene.primitives)).toBeGreaterThan(2 * drawn(buildViewScene(model, PRINTED).scene.primitives));
});

it("keeps the whole yard in the box of the view people drive in, floor and raised lifts and all", () => {
  // A view's box cuts what leaves it: a pickup 3 m from where it is parked lost its front.
  const view = model.elements[asElementId("view-g446-site-vehicles-3d")];
  const floor = model.elements[asElementId("showcase-vehicle-floor")];
  const box = view?.kind === "view" ? view.props?.cropBox3d : undefined;
  if (!box || floor?.kind !== "slab") throw new Error("the walk view and its floor");
  // As far past the floor's edge as the pickup's bonnet goes with its wheels still on it.
  const past = 3000;
  for (const { x, y } of floor.outline) {
    expect(Math.abs(x - box.center.x) + past).toBeLessThan(box.halfSize.x);
    expect(Math.abs(y - box.center.y) + past).toBeLessThan(box.halfSize.y);
  }
  expect(box.center.z - box.halfSize.z).toBeLessThan(-150);
  // A lift all the way up, with the rails round its driver.
  expect(box.center.z + box.halfSize.z).toBeGreaterThan(972 + 4840 + 2000);
});
