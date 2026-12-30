// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- host-review
 * Hangs two boxes on a wall and stands one on a slab, checks them, then edits the wall and the slab and checks again.
 * The review only reads. It says what an edit left behind, and you choose the fix.
 */
import { building, defineScript, equipment, units } from "@permitzip/bim-script";

const box = (typeName: string, hosting?: "wall_face") => ({
  familyName: "Sample box", typeName, category: "generic" as const, ...(hosting ? { hosting } : {}),
  typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], connectors: [],
  geometry: [{ kind: "box" as const, center: [0, hosting ? 100 : 0, 100] as [number, number, number], size: [300, 200, 200] as [number, number, number] }],
  symbol: [{ kind: "rect" as const, center: [0, hosting ? 100 : 0] as [number, number], size: [300, 200] as [number, number] }],
  source: { kind: "script" as const },
});

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const { mm, m } = units;
    ctx.note({ publicNote: "Mount three sample boxes, edit what they are on, and list the ones left behind." });
    const level = building.level(ctx, { name: "Host review level", elevation: m(100) });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "host-review.wall", definition: box("On a wall", "wall_face") }, { typeId: "host-review.floor", definition: box("On a slab") }] });
    const wall = building.wall(ctx, { level, from: { x: m(0), y: m(0) }, to: { x: m(6), y: m(0) }, thickness: mm(150), height: m(3) });
    const area = (east: number) => [{ x: 0, y: 1000 }, { x: east, y: 1000 }, { x: east, y: 5000 }, { x: 0, y: 5000 }];
    const slab = ctx.id("slab");
    ctx.edit({ type: "create_element", elementId: slab, kind: "slab", levelId: level, placement: { kind: "area", outline: area(6000) }, size: { thicknessMm: 150 } });
    const hang = (mark: string, along: number) => equipment.place(ctx, { level, type: "host-review.wall", onWall: { wall, along: mm(along), side: 1 }, height: mm(1200), mark }).id;
    hang("B-1", 2000);
    hang("B-2", 5500);
    const floor = equipment.place(ctx, { level, type: "host-review.floor", at: { x: m(5), y: m(3) }, mark: "B-3" }).id;
    ctx.edit({ type: "set_part_host", ids: [floor], host: { kind: "slab", elementId: slab } });
    const tell = (title: string) => {
      const review = building.hostReview(ctx);
      ctx.report(title, { counts: review.counts, items: review.items.map(({ mark, status, reason, byMm }) => ({ mark, status, reason, byMm })) });
    };
    tell("As mounted");

    building.door(ctx, { wall, along: m(2), width: mm(900), height: mm(2100) });
    ctx.edit({ type: "set_element_placement", elementId: wall, placement: { kind: "line", levelId: level, start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" } });
    ctx.edit({ type: "set_element_placement", elementId: slab, placement: { kind: "area", levelId: level, outline: area(3000), offsetMm: 0, vertical: "top" } });
    tell("After a door, a shorter wall and a smaller slab");
    ctx.label("Find mounts left behind");
  },
});
