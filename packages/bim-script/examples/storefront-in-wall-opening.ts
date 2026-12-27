// SPDX-License-Identifier: Apache-2.0
/**
 * A storefront set in a framed opening of a masonry wall, and what the energy tools read from it. The glass counts
 * once, on the wall it is set in, with its own U-value and SHGC. The door in it counts as a door. A second opening with
 * nothing in it is no glass: the audit and the envelope schedule both name it.
 *
 * Run it with `npm run example -- storefront-in-wall-opening`.
 */
import { building, defineScript, mechanical, units } from "@permitzip/bim-script";

const { mm } = units;
// Clear of the building in the Showcase demo.
const at = (x: number, y: number) => ({ x: mm(290_000 + x), y: mm(310_000 + y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "space", "element_type"], calc: ["mech.building_envelope_summary"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "A storefront in a masonry wall, read as that wall's glass." });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const walls = building.walls(ctx, {
      level, points: [at(0, 0), at(9000, 0), at(9000, 6000), at(0, 6000)], closed: true, thickness: mm(300), height: mm(3600),
      values: { "architecture.is_external": true },
    });

    // The framed opening, 4000 mm wide and 2700 mm high, and the storefront that stands in it. U in W/(m²·K).
    building.wallOpening(ctx, { wall: walls.element(1), along: mm(3000), width: mm(4000), height: mm(2700), sill: mm(0) });
    const storefront = building.curtainWall(ctx, {
      level, from: at(1000, 0), to: at(5000, 0), thickness: mm(115), height: mm(2700),
      values: { "architecture.thermal_transmittance": 1.8, "architecture.shgc": 0.27 },
    });
    building.door(ctx, { wall: storefront, along: mm(1500), width: mm(1000), height: mm(2100), mark: "SF-3" });
    // Nothing stands in this one yet, 1200 mm square.
    const hole = building.wallOpening(ctx, { wall: walls.element(1), along: mm(7500), width: mm(1200), height: mm(1200), sill: mm(900) });
    const shop = building.spaceInWalls(ctx, { level, inside: at(4500, 3000), number: "SF-101", name: "Shop" });

    const room = building.spaceBoundaries(ctx, shop);
    const south = "surfaces" in room ? room.surfaces.find((s) => s.sourceElementId === walls.element(1)) : undefined;
    if (!south) throw new Error("The shop has no south wall.");
    ctx.report("In the south wall", south.subSurfaces.map((s) => ({
      element: s.elementId, counts_as: s.openingType, area_m2: s.grossAreaM2, u: s.uValue.parsedNumericSi ?? null, shgc: s.shgc.parsedNumericSi ?? null,
    })));
    ctx.report("Openings with nothing in them", building.envelopeAudit(ctx).unfilledOpenings.filter((o) => o.elementId === hole));

    const schedule = mechanical.envelopeSchedule(ctx, { spaceIds: [shop] });
    if (!schedule.ok) throw new Error(schedule.issues.map((i) => i.message).join("; "));
    ctx.report("Glazing in the envelope schedule", schedule.assemblies.filter((r) => r.category === "Window / Glazing").map((r) => ({
      assembly: r.assemblyName, area_m2: r.grossAreaM2, u: r.uValueSi, shgc: r.shgc, from: r.thermalSource, limit: r.codeLimit, verdict: r.compliance,
    })));
    ctx.report("Window-to-wall ratio, %", schedule.overallWwrPct);
    ctx.report("Notes", schedule.issues.map((i) => i.message));
    ctx.label("Storefront in a masonry wall");
  },
});
