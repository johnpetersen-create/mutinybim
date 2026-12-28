// SPDX-License-Identifier: Apache-2.0
/**
 * A bill of materials by product type, with long-lead flags and linked cut
 * sheets. Two equipment types are placed: a switchboard with its
 * manufacturer, model and a cut sheet reference, and a generic exhaust fan
 * with no product chosen. A person enters the switchboard's lead time with
 * where the figure came from (here a synthetic quote); the read and the
 * schedule both flag it long-lead because it is over the 12 weeks the script
 * gives. The fan reads "Generic, not selected" and has no lead time: none is
 * guessed, and a lead time with no source is refused.
 */
import { building, defineScript, documents, equipment, parts, schedule, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "submittal"] },
  parameters: {},
  notes: { publicNote: "Worked example: a bill of materials by product type with a long-lead flag from a stored lead time." },
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });

    const board = parts.part("Switchboard", { category: "electrical_equipment", type: "800 A, synthetic" });
    board.box({ length: units.mm(1500), width: units.mm(600), height: units.mm(2200) });
    board.param("manufacturer", { label: "Manufacturer", value: "Example Electric" });
    board.param("model_number", { label: "Model / series", value: "SB-800" });
    board.param("cut_sheet", { label: "Manufacturer literature", value: "cut-sheet:example-sb-800" });
    const fan = parts.part("Exhaust fan", { category: "mechanical_equipment", type: "Generic, 500 cfm" });
    fan.box({ length: units.mm(600), width: units.mm(600), height: units.mm(400) });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.switchboard", definition: board.build() }, { typeId: "example.exhaust-fan", definition: fan.build() }] });

    equipment.place(ctx, { level, type: "example.switchboard", at: { x: units.mm(0), y: units.mm(0) }, mark: "SB-1" });
    equipment.place(ctx, { level, type: "example.switchboard", at: { x: units.mm(3000), y: units.mm(0) }, mark: "SB-2" });
    equipment.place(ctx, { level, type: "example.exhaust-fan", at: { x: units.mm(0), y: units.mm(4000) }, mark: "EF-1" });

    // Entered by a person, with its source. No source: refused.
    parts.setLeadTime(ctx, "example.switchboard", { weeks: 30, source: "Synthetic quote Q-100 (example)", basis: "selected" });

    const bom = schedule.billOfMaterials(ctx, { longLeadOver: { weeks: 12 } });
    ctx.report("Bill of materials", bom.rows.map((r) => ({ type: r.label, quantity: r.quantity, product: r.product, cutSheet: r.cutSheet, leadTimeWeeks: r.leadTime?.weeks ?? null, longLead: r.longLead })));
    ctx.report("Not selected", bom.notSelected);

    const view = documents.billOfMaterialsSchedule(ctx, { name: "Bill of materials", longLeadOver: { weeks: 12 } });
    ctx.report("Schedule", view);
  },
});
