// SPDX-License-Identifier: Apache-2.0
/** An external receipt review. Have the local host measure the original author PDF with mutiny plot-receipt. */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    ctx.label("Review supplied measurements of two external A1 plots");
    ctx.note({ publicNote: "Record how to compare the author plot review measurements without treating them as native output." });
    const paper = { widthMm: 841, heightMm: 594 };
    const expected = { page: 1, paper, paperToleranceMm: 1, sheetNumber: "A-124",
      titleBlock: { region: { left: 0.6, top: 0.7, right: 1, bottom: 1 }, numberText: "A-124",
        titleText: "SYNTHETIC LEVEL PLAN", revisionText: "REV R2" },
      scale: { denominator: 100, modelDistanceMm: 10000, firstLabel: "PLOT CONTROL A", secondLabel: "PLOT CONTROL B", toleranceMm: 0.5 },
    };
    const supplied = { page: 1, visiblePaper: paper, mediaPaper: paper, titleBlock: { number: true, title: true, revision: true } };
    const witness = (end: number) => documents.reviewExternalPlot(expected, { ...supplied,
      scaleAnchors: [{ xMm: 25, yMm: 150 }, { xMm: end, yMm: 150 }],
    });
    const correct = witness(125), shrink = witness(115);
    const sheet = documents.sheet(ctx, { number: "G-124", name: "EXTERNAL PLOT MEASUREMENT REVIEW", titleBlock: "iso_a1_mutinybim" });
    ctx.edit({ type: "create_text_note", itemId: ctx.id("receipt-note"), ownerId: sheet, at: { x: 41, y: 58 }, width: 650,
      paragraphs: [
        { runs: [{ text: "SUPPLIED MEASUREMENTS • NOT A NATIVE RENDER", bold: true }] },
        { runs: [{ text: "A1 with a 100 mm control interval: " + correct.status }] },
        { runs: [{ text: "A1 with a 90 mm control interval: " + shrink.status + ". The printed scale label alone does not count." }] },
      ],
    });
    ctx.report("Review supplied measurements only", { correct, shrink });
  },
});
