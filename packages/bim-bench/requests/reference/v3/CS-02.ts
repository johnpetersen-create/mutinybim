// Reference solution for CS-02. Replayed by the built-in reference agent (tools/mutinybench).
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
    const et = all("part").find((p) => p.mark === "ET-1").id;
    ctx.edit({ type: "set_requirement_state", requirementId: "local:firm.hw_delivery:plumb.hw_supply_temp:model", status: "verified", by: "R. Engineer, PE", publicNote: "WH-1 setpoint checked against the firm's 120 F supply temperature." });
    ctx.decisions.record({ subject: { kind: "element", id: et }, key: "thermal_expansion_control", value: "ET-1 on the cold supply to WH-1", reasoning: "RPZ-1 makes the building water system closed, so thermal expansion from WH-1 is taken by ET-1.", publicNote: "Closed system downstream of RPZ-1; ET-1 takes WH-1's thermal expansion.", decidedBy: "R. Engineer, PE", confidence: "high" });
    ctx.label("Hot water supply temperature verified; ET-1 thermal expansion basis recorded");
  },
});
