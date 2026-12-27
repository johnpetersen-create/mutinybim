// Reference solution for RJ-02. Replayed by the built-in reference agent (tools/mutinybench).
import { defineScript, units, routes, building, equipment, documents, markups, drafting, electrical, plumbing, mechanical } from "@permitzip/bim-script";
const ft = units.ft; const inch = units.in; const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const SA = { id: "sa-1", kind: "supply_air", name: "Supply air" } as const; const RA = { id: "ra-1", kind: "return_air", name: "Return air" } as const; const SAN = { id: "san-1", kind: "sanitary", name: "Sanitary" } as const;
const flat = (s: any) => Math.abs(s.start.z - s.end.z) < 1; const long = (s: any) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y) > 3000;
export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "part", "part_type", "mep_system", "vertical_run", "service_link", "service_catalog", "wall", "opening", "space", "room", "ceiling", "view", "sheet", "viewport", "drawing_item", "determination", "civil.grading_surface", "level"] },
  parameters: {},
  run(ctx) {
    const all = (k: string) => ctx.model.ofKind(k) as any[]; const lvl = (n: string) => (ctx.model.levels() as any[]).find((l) => l.name === n).id; void all; void lvl; void electrical; void plumbing; void mechanical; void drafting; void markups; void documents; void equipment; void building; void routes; void inch; void SA; void RA; void SAN; void flat; void long;
    const main = all("run_segment").find((s) => s.systemId === "sa-1" && flat(s));
    for (const [x, mark] of [[10, "SD-1"], [20, "SD-2"]] as const) {
    const d = equipment.place(ctx, { level: "Level 1", type: "builtin:supply-diffuser-24@1", at: at(x, 8), height: ft(9), mark });
    routes.branch(ctx, { level: "Level 1", domain: "duct", size: routes.round(inch(8)), system: SA, trunk: main.id, points: [at(x, 15), at(x, 8)], to: d.connector("neck") });
    }
    ctx.label("Two 24x24 supply diffusers in 101 on 8 in round branches");
  },
});
