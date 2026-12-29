// SPDX-License-Identifier: Apache-2.0
// Run npm run example -- pdf-markup. The original is fixtures/g19-synthetic-drawing.pdf.
// Page 2 is 200 by 200 points. The text "Clearance 950 mm" occupies x 28–147, y 42–55
// from the top left. The box below leaves a small margin. No file is opened or shared.
import { building, defineScript, markups, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "question", "question_reply", "question_answer"] },
  parameters: {},
  notes: { publicNote: "Compare a modeled opening with the clearance on a synthetic PDF." },
  run(ctx) {
    const assetRef = "g19-synthetic-drawing.pdf";
    const digest = "sha384:0f46f38a5173ecd7f46285d90ba16a3b2affc864af18eceeadf0f9a670e6c49d72a585ee077f83d0cc727d550851cb6f";
    const filter = { assetRef, digest, page: 2 };
    const prior = markups.listPdf(ctx, filter);
    if (!prior.length) {
      const level = building.level(ctx, { name: "PDF review", elevation: units.mm(0) });
      const xy = (x: number) => ({ x: units.mm(x), y: units.mm(0) });
      const wall = building.wall(ctx, { level, from: xy(0), to: xy(5000), thickness: units.mm(200), height: units.mm(3000) });
      const door = building.door(ctx, { wall, along: units.mm(1900), width: units.mm(1067), height: units.mm(2100), mark: "PDF-1" });
      const id = markups.addPdf(ctx, {
        elementIds: [door], style: "highlight", note: "Compare the clearance with the door opening.",
        evidence: { assetRef, digest, reading: "direct", locator: { kind: "pdf_page", page: 2,
          region: { left: 0.12, top: 0.18, right: 0.76, bottom: 0.30 } } },
      });
      markups.updatePdf(ctx, id, { style: "rect", note: "Does the open leaf leave 950 mm clear?" });
    }
    ctx.report("PDF review on this branch", markups.listPdf(ctx, filter));
    // To remove a mark after reviewing it: markups.removePdf(ctx, row.id, row.version).
  },
});
