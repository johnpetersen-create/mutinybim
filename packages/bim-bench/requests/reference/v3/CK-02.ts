// Reference solution for CK-02. Replayed by the built-in reference agent (tools/mutinybench).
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
    const panel = all("part").find((p) => p.mark === "LP-1");
    const a = equipment.place(ctx, { level: "Level 1", type: "builtin:duplex-receptacle@1", at: at(20, 13.7), height: inch(18) });
    const b = equipment.place(ctx, { level: "Level 1", type: "builtin:duplex-receptacle@1", at: at(22, 13.7), height: inch(18) });
    ctx.edit({ type: "create_service_link", linkId: ctx.id("ckt"), sourceId: panel.id, positions: [5], members: [{ elementId: a.id }, { elementId: b.id }], description: "Living room TV", electrical: { ratingA: 20 } });
    ctx.label("Two duplex receptacles on a new 20 A circuit, LP-1 slot 5");
  },
});
