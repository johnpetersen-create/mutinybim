/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase sheet G-929 shows an area recorded on a linked PDF page as two outlines less a shaft. This checks the
 * sheet's table against the quantity handoff on the seeded model, and runs the reference-area-deductions example on
 * the Showcase so the sheet and the script kit cannot drift apart.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildSheetSceneFor, executeCommand, quantityHandoff, sceneToSvg, sheetProof, resolveUnderlayVectors, UNDERLAYS_VECTOR_RECORDS_FEATURE, withUpgradePolicy, type ModelState, REFERENCE_AREA_DEDUCTIONS_FEATURE, REFERENCE_MEASUREMENTS_FEATURE, type DrawingUnderlay } from "@permitzip/bim-kernel";
import {
  showcaseInUnits, REFERENCE_AREA_DIGEST, REFERENCE_AREA_MEASUREMENT, REFERENCE_AREA_SHEET, REFERENCE_AREA_TABLE, REFERENCE_AREA_UNDERLAY,
} from "@permitzip/bim-first-party/seed";
import { cutTo, withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { defineScript, documents, runScript, sliceModel } from "../src";
import example from "../examples/reference-area-deductions";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

function print(model: ModelState) {
  const sheet = cutTo(model, [REFERENCE_AREA_SHEET, REFERENCE_AREA_TABLE, REFERENCE_AREA_UNDERLAY, "vp-g929-reference-page", "note-g929-reference-area"]);
  const page = sheet.elements[REFERENCE_AREA_UNDERLAY] as DrawingUnderlay;
  expect(resolveUnderlayVectors(sheet.elements, page)).toMatchObject({ status: "ready", source: "record" });
  const scene = buildSheetSceneFor(sheet, REFERENCE_AREA_SHEET, { projectName: "MutinyBIM Showcase" });
  expect(sheetProof(sheet, REFERENCE_AREA_SHEET).findings).toEqual([]);
  return sceneToSvg(scene).replace(/\u00a0/g, " ");
}

it("prints the calibrated page scale in project units without rounding to a drawing increment", () => {
  const model = showcase();
  const imperial = print(showcaseInUnits(model, "imperial")).replaceAll("&quot;", '"');
  expect(imperial).toContain('1 PAGE UNIT = 3.937"');
  expect(imperial).not.toContain("1 PAGE UNIT = 100 mm");
  expect(print(showcaseInUnits(model, "metric"))).toContain("1 PAGE UNIT = 100 mm");
});

it("G-929's table is the handoff row of two wings less the shaft, accepted against the page's digest", () => {
  const model = showcase();
  expect(model.elements[REFERENCE_AREA_SHEET]?.kind).toBe("sheet");
  const page = model.elements[REFERENCE_AREA_UNDERLAY] as DrawingUnderlay;
  const row = page.referenceMeasurements?.find((r) => r.id === REFERENCE_AREA_MEASUREMENT);
  expect(row?.otherOutlines).toHaveLength(1);
  expect(row?.deductions).toHaveLength(1);
  const handed = quantityHandoff(model, { observedDigests: new Map([[REFERENCE_AREA_UNDERLAY, REFERENCE_AREA_DIGEST]]) })
    .pdfMeasurements.find((r) => r.id === REFERENCE_AREA_MEASUREMENT);
  expect(handed).toMatchObject({ status: "accepted", kind: "area" });
  expect(handed?.gross).toBeCloseTo(200);
  expect(handed?.deducted).toBeCloseTo(6);
  expect(handed?.value).toBeCloseTo(194);
  expect(model.elements[REFERENCE_AREA_TABLE]).toMatchObject({
    kind: "drawing_item", shape: "field_block",
    block: { subjectId: REFERENCE_AREA_UNDERLAY, calc: { options: { measurementId: REFERENCE_AREA_MEASUREMENT } } },
  });
  const svg = print(model);
  expect(quantityHandoff(model).pdfMeasurements.find((r) => r.id === REFERENCE_AREA_MEASUREMENT)?.status).toBe("unverified");
  for (const text of ["REFERENCE AREA FROM THE PAGE", "200.00 m²", "6.00 m²", "194.00 m²", "SHAFT", "UNVERIFIED", "SAVED REVIEW ACCEPTED", "WINGS AND SHAFT CHECKED"]) {
    expect(svg).toContain(text);
  }
});

it("reprints the current review on G-929 without re-seeding the page", () => {
  const model = showcase();
  const omitted = withUpgradePolicy(() => true, () => executeCommand(model, {
    type: "review_reference_measurement", underlayId: REFERENCE_AREA_UNDERLAY, measurementId: REFERENCE_AREA_MEASUREMENT,
    review: "omitted", note: "Shaft under review.",
  }));
  if (!omitted.ok) throw new Error(omitted.error.message);
  expect(omitted.model.elements[REFERENCE_AREA_TABLE]).toEqual(model.elements[REFERENCE_AREA_TABLE]);
  const svg = print(omitted.model);
  expect(svg).toContain("OMITTED");
  expect(svg).toContain("SHAFT UNDER REVIEW.");
  expect(svg).not.toContain("ACCEPTED");
  expect(svg).not.toContain("WINGS AND SHAFT CHECKED");
});

it("the example records the same area as one pending measurement", async () => {
  const model = showcase();
  const out = await runScript(example, { slice: sliceModel(model, example.manifest.reads, [], [REFERENCE_MEASUREMENTS_FEATURE, REFERENCE_AREA_DEDUCTIONS_FEATURE, UNDERLAYS_VECTOR_RECORDS_FEATURE]), values: {}, scriptHash: "sha256:g929" });
  if (out.kind !== "edits") throw new Error("expected edits");
  expect(out.report?.[0]?.value).toEqual({ outlines: 2, deductions: 1, grossM2: 200, deductedM2: 6, netM2: 194, review: "pending" });
  const sent = JSON.stringify(out.batches);
  expect(sent.match(/"type":"record_reference_measurement"/g)).toHaveLength(1);
  expect(sent).toContain('"deductions":[[{"x":40,"y":40}');
});

it("marks the accepted row stale when the page is rescaled", () => {
  const unlocked = withUpgradePolicy(feature => feature === UNDERLAYS_VECTOR_RECORDS_FEATURE, () => executeCommand(showcase(), { type: "edit_underlay", underlayId: REFERENCE_AREA_UNDERLAY, locked: false }));
  if (!unlocked.ok) throw new Error(unlocked.error.message);
  const rescaled = withUpgradePolicy(feature => feature === UNDERLAYS_VECTOR_RECORDS_FEATURE, () => executeCommand(unlocked.model, {
    type: "calibrate_underlay", underlayId: REFERENCE_AREA_UNDERLAY,
    calibration: { method: "two_points", a: { x: 20, y: 8 }, b: { x: 120, y: 8 }, distanceMm: 12_000 },
  }));
  if (!rescaled.ok) throw new Error(rescaled.error.message);
  const handed = quantityHandoff(rescaled.model, { observedDigests: new Map([[REFERENCE_AREA_UNDERLAY, REFERENCE_AREA_DIGEST]]) })
    .pdfMeasurements.find((r) => r.id === REFERENCE_AREA_MEASUREMENT);
  expect(handed?.status).toBe("stale");
  const svg = print(rescaled.model);
  expect(svg).toContain("STALE");
  expect(svg).not.toContain("ACCEPTED");
});

it("keeps a script's changes to returned measures out of the working model", async () => {
  const script = defineScript({
    kind: "layout", reads: { ids: [REFERENCE_AREA_UNDERLAY] }, parameters: {},
    run(ctx) {
      const read = () => documents.referenceMeasurement(ctx, REFERENCE_AREA_UNDERLAY, REFERENCE_AREA_MEASUREMENT);
      const row = read();
      if (!row?.gross || !row.deducted) throw new Error("missing measured areas");
      for (const area of [row.quantity, row.gross, row.deducted]) Object.assign(area, { value: 1 });
      const fresh = read();
      ctx.report("Reread areas", [fresh?.quantity.value, fresh?.gross?.value, fresh?.deducted?.value]);
    },
  });
  const result = await runScript(script, { slice: sliceModel(showcase(), script.manifest.reads), values: {}, scriptHash: "sha256:g929-read" });
  if (result.kind !== "edits") throw new Error("missing script result");
  expect(result.report?.[0]?.value).toEqual([194, 200, 6]);
});
