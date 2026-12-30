/** Preview one instance field (an acoustic rating) for a mixed selection, with a reason for every record left out. */
import { building, defineScript, units } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
const FIELD = "architecture.acoustic_rating";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Review one acoustic rating for selected walls");
    ctx.note({ publicNote: "Preview one field on a mixed selection: eligible, locked, already set, and a level that has no such field." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const wall = (id: string, y: number) => building.wall(ctx, { id, level, from: at(230_000, y), to: at(234_000, y), thickness: units.mm(150), height: units.mm(3000) });
    const eligible = wall("sample-field-eligible", 0);
    const locked = wall("sample-field-locked", 1800);
    const already = wall("sample-field-already", 3600);
    ctx.edit({ type: "set_element_values", elementIds: [already], values: { [FIELD]: "STC 50" } });
    ctx.edit({ type: "create_group", groupId: "sample-field-held", name: "Sample field held" });
    ctx.edit({ type: "assign_elements_to_group", groupId: "sample-field-held", ids: [locked] });
    ctx.edit({ type: "lock_group", groupId: "sample-field-held", locked: true });

    // The level has no acoustic rating, the locked wall can't change, and one wall already has it: each gets its reason.
    const review = building.bulkParameterReview(ctx, { ids: [eligible, locked, already, level], field: FIELD, value: "STC 50" });
    if (!review.ok || review.command?.elementIds.join() !== eligible || review.locked !== 1 || review.unchanged !== 1 || review.incompatible !== 1) {
      throw new Error("The field review should allow only the eligible wall.");
    }
    ctx.report("Acoustic rating, not applied", review);
    // After the person reviews it: if (review.command) ctx.edit(review.command);
  },
});
