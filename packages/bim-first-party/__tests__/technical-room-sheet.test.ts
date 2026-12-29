/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  asRevision, buildSheetSceneFor, DEFAULT_SETTINGS, executeCommand, sceneToSvg, sheetProof, technicalRoomFitSchedule,
  withUpgradePolicy, type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { DOOR_CLEARANCE_RULES } from "@permitzip/bim-pack-architecture";
import { installFirstPartyAddOns } from "../src";
import { showcaseTechnicalRoomPlate, SHOWCASE_TECHNICAL_ROOM_FIT, TECHNICAL_ROOM_IDS } from "../src/seed/showcase-technical-room";

installFirstPartyAddOns();

const sheet = "sheet-q211-fit";
const options = { projectName: "Showcase" };
function apply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw Error(result.error.message);
  return { ...result.model, revision: asRevision(model.revision + 1) };
}
const render = (model: ModelState) => sceneToSvg(buildSheetSceneFor(model, sheet, options)).replace(/\u00a0/g, " ");

it("redraws Q-211 from the live door and skid after an edit and reload", () => {
  const empty: ModelState = { modelId: "room-fit", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const level = apply(empty, { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3000 });
  const model = showcaseTechnicalRoomPlate().reduce(apply, level);
  // The skid blocks the direct removal path without obstructing the door landing itself.
  const engine = new LintEngine();
  engine.build(model);
  expect(engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" }, onlyRules: DOOR_CLEARANCE_RULES })).toEqual([]);
  expect(render(model)).toContain("WAY OUT CLEAR");
  expect(render(model)).toContain("WAY OUT BLOCKED: PUMP SKID P-Q211");
  expect(sheetProof(model, sheet, options).findings).toEqual([]);
  const edited = apply(model, { type: "set_opening_size", elementIds: [TECHNICAL_ROOM_IDS.door], widthMm: 600 });
  const restored = JSON.parse(JSON.stringify(edited)) as ModelState;
  const fit = technicalRoomFitSchedule(restored, SHOWCASE_TECHNICAL_ROOM_FIT);
  expect(fit.variants[0]?.removal).toMatchObject({ status: "blocked", doorWidthMm: 600, doorWideEnough: false });
  const svg = render(restored);
  expect(svg).not.toContain("WAY OUT CLEAR");
  expect(svg.match(/WAY OUT BLOCKED/g)).toHaveLength(2);
  expect(sheetProof(restored, sheet, options).findings).toEqual([]);
});
