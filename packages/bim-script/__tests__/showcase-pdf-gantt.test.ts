/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase sheet G-949 shows what documents.reviewPdfGantt reads from the linked programme page. This runs the
 * pdf-gantt-anchors example on the Showcase and fails when the sheet's table, the seed's layout or the example drift apart.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PDF_GANTT_DIGEST, PDF_GANTT_LAYOUT, PDF_GANTT_SHEET, PDF_GANTT_TABLE, PDF_GANTT_UNDERLAY, pdfGanttTableRows, showcasePdfGanttReview } from "@permitzip/bim-first-party/seed";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import type { PdfGanttReview } from "@permitzip/bim-kernel/schedules";
import { defineScript, documents, runScript, sliceModel } from "../src";
import pdfGanttAnchors from "../examples/pdf-gantt-anchors";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

it("G-949's table is what the pdf-gantt-anchors example reads on the Showcase, and nothing is edited", async () => {
  const model = showcase();
  const page = model.elements[PDF_GANTT_UNDERLAY];
  expect(page?.kind === "drawing_underlay" ? [page.source.format, page.source.page, page.source.sourceDigest] : null).toEqual(["pdf", 1, PDF_GANTT_DIGEST]);
  expect(model.elements[PDF_GANTT_SHEET]?.kind).toBe("sheet");
  const table = model.elements[PDF_GANTT_TABLE];
  if (table?.kind !== "view") throw new Error("G-949 needs its table");
  const before = JSON.stringify(model.elements);
  const out = await runScript(pdfGanttAnchors, { slice: sliceModel(model, pdfGanttAnchors.manifest.reads, [], []), values: {}, scriptHash: "sha256:g949" });
  if (out.kind !== "edits") throw new Error("expected a read-only report");
  expect(out.steps).toBe(0);
  const report = out.report?.find((r) => r.label === "Programme from a PDF Gantt")?.value as { rows: PdfGanttReview["rows"]; confirmed: number; pending: number; invalid: number } | undefined;
  if (!report) throw new Error("expected the review");
  expect([report.confirmed, report.pending, report.invalid]).toEqual([2, 1, 0]);
  const seeded = showcasePdfGanttReview(model);
  expect(report.rows.map((r) => [r.id, r.status, r.start, r.endExclusive, r.pending])).toEqual(seeded.rows.map((r) => [r.id, r.status, r.start, r.endExclusive, r.pending]));
  expect(seeded.rows.map((r) => [r.id, r.status, r.start, r.endExclusive])).toEqual([
    ["survey", "confirmed", "2026-02-02", "2026-02-09"],
    ["slab-pour", "confirmed", "2026-02-09", "2026-02-23"],
    ["equipment-delivery", "pending", undefined, undefined],
  ]);
  // The example's regions are the seed's, so the two layouts agree row for row.
  expect(seeded.rows.map((r) => [r.startAt, r.endExclusiveAt])).toEqual(PDF_GANTT_LAYOUT.rows.map((r) => [r.start.locator, r.endExclusive.locator]));
  const props = (table as { props?: { scheduleV2?: { source?: { rows?: unknown } } } }).props;
  expect(props?.scheduleV2?.source?.rows).toEqual(pdfGanttTableRows(seeded));
  expect(JSON.stringify(model.elements)).toBe(before);
});

it("refuses a drawing that is not a linked PDF, in words", async () => {
  const model = showcase();
  const run = async (underlayId: string) => {
    const script = defineScript({ kind: "layout", reads: { kinds: ["drawing_underlay"] }, parameters: {}, run(ctx) {
      documents.reviewPdfGantt(ctx, { source: { underlayId }, rows: PDF_GANTT_LAYOUT.rows });
    } });
    return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], []), values: {}, scriptHash: "sha256:g949-refuse" });
  };
  await expect(run("cad-arch-plan-l1")).rejects.toThrow("is a DWG file. Link the programme as a PDF.");
  await expect(run("no-such-page")).rejects.toThrow("is no linked drawing this script read");
});

it("does not attribute confirmed dates to a removed or replaced programme", async () => {
  const model = showcase();
  const page = model.elements[PDF_GANTT_UNDERLAY];
  if (page?.kind !== "drawing_underlay") throw new Error("G-949 needs its PDF");
  const gone = { ...page, deleted: true };
  const replacement = { ...page, source: { ...page.source, sourceDigest: `sha256:${"ac".repeat(32)}` } };
  for (const change of [gone, replacement]) {
    const edited = { ...model, elements: { ...model.elements, [page.id]: change } };
    expect(() => showcasePdfGanttReview(edited)).toThrow(/programme page used to confirm/);
    const out = await runScript(pdfGanttAnchors, { slice: sliceModel(edited, pdfGanttAnchors.manifest.reads, [], []), values: {}, scriptHash: "sha256:g949-reissued" });
    if (out.kind !== "edits") throw new Error("expected a read-only report");
    const report = out.report?.find((r) => r.label === "Programme from a PDF Gantt")?.value;
    expect(report).toHaveProperty("note");
    expect(report).not.toHaveProperty("rows");
  }
});
