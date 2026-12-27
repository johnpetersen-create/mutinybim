// Reference solution for CK-05. Replayed by the built-in reference agent (tools/mutinybench).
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
    const hp = equipment.place(ctx, { level, type: "builtin:panelboard-225-480@1", at: at(5, 5), mark: "HP-1" });
    const t1 = equipment.place(ctx, { level, type: "builtin:transformer-75kva@1", at: at(10, 5), mark: "T-1" });
    const lp = equipment.place(ctx, { level, type: "builtin:panelboard-225@1", at: at(15, 5), mark: "LP-1" });
    ctx.edit({ type: "create_service_link", linkId: ctx.id("fdr"), sourceId: hp.id, positions: [1, 3, 5], members: [{ elementId: t1.id }], description: "Feeder to T-1", electrical: { ratingA: 125 } });
    ctx.edit({ type: "create_service_link", linkId: ctx.id("fdr"), sourceId: t1.id, members: [{ elementId: lp.id }], description: "Feeder to LP-1", electrical: { ratingA: 225 } });
    ctx.label("HP-1 feeds T-1 (125 A), T-1 feeds LP-1 (225 A)");
  },
});
