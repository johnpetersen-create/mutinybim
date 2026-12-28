/** @jest-environment node
 * @mutinybim-bare-kernel
 */
import { PDFDocument } from "pdf-lib";
import { renderSheetPdfWith } from "../src/pdf-core";
import type { SheetScene } from "@permitzip/bim-kernel";

const scene: SheetScene = { paper: { x: 300, y: 200 }, revision: 1, primitives: [], tags: [], dimensions: [], details: [], schedule: [] };
const base = { title: "Synthetic", modelRevision: 1, renderer: "test" };

it("retains a given snapshot SHA and omits the keyword when no model snapshot was supplied", async () => {
  const sha = "a".repeat(64);
  const actual = await PDFDocument.load((await renderSheetPdfWith(scene, { ...base, snapshotSha256: sha }, null)).bytes);
  expect(actual.getKeywords()).toContain(`snapshot-sha256:${sha}`);
  const preview = await PDFDocument.load((await renderSheetPdfWith(scene, base, null)).bytes);
  expect(preview.getKeywords()).toContain("model-revision:1");
  expect(preview.getKeywords()).not.toContain("snapshot-sha256:");
});
