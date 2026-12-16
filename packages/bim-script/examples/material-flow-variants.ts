// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });

export default defineScript({
  kind: "layout",
  reads: { ids: ["flow-receive", "flow-stage", "flow-corridor"], levels: true },
  parameters: {},
  run(ctx) {
    ctx.label("Compare declared paths in a separately saved synthetic production layout");
    ctx.report("Directed layout alternatives", building.compareMaterialFlowAlternatives(ctx, {
      zones: [
        { id: "receiving", role: "receiving", spaceId: "flow-receive", label: "Receiving" },
        { id: "staging", role: "storage", spaceId: "flow-stage", label: "Staging" },
        { id: "circulation", role: "processing", spaceId: "flow-corridor", label: "Reviewed corridor outline" },
      ],
      direction: { from: "receiving", to: "staging" },
      corridorZoneId: "circulation",
      assumption: "This synthetic corridor outline bounds the selected centerline in plan. No equipment sweep or operational claims.",
      minimumEdgeMargin: units.mm(500),
      alternatives: [
        { id: "shortcut", path: [at(2, 5), at(10, 5)] },
        { id: "around-notch", path: [at(2, 5), at(2, 2), at(10, 2), at(10, 5)] },
      ],
    }));
  },
});
