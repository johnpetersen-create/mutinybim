// SPDX-License-Identifier: Apache-2.0
/**
 * Try furniture in a room before placing it.
 *
 * Builds a 5 m by 4 m office with a door that opens in and a column. It tries
 * three pieces where they don't fit: a cabinet in the door's swing, a desk
 * through a column and a bookcase through a wall. Then it moves them, checks
 * again, and places only the pieces that are clear. Sheet A-1155 lists the
 * room with a live block, checked again each time the sheet draws.
 *
 * Run: npm run example -- room-layout
 */
import { building, defineScript, documents, units, type RoomLayoutPieceSpec, type RoomLayoutResult } from "@permitzip/bim-script";

const { mm } = units;
// Clear of anything else in the model.
const X = 700_000, Y = 300_000;
const at = (x: number, y: number) => ({ x: mm(X + x), y: mm(Y + y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
const piece = (label: string, x: number, y: number, width: number, depth: number, height: number): RoomLayoutPieceSpec =>
  ({ label, at: at(x, y), width: mm(width), depth: mm(depth), height: mm(height) });
const brief = (r: RoomLayoutResult) => r.pieces.map((p) => ({ piece: p.label, status: p.status, runsInto: p.clashes.map((c) => c.label) }));

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Try furniture in an office, then place the pieces that fit." });
    const level = building.level(ctx, { name: "Room layout sample", elevation: mm(0) });
    const walls = building.walls(ctx, { level, points: rect(0, 0, 5200, 4200), closed: true, thickness: mm(200), height: mm(2700) });
    building.door(ctx, { wall: walls.element(1), along: mm(1000), width: mm(900), height: mm(2100), mark: "D-1", swing: "inward" });
    building.column(ctx, { level, at: at(3600, 2100), width: mm(300), depth: mm(300), height: mm(2700), mark: "C-1" });
    building.space(ctx, { level, number: "LAY-1", name: "Office", outline: rect(100, 100, 5100, 4100), use: "office_space" });

    const first = [piece("Cabinet", 1000, 600, 900, 450, 1200), piece("Desk", 3600, 2400, 1600, 800, 740), piece("Bookcase", 5000, 3000, 300, 1200, 1800)];
    const tried = building.checkLayout(ctx, { space: "LAY-1", pieces: first });
    ctx.report("First try", brief(tried));

    const second = [piece("Cabinet", 550, 3000, 450, 900, 1200), piece("Desk", 3000, 3600, 1600, 800, 740), piece("Bookcase", 4950, 3000, 300, 1200, 1800)];
    const moved = building.checkLayout(ctx, { space: "LAY-1", pieces: second });
    ctx.report("After moving them", brief(moved));

    const clear = new Set(moved.pieces.filter((p) => p.status === "clear").map((p) => p.label));
    for (const p of second) if (clear.has(p.label)) building.furniture(ctx, { level, ...p });

    const placed = building.checkLayout(ctx, { space: "LAY-1" });
    ctx.report("Placed", brief(placed));
    const plan = documents.planView(ctx, { level, name: "Office layout", scale: 50, discipline: "architecture", crop: { from: at(-300, -300), to: at(5500, 4500) } });
    const sheet = documents.sheet(ctx, { number: "A-1155", name: "ROOM LAYOUT", discipline: "architecture" });
    documents.place(ctx, sheet, plan, { x: mm(90), y: mm(110) });
    documents.placeCalcBlock(ctx, sheet, "architecture.room_layout", { x: mm(182), y: mm(20) }, { title: "ROOM LAYOUT", options: { spaceId: placed.space } });
  },
});
