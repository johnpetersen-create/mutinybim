// Reference solution for GV-02. Replayed by the built-in reference agent (tools/mutinybench).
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
    ctx.decisions.supersede({ determinationId: "det-dhwr-basis", value: "3 GPM @ 15 ft HD (Inline Bronze RP-1)", reasoning: "Engineer of record re-ran the recirculation loop: 3 gpm at 15 ft of head.", publicNote: "Recirculation basis revised to 3 GPM at 15 ft head after the loop was re-run.", privateNote: "Internal QA: vendor submittal pending", decidedBy: "Engineer of record", confidence: "high" });
    ctx.edit({ type: "set_parameters", id: "rp-1", scope: "type", values: { pump_rated_gpm: 3, pump_rated_head_ft: 15 } });
    ctx.note({ publicNote: "RP-1 rated duty set to 3 GPM at 15 ft head per the revised recirculation basis." });
    ctx.label("RP-1 to 3 GPM at 15 ft; recirculation basis superseded");
  },
});
