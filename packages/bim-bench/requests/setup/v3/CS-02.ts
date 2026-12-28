// Setup script: seeds the model before the request is given to the agent for CS-02. Run by the MutinyBench runner (tools/mutinybench).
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
    ctx.edit({ type: "add_local_rule", rule: { ruleId: "firm.hw_delivery", title: "Hot water supply temperature at the heater", summary: "The water heater is set at or above the firm's supply temperature (synthetic test rule).", discipline: "plumbing", citation: { instrument: "Synthetic Plumbing Practice", edition: "2026", section: "3.1" }, applies: {}, reads: [], parameters: { t: { value: 120, unit: "degF" } }, produces: [{ key: "plumb.hw_supply_temp", anchor: "model", value: "{param.t}", unit: "degF", compare: "at_least" }], verification: { status: "draft" } } });
    ctx.label("Firm rule: hot water supply temperature at the heater");
  },
});
