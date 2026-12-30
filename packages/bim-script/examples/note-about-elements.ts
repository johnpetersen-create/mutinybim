// SPDX-License-Identifier: Apache-2.0
/**
 * Name the elements a text note speaks for, and catch when one is deleted.
 *
 * One plain plan note often speaks for several elements without drawing leaders
 * to each of them: "(3) DUPLEX, 44 IN. TO CENTER" beside three receptacles.
 * Passing `about` to `drafting.note` stores those IDs on the note without
 * drawing anything extra. Deleting a receptacle never waits for the note, and
 * `checks.validate` (`note-about-missing-element`) warns that the note still
 * names a deleted element.
 */
import { building, checks, defineScript, documents, drafting, equipment, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Name three synthetic duplex receptacles on one plain text note and verify missing-element warning." },
  reads: { levels: true, kinds: ["wall", "part", "view", "sheet", "drawing_item"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    building.walls(ctx, {
      level,
      points: [
        { x: ft(0), y: ft(0) },
        { x: ft(18), y: ft(0) },
        { x: ft(18), y: ft(12) },
        { x: ft(0), y: ft(12) },
      ],
      closed: true,
      height: ft(10),
      thickness: inch(6),
    });

    const plan = documents.planView(ctx, { name: "Power Plan", level, scale: 48 });

    // Synthetic layout of three duplex receptacles along the south wall.
    const r1 = equipment.place(ctx, { level, type: "builtin:duplex-receptacle@1", at: { x: ft(4), y: inch(6) }, height: inch(44), mark: "R-1" });
    const r2 = equipment.place(ctx, { level, type: "builtin:duplex-receptacle@1", at: { x: ft(9), y: inch(6) }, height: inch(44), mark: "R-2" });
    const r3 = equipment.place(ctx, { level, type: "builtin:duplex-receptacle@1", at: { x: ft(14), y: inch(6) }, height: inch(44), mark: "R-3" });

    // Record the three elements the note speaks for; draws nothing extra.
    const noteId = drafting.note(ctx, {
      view: plan,
      at: { x: ft(6), y: ft(3) },
      width: inch(2.4),
      text: "(3) DUPLEX, 44 IN. TO CENTER",
      about: [r1.id, r2.id, r3.id],
    });

    const beforeDelete = checks.clashReport(ctx, { scope: "all", onlyRules: ["note-about-missing-element"], detail: "compact" });

    // Deleting an element never waits for a note; the documents check flags the stale note.
    ctx.edit({ type: "delete_elements", ids: [r2.id], policy: "refuse" });
    const afterDelete = checks.clashReport(ctx, { scope: "all", onlyRules: ["note-about-missing-element"], detail: "compact" });

    // Update the note's text and `about` list to match the remaining two receptacles.
    drafting.editNote(ctx, {
      note: noteId,
      text: "(2) DUPLEX, 44 IN. TO CENTER",
      about: [r1.id, r3.id],
    });
    const afterFix = checks.clashReport(ctx, { scope: "all", onlyRules: ["note-about-missing-element"], detail: "compact" });

    ctx.report("Text note about elements", {
      noteId,
      receptacles: [r1.id, r2.id, r3.id],
      warningsBeforeDelete: (beforeDelete.findings ?? []).length,
      warningsAfterDelete: (afterDelete.findings ?? []).map((f) => f.message),
      warningsAfterFix: (afterFix.findings ?? []).length,
    });
    ctx.label("Attach elements to text note and catch deleted target");
  },
});
