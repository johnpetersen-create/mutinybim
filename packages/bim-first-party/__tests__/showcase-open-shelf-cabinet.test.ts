// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asRevision, buildSheetSceneFor, DEFAULT_SETTINGS, executeCommand, sceneToSvg, setPartMeshProvider, sheetProof, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { installFirstPartyAddOns } from "../src";
import { OPEN_SHELF_CABINET_IDS, OPEN_SHELF_CABINET_SHEET, showcaseOpenShelfCabinetParts, showcaseOpenShelfCabinetSheet } from "../src/seed/showcase-open-shelf-cabinet";

beforeAll(async () => {
  installFirstPartyAddOns();
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
});
afterAll(() => setPartMeshProvider(null));

function apply(model: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => commands.reduce((m, cmd) => {
    const result = executeCommand(m, cmd);
    if (!result.ok) throw new Error(`${cmd.type}: ${result.error.message}`);
    return { ...result.model, revision: asRevision(m.revision + 1) };
  }, model));
}

it("prints live cabinet stock areas beside the native views after resizing one instance", () => {
  const empty: ModelState = { modelId: "cabinet-sheet", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const level = apply(empty, [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }]);
  const saved = apply(level, [...showcaseOpenShelfCabinetParts(), ...showcaseOpenShelfCabinetSheet()]);
  const opts = { projectName: "Showcase" };
  const draw = (model: ModelState) => sceneToSvg(buildSheetSceneFor(model, OPEN_SHELF_CABINET_SHEET, opts));
  const first = draw(saved);
  expect(first).toContain("2.889576");
  expect(first).toContain("2.482776");
  expect(sheetProof(saved, OPEN_SHELF_CABINET_SHEET, opts).findings).toEqual([]);
  const edited = apply(saved, [{ type: "set_parameters", id: OPEN_SHELF_CABINET_IDS.resized, scope: "instance", values: { width: 1350 } }]);
  const second = draw(edited);
  expect(second).not.toContain("2.889576");
  expect(second).toContain("2.686176");
  expect(second).toContain("2.482776");
});
