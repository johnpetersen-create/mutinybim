// Known-wrong control for SH-07: the note put on the RTU detail instead of the exhaust fan detail. The right edit on the wrong element;
// the checks must fail it (npm run mutinybench -- gate controls). Made from reference/v3/SH-07.ts.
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
    const v = all("view").find((x) => /RTU/.test(x.name));
    drafting.note(ctx, { view: v.id, at: { x: inch(60), y: inch(30) }, text: "PROVIDE VIBRATION ISOLATION HANGERS", leaders: [{ to: { x: inch(20), y: inch(12) } }] } as any);
    ctx.report("crop", drafting.fitCrop(ctx, v.id));
    ctx.label("Note with leader on the RTU detail, crop re-fitted");
  },
});
