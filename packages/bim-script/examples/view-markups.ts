/**
 * Review markups directly on a 2D model view (floor plan, enlarged plan, section, elevation, or detail)
 * without needing to place the view on a sheet first.
 */
import { building, defineScript, markups, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Review markups on a floor plan view");
    ctx.note({ publicNote: "Draw review markups directly on a floor plan view, list them in model coordinates, yellow-line one addressed, and queue a view image with markups overlaid." });

    building.level(ctx, { name: "Review L1", elevation: units.ft(0) });
    const plan = ctx.id("plan");
    ctx.edit({
      type: "create_view",
      viewId: plan,
      name: "Review L1 Plan",
      viewType: "floor_plan",
      props: { level: "Review L1", scale: 48 },
    });

    const circleId = markups.addOnView(ctx, plan, {
      id: "view-mk-circle",
      points: [
        { x: units.ft(6), y: units.ft(4) },
        { x: units.ft(10), y: units.ft(4) },
        { x: units.ft(10), y: units.ft(8) },
        { x: units.ft(6), y: units.ft(8) },
      ],
      smartShape: "rect",
      color: "#dc2626",
      note: "Verify equipment clearance before placing on sheet",
    });
    const hlId = markups.addOnView(ctx, plan, {
      id: "view-mk-highlight",
      tool: "highlighter",
      color: "#facc15",
      widthMm: 9,
      points: [
        { x: units.ft(2), y: units.ft(12) },
        { x: units.ft(14), y: units.ft(12) },
      ],
      note: "Confirm corridor width",
    });

    markups.markAddressed(ctx, [hlId], { note: "Corridor width verified at 6 ft clear." });

    ctx.report("Marked views", markups.viewsWithMarkups(ctx, { status: "all" }));
    ctx.report("View markups", markups.listView(ctx, plan));
    markups.renderView(ctx, plan, {
      focusMarkupIds: [circleId, hlId],
      label: "Review L1 Plan — model-view markups",
    });
  },
});
