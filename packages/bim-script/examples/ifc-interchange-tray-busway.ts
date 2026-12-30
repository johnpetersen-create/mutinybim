/**
 * Synthetic IFC4 tray and busway witness, not catalogue data or a sizing example.
 * An open data cable tray and an enclosed busway coordination envelope each turn
 * one registered 90° bend, then the whole model is written in the bounded IFC4 profile.
 */
import { building, defineScript, documents, routes, units } from "@permitzip/bim-script";

const { mm } = units;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting"] },
  run(ctx) {
    ctx.note({ publicNote: "Authored a synthetic data tray and busway envelope, each with one bend, for independent IFC4 readback. No capacity, fill or rating is inferred." });
    const hall = building.level(ctx, { id: "tb4-hall", name: "Synthetic data hall", elevation: mm(0) });
    // The tray is an open section with a 2 mm wall. The busway is a closed envelope, not a product.
    routes.along(ctx, {
      id: "tb4-tray", level: hall, domain: "profile", size: routes.openRect(mm(450), mm(100), mm(2)), height: mm(3000),
      system: { id: "tb4-data", name: "Witness data tray", kind: "electrical.data_tray" },
      points: [at(0, 0), at(6000, 0), at(6000, 3000)],
    });
    routes.along(ctx, {
      id: "tb4-busway", level: hall, domain: "profile", size: routes.rect(mm(200), mm(120)), height: mm(3400),
      system: { id: "tb4-power", name: "Witness busway envelope", kind: "electrical.busway_path" },
      points: [at(0, 1500), at(4500, 1500), at(4500, 4500)],
    });
    documents.exportModel(ctx, { format: "ifc", schema: "IFC4", fileName: "tray-busway.ifc" });
  },
});
