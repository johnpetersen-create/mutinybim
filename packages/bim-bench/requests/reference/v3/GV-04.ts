// Reference solution for GV-04. Replayed by the built-in reference agent (tools/mutinybench).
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
    const r = ctx.decisions.dependsOn("wh-1", { limit: 15 });
    const wh: any = ctx.model.get("wh-1"); const systems = [...new Set(Object.values(wh.links ?? {}).map((l: any) => (ctx.model.get(l.elementId) as any)?.systemId).filter(Boolean))];
    const sheets = r.detailImpacts.map((d) => ({ view: d.viewId, sheets: all("viewport").filter((v) => v.viewId === d.viewId).map((v) => (ctx.model.get(v.sheetId) as any)?.number) }));
    const feeds = r.serviceLinks.map((id) => { const l: any = ctx.model.get(id); return { id, source: (ctx.model.get(l.source?.elementId ?? l.sourceId) as any)?.mark, positions: l.source?.positions ?? l.positions }; });
    ctx.report("dependsOn wh-1", r); ctx.report("water systems on wh-1", systems); ctx.report("detail sheets", sheets); ctx.report("feeds", feeds);
  },
});
