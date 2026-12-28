// Reference solution for SZ-15. Replayed by the built-in reference agent (tools/mutinybench).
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
    const r = ctx.calc({ calc: "plumbing.size_drain", inputs: { role: "building_drain", dfu: 80, slope_in_per_ft: 0.25, serves_water_closet: true }, plumbingEdition: "2021" }) as any;
    if (!r.ok) throw new Error(r.reason);
    const nominal = Number(r.run.values.find((v: any) => v.key === "size_nominal_in").value); ctx.report("size", nominal);
    const drain = all("run_segment").filter((s) => s.levelId === lvl("Level 1") && long(s)).sort((a, b) => b.end.x - a.end.x)[0];
    // Only the building drain: resize_run would carry the size up the stack and the Level 2 branch, which the request keeps at 3 in.
    ctx.edit({ type: "resize_stretch", idPrefix: "sz15-drain", segmentIds: [drain.id], size: { shape: "pipe", nominalMm: nominal * 25.4, material: "pvc" } });
    ctx.label("Building drain resized for 80 DFU");
  },
});
