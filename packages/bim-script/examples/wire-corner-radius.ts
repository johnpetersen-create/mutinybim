// SPDX-License-Identifier: Apache-2.0
// Run with npm run example -- wire-corner-radius --showcase
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["view"] },
  parameters: { reset: { type: "boolean", label: "Inherit the plan radius", default: false } },
  run(ctx, { reset }) {
    const plan = "view-elec-ctrl";
    if (!ctx.model.ofKind("view").some(v => v.id === plan)) {
      ctx.report("No edits", "Open Showcase to try the lighting controls on E-102.");
      return;
    }
    // The wire from F1-9 to F1-8 has a 3 mm radius on this sheet. Its neighbors use 1.5 mm.
    const label = reset ? "Use the plan radius from F1-9 to F1-8" : "Round the wire from F1-9 to F1-8 to 2 mm on paper";
    ctx.note({ publicNote: label });
    documents.setWireChamferRadius(ctx, plan, "switch:sw-a1", "lt-18", "lt-15", reset ? null : 2);
    ctx.label(label);
  },
});
