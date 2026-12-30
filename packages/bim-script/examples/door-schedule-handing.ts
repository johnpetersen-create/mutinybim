/**
 * Divide a glazed leaf into four panes. Flip its hinge and check that
 * the schedule still shows one glazed door with the same mark.
 * Run on an empty model, or set `showcase` to true for A-103's Door Schedule.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["opening", "view", "wall", "element_type", "organization"] },
  parameters: { showcase: { type: "boolean", label: "Use the Showcase Door Schedule", default: false } },
  run(ctx, { showcase }) {
    const mark = showcase ? "D102" : "DEMO-1";
    let schedule = "Door Schedule";
    if (!showcase) {
      const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
      const walls = building.walls(ctx, { level, points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(14), y: units.ft(0) }],
        thickness: units.in(6), height: units.ft(9) });
      building.door(ctx, { wall: walls.element(1), along: units.ft(6), width: units.in(36), mark, handing: "LHR", glazedLeaf: true,
        glazingDividers: { horizontal: [0.4], vertical: [0.5] } });
      schedule = documents.schedule(ctx, { name: "Door Schedule", classes: ["arch.door"], columns: ["mark",
        { id: "handing", kind: "field", path: "architecture.door_handing", heading: "HANDING" },
        { id: "leaf", kind: "field", path: "architecture.glazed_leaf", heading: "GLAZED LEAF" }], sort: ["mark"] });
      const sheet = documents.sheet(ctx, { number: "A-103", name: "Door schedule demo" });
      documents.place(ctx, sheet, schedule, { x: units.mm(225), y: units.mm(175) });
    }
    const before = documents.scheduleRows(ctx, schedule).rows.find((row) => row.cells.mark === mark);
    if (!before || typeof before.cells.handing !== "string") throw new Error(`Door ${mark} has no handing in ${schedule}.`);
    building.flipDoor(ctx, before.element, "hinge");
    const rows = documents.scheduleRows(ctx, schedule).rows.filter((row) => row.cells.mark === mark);
    const after = rows.find((row) => row.key === before.key);
    if (rows.length !== 1) throw new Error(`Expected one Door Schedule row for ${mark}.`);
    if (!after || after.cells.handing === before.cells.handing) throw new Error(`The schedule did not show the new handing for ${mark}.`);
    if (before.cells.leaf !== true || after.cells.leaf !== true) throw new Error(`Check the glazing for ${mark} in the Door Schedule.`);
    if (showcase) ctx.note({ publicNote: "Demonstrate the revised hinge hand on the synthetic A-103 Door Schedule." });
    ctx.label(`Flip ${mark} and verify the Door Schedule handing`);
    const glazingDividers = building.glazingDividers(ctx, before.element);
    ctx.report("Door handing", { mark, before: before.cells.handing, after: after.cells.handing, glazedLeaf: after.cells.leaf, glazingDividers });
  },
});
