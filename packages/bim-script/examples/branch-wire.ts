// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, electrical, equipment, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Show a larger branch conductor and matching equipment ground for voltage drop." },
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Annex", elevation: units.ft(0) });
    const at = (x: number) => ({ x: units.ft(x), y: units.ft(0) });
    const panel = equipment.place(ctx, { level, type: "builtin:panelboard-125-208-1ph@2", at: at(2), mark: "LP" });
    const outlet = equipment.place(ctx, { level, type: "builtin:duplex-receptacle@1", at: at(100) });
    const linkId = ctx.id("branch");
    ctx.edit({ type: "create_service_link", linkId, sourceId: panel.id, positions: [1], members: [{ elementId: outlet.id, connector: "power" }], electrical: { ratingA: 20 } });
    // A design choice for the example. Check the actual voltage drop separately.
    const result = electrical.setBranchWire(ctx, { linkId, phaseSize: "10", necEdition: "2020" });
    ctx.report("20 A branch with #10 copper phase, neutral and equipment ground", result);
    ctx.label("Upsize branch wire and equipment ground for voltage drop");
  },
});
