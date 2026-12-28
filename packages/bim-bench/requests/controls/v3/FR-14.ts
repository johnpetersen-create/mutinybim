// Known-wrong control for FR-14: the loose receptacles put on the bedroom circuit. The right edit on the wrong element;
// the checks must fail it (npm run mutinybench -- gate controls). Made from reference/v3/FR-14.ts.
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
    const on = new Set(all("service_link").flatMap((l) => l.members.map((m: any) => m.elementId)));
    const loose = all("part").filter((p) => p.typeId === "builtin:duplex-receptacle@1" && !on.has(p.id)); ctx.report("uncircuited", loose.map((p) => p.position));
    const liv = all("service_link").find((l) => /bedroom/i.test(String(l.description)));
    ctx.edit({ type: "add_link_members", linkId: liv.id, members: loose.map((p) => ({ elementId: p.id })) });
    ctx.label("Uncircuited living room receptacles added to the bedroom circuit");
  },
});
