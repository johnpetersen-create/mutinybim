// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, electrical, equipment, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Compare a connected branch and an unwired spare under the project copper defaults." },
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const defaults = electrical.branchWireSettings(ctx);
    // A new project starts at #14, #12 and #10 copper for 15, 20 and 30 A respectively.
    electrical.setBranchWireSettings(ctx, { ...defaults, dropPct: 2.5 }, {
      decidedBy: "Example team", decidedAt: "2026-01-01T00:00:00Z",
      reasoning: "Limit branch voltage drop to 2.5% to leave room for feeder drop.",
    });
    const level = building.level(ctx, { name: "Annex", elevation: units.ft(0) });
    const at = (x: number) => ({ x: units.ft(x), y: units.ft(0) });
    const panel = equipment.place(ctx, { level, type: "builtin:panelboard-125-208-1ph@3", at: at(2), mark: "LP" });
    const outlet = equipment.place(ctx, { level, type: "builtin:duplex-receptacle@1", at: at(50) });
    // Omit conductors to follow the project defaults. An unwired spare stays blank.
    ctx.edit({ type: "create_service_link", linkId: ctx.id("branch"), sourceId: panel.id, positions: [1],
      members: [{ elementId: outlet.id, connector: "power" }], electrical: { ratingA: 15, lengthFt: 60 } });
    ctx.edit({ type: "create_service_link", linkId: ctx.id("spare"), sourceId: panel.id, positions: [3],
      members: [], electrical: { ratingA: 20 } });
    ctx.report("Project wire defaults", electrical.branchWireSettings(ctx));
    // Check oversized wires and confirm voltage drop against the actual route and load before committing.
    ctx.report("Branch wire review", electrical.reviewBranchWires(ctx));
    ctx.label("Set project wire defaults and review branches");
  },
});
