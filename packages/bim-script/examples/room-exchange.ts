// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal } from "@permitzip/bim-script";

// The operator verifies occupied sample locations in the trusted case before either solver runs.
// The default case label is illustrative. Supply a trusted case ID for the active project.
export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    spaceId: { type: "text", label: "Space ID", default: "sp-217" },
    withRadiation: { type: "boolean", label: "Review radiant and operative temperatures", default: false },
    withOutdoorAir: { type: "boolean", label: "Review outdoor air mixed into the live supply", default: false },
    withLiveJets: { type: "boolean", label: "Request variable-flow jets with terminals", default: false },
    withTerminals: { type: "boolean", label: "Use the approved case's air terminals", default: false },
    caseId: { type: "text", label: "Host thermal case ID", default: "example-only" },
    maxCellM: { type: "number", label: "Maximum cell width (m)", default: 0.5 },
    start: { type: "number", label: "First zone interval (zero based)", default: 0 },
    intervals: { type: "number", label: "Intervals", default: 2 },
    substeps: { type: "number", label: "Air steps per interval", default: 600 },
  },
  run(ctx, { spaceId, caseId, maxCellM, start, intervals, substeps, withOutdoorAir, withLiveJets, withRadiation, withTerminals }) {
    if (!ctx.model.find(spaceId)) {
      ctx.report("Input", "Select a sealed rectangular space in the active model and supply its host thermal case ID.");
      return;
    }
    ctx.report("Review the exchange before running", thermal.planRoomExchange(ctx, {
      spaceId, caseId, maxCellM, start, intervals, substeps, withOutdoorAir, withLiveJets, withRadiation, withTerminals,
    }));
  },
});
