// SPDX-License-Identifier: Apache-2.0
// Run with npm run example -- room-height
import { building, defineScript, ifc, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Give the new office the same clear height as the mezzanine office on G-916." });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.m(0) });
    const at = (x: number, y: number) => ({ x: units.m(-300 + x), y: units.m(328 + y) });
    const outline = [at(0, 0), at(4, 0), at(4, 3), at(0, 3)];
    const height = units.m(2.7);
    const room = building.room(ctx, { level, number: "EX-101", name: "Office", outline, height });
    ctx.report("Room body for IFC export", ifc.roomBody(ctx, room));
    ctx.label("Draw a 2.7 m high office");
  },
});
