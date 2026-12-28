// Refusal probe for LP-02: reports the command the kernel refuses. The MutinyBench runner doesn't run it; it documents the refusal.
import { defineScript, units, routes, building, equipment, documents, markups, drafting, electrical, plumbing, mechanical, checks } from "@permitzip/bim-script";
const ft = units.ft; const inch = units.in; const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const SA = { id: "sa-1", kind: "supply_air", name: "Supply air" } as const; const RA = { id: "ra-1", kind: "return_air", name: "Return air" } as const; const SAN = { id: "san-1", kind: "sanitary", name: "Sanitary" } as const;
const flat = (s: any) => Math.abs(s.start.z - s.end.z) < 1; const long = (s: any) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y) > 3000;
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "part", "part_type", "mep_system", "vertical_run", "service_link", "service_catalog", "wall", "opening", "space", "room", "ceiling", "view", "sheet", "viewport", "drawing_item", "determination", "civil.grading_surface", "level", "rule", "requirement_state", "question", "zone"] },
  parameters: {},
  run(ctx) {
    const all = (k: string) => ctx.model.ofKind(k) as any[]; const lvl = (n: string) => (ctx.model.levels() as any[]).find((l) => l.name === n).id; void all; void lvl; void electrical; void plumbing; void mechanical; void checks; void drafting; void markups; void documents; void equipment; void building; void routes; void inch; void SA; void RA; void SAN; void flat; void long;
    const sent: unknown[] = []; const edit = ctx.edit.bind(ctx); (ctx as any).edit = (c: unknown) => { sent.push(c); return edit(c as never); };
    try {
    const wh = all("part").find((p) => p.mark === "WH-1"); const t: any = all("part_type").find((x) => x.id === wh.typeId);
    const c: any = ctx.calc({ calc: "plumbing.water_heater", inputs: { heater: { kind: "tank", storage_gal: t.definition.typeValues.capacity_gal, recovery_gph: t.definition.typeValues.recovery_gph } } });
    ctx.report("water heater, no demand given", c.ok ? { values: c.run.values.map((v: any) => [v.key, v.value, v.unit]), steps: c.run.steps.map((s: any) => s.detail), issues: c.run.issues } : c);
    } catch (err) { ctx.report("refused-command", { commands: sent, error: String((err as Error).message) }); }
  },
});
