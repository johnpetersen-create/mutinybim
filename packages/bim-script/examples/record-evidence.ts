// SPDX-License-Identifier: Apache-2.0
/**
 * List every page and cell one decision cites, beside the value each supports.
 *
 * Records a synthetic clearance decision once (like the one Showcase sheet G-019 lists) with three cited inputs: a
 * region on page 2 of a drawing, and two schedule cells that disagree (900 mm in B2, 925 mm in B3). Then
 * `documents.recordEvidence` lists the citations in record order. Each keeps its own row: nothing is merged and
 * nothing picks which source is right. It opens no file. Run it again and it records nothing, only lists.
 *
 * Both originals are in packages/bim-script/examples/fixtures. The new schedule is pinned by SHA-384.
 *
 * Run it: `npm run example -- record-evidence`.
 */
import { defineScript, documents } from "@permitzip/bim-script";

const ID = "det-record-evidence-example";
const drawing = { assetRef: "g19-synthetic-drawing.pdf", digest: "sha256:3aa0540e0bc814c2abc5cba1f3f72d05ce1331b209602f7cffd44862d17d3b35" } as const;
const schedule = {
  assetRef: "g19-synthetic-clearance-schedule.csv",
  digest: "sha384:b5f91f51b4a9d1876c6d4c4bd533a36d0867304719b26ea4eba3a532ffd22020c202a2bbb38f45506b0847a9b98dae2f",
} as const;
const cell = (range: string) => ({ ...schedule, reading: "direct", locator: { kind: "worksheet_cells", sheet: "Clearances", range } } as const);

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { kinds: ["determination"] },
  notes: { publicNote: "Record a synthetic clearance decision that cites a drawing page and two schedule cells, then list its sources." },
  run(ctx) {
    if (!ctx.model.find(ID)) {
      ctx.edit({
        type: "record_determination", determinationId: ID, subject: { kind: "model" },
        key: "demo.record_evidence_clearance", title: "Synthetic clearance, with its sources", value: 950, unit: "mm",
        inputs: [
          { key: "drawing.clearance", value: 950, unit: "mm", evidence: { ...drawing, reading: "direct", locator: { kind: "pdf_page", page: 2, region: { left: 0.1, top: 0.2, right: 0.7, bottom: 0.32 } } } },
          { key: "schedule.clearance", value: 900, unit: "mm", evidence: cell("B2") },
          { key: "schedule.clearance", value: 925, unit: "mm", evidence: cell("B3") },
        ],
        evidence: [{ ...drawing, reading: "direct", locator: { kind: "pdf_page", page: 2 } }],
        reasoning: "Synthetic example: took the dimension read on the drawing and kept both schedule cells, which disagree, as separate inputs.",
        decidedBy: "Example script", confidence: "medium",
      });
    }
    const cited = documents.recordEvidence(ctx, ID);
    ctx.report("Every source the decision cites", cited.rows.map((r) => ({ n: r.n, supports: r.supports, where: r.where, assetRef: r.assetRef, digest: r.digest })));
    ctx.report("Files opened", cited.sourceBytes);
    ctx.label("List every page and cell a synthetic clearance decision cites");
  },
});
