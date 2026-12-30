/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** P-148 (#259) prints each fixture's units beside their source, live, and changes no value. */
import { buildSheetSceneFor, connectionTypeOf, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { PLUMBING_STARTER_CONNECTION_TYPES, fixtureUnitSources, type FixtureUnitSourcesReport } from "@permitzip/bim-pack-plumbing";
import { installFirstPartyAddOns } from "../src";
import { FIXTURE_UNIT_SOURCES_SHEET } from "../src/seed/showcase-fixture-unit-sources";
import { withShowcaseFixture } from "../testing/showcase";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

it("P-148 prints stated, stale and unstated sources", () => {
  const model = showcase();
  const report = fixtureUnitSources(model, {}) as FixtureUnitSourcesReport;
  const of = (type: string) => report.rows.filter((r) => r.connectionType === type).map((r) => r.values.dfu?.status);
  expect(new Set(of("LAV"))).toEqual(new Set(["stated"]));
  expect(new Set(of("SK1"))).toEqual(new Set(["stale"]));
  expect(report.counts.not_stated).toBeGreaterThan(0);
  const svg = sceneToSvg(buildSheetSceneFor(model, FIXTURE_UNIT_SOURCES_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ").replace(/<[^>]+>/g, " ");
  for (const text of ["DFU SOURCE", "NOT STATED", "CHECK:"]) expect(svg.toUpperCase()).toContain(text);
  expect(sheetProof(model, FIXTURE_UNIT_SOURCES_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  // The values are the starter library's, as they were.
  const starter = PLUMBING_STARTER_CONNECTION_TYPES.find((t) => t.designator === "LAV");
  expect(connectionTypeOf(model.elements, "LAV")?.quantities).toEqual(starter?.quantities);
});
