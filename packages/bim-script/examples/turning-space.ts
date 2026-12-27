/**
 * The largest circle that fits in a room, clear of what stands in it. The 1,500 mm circle and the band of heights
 * are sample inputs: use the ones your project calls for. This checks a layout against your number. It isn't an
 * accessibility check.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const mm = units.mm;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    // Keep the sample separate from other rooms and unread objects on their levels.
    const level = building.level(ctx, { name: "Turning study", elevation: units.m(100) });
    ctx.note({ publicNote: "Build a sample meeting room to compare turning space before and after adding a table and column." });
    // 4 m by 3 m inside the walls.
    building.walls(ctx, { level, points: [at(-100, -100), at(4100, -100), at(4100, 3100), at(-100, 3100)], closed: true, thickness: mm(200), height: mm(2700) });
    const space = building.spaceInWalls(ctx, { level, inside: at(500, 500), number: "TS-101", name: "Meeting room" });
    const band = { bottom: mm(50), top: mm(2000) };

    ctx.report("Empty, 1,500 mm", building.turningSpace(ctx, { space, diameter: mm(1500), band }));
    building.furniture(ctx, { id: "turning-table", level, at: at(2600, 1900), width: mm(1600), depth: mm(800), height: mm(740), label: "Table" });
    building.column(ctx, { id: "turning-column", level, at: at(300, 300), width: mm(300), depth: mm(300), height: mm(2700) });
    ctx.report("Table and column, 1,500 mm", building.turningSpace(ctx, { space, diameter: mm(1500), band }));
    ctx.report("Table and column, 2,000 mm", building.turningSpace(ctx, { space, diameter: mm(2000), band }));
  },
});
