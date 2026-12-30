/**
 * A generic high-lift sectional door with a supply duct between the overhead
 * tracks. Its 2860 mm length clears each rail by 70 mm and intrudes 200 mm into the
 * headroom zone. The clearances are synthetic planning values, not manufacturer data.
 *
 * Run it with `npm run example -- sectional-door`.
 */
import { building, checks, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "element_type", "duct_segment", "run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { id: "dock-level", name: "Dock Level", elevation: units.mm(0) });
    const wall = building.wall(ctx, {
      id: "dock-wall",
      level,
      thickness: units.mm(200),
      height: units.mm(5000),
      from: { x: units.mm(200000), y: units.mm(100000) },
      to: { x: units.mm(212000), y: units.mm(100000) },
    });
    const door = building.sectionalDoor(ctx, {
      id: "dock-door-high-lift",
      wall,
      along: units.mm(6000),
      width: units.mm(3000),
      height: units.mm(2400),
      mark: "OH-1",
      trackRadiusIn: 15,
      liftType: "high_lift",
      highLift: units.mm(457),
      sections: 6,
      operator: "jackshaft",
      operatorSide: "right",
    });
    // The inside face is the left side of the wall from start to end.
    const manual = building.sectionalDoor(ctx, {
      id: "dock-door-vertical", wall, along: units.mm(2000), side: 1,
      width: units.mm(2400), height: units.mm(2100), sections: 5, mark: "OH-3",
      liftType: "vertical_lift", trackSize: units.in(3), operator: "manual",
    });
    ctx.report("Manual vertical lift", manual);
    const duct = routes.rect(units.mm(600), units.mm(400));
    routes.along(ctx, {
      id: "duct-overhead-door",
      level,
      domain: "duct",
      size: duct,
      system: { id: "supply", kind: "supply_air", name: "Supply air" },
      height: units.mm(3289),
      insulation: null,
      points: [
        { x: units.mm(204570), y: units.mm(101000) },
        { x: units.mm(207430), y: units.mm(101000) },
      ],
    });
    ctx.report("High-lift headroom check", checks.clashReport(ctx, { ids: [door], types: ["clearance"], scope: "touched", detail: "full" }));
    ctx.note({ publicNote: `Sectional door ${door} carries fixed high-lift clearance zones for lint review.` });
    ctx.label("High-lift and manual vertical-lift doors");
  },
});
