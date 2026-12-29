// SPDX-License-Identifier: Apache-2.0
import { defineScript, markups, pullRequests } from "@permitzip/bim-script";

// npm run example -- review-picture --showcase
// First inspect the M-101 crop. To preview a finding on the same hosted
// Showcase branch, replace all: true below with pullRequests: "your-review-id"
// using an id from pullRequests.list. Set picture to the inspected PNG or JPEG
// data URL (160,000 characters maximum). A person confirms publication.
const picture: string = "";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const body = "Verify the **310 CFM** and **630 CFM** branches at the return junction on M-101.";
    const alt = "M-101 return main at the two marked branches";
    const sheetId = "sheet-m101";
    if (!picture) {
      const focusMarkupIds = ["markup-bccf2c3f-3c91-4cd0-9327-47b4ff4f6141", "markup-de1100bc-68c8-48a2-8866-0f5902df08d5"];
      if (ctx.model.find(sheetId)?.kind !== "sheet" || focusMarkupIds.some(id => !ctx.model.find(id))) {
        ctx.report("Review", "Run this example on Showcase to inspect the two marked branches on M-101.");
        return;
      }
      markups.renderSheet(ctx, sheetId, {
        label: alt, padMm: 35, longEdgePx: 640, focusMarkupIds,
      });
      ctx.report("Suggested comment", body);
      return;
    }
    const pr = pullRequests.get(ctx);
    if (!pr?.canComment) {
      ctx.report("Review", "Select a writable Showcase pull request.");
      return;
    }
    pullRequests.finding(ctx, {
      anchor: { kind: "sheet", id: sheetId, revision: pr.branchHead },
      body, image: { alt, dataUrl: picture },
    });
  },
});
