// SPDX-License-Identifier: Apache-2.0
/**
 * An asset register for handover, read from the model.
 *
 * The script draws a plant room and places three units in it: a water heater
 * with a product, a pump whose warranty starts on its own day, and a panel
 * with no model yet. It adds a switchboard and a transformer fed from it by a
 * served-from feeder. It stores each type's warranty, expected life and
 * maintenance tasks as type values, gives the pump its own start date, then
 * reads the register, makes a live schedule of it and lays the same rows out
 * as a handover workbook's sheets (COBie-shaped Type, Component, System, Job
 * and Gaps), which `mutiny export asset-register` writes as an .xlsx file.
 *
 * Each value says where it came from: `type` (the part type), `instance` (the
 * unit itself), `inferred` (the space found by location, the system read from
 * joined runs or up the served-from feeders) or `missing`. The transformer's
 * system is the feeder chain above it ("Power: MDP-2,4,6"); the switchboard is
 * fed by nothing in the model, so its system is missing, not guessed. The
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

// Keep this demonstration room separate from the occupied rooms in Showcase.
const at = (x: number, y: number) => ({ x: units.mm(680_000 + x), y: units.mm(620_000 + y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["level", "part", "part_type", "space", "room", "run_segment", "run_fitting", "mep_system", "service_link"] },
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
    const heaterType = ctx.id("example-water-heater");
    const pumpType = ctx.id("example-pump");
    const panelType = ctx.id("example-panel");
    ctx.edit({ type: "save_part_types", types: [
      { typeId: heaterType, definition: heater.build() },
      { typeId: pumpType, definition: pump.build() },
      { typeId: panelType, definition: panel.build() },
    ] });

    equipment.place(ctx, { level, type: heaterType, at: at(1000, 1000), mark: "WH-1" });
    const placedPump = equipment.place(ctx, { level, type: pumpType, at: at(3000, 1000), mark: "P-1" });
    equipment.place(ctx, { level, type: panelType, at: at(6000, 5500), mark: "LP-1" });
    // A switchboard feeding a transformer from slots 2, 4 and 6: the register reads the transformer's system up that feeder.
    const mdp = equipment.place(ctx, { level, type: "builtin:switchboard-800-480@3", at: at(1500, 4500), mark: "MDP" });
    const xfmr = equipment.place(ctx, { level, type: "builtin:transformer-75kva@1", at: at(4000, 4500), mark: "T-1" });
    ctx.edit({ type: "create_service_link", linkId: ctx.id("fdr-t1"), sourceId: mdp.id, positions: [2, 4, 6], members: [{ elementId: xfmr.id }], electrical: { ratingA: 125 }, description: "Feeder to T-1" });

    // Type values: every unit of the type shares them.
    parts.setAssetCare(ctx, heaterType, {
      warrantyStart: "2027-06-01", warrantyYears: 3, expectedLifeYears: 12,
      maintenance: [{ task: "Flush tank", intervalMonths: 12, reference: "O&M section 3 (illustrative)" }],
    });
    // The pump's warranty starts when each unit is started up: an instance value.
    parts.setAssetCare(ctx, pumpType, { warrantyStartPerUnit: true, warrantyYears: 1.5, expectedLifeYears: 15 });
    parts.setWarrantyStart(ctx, placedPump.id, "2027-07-15");
    parts.setAssetCare(ctx, panelType, { expectedLifeYears: 30 });

    const reg = schedule.assetRegister(ctx, { spaces: [plant] });
    ctx.report("Asset register", reg.rows.map((r) => ({
      mark: r.mark, type: r.type.label, space: r.space.value?.number ?? null,
      system: r.system.value ? `${r.system.value.map((s) => s.name).join(", ")} (${r.system.basis})` : "MISSING",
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

    // The same rows as a handover workbook's sheets, COBie-shaped. `mutiny export asset-register` writes them as .xlsx.
    const handover = schedule.assetHandover(ctx, { spaces: [plant] });
    ctx.report("Handover workbook rows per sheet", handover.counts);
    const gaps = handover.sheets.find((s) => s.name === "Gaps");
    ctx.report("Handover gaps", gaps?.rows.map((row) => row.join(" | ")) ?? []);
  },
});
