import { defineScript, units, parts, building, equipment } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Placed two unit heaters of one type and listed what raising the type's airflow would change on each." },
  // The impact lists every placed part of the type, so the script reads all parts.
  reads: { levels: true, kinds: ["part", "part_type"] },
  parameters: {},
  run(ctx) {
    // One unit heater type: its airflow is a type value, and its discharge connector's flow reads it.
    const b = parts.part("Unit heater", { type: "UH-A", category: "mechanical_equipment" });
    b.box({ length: units.mm(600), width: units.mm(400), height: units.mm(450) });
    const airflow = b.param("airflow", { label: "Airflow", value: 400, unit: "cfm" });
    b.instanceParam("panel_name", { label: "Panel name", kind: "text", default: "LP-1" });
    b.connector("front", { id: "discharge", label: "Discharge", domain: "duct", systemKind: "supply_air", shape: "rect", width: units.mm(300), height: units.mm(200), flow: airflow, role: "source" });
    const type = "example.unit-heater-uh-a";
    ctx.edit({ type: "save_part_types", types: [{ typeId: type, definition: b.build() }] });

    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    equipment.place(ctx, { level, type, mark: "H1", at: { x: units.m(2), y: units.m(2) }, height: units.m(2.7) });
    equipment.place(ctx, { level, type, mark: "H2", at: { x: units.m(8), y: units.m(2) }, height: units.m(2.7), values: { panel_name: "LP-2" } });

    // Before saving a new airflow on the type: which heaters change, and what each would read.
    const impact = parts.typeChangeImpact(ctx, { typeId: type, values: { airflow: 600 } });
    ctx.report("Raising UH-A airflow to 600 cfm", {
      instances: impact.instanceCount,
      changed: impact.changed.map((p) => ({ mark: p.mark, changes: p.changes.map((c) => `${c.label}: ${String(c.before)} -> ${String(c.after)}${c.unit ? ` ${c.unit}` : ""}`) })),
    });
    ctx.label("List every heater a type airflow change reaches");
  },
});
