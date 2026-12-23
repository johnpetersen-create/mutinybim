// SPDX-License-Identifier: Apache-2.0
/** Run with npm run example -- insert-disconnect. Check ratings against the actual equipment before use. */
import { building, defineScript, electrical, equipment, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "service_link"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Demonstrate a local disconnect for a three-phase load on a 120/208 V panel." });
    const level = building.level(ctx, { name: "Equipment room", elevation: units.ft(0) });
    const panel = equipment.place(ctx, { level, type: "builtin:panelboard-225-mcb@3", at: { x: units.ft(2), y: units.ft(2) }, mark: "LP" });
    const load = equipment.place(ctx, { level, type: "builtin:equipment-connection-3p@1", at: { x: units.ft(15), y: units.ft(2) }, mark: "M1" });
    const result = electrical.insertDisconnect(ctx, load, { sourceId: panel.id, ratingA: 30 });
    ctx.report("Switch type", result.typeId);
    ctx.label("Feed M1 through a local disconnect on a 120/208 V panel");
  },
});
