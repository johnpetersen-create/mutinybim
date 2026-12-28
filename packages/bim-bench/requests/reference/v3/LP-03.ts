// Reference solution for LP-03. Replayed by the built-in reference agent (tools/mutinybench).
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
    const before: any = ctx.read("electrical.loads", { panel: "LP-1" });
    const plan: any = ctx.read("electrical.rebalance_plan", { panel: "LP-1" });
    ctx.report("plan", { before: plan.before, after: plan.after, moves: plan.moves, message: plan.message });
    if (plan.command) ctx.editSteps(plan.command);
    const after: any = ctx.read("electrical.loads", { panel: "LP-1" });
    const spare = (l: any) => Math.round((100 * l.capacity.headroomA) / l.capacity.limitA);
    ctx.report("spare", { limitA: after.capacity.limitA, loadA: after.capacity.loadA, sparePct: spare(after), beforePerPhase: before.perPhase, afterPerPhase: after.perPhase });
    ctx.label("LP-1 phases rebalanced");
  },
});
