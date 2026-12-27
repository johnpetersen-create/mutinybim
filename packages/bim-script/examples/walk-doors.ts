import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["opening", "wall", "element_type"] },
  parameters: {},
  run(ctx) {
    // In Showcase, open 3D Walkthrough — D101 and press E to try the pair.
    const entry = ctx.model.find("d-101");
    if (entry?.kind === "opening" && entry.mark === "D101") {
      ctx.report("D101", building.doorTravel(ctx, entry.id));
      return;
    }
    const level = building.level(ctx, { name: "Entry", elevation: units.mm(0) });
    const wall = building.wall(ctx, {
      level, from: { x: units.m(0), y: units.m(0) }, to: { x: units.m(6), y: units.m(0) },
      thickness: units.mm(200), height: units.m(3),
    });
    const id = building.door(ctx, { wall, along: units.m(3), width: units.mm(1800), operation: "DOUBLE_DOOR_SINGLE_SWING", side: -1 });
    ctx.report("Entry pair", building.doorTravel(ctx, id));
  },
});
