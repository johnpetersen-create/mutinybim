// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { asSweep, sweepSectionSize } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { SWEEP_PRECISION as A1187 } from "../src/seed/showcase-sweep-precision";

it("A-1187 keeps a small trim's size on both sides of its path", () => {
  const model = createShowcaseDemoModel();
  for (const id of [A1187.left, A1187.right]) {
    const el = model.elements[id], sweep = el ? asSweep(el) : null;
    const size = sweep ? sweepSectionSize(sweep) : null;
    expect(size?.widthMm).toBeCloseTo(6.35, 6);
    expect(size?.heightMm).toBeCloseTo(6.35, 6);
  }
  const svg = sceneToSvg(buildSheetSceneFor(model, A1187.sheetId, { projectName: "Showcase" }));
  if (process.env.WRITE_SHEET) require("node:fs").writeFileSync(process.env.WRITE_SHEET, svg);
  expect(svg).toMatch(/Thousandths/i);
  for (const units of ["imperial", "metric"] as const) expect(sheetProof(showcaseInUnits(model, units), A1187.sheetId).findings.filter((f) => f.kind !== "unit_leak" || f.source !== "nominal")).toEqual([]);
});
