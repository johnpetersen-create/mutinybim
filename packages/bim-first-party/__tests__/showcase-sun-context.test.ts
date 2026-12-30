// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { SUN_HOURS_SHEET } from "@permitzip/bim-pack-architecture";
import { withModelPacks } from "@permitzip/bim-pack/runtime";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { SUN_CONTEXT_SHEET, sunContextOptions } from "../src/seed/showcase-sun-context";

it("A-1181 counts less sun beside the oak, the neighbour and on the west lawn", () => {
  const model = createShowcaseDemoModel(), options = sunContextOptions(model);
  const hours = (o: object) => {
    const sheet = withModelPacks(model.modelId, () => SUN_HOURS_SHEET.build(model, { options: { ...o } }));
    if ("refused" in sheet) throw new Error(sheet.refused);
    return { places: sheet.sections?.[0]?.rows.map((r) => Number(r[1])) ?? [], round: sheet.sections?.[1] };
  };
  const alone = hours(options.alone), round = hours(options.round);
  expect(round.places[0]).toBeLessThan(alone.places[0] ?? 0);
  expect(round.places[1]).toBeLessThan(alone.places[1] ?? 0);
  expect(alone.places).toHaveLength(3);
  expect(round.places[2]).toBeGreaterThan(0);
  expect(round.places[2]).toBeLessThan(alone.places[2] ?? 0);
  expect(round.round?.rows.map((r) => r[0])).toEqual(expect.arrayContaining(["Ground", "Neighbouring buildings", "Trees"]));
  const svg = sceneToSvg(buildSheetSceneFor(model, SUN_CONTEXT_SHEET, { projectName: "Showcase" }));
  expect(svg).toContain("the building alone".toUpperCase());
  for (const units of ["imperial", "metric"] as const) expect(sheetProof(showcaseInUnits(model, units), SUN_CONTEXT_SHEET).findings).toEqual([]);
});
