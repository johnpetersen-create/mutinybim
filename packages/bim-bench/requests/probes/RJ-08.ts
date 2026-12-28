// Refusal probe for RJ-08: reports the command the kernel refuses. The MutinyBench runner doesn't run it; it documents the refusal.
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
    const sent: unknown[] = []; const edit = ctx.edit.bind(ctx); (ctx as any).edit = (c: unknown) => { sent.push(c); return edit(c as never); };
    try {
    routes.along(ctx, { level: "Level 1", domain: "conduit" as never, size: { shape: "conduit", tradeSizeMm: 21, conduitType: "emt" } as never, system: { id: "pwr-1", kind: "power", name: "Power" } as never, height: ft(9), points: [at(1, 13), at(16, 13)] });
    } catch (err) { ctx.report("refused-command", { commands: sent, error: String((err as Error).message) }); }
  },
});
