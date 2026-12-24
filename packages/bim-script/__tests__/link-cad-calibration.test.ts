// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { DEFAULT_SETTINGS, UNDERLAYS_CAD_3D_FEATURE, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { building, defineScript, documents, runScript, sliceModel, units } from "../src";

// Exercise runtime input as well as the typed API. Agents can submit plain JS.
async function place(options: Record<string, unknown>) {
  const model: ModelState = { modelId: "calibration", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["drawing_underlay"] },
    parameters: {},
    run(ctx) {
      const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
      const id = documents.linkCad(ctx, {
        name: "Grid", host: { kind: "level", level },
        vectors: { unit: "in", layers: [{ name: "0" }], segments: [{ x1: 5, y1: 0, x2: 77, y2: 0 }] },
        ...options,
      });
      const placed = ctx.model.find(id);
      if (placed?.kind === "drawing_underlay") ctx.report("Scale", placed.calibration);
    },
  });
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], [UNDERLAYS_CAD_3D_FEATURE]), values: {}, scriptHash: "sha256:calibration" });
  if (out.kind !== "edits") throw new Error("Expected layout edits");
  return out.report?.[0]?.value;
}

const twoPoints = { a: { x: 5, y: 0 }, b: { x: 77, y: 0 }, distance: units.mm(3600) };
it("asks for PDF calibration before trying CAD units, even with a vector unit", async () => {
  for (const extra of [{}, { cadUnit: "ft" }, { paperScale: "  " }]) {
    await expect(place({ format: "pdf", ...extra })).rejects.toThrow(/documents.linkCad.*paperScale.*twoPoints/);
  }
});
it("uses the printed scale for a PDF, including older calls with an extra unit", async () => {
  expect(await place({ format: "pdf", paperScale: "1:100", cadUnit: "ft" })).toMatchObject({
    method: "stated_scale", mmPerUnit: expect.closeTo(2540 / 72, 8),
  });
});
it("maps a measured PDF dimension to the requested origin", async () => {
  expect(await place({ format: "pdf", twoPoints, modelAt: { x: units.mm(600), y: units.mm(200) } })).toMatchObject({
    method: "two_points", mmPerUnit: 50, sourceOrigin: twoPoints.a, modelOrigin: { x: 600, y: 200 },
  });
  await expect(place({ format: "pdf", twoPoints: { ...twoPoints, b: twoPoints.a } })).rejects.toThrow(/two points are on top/i);
  await expect(place({ format: "pdf", twoPoints, paperScale: "1:100" })).rejects.toThrow(/one.*paperScale.*twoPoints/i);
});
it("keeps explicit DXF units and inferred DWG units", async () => {
  expect(await place({ format: "dxf", cadUnit: "ft" })).toMatchObject({ method: "cad_units", mmPerUnit: 304.8 });
  expect(await place({})).toMatchObject({ method: "cad_units", mmPerUnit: 25.4 });
  await expect(place({ format: "dwg", paperScale: "1:50" })).rejects.toThrow(/cadUnit/);
});
