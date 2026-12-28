// SPDX-License-Identifier: Apache-2.0
/** Logical drainage only. The receptor's inlet represents the receiving side of an indirect discharge. */
import { building, defineScript, documents, mechanical, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Plan the condensate path from a cooling unit through a trap to an indirect waste receptor." });
    const mm = units.mm;
    building.level(ctx, { name: "Drainage example", elevation: mm(0) });
    const pipe = { domain: "pipe", systemKind: "condensate", diameter: units.in(1), shape: "round" } as const;
    for (const [partId, name, mark] of [
      ["cd-unit", "Cooling unit", "CU-1"], ["cd-trap", "Condensate trap", "TRAP-1"], ["cd-receptor", "Indirect waste receptor", "IW-1"],
    ] as const) {
      const part = parts.part(name, { type: "Example", category: partId === "cd-unit" ? "mechanical_equipment" : partId === "cd-trap" ? "pipe_accessory" : "plumbing_fixture" });
      part.box({ length: mm(450), width: mm(400), height: mm(400) });
      if (partId === "cd-unit") {
        part.connector("left", { id: "air", label: "Air", domain: "duct", systemKind: "return_air", diameter: mm(250), shape: "round", flowDirection: "in" });
      } else {
        part.connector("left", { ...pipe, id: "in", label: "In", flowDirection: "in" });
      }
      if (partId !== "cd-receptor") part.connector("right", { ...pipe, id: "drain", label: "Drain", flowDirection: "out" });
      ctx.edit({ type: "plan_part", partId, typeId: "example." + partId, partType: part.build(), mark });
    }
    mechanical.linkSystems(ctx, { id: "cd-pan-link", sourceId: "cd-unit", sourcePort: "drain", members: [{ elementId: "cd-trap", connector: "in" }],
      design: { kind: "flow", pipeSize: "1 in" } });
    mechanical.linkSystems(ctx, { id: "cd-trap-link", sourceId: "cd-trap", sourcePort: "drain", members: [{ elementId: "cd-receptor", connector: "in" }],
      design: { kind: "flow", service: "condensate", label: "Indirect discharge", dashed: true } });
    const view = mechanical.createSchematicView(ctx, { id: "cd-view", kind: "hvac_system_schematic", systemScope: "condensate", name: "Cooling unit condensate" });
    ctx.report("Condensate schematic", documents.printedSize(ctx, view.viewId));
    ctx.label("Plan a condensate drain and draw the logical connections");
  },
});
