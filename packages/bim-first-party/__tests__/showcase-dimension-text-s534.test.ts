/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** Showcase S-534: an overall dimension's text on a grid line, moved off it, and masking it; and a footing detail whose extension lines stay inside its crop. */
import { buildSheetSceneFor, buildViewScene, modelToPaper, sceneToSvg, sheetProof, type Primitive } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed";
import { DIMENSION_TEXT_DETAIL, DIMENSION_TEXT_PLAN, DIMENSION_TEXT_SHEET } from "../src/seed/showcase-dimension-text";

const model = createShowcaseDemoModel("showcase-s534");
type TextPrim = Extract<Primitive, { kind: "text" }>;
type LinePrim = Extract<Primitive, { kind: "line" }>;

const grid = (id: string) => {
  const el = model.elements[id];
  if (el?.kind !== "grid") throw new Error(`no grid ${id}`);
  return el;
};

it("prints the same overall three ways: on the grid, moved off it, and hiding it", () => {
  const { scene, frame } = buildViewScene(model, DIMENSION_TEXT_PLAN);
  const x2 = modelToPaper(frame, grid("x-g2").start).x;
  const text = (id: string) => {
    const found = scene.primitives.find((p): p is TextPrim => p.kind === "text" && p.noteId === id);
    if (!found) throw new Error(`no text for ${id}`);
    return found;
  };
  const texts = ["s534-overall", "s534-overall-moved", "s534-overall-masked"].map(text);
  expect(texts.map((t) => t.text)).toEqual(["48'-0\"", "48'-0\"", "48'-0\""]);
  expect(texts.map((t) => Math.round((t.at.x - x2) * 100) / 100)).toEqual([0, 14, 0]);
  expect(texts.map((t) => t.mask === true)).toEqual([false, false, true]);
});

it("keeps the footing detail's extension lines from running on to the grids' ends", () => {
  const { scene, frame } = buildViewScene(model, DIMENSION_TEXT_DETAIL);
  const view = model.elements[DIMENSION_TEXT_DETAIL];
  if (view?.kind !== "view") throw new Error("no detail");
  const corners = [view.cropMin, view.cropMax].map((p) => modelToPaper(frame, p));
  const lines = scene.primitives.filter((p): p is LinePrim => p.kind === "line" && (p.noteId === "s534-edge-to-grid" || p.noteId === "s534-face-to-grid"));
  expect(lines.length).toBeGreaterThan(8);
  for (const { a, b } of lines) for (const p of [a, b]) {
    expect(p.x).toBeGreaterThan(Math.min(...corners.map((c) => c.x)) - 15);
    expect(p.x).toBeLessThan(Math.max(...corners.map((c) => c.x)) + 15);
    expect(p.y).toBeGreaterThan(Math.min(...corners.map((c) => c.y)) - 15);
    expect(p.y).toBeLessThan(Math.max(...corners.map((c) => c.y)) + 15);
  }
});

it("prints S-534 with its labels clear of each other", () => {
  expect(sceneToSvg(buildSheetSceneFor(model, DIMENSION_TEXT_SHEET, { projectName: "Showcase" }))).toContain("DIMENSION TEXT AND CROPPED DETAILS");
  expect(sheetProof(model, DIMENSION_TEXT_SHEET, { labelsOnly: true }).findings.filter((f) => f.kind === "collision")).toEqual([]);
});

it("describes the same grids without an imperial label on the metric sheet", () => {
  const scene = buildSheetSceneFor(showcaseInUnits(model, "metric"), DIMENSION_TEXT_SHEET, { projectName: "" });
  const note = scene.textBlocks?.find((b) => b.itemId === "note-s534");
  const words = note?.layout.lines.flatMap((l) => l.pieces.map((p) => p.text)).join(" ").replace(/\s+/g, " ");
  expect(words).toContain("THE THREE OVERALL DIMENSIONS");
  expect(words).not.toContain("48'");
});
