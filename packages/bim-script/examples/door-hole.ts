// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const p = (x: number) => ({ x: units.mm(250_000 + x), y: units.mm(275_000) });
    const wall = building.wall(ctx, { level, from: p(0), to: p(7500), height: units.mm(2700), thickness: units.mm(200) });
    const leaf = { wall, width: units.mm(930), height: units.mm(2100) };
    // A: the hole is the door's own size.
    const own = building.door(ctx, { ...leaf, id: "demo-hole-own", along: units.mm(1500), mark: "D-HOLE-A" });
    // B: a 930 leaf in a 1045 x 2190 frame opening, as an imported file can draw it. The door keeps its size.
    const framed = building.door(ctx, {
      ...leaf, id: "demo-hole-frame", along: units.mm(3750), mark: "D-HOLE-B",
      hole: { start: units.mm(57.5), end: units.mm(57.5), above: units.mm(90) },
    });
    // C: a hole off to one side, set after the door is drawn.
    const side = building.door(ctx, { ...leaf, id: "demo-hole-side", along: units.mm(6000), mark: "D-HOLE-C" });
    building.setOpeningHole(ctx, side, { start: units.mm(20), end: units.mm(180) });
    for (const id of [own, framed, side]) ctx.report(`Hole of ${id}`, building.openingHole(ctx, id));
    // A reach that runs past the wall's end, or into a neighbour's hole, is refused and the script offers no edits.
    ctx.note({ publicNote: "Show doors of one size cutting holes larger than themselves." });
    ctx.label("Cut holes larger than the doors in them");
  },
});
