// SPDX-License-Identifier: Apache-2.0
/**
 * Record an opening review with an interface request, sleeve owner and firestop owner.
 *
 * Models a wall, an unfilled wall opening, a supply unit and a duct passing through that opening on a synthetic level,
 * then stages an accepted Storybook opening review via documents.recordOpeningReview naming the passing equipment and
 * run, requested opening centre, size and explicit tolerance, plus sleeveOwner and firestopOwner. After applying,
 * documents.reviewedOpenings returns the row with those owners and interface request, and flags the review stale if
 * the passing equipment or run moves.
 *
 * Run it: `npm run example -- opening-review-sleeve-firestop`.
 */
import { building, defineScript, documents, equipment, parts, routes, units } from "@permitzip/bim-script";

const AT = { x: -320_000, y: 780_000 };

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true, kinds: ["wall", "opening", "part", "part_type", "run_segment", "determination", "drawing_underlay"] },
  notes: { publicNote: "Stage an opening review with interfaceRequest (passing equipment and duct, centre, size, tolerance), sleeveOwner, and firestopOwner." },
  run(ctx) {
    const level = building.level(ctx, { name: "Opening review example", elevation: units.mm(0) });
    const wall = building.wall(ctx, {
      level,
      from: { x: units.mm(AT.x), y: units.mm(AT.y) },
      to: { x: units.mm(AT.x + 6000), y: units.mm(AT.y) },
      height: units.mm(3000),
      thickness: units.mm(200),
    });
    const openingId = building.wallOpening(ctx, {
      wall,
      along: units.mm(3000),
      width: units.mm(1100),
      height: units.mm(1100),
      sill: units.mm(300),
      mark: "OP-101",
    });

    const unitType = parts.part("Supply unit", { type: "Opening review example", category: "mechanical_equipment" })
      .box({ length: units.mm(1000), width: units.mm(600), height: units.mm(1200) })
      .build();
    const equipmentId = equipment.place(ctx, {
      level,
      type: "example.opening-review.supply-unit",
      definition: unitType,
      at: { x: units.mm(AT.x + 3000), y: units.mm(AT.y - 900) },
      mark: "AHU-101",
    }).id;
    const duct = routes.along(ctx, {
      level,
      domain: "duct",
      system: { id: "sys-opening-review-supply", kind: "supply_air", name: "Opening review supply" },
      size: routes.rect(units.mm(900), units.mm(900)),
      height: units.mm(850),
      points: [
        { x: units.mm(AT.x + 3000), y: units.mm(AT.y - 600) },
        { x: units.mm(AT.x + 3000), y: units.mm(AT.y + 700) },
      ],
    });
    const runId = duct.segment(1);

    const reviewId = documents.recordOpeningReview(ctx, {
      openingId,
      owner: "Architecture",
      decidedBy: "Coordination lead",
      reason: "Confirmed OP-101 opening size and location for AHU-101 supply duct penetration with sleeve and firestop owners assigned.",
      disposition: "accepted",
      interfaceRequest: {
        equipmentId,
        runId,
        center: { x: units.mm(AT.x + 3000), y: units.mm(AT.y), z: units.mm(850) },
        width: units.mm(1100),
        height: units.mm(1100),
        tolerance: units.mm(25),
      },
      sleeveOwner: "Mechanical contractor",
      firestopOwner: "Firestop subcontractor",
    });

    ctx.report("Staged opening review", {
      reviewId,
      openingId,
      equipmentId,
      runId,
      sleeveOwner: "Mechanical contractor",
      firestopOwner: "Firestop subcontractor",
      toleranceMm: 25,
    });
    ctx.report("Saved reviewed openings before apply", documents.reviewedOpenings(ctx));
    ctx.label("Record opening review with interface request, sleeve owner and firestop owner");
  },
});
