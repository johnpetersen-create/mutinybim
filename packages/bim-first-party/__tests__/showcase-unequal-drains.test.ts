// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof, validateModel, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";
import { UNEQUAL_DRAINS_GROUP } from "../src/seed/showcase-unequal-drains";

let model: ModelState;
beforeAll(() => { model = createShowcaseDemoModel("showcase-unequal-drains"); }, 300_000);

it("P-153 grows the drain before the larger one joins it", () => {
  const inches = (id: string) => { const e = model.elements[id]; return e?.kind === "run_segment" && e.size.shape === "pipe" ? e.size.nominalMm / 25.4 : null; };
  expect([inches("p153-upper-s1"), inches("p153-lower-s1"), inches("p153-branch-s1")].map((n) => Math.round((n ?? 0) * 10) / 10)).toEqual([1.5, 3, 3]);
  expect(isShowcaseStudyGroup(UNEQUAL_DRAINS_GROUP)).toBe(true);
  expect(validateModel(model).filter((i) => i.elementIds.some((id) => String(id).startsWith("p153-")))).toEqual([]);
});

it("prints P-153 with no proof findings", () => {
  expect(sceneToSvg(buildSheetSceneFor(model, "sheet-p153", { projectName: "Showcase" }))).toContain("P-153");
  expect(sheetProof(model, "sheet-p153").findings).toEqual([]);
});
