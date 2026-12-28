/**
 * Annotation conflict audit: draws three small details in different trades, each with an annotation fault on purpose,
 * then asks `drafting.annotationConflicts` where they collide. Nothing is moved or corrected; the script reports.
 *
 * - A structural detail whose two callout leaders cross.
 * - A mechanical detail whose notes overlap.
 * - An architectural detail with a clean layout, to show the audit stays quiet when nothing collides.
 */
import { defineScript, units, drafting } from "@permitzip/bim-script";

const inch = units.in;
const pt = (x: number, y: number) => ({ x: inch(x), y: inch(y) });
const frame = (ctx: Parameters<typeof drafting.rect>[0], view: string) =>
  drafting.rect(ctx, { view, at: pt(0, 0), width: inch(36), height: inch(18), lineStyle: "wide" });
const note = (ctx: Parameters<typeof drafting.note>[0], view: string, at: [number, number], text: string, to?: [number, number]) =>
  drafting.note(ctx, { view, at: pt(...at), text, width: inch(1.2), ...(to ? { leaders: [{ to: pt(...to) }] } : {}) });

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const structural = drafting.view(ctx, { name: "AUDIT — STRUCTURAL LEADERS", scale: 16, discipline: "structure" });
    frame(ctx, structural);
    note(ctx, structural, [40, 2], "UPPER NOTE", [30, 16]);
    note(ctx, structural, [40, 14], "LOWER NOTE", [30, 2]);
    drafting.fitCrop(ctx, structural);

    const mechanical = drafting.view(ctx, { name: "AUDIT — MECHANICAL NOTES", scale: 8, discipline: "mechanical" });
    frame(ctx, mechanical);
    note(ctx, mechanical, [0, 24], "SUPPLY DUCT");
    note(ctx, mechanical, [2, 24], "RETURN DUCT");
    drafting.fitCrop(ctx, mechanical);

    const architectural = drafting.view(ctx, { name: "AUDIT — ARCHITECTURAL CLEAN", scale: 16, discipline: "architecture" });
    frame(ctx, architectural);
    note(ctx, architectural, [40, 2], "WALL FINISH", [30, 4]);
    note(ctx, architectural, [40, 10], "BASE", [30, 12]);
    drafting.fitCrop(ctx, architectural);

    for (const [label, view] of [["structural", structural], ["mechanical", mechanical], ["architectural", architectural]] as const) {
      const found = drafting.annotationConflicts(ctx, view);
      ctx.report(`Annotation conflicts: ${label}`, {
        clean: found.clean,
        counts: found.counts,
        conflicts: found.conflicts.map((c) => ({ type: c.type, kind: c.kind, severity: c.severity, exactness: c.exactness, items: c.itemIds })),
        unsupported: found.unsupported.map((u) => u.class),
      });
    }
  },
});
