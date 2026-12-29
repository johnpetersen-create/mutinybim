// SPDX-License-Identifier: Apache-2.0
// Run with npm run example -- clearance-outlines --showcase
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["view"] },
  parameters: {
    show: { type: "boolean", label: "Show clearance outlines", default: false },
  },
  run(ctx, { show }) {
    const plan = "view-elec-ctrl";
    if (!ctx.model.find(plan)) {
      ctx.report("No edits", "Open Showcase to try this on the E-102 lighting controls plan.");
      return;
    }
    const label = show ? "Show clearance outlines on the controls plan" : "Hide clearance outlines on the controls plan";
    ctx.note({ publicNote: label });
    // Keep the label preference so it returns when the outlines do.
    documents.setView(ctx, plan, { showClearanceOutlines: show });
    ctx.label(label);
  },
});
