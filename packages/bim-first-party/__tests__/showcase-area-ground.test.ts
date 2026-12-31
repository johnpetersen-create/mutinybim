/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** C-143 (#256) prints two beds against a bank, as the read gives them. */
import { areaText, buildSheetSceneFor, sceneToSvg, sheetProof, unitSystemOf } from "@permitzip/bim-kernel";
import { reviewAreaGround } from "@permitzip/bim-pack-civil";
import { installFirstPartyAddOns } from "../src";
import { AREA_GROUND_BEDS, AREA_GROUND_SHEET, AREA_GROUND_SURFACE } from "../src/seed/showcase-area-ground";
import { withShowcaseFixture } from "../testing/showcase";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

it("C-143 prints what the read gives", () => {
  const model = showcase();
  const slope = Math.sqrt(1 + 0.25 ** 2);
  const a = reviewAreaGround(model, { areaId: AREA_GROUND_BEDS.inside, surfaceId: AREA_GROUND_SURFACE });
  const b = reviewAreaGround(model, { areaId: AREA_GROUND_BEDS.past, surfaceId: AREA_GROUND_SURFACE });
  if ("refused" in a || "refused" in b) throw new Error("refused");
  expect(a).toMatchObject({ status: "covered", planMm2: 20e6, ground: { planMm2: 20e6 } });
  expect(a.ground.slopeMm2 / 20e6).toBeCloseTo(slope, 6);
  // Three of bed B's five metres are on the survey.
  expect(b).toMatchObject({ status: "partly_covered", planMm2: 20e6, ground: { planMm2: 12e6 }, missing: { planMm2: 8e6 } });
  const svg = sceneToSvg(buildSheetSceneFor(model, AREA_GROUND_SHEET, { projectName: "Showcase" }));
  const text = svg.replace(/\u00a0/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  expect(text).toContain(`${areaText(8e6, unitSystemOf(model))} HAS NO GROUND`);
  expect(sheetProof(model, AREA_GROUND_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
});
