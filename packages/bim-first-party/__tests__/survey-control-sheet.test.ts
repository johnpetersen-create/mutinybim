/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { asRevision, buildSheetSceneFor, DEFAULT_SETTINGS, executeCommand, sceneToSvg, sheetProof, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { showcaseSurveyControl, SURVEY_CONTROL_SHEET, SHOWCASE_CONTROL_BENCHMARKS } from "../src/seed/showcase-survey-control";
import { showcaseInUnits } from "../src/seed/showcase";

it("prints C-134's four comparisons and fits its title at nominal size in both unit systems", () => {
  installFirstPartyAddOns();
  let model: ModelState = { modelId: "survey-control-sheet", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const apply = (command: Command) => {
    const updated = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!updated.ok) throw new Error(updated.error.message);
    model = { ...updated.model, revision: asRevision(model.revision + 1) };
  };
  apply({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  apply({ type: "set_site_crs", crs: {
    crsCode: "EPSG:2283", horizontalDatum: "NAD83", verticalDatum: "NAVD88", linearUnit: "ftUS", gridScaleFactor: 0.99995,
    benchmarks: [{ id: "bm-1", name: "BM-1", elevationMm: 30480, description: "Synthetic site control monument (NAVD88)" }, ...SHOWCASE_CONTROL_BENCHMARKS],
  } });
  for (const command of showcaseSurveyControl(model)) apply(command);
  for (const units of ["imperial", "metric"] as const) {
    const switched = showcaseInUnits(model, units);
    const options = { projectName: "MutinyBIM Showcase" };
    const scene = buildSheetSceneFor(switched, SURVEY_CONTROL_SHEET, options);
    const svg = sceneToSvg(scene).replace(/\u00a0/g, " ");
    expect(scene.titleBlockFits?.find((fit) => fit.field === "sheet_title")).toBeUndefined();
    for (const text of ["SURVEY CONTROL CHECK", "MATCHES", "DIFFERS", "30.0", "NEW POINT", "NOT COMPARABLE"]) expect(svg).toContain(text);
    expect(sheetProof(switched, SURVEY_CONTROL_SHEET, options).findings).toEqual([]);
  }
});
