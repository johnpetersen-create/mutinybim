/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase sheet G-942's fifth and sixth tables show what `building.roofInterface` and
 * `building.foundationHandoff` read on the seeded model (#2348). Runs both worked examples on the
 * Showcase and fails when either sheet table drifts from the live script read.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  FIRE_EVIDENCE_SHEET,
  FOUNDATION_GEOTECH_PAGE,
  FOUNDATION_HANDOFF_INPUT,
  FOUNDATION_HANDOFF_TABLE,
  FOUNDATION_REACTIONS_PAGE,
  ROOF_INTERFACE_ACCESS_PLAN,
  ROOF_INTERFACE_INPUT,
  ROOF_INTERFACE_SUBMITTAL,
  ROOF_INTERFACE_TABLE,
  foundationHandoffTableRows,
  roofInterfaceTableRows,
} from "@permitzip/bim-first-party/seed";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { runScript, sliceModel, type FoundationHandoffReport, type RoofInterfaceReport } from "../src";
import roofInterfaceExample from "../examples/roof-interface";
import foundationHandoffExample from "../examples/foundation-anchor-handoff";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

it("G-942's roof interface table is what the roof-interface example reads on the Showcase", async () => {
  const model = showcase();
  expect(model.elements[ROOF_INTERFACE_SUBMITTAL]).toBeUndefined();
  expect(model.elements[ROOF_INTERFACE_ACCESS_PLAN]).toBeUndefined();
  const table = model.elements[ROOF_INTERFACE_TABLE];
  if (table?.kind !== "view") throw new Error("G-942 needs its roof interface table");
  const viewport = Object.values(model.elements).find((el) => el.kind === "viewport" && el.viewId === ROOF_INTERFACE_TABLE);
  expect(viewport && "sheetId" in viewport ? viewport.sheetId : null).toBe(FIRE_EVIDENCE_SHEET);

  const before = JSON.stringify(model.elements);
  const out = await runScript(roofInterfaceExample, {
    slice: sliceModel(model, roofInterfaceExample.manifest.reads, [], []),
    values: {},
    scriptHash: "sha256:g942-roof-interface",
  });
  if (out.kind !== "edits") throw new Error("expected a read-only report");
  expect(out.steps).toBe(0);

  const report = out.report?.find((r) => r.label === "Full roof interface report")?.value as RoofInterfaceReport | undefined;
  if (!report) throw new Error("expected the full roof interface report");
  expect(report.roof.id).toBe(ROOF_INTERFACE_INPUT.roofId);
  expect(report.installations.map((i) => i.id)).toEqual(ROOF_INTERFACE_INPUT.installations.map((i) => i.id));
  const props = (table as { props?: { scheduleV2?: { source?: { rows?: unknown } } } }).props;
  expect(props?.scheduleV2?.source?.rows).toEqual(roofInterfaceTableRows(report));
  expect(JSON.stringify(model.elements)).toBe(before);
});

it("G-942's foundation handoff table is what the foundation-anchor-handoff example reads on the Showcase", async () => {
  const model = showcase();
  expect(model.elements[FOUNDATION_REACTIONS_PAGE]).toBeUndefined();
  expect(model.elements[FOUNDATION_GEOTECH_PAGE]).toBeUndefined();
  const table = model.elements[FOUNDATION_HANDOFF_TABLE];
  if (table?.kind !== "view") throw new Error("G-942 needs its foundation handoff table");
  const viewport = Object.values(model.elements).find((el) => el.kind === "viewport" && el.viewId === FOUNDATION_HANDOFF_TABLE);
  expect(viewport && "sheetId" in viewport ? viewport.sheetId : null).toBe(FIRE_EVIDENCE_SHEET);

  const before = JSON.stringify(model.elements);
  const out = await runScript(foundationHandoffExample, {
    slice: sliceModel(model, foundationHandoffExample.manifest.reads, [], []),
    values: {},
    scriptHash: "sha256:g942-foundation-handoff",
  });
  if (out.kind !== "edits") throw new Error("expected a read-only report");
  expect(out.steps).toBe(0);

  const report = out.report?.find((r) => r.label === "Full foundation handoff report")?.value as FoundationHandoffReport | undefined;
  if (!report) throw new Error("expected the full foundation handoff report");
  expect(report.pads.map((p) => p.id)).toEqual(FOUNDATION_HANDOFF_INPUT.pads);
  expect(report.site.coordinatesIncluded).toBe(true);
  expect(report.pads[2]?.modeledAnchorAssemblies).toHaveLength(1);
  const props = (table as { props?: { scheduleV2?: { source?: { rows?: unknown } } } }).props;
  expect(props?.scheduleV2?.source?.rows).toEqual(foundationHandoffTableRows(report));
  expect(JSON.stringify(model.elements)).toBe(before);
});
