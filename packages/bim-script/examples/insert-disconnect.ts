// SPDX-License-Identifier: Apache-2.0
/** Run with npm run example -- insert-disconnect. Check ratings against the actual equipment before use. */
import { building, defineScript, electrical, equipment, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "service_link"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Demonstrate one-pole and three-phase disconnects on a 120/208 V panel." });
    const level = building.level(ctx, { name: "Equipment room", elevation: units.ft(0) });
    const panel = equipment.place(ctx, { level, type: "builtin:panelboard-225-mcb@3", at: { x: units.ft(2), y: units.ft(2) }, mark: "LP" });
    const load = equipment.place(ctx, { level, type: "builtin:equipment-connection-3p@2", at: { x: units.ft(10), y: units.ft(2) }, mark: "M1" });
    const result = electrical.insertDisconnect(ctx, load, { sourceId: panel.id, ratingA: 30 });
    ctx.report("Switch type", result.typeId);

    // The stock starter above takes three poles. Supply an explicit type for one hot and neutral.
    const sw = parts.part("Fused disconnect", { type: "120 V one-pole switch", category: "electrical_equipment" });
    sw.box({ length: units.mm(200), width: units.mm(125), height: units.mm(350) });
    const voltage = sw.param("voltage", { label: "Voltage", unit: "v", value: 120 });
    sw.param("phases", { label: "Phases", value: "1" });
    sw.param("bus_rating", { label: "Switch rating", unit: "a", value: 30 });
    sw.param("fuse_rating", { label: "Fuse", unit: "a", value: 15 });
    sw.connector("top", { id: "line", label: "Line", domain: "electrical", systemKind: "power", shape: "none", voltage, poles: 1 });
    const typeId = "example.fused-120v";
    ctx.edit({ type: "save_part_types", label: "One-pole disconnect", types: [{ typeId, definition: sw.build() }] });
    const fan = equipment.place(ctx, { level, type: "builtin:equipment-connection-1p@2", at: { x: units.ft(10), y: units.ft(6) }, mark: "EF1" });
    const single = electrical.insertDisconnect(ctx, fan, { typeId, sourceId: panel.id, positions: [2], ratingA: 15 });
    ctx.report("120 V feeder", single.upstreamLinkId);
    ctx.label("Feed M1 and EF1 through local disconnects on a 120/208 V panel");
  },
});
