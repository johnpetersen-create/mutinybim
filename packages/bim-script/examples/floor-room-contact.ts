// SPDX-License-Identifier: Apache-2.0
// Which rooms stand on a slab: plan overlap on the slab's level, or modeled floor contact on any level.
// A mezzanine deck hosted on the ground level 2.7 m up, the workshop under it and the mezzanine office on it,
// read in both modes. Set showcase to true to read the saved Level 2 slab on G-468 with a Level 1 space below.
import { building, defineScript, units } from "@permitzip/bim-script";

const rect = (x0: number, x1: number, y0: number, y1: number) =>
  ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as const).map(([x, y]) => ({ x: units.mm(x), y: units.mm(y) }));

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { showcase: { type: "boolean", label: "Read the Showcase Level 2 slab without edits", default: false } },
  run(ctx, { showcase }) {
    ctx.label("Compare plan coverage with modeled floor contact");
    if (showcase) {
      const rooms = ["sp-201", "sp-202", "sp-203", "sp-204", "sp-103"];
      ctx.report("Plan: Level 2 spaces on the Level 2 slab", building.floorRoomCoverage(ctx, "slab-l2-main", rooms));
      ctx.report("Contact: floors at the slab top", building.floorRoomCoverage(ctx, "slab-l2-main", rooms, "horizontal_contact"));
      return;
    }
    ctx.note({ publicNote: "Build a mezzanine deck over a workshop, then read which rooms stand on it in plan and contact modes." });
    const ground = building.level(ctx, { name: "Ground", elevation: units.mm(0) });
    const mezzanine = building.level(ctx, { name: "Mezzanine", elevation: units.mm(2700) });
    // The deck is hosted on the ground level, its top 2.7 m up: at the mezzanine floor. 30 m².
    const deck = building.floor(ctx, { level: ground, thickness: units.mm(200), points: rect(0, 6000, 0, 5000), baseOffset: units.mm(2700) });
    const workshop = building.room(ctx, { level: ground, name: "Workshop", number: "101", outline: rect(0, 10000, 0, 8000) });
    const office = building.room(ctx, { level: mezzanine, name: "Mezzanine office", number: "M01", outline: rect(0, 4000, 0, 5000) });
    const store = building.room(ctx, { level: mezzanine, name: "Mezzanine store", number: "M02", outline: rect(4000, 6000, 0, 2000) });
    // Plan mode reads the deck's level: the workshop under it claims all 30 m², the mezzanine rooms are on another level.
    ctx.report("Plan mode", building.floorRoomCoverage(ctx, deck, [workshop, office, store]));
    // Contact mode reads the deck's top: the office and store claim 24 m², the workshop floor is 2700 mm below.
    ctx.report("Contact mode", building.floorRoomCoverage(ctx, deck, [workshop, office, store], { mode: "horizontal_contact" }));
    // Contact mode also reads a planar sloped slab: a room matching the ramp's slope counts, while a flat room is excluded with vertical_separation.
    const ramp = building.floor(ctx, { level: ground, thickness: units.mm(200), points: rect(15000, 25000, 0, 5000), slope: { directionDeg: 0, pitch: 0.05 } });
    const rampRoom = building.room(ctx, { level: ground, name: "Ramp bay", number: "102", outline: rect(15000, 21000, 0, 5000) });
    ctx.edit({ type: "set_element_placement", elementId: rampRoom, placement: {
      kind: "area", levelId: ground, outline: [{ x: 15000, y: 0 }, { x: 21000, y: 0 }, { x: 21000, y: 5000 }, { x: 15000, y: 5000 }],
      offsetMm: 0, vertical: "bottom", slope: { directionDeg: 0, rise: 0.05 },
    } });
    const flatOnRamp = building.room(ctx, { level: ground, name: "Flat landing", number: "103", outline: rect(15000, 25000, 0, 5000) });
    ctx.report("Sloped contact mode", building.floorRoomCoverage(ctx, ramp, [rampRoom, flatOnRamp], { mode: "horizontal_contact" }));
  },
});
