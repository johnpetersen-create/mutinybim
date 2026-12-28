/**
 * Two fire compartments over three rooms, and what their walls and doors still need, before and after a door is rated.
 *
 * You say which room goes in which compartment, and the hours to compare with. Neither is guessed. The report reads
 * the ratings on the walls and doors as they are modeled. It knows no code, and says so on the sheet.
 *
 * Run it: `npm run example -- fire-compartments`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const { mm, ft } = units;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "A-1146", maxLength: 20 },
    wallHours: { type: "number", label: "Hours the walls must have, from your code analysis", default: 1 },
    doorHours: { type: "number", label: "Hours the doors must have", default: 0.75 },
  },
  run(ctx, params) {
    ctx.note({ publicNote: "Group three sample rooms into two fire compartments and list what their walls and doors still need." });
    const level = building.level(ctx, { name: "Compartment sample level", elevation: ft(520) });
    building.level(ctx, { name: "Compartment sample roof", elevation: mm(158_496 + 3000) });
    ctx.edit({ type: "create_element_type", typeId: "compartment-wall-1h", name: "Sample 1-hour wall", forKinds: ["wall"], values: { "arch.fire_resistance": 1 } });
    building.walls(ctx, { id: "fc-shell", level, points: [at(0, 0), at(12_000, 0), at(12_000, 5000), at(0, 5000)], closed: true, height: mm(3000) });
    // The wall between the compartments is rated. The one inside the first is not, and needn't be.
    const divider = building.wall(ctx, { id: "fc-divider", level, from: at(8000, 0), to: at(8000, 5000), height: mm(3000), typeId: "compartment-wall-1h", label: "W-1" });
    building.wall(ctx, { id: "fc-inner", level, from: at(4000, 0), to: at(4000, 5000), height: mm(3000) });
    const door = building.door(ctx, { id: "fc-door", wall: divider, along: mm(2500), width: mm(915), height: mm(2135), mark: "D-1" });
    const room = (number: string, x: number) => building.spaceInWalls(ctx, { id: `fc-room-${number}`, level, inside: at(x, 2500), number, name: "SAMPLE" });
    const [office, meeting, store] = [room("1", 2000), room("2", 6000), room("3", 10_000)];
    const ids = [
      building.compartment(ctx, { id: "fc-a", name: "Offices", rooms: [office, meeting] }),
      building.compartment(ctx, { id: "fc-b", name: "Storage", rooms: [store] }),
    ];
    const tell = (title: string) => {
      const read = building.compartmentReport(ctx, { ids, wallHours: params.wallHours, openingHours: params.doorHours, skipOutside: true });
      ctx.report(title, read.compartments.map((c) => ({ name: c.name, rooms: c.roomIds.length, sides: c.sides.map((s) => ({ wall: s.name, hours: s.hours, issues: s.issues, doors: s.openings.map((d) => ({ door: d.name, hours: d.hours, issues: d.issues })) })) })));
    };
    tell("Before the door is rated");
    ctx.edit({ type: "set_element_values", elementIds: [door], values: { "arch.fire_rating": "45 min" } });
    tell("After");

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "FIRE COMPARTMENTS", discipline: "architecture" });
    documents.placeCalcBlock(ctx, sheet, "architecture.compartments", { x: mm(20), y: mm(20) }, { title: "SAMPLE COMPARTMENTS", options: { ids: ids.join(", "), wallHours: params.wallHours, openingHours: params.doorHours, skipOutside: true } });
  },
});
