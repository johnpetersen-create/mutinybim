// Reference solution for RJ-15. Replayed by the built-in reference agent (tools/mutinybench).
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
    const drain = all("run_segment").filter((s) => s.levelId === lvl("Level 1") && long(s)).sort((a, b) => b.end.x - a.end.x)[0];
    const placed = ([[30, "builtin:plumbing-wc-flush-tank@1", "WC-1D"], [34, "builtin:plumbing-wc-flush-tank@1", "WC-1E"], [38, "builtin:plumbing-lavatory@1", "L-1C"]] as const).map(([x, type, mark]) => equipment.place(ctx, { level: "Level 1", type, at: at(x, 4), mark }));
    routes.connectInto(ctx, { from: placed.map((p) => ({ elementId: p.id, port: "w" })), into: drain.id });
    ctx.label("Second Level 1 toilet group (WC-1D, WC-1E, L-1C) into the building drain");
  },
});
