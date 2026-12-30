// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, drawingCaps, sceneToSvg, sheetProof, summarizeLinkedModels, type LinkedSurfaceSource } from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { defineScript, rendering, runScript, sliceModel, units, type AssetIntakeReview } from "@permitzip/bim-script";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { ASSET_INTAKE, ASSET_INTAKE_ASK, ASSET_INTAKE_ROWS } from "../src/seed/showcase-asset-intake";

const model = createShowcaseDemoModel();

it("A-1185 prints what the review answers for its five records", async () => {
  const linkedSources: LinkedSurfaceSource[] = summarizeLinkedModels([], model.elements).map(({ id }) => ({ modelId: id, label: id, elements: [{ globalId: `${id}-w`, name: "Wall", ifcClass: "IFCWALL", kind: "wall", box: [0, 0, 0, 5000, 200, 3000] }] }));
  let review: AssetIntakeReview | undefined;
  const script = defineScript({
    kind: "layout", reads: { all: true, linked: true }, parameters: {},
    run(ctx) {
      review = rendering.reviewAssetIntake(ctx, { records: ASSET_INTAKE_ASK.map(({ basis, ...r }) => ({ ...r, size: { width: units.mm(500), depth: units.mm(400), height: units.mm(150), basis, source: "Data sheet A, page 2" } })) });
      ctx.report("done", true);
    },
  });
  await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], [], {}, { linkedSources }), values: {}, scriptHash: "a1185" });
  expect(review?.records.map((r) => ({ sku: r.sku, status: r.status, problems: r.notes.map((n) => n.problem), placed: r.placed.length }))).toEqual(ASSET_INTAKE_ROWS);
  expect(review?.records[4]?.replacement).toMatchObject({ placed: [...ASSET_INTAKE.placed], portsLost: ["hot"] });
}, 90_000);

it("A-1185 fits its sheet in both unit systems", () => {
  const svg = sceneToSvg(buildSheetSceneFor(model, ASSET_INTAKE.sheetId, { projectName: "Showcase" }));
  if (process.env.WRITE_SHEET) require("node:fs").writeFileSync(process.env.WRITE_SHEET, svg);
  expect(svg).toContain(drawingCaps("Hot water port lost"));
  for (const system of ["imperial", "metric"] as const) expect(sheetProof(showcaseInUnits(model, system), ASSET_INTAKE.sheetId).findings).toEqual([]);
});

it("keeps both sample basins off the plumbing fixture and campus quantities", () => {
  for (const id of ASSET_INTAKE.placed) expect(model.elements[id]?.groupId).toBe(ASSET_INTAKE.groupId);
  for (const viewId of ["view-sched-plumb", "view-sched-campus-takeoff", "view-quantity-handoff"]) {
    const view = model.elements[viewId];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error(`Missing schedule ${viewId}`);
    const rows = openScheduleWithFallback(model, view.props.scheduleV2, { viewId, revision: model.revision }).rows();
    const listed = (rows.rowElementIds ?? rows.elementIds).flat();
    expect(listed.length).toBeGreaterThan(0);
    for (const id of ASSET_INTAKE.placed) expect(listed).not.toContain(id);
  }
});
