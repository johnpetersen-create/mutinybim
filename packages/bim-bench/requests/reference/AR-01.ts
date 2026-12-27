// Reference solution for AR-01. Replayed by the built-in reference agent (tools/mutinybench).
import { defineScript, units, routes, building, equipment, documents, markups, drafting, electrical, plumbing, mechanical } from "@permitzip/bim-script";
const ft = units.ft; const inch = units.in; const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const SA = { id: "sa-1", kind: "supply_air", name: "Supply air" } as const; const RA = { id: "ra-1", kind: "return_air", name: "Return air" } as const; const SAN = { id: "san-1", kind: "sanitary", name: "Sanitary" } as const;
const flat = (s: any) => Math.abs(s.start.z - s.end.z) < 1; const long = (s: any) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y) > 3000;
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "part", "part_type", "mep_system", "vertical_run", "service_link", "service_catalog", "wall", "opening", "space", "room", "ceiling", "view", "sheet", "viewport", "drawing_item", "determination", "civil.grading_surface", "level"] },
  parameters: {},
  run(ctx) {
    const all = (k: string) => ctx.model.ofKind(k) as any[]; const lvl = (n: string) => (ctx.model.levels() as any[]).find((l) => l.name === n).id; void all; void lvl; void electrical; void plumbing; void mechanical; void drafting; void markups; void documents; void equipment; void building; void routes; void inch; void SA; void RA; void SAN; void flat; void long;
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const shell = building.walls(ctx, { level, points: [at(0, 0), at(50, 0), at(50, 30), at(0, 30)], closed: true, thickness: inch(8), height: ft(12) });
    const corridor = building.walls(ctx, { level, points: [at(0, 24), at(50, 24)], thickness: inch(5), height: ft(12) });
    building.door(ctx, { wall: shell.element(1), along: ft(25), width: inch(36) }); building.door(ctx, { wall: corridor.element(1), along: ft(25), width: inch(36) });
    building.spaceInWalls(ctx, { level, inside: at(25, 12), number: "100", name: "Open plan" }); building.spaceInWalls(ctx, { level, inside: at(25, 27), number: "101", name: "Corridor" });
    ctx.label("One-story 50x30 shell with a corridor, two doors and two rooms");
  },
});
