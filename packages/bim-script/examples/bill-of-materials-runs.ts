// SPDX-License-Identifier: Apache-2.0
/**
 * Busway and cable tray in the bill of materials, by length. They are runs,
 * not part types, so their product is stored on their system: a person
 * enters the busway's manufacturer, model, cut sheet reference and lead time
 * with where the figure came from (here a synthetic quote). The read lists
 * each system once with its centreline length by size, and flags the busway
 * long-lead because its lead time is over the 12 weeks the script gives. The
 * tray has no product yet and reads "Generic, not selected"; no lead time is
 * guessed. A live schedule prints the same rows with a linked cut sheet.
 */
import { building, defineScript, documents, routes, schedule, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "submittal", "run_segment", "mep_system"] },
  parameters: {},
  notes: { publicNote: "Worked example: busway and cable tray in the bill of materials by length, with a long-lead flag from a lead time stored on the busway's system." },
  run(ctx) {
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });

    ctx.edit({
      type: "route_run", idPrefix: "example-busway", levelId, domain: "profile", elevationMm: 3150,
      system: { id: "example-busway-a", kind: "electrical.busway_path", name: "Busway A" },
      size: { shape: "rect", width: 203.2, height: 127 },
      points: [{ x: 0, y: 0 }, { x: 12_000, y: 0 }, { x: 12_000, y: 6_000 }],
    });
    ctx.edit({
      type: "route_run", idPrefix: "example-tray", levelId, domain: "profile", elevationMm: 2900,
      system: { id: "example-tray", kind: "electrical.data_tray", name: "Data cable tray" },
      size: { shape: "rect", width: 457.2, height: 101.6, openWallMm: 2 },
      points: [{ x: 0, y: 2_000 }, { x: 9_000, y: 2_000 }],
    });

    // Entered by a person, with its source. No source: refused.
    routes.setSystemProduct(ctx, "example-busway-a", {
      manufacturer: "Example Busway Co",
      model: "XB-4000",
      cutSheet: "cut-sheet:example-xb-4000",
      leadTime: { weeks: 30, source: "Synthetic quote Q-400 (example)", basis: "selected" },
    });

    // Only busway and tray: runs: {} would list every duct and pipe system too.
    const kinds = ["electrical.busway_path", "electrical.data_tray"];
    const bom = schedule.billOfMaterials(ctx, { longLeadOver: { weeks: 12 }, runs: { systemKinds: kinds } });
    ctx.report(
      "Runs by length",
      bom.runs.map((r) => ({ system: r.label, lengthM: r.quantity, sizes: r.sizes.map((s) => s.size), product: r.product, cutSheet: r.cutSheet, leadTimeWeeks: r.leadTime?.weeks ?? null, longLead: r.longLead })),
    );

    const view = documents.runBillOfMaterialsSchedule(ctx, { name: "Bill of materials by length", longLeadOver: { weeks: 12 }, systemKinds: kinds });
    ctx.report("Schedule", view);
  },
});
