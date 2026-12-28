// SPDX-License-Identifier: Apache-2.0
/** Logical water service from equipment with duct connections. No physical pipe or design flow is implied. */
import { building, defineScript, mechanical, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["part_type", "part", "service_link"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Plan the coil and identify which water outlet serves it." });
    const mm = units.mm;
    building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const unit = parts.part("Outdoor water heater", { type: "Example", category: "mechanical_equipment" });
    unit.box({ length: mm(900), width: mm(600), height: mm(900) });
    unit.connector("front", { id: "intake", label: "Outdoor air", domain: "duct", systemKind: "outside_air",
      shape: "round", diameter: mm(200), flowDirection: "in" });
    unit.connector("back", { id: "discharge", label: "Discharge", domain: "duct", systemKind: "other",
      shape: "round", diameter: mm(200), flowDirection: "out" });
    const supply = { domain: "pipe", systemKind: "heating_water_supply", shape: "round", diameter: mm(50) } as const;
    unit.connector("right", { ...supply, id: "water", label: "Water out", flowDirection: "out" });
    const coil = parts.part("Heating coil", { type: "Example", category: "mechanical_equipment" });
    coil.box({ length: mm(600), width: mm(300), height: mm(600) });
    coil.connector("left", { ...supply, id: "inlet", label: "Water in", flowDirection: "in" });
    ctx.edit({ type: "plan_part", partId: "heater", typeId: "example.heater", partType: unit.build(), mark: "HT-1" });
    ctx.edit({ type: "plan_part", partId: "coil", typeId: "example.coil", partType: coil.build(), mark: "HC-1" });
    const link = mechanical.linkSystems(ctx, {
      id: "water-link", sourceId: "heater", sourcePort: "water", members: [{ elementId: "coil", connector: "inlet" }],
      design: { kind: "flow", service: supply.systemKind },
    });
    ctx.report("Heating water connection", link);
    ctx.label("Plan a heater and coil connected by the water outlet");
  },
});
