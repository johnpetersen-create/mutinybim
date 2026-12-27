// SPDX-License-Identifier: Apache-2.0
/**
 * An asset register for handover, read from the model.
 *
 * The script draws a plant room and places three units in it: a water heater
 * with a product, a pump whose warranty starts on its own day, and a panel
 * with no model yet. It stores each type's warranty, expected life and
 * maintenance tasks as type values, gives the pump its own start date, then
 * reads the register and makes a live schedule of it.
 *
 * Each value says where it came from: `type` (the part type), `instance` (the
 * unit itself), `inferred` (the space found by location) or `missing`. The
 * panel's model is missing on purpose, so the register counts it and says
 * what share of rows lack it. Nothing is guessed.
 *
 * The product names, dates, lives and tasks are illustrative only. They are
 * not any manufacturer's warranty or maintenance data.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- asset-register`.
 */
import { building, defineScript, documents, equipment, parts, schedule, units } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["level", "part", "part_type", "space", "room", "run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  notes: { publicNote: "Worked example: an asset register with each value's basis and the missing counts, and a live schedule of it." },
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const plant = building.space(ctx, { level, number: "P-01", name: "Plant room", outline: [at(0, 0), at(8000, 0), at(8000, 6000), at(0, 6000)] });

    const heater = parts.part("Water heater", { category: "plumbing_fixture", type: "50 gal, illustrative" });
    heater.box({ length: units.mm(600), width: units.mm(600), height: units.mm(1500) });
    heater.param("manufacturer", { label: "Manufacturer", value: "Example Water Co." });
    heater.param("model_number", { label: "Model", value: "WH-50" });
    const pump = parts.part("Circulating pump", { category: "mechanical_equipment", type: "Inline, illustrative" });
    pump.box({ length: units.mm(400), width: units.mm(300), height: units.mm(300) });
    pump.param("manufacturer", { label: "Manufacturer", value: "Example Pumps" });
    pump.param("model_number", { label: "Model", value: "CP-2" });
    const panel = parts.part("Panelboard", { category: "electrical_equipment", type: "225 A, illustrative" });
    panel.box({ length: units.mm(500), width: units.mm(150), height: units.mm(1200) });
    // No model yet: the register says so instead of printing a blank.
    panel.param("manufacturer", { label: "Manufacturer", value: "Example Electric" });
    ctx.edit({ type: "save_part_types", types: [
      { typeId: "example.water-heater", definition: heater.build() },
      { typeId: "example.pump", definition: pump.build() },
      { typeId: "example.panel", definition: panel.build() },
    ] });

    equipment.place(ctx, { level, type: "example.water-heater", at: at(1000, 1000), mark: "WH-1" });
    equipment.place(ctx, { level, type: "example.pump", at: at(3000, 1000), mark: "P-1" });
    equipment.place(ctx, { level, type: "example.panel", at: at(6000, 5500), mark: "LP-1" });

    // Type values: every unit of the type shares them.
    parts.setAssetCare(ctx, "example.water-heater", {
      warrantyStart: "2027-06-01", warrantyYears: 3, expectedLifeYears: 12,
      maintenance: [{ task: "Flush tank", intervalMonths: 12, reference: "O&M section 3 (illustrative)" }],
    });
    // The pump's warranty starts when each unit is started up: an instance value.
    parts.setAssetCare(ctx, "example.pump", { warrantyStartPerUnit: true, warrantyYears: 1.5, expectedLifeYears: 15 });
    parts.setWarrantyStart(ctx, "P-1", "2027-07-15");
    parts.setAssetCare(ctx, "example.panel", { expectedLifeYears: 30 });

    const reg = schedule.assetRegister(ctx, { spaces: [plant] });
    ctx.report("Asset register", reg.rows.map((r) => ({
      mark: r.mark, type: r.type.label, space: r.space.value?.number ?? null,
      manufacturer: `${r.manufacturer.value ?? "MISSING"} (${r.manufacturer.basis})`,
      model: `${r.model.value ?? "MISSING"} (${r.model.basis})`,
      warrantyEnd: `${r.warrantyEnd.value ?? "MISSING"} (${r.warrantyEnd.basis})`,
      expectedLifeYears: r.expectedLifeYears.value,
      maintenance: (r.maintenance.value ?? []).map((t) => `${t.task} every ${t.intervalMonths} mo`),
      missing: r.missing,
    })));
    ctx.report("Missing per field", reg.missing);
    ctx.report("Summary", reg.summary);
    ctx.report("Problems", reg.problems);

    const view = documents.assetRegisterSchedule(ctx, { name: "Plant room P-01 asset register", spaces: [plant] });
    ctx.report("Schedule", view);
  },
});
