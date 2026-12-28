// SPDX-License-Identifier: Apache-2.0
/** Two synthetic switchgear sections. The voltage is a nameplate, with no sizing implied. */
import { building, defineScript, documents, equipment, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Place two 4160 V sections and draw their live one-line." },
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const mm = units.mm;
    const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const gear = parts.part("Switchgear", { type: "Three-wire section", category: "electrical_equipment" });
    gear.box({ length: mm(900), width: mm(600), height: mm(2200) });
    gear.param("voltage_system", { label: "Voltage system", value: "4160 V 3P 3W" });
    gear.param("bus_rating", { label: "Bus rating", value: 600, unit: "a" });
    gear.param("circuits", { label: "Positions", value: 12, unit: "count" });
    gear.connector("top", { id: "feeder", label: "Feeder", domain: "electrical", systemKind: "power", shape: "none", voltage: 4160, poles: 3 });
    const type = ctx.id("gear");
    ctx.edit({ type: "save_part_types", label: "Three-wire switchgear", types: [{ typeId: type, definition: gear.build() }] });
    const source = equipment.place(ctx, { level, type, mark: "MV-A", at: { x: mm(360000), y: mm(264000) } });
    const target = equipment.place(ctx, { level, type, mark: "MV-B", at: { x: mm(362000), y: mm(264000) } });
    ctx.edit({ type: "create_service_link", linkId: ctx.id("feed"), sourceId: source.id, members: [{ elementId: target.id }] });
    const view = documents.oneLine(ctx, { name: "Switchgear", live: "one_line", hints: { roots: [source.id], utility: false } });
    const sheet = documents.sheet(ctx, { number: "E-612", name: "Switchgear one-line", discipline: "electrical" });
    documents.place(ctx, sheet, view, { x: mm(300), y: mm(200) }, 1);
    ctx.report("Source inventory", ctx.read("electrical.load_inventory", { panel: source.id }));
  },
});
