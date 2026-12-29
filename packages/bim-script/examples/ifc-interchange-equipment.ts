/**
 * Synthetic IFC4 equipment witness, not catalogue data or a sizing example.
 * An air handler and a ceiling diffuser are joined by one straight supply duct,
 * then the whole model is written in the bounded IFC4 profile.
 */
import { building, defineScript, documents, equipment, routes, units } from "@permitzip/bim-script";

const { mm } = units;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true, kinds: ["part_type", "part", "mep_system", "run_segment", "run_fitting"] },
  run(ctx) {
    ctx.note({ publicNote: "Authored a synthetic air handler and diffuser joined by one supply duct for independent IFC4 readback. No rating is inferred." });
    const deck = building.level(ctx, { id: "eq4-deck", name: "Synthetic equipment deck", elevation: mm(3200) });
    // Plain box bodies, each with one supply-air duct connector. Positions are in the part's own frame, from its base.
    const box = (size: [number, number, number]) => ({
      geometry: [{ kind: "box", center: [0, 0, size[2] / 2], size }],
      symbol: [{ kind: "rect", center: [0, 0], size: [size[0], size[1]] }],
    });
    const neck = (id: string, label: string, x: number, direction: [number, number, number], flowDirection: "in" | "out") =>
      ({ id, label, domain: "duct", systemKind: "supply_air", flowDirection, position: [x, 0, 300], direction, shape: "rect", width: 300, height: 200 });
    const type = (familyName: string, typeName: string, category: string, connector: unknown, size: [number, number, number]) =>
      ({ familyName, typeName, category, typeParams: [], typeValues: {}, instanceParams: [], connectors: [connector], ...box(size), tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "example" } });
    ctx.edit({
      type: "save_part_types",
      label: "Synthetic IFC4 air equipment",
      types: [
        { typeId: "eq4.air-handler", definition: type("Synthetic air handler", "Supply out east", "mechanical_equipment", neck("supply", "Supply", 500, [1, 0, 0], "out"), [1000, 800, 600]) },
        { typeId: "eq4.diffuser", definition: type("Synthetic diffuser", "Neck west", "air_terminal", neck("neck", "Neck", -200, [-1, 0, 0], "in"), [400, 400, 600]) },
      ],
    } as never);
    const handler = equipment.place(ctx, { id: "eq4-ahu", type: "eq4.air-handler", level: deck, at: at(0, 0), mark: "SYN-AHU1" });
    const diffuser = equipment.place(ctx, { id: "eq4-diffuser", type: "eq4.diffuser", level: deck, at: at(4000, 0), mark: "SYN-D1" });
    routes.along(ctx, {
      id: "eq4-supply", level: deck, domain: "duct", size: routes.rect(mm(300), mm(200)),
      system: { id: "eq4-air", name: "Witness supply air", kind: "supply_air" },
      from: handler.connector("supply"), to: diffuser.connector("neck"), points: [],
    });
    documents.exportModel(ctx, { format: "ifc", schema: "IFC4", fileName: "equipment.ifc" });
  },
});
