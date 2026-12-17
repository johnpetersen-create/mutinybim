/** Synthetic values for testing internal flow and an editable size table. */
import { defineScript, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "part",
  reads: {},
  parameters: {},
  run(ctx) {
    const box = parts.part("Supply cabinet", {
      type: "600", category: "mechanical_equipment",
      sizes: [{ name: "600", values: { width: 600 } }, { name: "900", values: { width: 900 } }],
      assembly: {
        sections: [
          { id: "filter", name: "Filter", role: "filter", quantity: 2, connectorIds: ["inlet"],
            ports: [{ id: "out", direction: "out", label: "Filtered air" }] },
          { id: "fan", name: "Fan", role: "fan", connectorIds: ["supply"], ports: [{ id: "in", direction: "in" }],
            curves: { pressure: { kind: "table_lookup", independentVar: "flow", independentUnit: "L/s",
              dependentVar: "pressure", dependentUnit: "Pa", points: [{ x: 0, y: 400 }, { x: 500, y: 100 }] } } },
        ],
        sectionLinks: [
          { id: "a", from: { kind: "connector", connectorId: "inlet" }, to: { kind: "section", sectionId: "filter" } },
          { id: "b", from: { kind: "section", sectionId: "filter", portId: "out" }, to: { kind: "section", sectionId: "fan", portId: "in" } },
          { id: "c", from: { kind: "section", sectionId: "fan" }, to: { kind: "connector", connectorId: "supply" } },
        ],
        schematic: { mode: "auto", labelLines: ["{mark}", "{width} mm"] },
      },
    });
    const width = box.param("width", { label: "Width", value: units.mm(600) });
    box.box({ length: units.mm(1200), width, height: units.mm(500) }, { material: "Steel" });
    box.connector("back", { id: "inlet", label: "Return", domain: "duct", systemKind: "return_air", shape: "rect",
      width: units.mm(400), height: units.mm(250), flowDirection: "in" });
    box.connector("front", { id: "supply", label: "Supply", domain: "duct", systemKind: "supply_air", shape: "rect",
      width: units.mm(400), height: units.mm(250), flowDirection: "out" });
    ctx.parts.define("example.supply-cabinet", box.build());
  },
});
