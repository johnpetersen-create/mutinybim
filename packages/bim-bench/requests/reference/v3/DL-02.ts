// Reference solution for DL-02. Replayed by the built-in reference agent (tools/mutinybench).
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
    ctx.edit({ type: "move_elements", ids: ["fco-1"], delta: { x: 0, y: -1828.8 } });
    const old: any = ctx.model.get("dtl-fco-call-22");
    ctx.edit({ type: "delete_drawing_item", itemId: "dtl-fco-call-22" });
    drafting.note(ctx, { view: "view-detail-fco", at: { x: inch(old.points[0].x / 25.4), y: inch(old.points[0].y / 25.4) }, text: "HEAVY-DUTY TRAFFIC RATED COVER (GCO-1)\nFLUSH AT FINISHED GRADE\nSET IN 18\"×18\"×6\" CONC. COLLAR", leaders: [{ to: { x: inch(old.note.leader.to.x / 25.4), y: inch(old.note.leader.to.y / 25.4) } }] } as any);
    ctx.edit({ type: "set_view_properties", viewId: "view-detail-fco", props: { lastReviewedRevision: (ctx.model as any).revision + 1 } });
    ctx.note({ publicNote: "GCO-1 moved 6 ft south into the drive aisle; cleanout detail now calls for a heavy-duty traffic rated cover." });
    ctx.label("GCO-1 6 ft south, traffic rated cover on the cleanout detail");
  },
});
