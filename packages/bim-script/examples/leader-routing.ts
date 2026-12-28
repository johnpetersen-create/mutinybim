/**
 * Note leaders routed automatically. Three small details in different trades, each note's leader following a line's
 * named point (`drafting.follow`) with `route: "auto"`, so its path is chosen when the view draws:
 *
 * - An architectural sill whose straight leader would run through another note: the route bends around it.
 * - A mechanical duct that is raised after its note is drawn: the leader follows the duct and is routed again.
 * - A structural footing whose note sits beyond a full-height dimension: no path gets past it. The route is reported
 *   unresolved and the least bad path is drawn; nothing stops the sheet from printing.
 *
 * `drafting.leaderRoutes` reads each route's status, bends and issues. `drafting.leaderRouting` turns routing off again
 * for a note, which keeps its tip and what it follows.
 */
import { defineScript, units, drafting } from "@permitzip/bim-script";

const inch = units.in;
const pt = (x: number, y: number) => ({ x: inch(x), y: inch(y) });

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const architectural = drafting.view(ctx, { name: "ROUTE — ARCHITECTURAL SILL", scale: 16, discipline: "architecture" });
    drafting.line(ctx, { view: architectural, from: pt(0, -6), to: pt(0, 40), lineStyle: "wide" });
    const sill = drafting.line(ctx, { view: architectural, from: pt(0, 0), to: pt(8, 0), lineStyle: "wide" });
    drafting.note(ctx, { view: architectural, at: pt(14, 8), text: "SEALANT AND BACKER ROD", width: inch(1.4), leaders: [{ to: pt(0, 16), elbow: pt(10, 7) }] });
    const sillNote = drafting.note(ctx, { view: architectural, at: pt(36, 8), text: "SILL PAN FLASHING", width: inch(1.3), leaders: [{ to: drafting.follow(ctx, sill, "end"), route: "auto" }] });
    drafting.fitCrop(ctx, architectural);

    const mechanical = drafting.view(ctx, { name: "ROUTE — MECHANICAL DUCT RAISED", scale: 16, discipline: "mechanical" });
    const duct = drafting.line(ctx, { view: mechanical, from: pt(0, 0), to: pt(40, 0), lineStyle: "wide" });
    drafting.note(ctx, { view: mechanical, at: pt(50, 20), text: "SUPPLY DUCT", width: inch(1.1), leaders: [{ to: drafting.follow(ctx, duct, "end"), route: "auto" }] });
    drafting.modify(ctx, { view: mechanical, items: [duct], op: { op: "move", dx: inch(0), dy: inch(10) } });
    drafting.fitCrop(ctx, mechanical);

    const structural = drafting.view(ctx, { name: "ROUTE — STRUCTURAL FOOTING", scale: 16, discipline: "structure" });
    const top = drafting.line(ctx, { view: structural, from: pt(-30, 0), to: pt(30, 0), lineStyle: "wide" });
    drafting.dimension(ctx, { view: structural, from: pt(38, -54), to: pt(38, 54) });
    drafting.note(ctx, { view: structural, at: pt(50, 16), text: "T.O. FOOTING", width: inch(1.0), leaders: [{ to: drafting.follow(ctx, top, "end"), route: "auto" }] });
    drafting.fitCrop(ctx, structural);

    for (const [label, view] of [["architectural", architectural], ["mechanical", mechanical], ["structural", structural]] as const) {
      for (const r of drafting.leaderRoutes(ctx, view)) ctx.report(`Route: ${label}`, { status: r.status, bends: r.bends, lengthMm: r.lengthMm, target: r.target, issues: r.issues.map((i) => i.kind) });
    }
    // Back to a leader placed by hand: the tip and the reference stay.
    drafting.leaderRouting(ctx, { view: architectural, note: sillNote, route: "manual" });
    ctx.report("Placed by hand again", { routed: drafting.leaderRoutes(ctx, architectural).length });
  },
});
