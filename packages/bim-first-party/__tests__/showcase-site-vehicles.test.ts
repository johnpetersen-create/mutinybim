// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase G-446: detailed machines on a printed sheet. Their bolts and
 * treads are for walking up to; on paper they are specks that made one
 * sheet 12 MB. The sheet's own 3D view leaves them out, and has a limit.
 */
import { MeshCache } from "@permitzip/bim-geometry";
import { asRevision, buildSheetSceneFor, buildViewScene, DEFAULT_SETTINGS, executeCommand, sceneToSvg, setPartMeshProvider, withUpgradePolicy, type Command, type ModelState, type Primitive } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { showcaseSiteVehiclesSheet } from "../src/seed/showcase-site-vehicles";

const PRINTED = "view-g446-site-vehicles-printed";
const MACHINES = ["lift", "lift-up", "mezzanine", "call", "dock"].map((id) => `showcase-vehicle-${id}`);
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
  expect(sceneToSvg(buildSheetSceneFor(model, "sheet-g446-site-vehicles", { projectName: "Showcase" })).length).toBeLessThan(1_500_000);
  expect(drawn(buildViewScene(model, "view-g446-site-vehicles-3d").scene.primitives)).toBeGreaterThan(2 * drawn(buildViewScene(model, PRINTED).scene.primitives));
});
