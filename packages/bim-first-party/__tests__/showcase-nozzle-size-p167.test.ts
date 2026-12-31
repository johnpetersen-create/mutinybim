/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** Showcase P-167 (#447): two overflow nozzles of one type, each joined to a leader its own size. */
import { buildSheetSceneFor, sceneToSvg, sheetProof, validateModel, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed";
import { NOZZLE_SIZE_SHOWCASE, NOZZLE_SIZE_SHOWCASE_SHEET, showcaseNozzleSizeRows } from "../src/seed/showcase-nozzle-size";

const model: ModelState = createShowcaseDemoModel("showcase-p167");

it("reads each nozzle's port, projection and leader back from the model", () => {
  const nominal = (nominalMm: number) => ({ kind: "run_size", size: { shape: "pipe", nominalMm, material: "cast_iron" } });
  expect(showcaseNozzleSizeRows(model)).toMatchObject([
    { mark: "DN-2", type: nominal(101.6), port: nominal(101.6), projection: { kind: "length", mm: 101.6 }, joined: nominal(101.6) },
    { mark: "DN-3", type: nominal(101.6), port: nominal(127), projection: { kind: "length", mm: 203.2 }, joined: nominal(127) },
  ]);
  const metric = showcaseInUnits(model, "metric");
  const sheet = NOZZLE_SIZE_SHOWCASE_SHEET;
  const svg = sceneToSvg(buildSheetSceneFor(metric, sheet, { projectName: "Showcase" }));
  for (const label of ["DN100 CAST IRON", "DN125 CAST IRON", "203 mm"]) expect(svg).toContain(label);
  expect(sheetProof(metric, sheet).findings.filter((f) => f.kind === "unit_leak" && f.source === "generated")).toEqual([]);
  const ids = new Set<string>(NOZZLE_SIZE_SHOWCASE.map((n) => n.id));
  expect(validateModel(model).filter((i) => i.elementIds.some((id) => ids.has(id)))).toEqual([]);
});
