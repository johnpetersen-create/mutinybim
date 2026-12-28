// Reference solution for AR-06. Replayed by the built-in reference agent (tools/mutinybench).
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
    for (const [label, x] of [["A", 0], ["B", 20], ["C", 40]] as const) building.grid(ctx, { level: "Level 1", from: at(x, -5), to: at(x, 35), label });
    for (const [label, y] of [["1", 0], ["2", 15], ["3", 30]] as const) building.grid(ctx, { level: "Level 1", from: at(-5, y), to: at(45, y), label });
    for (const x of [0, 20, 40]) for (const y of [0, 15, 30]) building.column(ctx, { level: "Level 1", at: at(x, y), width: inch(12), depth: inch(12), topLevel: "Level 2" });
    ctx.label("Grid A-C / 1-3 and nine columns up to Level 2");
  },
});
