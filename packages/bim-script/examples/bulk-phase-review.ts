/** Preview Built in and Demolished in for a mixed selection, one field at a time, with a reason for every record left out. */
import { building, defineScript, units } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Review Built in and Demolished in for selected walls");
    ctx.note({ publicNote: "Preview phase changes on a mixed selection: eligible, locked, already set, out of phase order, and a level that has no phase." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const wall = (id: string, y: number) => building.wall(ctx, { id, level, from: at(220_000, y), to: at(224_000, y), thickness: units.mm(150), height: units.mm(3000) });
    const eligible = wall("sample-phase-eligible", 0);
    const locked = wall("sample-phase-locked", 1800);
    const already = wall("sample-phase-already", 3600);
    ctx.edit({ type: "create_phase", phaseId: "sample-phase-clearing", name: "Sample clearing", after: "phase-existing" });
    ctx.edit({ type: "create_group", groupId: "sample-phase-held", name: "Sample phase held" });
    ctx.edit({ type: "assign_elements_to_group", groupId: "sample-phase-held", ids: [locked] });
    ctx.edit({ type: "set_element_phases", ids: [eligible, locked], phaseCreated: "phase-existing" });
    ctx.edit({ type: "set_element_phases", ids: [already], phaseCreated: "sample-phase-clearing" });
    ctx.edit({ type: "lock_group", groupId: "sample-phase-held", locked: true });
    const ids = [eligible, locked, already, level];

    // Built in: the wall already in the phase and the level are left out, each with its reason.
    const built = building.creationPhaseReview(ctx, { ids, phase: "sample-phase-clearing" });
    if (!built.ok || built.command?.ids.join() !== eligible || built.locked !== 1 || built.unchanged !== 1 || built.unavailable !== 1) {
      throw new Error("The Built in review should allow only the eligible wall.");
    }
    ctx.report("Built in, not applied", built);

    // Demolished in "Existing": the wall built later can't be demolished before it exists.
    const demolished = building.demolitionPhaseReview(ctx, { ids, phase: "phase-existing" });
    if (!demolished.ok || demolished.command?.ids.join() !== eligible || demolished.phaseOrder !== 1 || demolished.locked !== 1) {
      throw new Error("The Demolished in review should leave out the locked wall and the wall built in a later phase.");
    }
    ctx.report("Demolished in, not applied", demolished);
    // After the person reviews it: if (built.command) ctx.edit(built.command);
  },
});
