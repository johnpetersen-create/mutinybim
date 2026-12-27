/** Synthetic coordination plan. Run with npm run example -- spot-elevation. */
import { building, defineScript, documents, equipment, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part_type"] },
  parameters: {},
  run(ctx) {
    const { ft } = units;
    const level = building.level(ctx, { name: "Spot datum sample", elevation: ft(14) });
    const view = documents.planView(ctx, { name: "Project elevations", level, scale: 48 });
    const duct = routes.along(ctx, { domain: "duct", level, system: { id: ctx.id("supply"), kind: "supply_air", name: "Spot sample" },
      size: routes.rect(ft(1), ft(1)), height: ft(8), points: [{ x: ft(0), y: ft(0) }, { x: ft(20), y: ft(0) }] });
    const part = equipment.place(ctx, { type: "builtin:supply-diffuser-24@1", level, at: { x: ft(10), y: ft(10) }, height: ft(8) });
    ctx.report("Duct midpoint", documents.spotElevation(ctx, { elementId: duct.segment(1), label: { view, head: { x: ft(15), y: ft(3) } } }));
    ctx.report("Part insertion", documents.spotElevation(ctx, { elementId: part.id, label: { view, head: { x: ft(15), y: ft(13) } } }));
    ctx.note({ publicNote: "Synthetic spot labels share project zero. Both elements sit 8 ft above the sample floor." });
  },
});
