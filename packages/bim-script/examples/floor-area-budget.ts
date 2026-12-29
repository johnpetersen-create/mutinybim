// SPDX-License-Identifier: Apache-2.0
// A stated area budget for a slab: a target area for each room and a reserve, set against the slab's net plan area.
// One 80 m² floor with an office and a store, read with a budget that fits, one that needs too much and one with a
// room left without a target. Set showcase to true to read the saved Level 2 terrace slab on G-472 instead.
import { building, defineScript, units } from "@permitzip/bim-script";

const rect = (x0: number, x1: number, y0: number, y1: number) =>
  ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as const).map(([x, y]) => ({ x: units.mm(x), y: units.mm(y) }));
const m2 = (v: number) => units.of("area", v, "m2");
const ft2 = (v: number) => units.of("area", v, "ft2");

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { showcase: { type: "boolean", label: "Read the Showcase Level 2 terrace without edits", default: false } },
  run(ctx, { showcase }) {
    ctx.label("Check a slab against target room areas and a reserve");
    if (showcase) {
      // The balcony terrace (204) against a 78 ft² target, with 4 ft² held in reserve.
      const budget = { targets: [{ roomId: "sp-204", area: ft2(78) }], reserve: ft2(4) };
      ctx.report("Level 2 terrace budget", building.floorRoomCoverage(ctx, "slab-l2-terrace", ["sp-204"], { budget }));
      return;
    }
    ctx.note({ publicNote: "Build an 80 m² floor with two rooms, then read it against three area budgets." });
    const level = building.level(ctx, { name: "Ground", elevation: units.mm(0) });
    const floor = building.floor(ctx, { level, thickness: units.mm(200), points: rect(0, 10000, 0, 8000) });
    const office = building.room(ctx, { level, name: "Office", number: "101", outline: rect(0, 6000, 0, 8000) }); // 48 m²
    const store = building.room(ctx, { level, name: "Store", number: "102", outline: rect(6000, 10000, 0, 5000) }); // 20 m²
    const rooms = [office, store];
    // 45 + 22 + 8 reserve = 75 m² of 80: within, 5 m² unprogrammed. The office is 3 m² over its target, the store 2 m² under.
    ctx.report("Within", building.floorRoomCoverage(ctx, floor, rooms, { budget: { targets: [{ roomId: office, area: m2(45) }, { roomId: store, area: m2(22) }], reserve: m2(8) } }));
    // 55 + 22 + 8 = 85 m²: more than the floor has.
    ctx.report("Over allocated", building.floorRoomCoverage(ctx, floor, rooms, { budget: { targets: [{ roomId: office, area: m2(55) }, { roomId: store, area: m2(22) }], reserve: m2(8) } }));
    // The store has no target, so the balance is not known.
    ctx.report("Underdetermined", building.floorRoomCoverage(ctx, floor, rooms, { budget: { targets: [{ roomId: office, area: m2(45) }] } }));
  },
});
