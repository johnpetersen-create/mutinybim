// SPDX-License-Identifier: Apache-2.0
// Run with npm run example -- switched-lighting --showcase
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["view"] },
  parameters: {
    chamfered: { type: "boolean", label: "Use automatic chamfered routing around light fixtures", default: false },
    curvedHomeRuns: { type: "boolean", label: "Curved home runs", default: true },
    showCircuits: { type: "boolean", label: "Branch power lines", default: true },
    showSwitchedFixturePower: { type: "boolean", label: "Power lines to switched lights", default: true },
  },
  run(ctx, { chamfered, curvedHomeRuns, showCircuits, showSwitchedFixturePower }) {
    const plan = "view-elec-ctrl";
    if (!ctx.model.find(plan)) {
      ctx.report("No edits", "Open Showcase to try the lighting controls on E-102.");
      return;
    }
    // Home runs stay visible even if you hide all branch lines.
    const label = !showCircuits ? "Show home runs and switch legs only"
      : showSwitchedFixturePower ? "Show power lines to switched lights" : "Show only switch legs at switched lights";
    ctx.note({ publicNote: label });
    documents.setCircuitGraphics(ctx, plan, {
      ...(chamfered ? { style: "chamfered" } : {}),
      showCircuits, homeRuns: true, curvedHomeRuns, switchLegs: true, showSwitchedFixturePower,
    });
    ctx.label(label);
  },
});
