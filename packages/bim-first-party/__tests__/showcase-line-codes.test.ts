// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, runLineCode, sceneToSvg, sheetProof, validateModel, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { LINE_CODES_GROUP } from "../src/seed/showcase-line-codes";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";

let model: ModelState;
beforeAll(() => { model = createShowcaseDemoModel("showcase-line-codes"); }, 300_000);

it("P-152 labels one run and leaves its system alone", () => {
  const code = (id: string) => { const e = model.elements[id]; return e?.kind === "run_segment" ? runLineCode(model.elements, e) : null; };
  expect(["p152-condensate-s1", "p152-labelled-s1", "p152-plain-s1"].map(code)).toEqual(["CD", "CD", "SAN"]);
  expect(model.elements["p152-labelled-s1"]).toMatchObject({ systemId: "sys-p152-sanitary" });
  expect(isShowcaseStudyGroup(LINE_CODES_GROUP)).toBe(true);
  expect(validateModel(model).filter((i) => i.elementIds.some((id) => String(id).startsWith("p152-")))).toEqual([]);
});

it("prints P-152 with no proof findings", () => {
  const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-p152", { projectName: "Showcase" }));
  const printed = (code: string) => svg.split(`>${code}<`).length - 1;
  expect(svg).toContain("P-152");
  // Two pipes print CD and one prints SAN, so all three are on the sheet.
  expect(printed("SAN")).toBeGreaterThan(0);
  expect(printed("CD")).toBe(2 * printed("SAN"));
  expect(sheetProof(model, "sheet-p152").findings).toEqual([]);
});
