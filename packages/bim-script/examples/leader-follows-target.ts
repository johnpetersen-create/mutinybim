/**
 * Note leaders that follow what they point at. Three small details in different trades, each with a note whose leader
 * follows an element's named point (`drafting.follow`), instead of a coordinate that goes stale when the geometry changes.
 *
 * - A structural slab edge, split in two: the leader keeps following the end it was drawn to, now on the second piece.
 * - A mechanical duct stub, moved: the leader follows it.
 * - An architectural sill whose note is detached on purpose, so it stays where it points and follows nothing.
 *
 * `drafting.anchorState` reads whether a reference resolves; `drafting.check` reports any leader whose target is gone
 * (such a sheet can't be printed or issued until it is repaired, detached or deleted).
 */
import { defineScript, units, drafting } from "@permitzip/bim-script";

const inch = units.in;
const pt = (x: number, y: number) => ({ x: inch(x), y: inch(y) });

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const structural = drafting.view(ctx, { name: "FOLLOW — STRUCTURAL SPLIT", scale: 16, discipline: "structure" });
    const edge = drafting.line(ctx, { view: structural, from: pt(0, 0), to: pt(36, 0), lineStyle: "wide" });
    drafting.note(ctx, { view: structural, at: pt(40, 6), text: "SLAB EDGE", width: inch(1.4), leaders: [{ to: drafting.follow(ctx, edge, "end") }] });
    drafting.modify(ctx, { view: structural, items: [edge], op: { op: "split", at: pt(12, 0) } });
    drafting.fitCrop(ctx, structural);

    const mechanical = drafting.view(ctx, { name: "FOLLOW — MECHANICAL MOVE", scale: 16, discipline: "mechanical" });
    const stub = drafting.line(ctx, { view: mechanical, from: pt(0, 0), to: pt(20, 0), lineStyle: "wide" });
    drafting.note(ctx, { view: mechanical, at: pt(30, 6), text: "DUCT STUB", width: inch(1.4), leaders: [{ to: drafting.follow(ctx, stub, "end") }] });
    drafting.modify(ctx, { view: mechanical, items: [stub], op: { op: "move", dx: inch(0), dy: inch(4) } });
    drafting.fitCrop(ctx, mechanical);

    const architectural = drafting.view(ctx, { name: "FOLLOW — ARCHITECTURAL DETACH", scale: 16, discipline: "architecture" });
    const sill = drafting.line(ctx, { view: architectural, from: pt(0, 0), to: pt(24, 0), lineStyle: "wide" });
    const sillNote = drafting.note(ctx, { view: architectural, at: pt(30, 6), text: "SILL", width: inch(1.0), leaders: [{ to: drafting.follow(ctx, sill, "mid") }] });
    drafting.detachReferences(ctx, { view: architectural, items: [sillNote] });
    drafting.fitCrop(ctx, architectural);

    for (const [label, view, target] of [["structural", structural, edge], ["mechanical", mechanical, stub], ["architectural", architectural, sill]] as const) {
      const check = drafting.check(ctx, view);
      ctx.report(`Leader reference: ${label}`, { state: drafting.anchorState(ctx, view, target, "end").state, unresolved: check.unresolvedNoteLeaders ?? [], clean: check.clean });
    }
  },
});
