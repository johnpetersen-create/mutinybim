/** On disposable Showcase, move the print room's west wall and compare door D106 on A-101 before and after. */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const wall = ctx.model.find("w-l1-print-w");
    const door = ctx.model.find("d-106");
    if (wall?.kind !== "wall" || door?.kind !== "opening") {
      ctx.report("Move", "Open Showcase with the print room and its door D106.");
      return;
    }
    ctx.note({ publicNote: "Widen the print room to the west and confirm its door stays in place." });
    // The south wall's start follows the corner, so the door is measured from there again.
    building.moveWall(ctx, wall.id, { x: units.mm(-150), y: units.mm(0) });
    const next = ctx.model.find(door.id);
    if (next?.kind !== "opening" || next.position.x !== door.position.x || next.position.y !== door.position.y) {
      throw Error("D106 did not stay in place in the print room's south wall.");
    }
    ctx.report("D106 on A-101", {
      fromCornerMm: [door.offset, next.offset],
      positionsMm: [door.position, next.position],
    });
    ctx.label("Widen the print room 150 mm while keeping D106 in place");
  },
});
