// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof, validateModel, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { DRAINAGE_ANGLES_GROUP } from "../src/seed/showcase-drainage-angles";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";

let model: ModelState;
beforeAll(() => { model = createShowcaseDemoModel("showcase-drainage-angles"); }, 300_000);

it("P-151 joins each drain through real wyes and bends", () => {
  const families = (prefix: string) => Object.values(model.elements).flatMap((e) => (e.kind === "run_fitting" && e.id.startsWith(prefix) ? [e.family] : [])).sort();
  expect(families("p151-wye")).toEqual(["dwv.wye"]);
  expect(families("p151-bend")).toEqual(["dwv.sixteenth_bend", "dwv.wye"]);
  expect(families("p151-turn")).toEqual(["dwv.eighth_bend"]);
  expect(isShowcaseStudyGroup(DRAINAGE_ANGLES_GROUP)).toBe(true);
  expect(validateModel(model).filter((i) => i.elementIds.some((id) => String(id).startsWith("p151-")))).toEqual([]);
});

it("prints P-151 with no proof findings", () => {
  const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-p151", { projectName: "Showcase" }));
  expect(svg).toContain("P-151");
  expect(sheetProof(model, "sheet-p151").findings).toEqual([]);
});
