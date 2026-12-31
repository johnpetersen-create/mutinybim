/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase sheet G-956 shows one linked PDF page with a plan and a detail at its own scale. This checks the sheet's
 * tables against the quantity handoff on the seeded model, the refusal for a measurement across the detail's edge,
 * and runs the reference-region-scale example on the Showcase so the sheet and the script kit cannot drift apart.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  buildSheetSceneFor, executeCommand, quantityHandoff, sceneToSvg, sheetProof, resolveUnderlayVectors, UNDERLAYS_VECTOR_RECORDS_FEATURE, withUpgradePolicy, type DrawingUnderlay, type ModelState,
  REFERENCE_MEASUREMENTS_FEATURE, REFERENCE_REGIONS_FEATURE,
} from "@permitzip/bim-kernel";
import {
  REFERENCE_REGIONS_DETAIL, REFERENCE_REGIONS_DIGEST, REFERENCE_REGIONS_PAGE, REFERENCE_REGIONS_ROOM, REFERENCE_REGIONS_ROOM_TABLE,
  REFERENCE_REGIONS_SHAFT, REFERENCE_REGIONS_SHAFT_TABLE, REFERENCE_REGIONS_SHEET, REFERENCE_REGIONS_UNDERLAY,
} from "@permitzip/bim-first-party/seed";
import { cutTo, withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { defineScript, documents, runScript, sliceModel } from "../src";
import example from "../examples/reference-region-scale";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

function print(model: ModelState) {
  const sheet = cutTo(model, [REFERENCE_REGIONS_SHEET, REFERENCE_REGIONS_ROOM_TABLE, REFERENCE_REGIONS_SHAFT_TABLE, REFERENCE_REGIONS_UNDERLAY, "vp-g956-reference-page", "note-g956-reference-regions"]);
  const page = sheet.elements[REFERENCE_REGIONS_UNDERLAY] as DrawingUnderlay;
  expect(resolveUnderlayVectors(sheet.elements, page)).toMatchObject({ status: "ready", source: "record" });
  const scene = buildSheetSceneFor(sheet, REFERENCE_REGIONS_SHEET, { projectName: "MutinyBIM Showcase" });
  expect(sheetProof(sheet, REFERENCE_REGIONS_SHEET).findings).toEqual([]);
  return sceneToSvg(scene).replace(/\u00a0/g, " ").replaceAll("&#39;", "'").replaceAll("&apos;", "'").replaceAll("&quot;", "\"");
}

it("G-956 measures the plan at the page's scale and the detail at its own, accepted against the page's digest", () => {
  const model = showcase();
  const page = model.elements[REFERENCE_REGIONS_UNDERLAY] as DrawingUnderlay;
  expect(page.calibration?.mmPerUnit).toBe(100);
  expect(page.referenceRegions?.map((r) => [r.id, r.name, r.mmPerUnit])).toEqual([[REFERENCE_REGIONS_DETAIL, "Detail 3", 20]]);
  const handed = quantityHandoff(model, { observedDigests: new Map([[REFERENCE_REGIONS_UNDERLAY, REFERENCE_REGIONS_DIGEST]]) }).pdfMeasurements;
  const room = handed.find((r) => r.id === REFERENCE_REGIONS_ROOM);
  const shaft = handed.find((r) => r.id === REFERENCE_REGIONS_SHAFT);
  expect(room).toMatchObject({ status: "accepted", kind: "area" });
  expect(room).not.toHaveProperty("region");
  expect(room?.value).toBeCloseTo(150);
  // 70 x 60 page units at 20 mm: 1.4 m x 1.2 m. At the page's 100 mm it would read 42 m².
  expect(shaft).toMatchObject({ status: "accepted", kind: "area", region: { id: REFERENCE_REGIONS_DETAIL, name: "Detail 3", mmPerUnit: 20 } });
  expect(shaft?.value).toBeCloseTo(1.68);
  const svg = print(model);
  for (const text of ["ROOM 101, AT THE PAGE'S SCALE", "150.00 m²", "SHAFT S1, AT DETAIL 3'S SCALE", "1.68 m²", "DETAIL 3 (1:57)", "THE PAGE", "1 PAGE UNIT = 0.7874\"", "1 PAGE UNIT = 3.937\""]) {
    expect(svg).toContain(text);
  }
  expect(svg).not.toContain("42.00 m²");
});

it("refuses a measurement across the detail's edge on the seeded page", () => {
  const r = withUpgradePolicy(() => true, () => executeCommand(showcase(), {
    type: "record_reference_measurement", underlayId: REFERENCE_REGIONS_UNDERLAY, measurementId: "g956-across", label: "Across the detail",
    expectedDigest: REFERENCE_REGIONS_DIGEST, expectedMmPerUnit: 100, kind: "length", pageSize: REFERENCE_REGIONS_PAGE,
    points: [{ x: 150, y: 60 }, { x: 250, y: 60 }],
  }));
  expect(r.ok ? "" : r.error.message).toMatch(/crosses the edge of Detail 3/);
});

it("marks the detail's measurement stale when the detail is recalibrated, and leaves the plan's alone", () => {
  const unlocked = withUpgradePolicy(feature => feature === UNDERLAYS_VECTOR_RECORDS_FEATURE, () => executeCommand(showcase(), { type: "edit_underlay", underlayId: REFERENCE_REGIONS_UNDERLAY, locked: false }));
  if (!unlocked.ok) throw new Error(unlocked.error.message);
  const recalibrated = withUpgradePolicy(() => true, () => executeCommand(unlocked.model, {
    type: "calibrate_reference_region", underlayId: REFERENCE_REGIONS_UNDERLAY, regionId: REFERENCE_REGIONS_DETAIL, name: "Detail 3",
    expectedDigest: REFERENCE_REGIONS_DIGEST, pageSize: REFERENCE_REGIONS_PAGE,
    rect: { min: { x: 200, y: 10 }, max: { x: 310, y: 140 } }, a: { x: 215, y: 22 }, b: { x: 265, y: 22 }, distanceMm: 1250,
  }));
  if (!recalibrated.ok) throw new Error(recalibrated.error.message);
  const status = quantityHandoff(recalibrated.model, { observedDigests: new Map([[REFERENCE_REGIONS_UNDERLAY, REFERENCE_REGIONS_DIGEST]]) }).pdfMeasurements
    .filter((r) => r.underlayId === REFERENCE_REGIONS_UNDERLAY).map((r) => [r.id, r.status]);
  expect(status).toEqual([[REFERENCE_REGIONS_ROOM, "accepted"], [REFERENCE_REGIONS_SHAFT, "stale"]]);
});

it("the example measures shaft S1's width inside Detail 3 at the detail's scale", async () => {
  const out = await runScript(example, { slice: sliceModel(showcase(), example.manifest.reads, [], [REFERENCE_MEASUREMENTS_FEATURE, REFERENCE_REGIONS_FEATURE, UNDERLAYS_VECTOR_RECORDS_FEATURE]), values: {}, scriptHash: "sha256:g956" });
  if (out.kind !== "edits") throw new Error("expected edits");
  expect(out.report?.[0]?.value).toEqual({ region: "Detail 3", scale: "1:57", mmPerPageUnit: 20, widthM: 1.4, review: "pending" });
  const sent = JSON.stringify(out.batches);
  expect(sent.match(/"type":"record_reference_measurement"/g)).toHaveLength(1);
  expect(sent).not.toContain("calibrate_reference_region");
});

it("lists every reference measurement on the page with documents.referenceMeasurements", async () => {
  const script = defineScript({
    kind: "layout",
    reads: { ids: [REFERENCE_REGIONS_UNDERLAY] },
    parameters: {},
    run(ctx) {
      const rows = documents.referenceMeasurements(ctx, REFERENCE_REGIONS_UNDERLAY);
      ctx.report("All measurements", rows.map((r) => ({ id: r.id, label: r.label, region: r.region?.name ?? null, value: r.quantity.value })));
    },
  });
  const out = await runScript(script, { slice: sliceModel(showcase(), script.manifest.reads), values: {}, scriptHash: "sha256:g956-list" });
  if (out.kind !== "edits") throw new Error("expected report");
  expect(out.report?.[0]?.value).toEqual([
    { id: REFERENCE_REGIONS_ROOM, label: "Room 101 floor, on the plan", region: null, value: 150 },
    { id: REFERENCE_REGIONS_SHAFT, label: "Shaft S1 opening, in Detail 3", region: "Detail 3", value: 1.68 },
  ]);
});
