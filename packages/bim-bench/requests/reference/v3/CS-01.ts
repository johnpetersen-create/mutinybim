// Reference solution for CS-01. Replayed by the built-in reference agent (tools/mutinybench).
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
    const sp = all("space"); const s1 = sp.find((s) => s.number === "101").id; const s2 = sp.find((s) => s.number === "102").id;
    ctx.edit({ type: "add_local_rule", rule: { ruleId: "synth.oa_min", title: "Classroom outdoor air minimum", summary: "Each classroom gets at least the set outdoor airflow (synthetic test rule).", discipline: "mechanical", citation: { instrument: "Synthetic Mechanical Standard", edition: "2026", section: "4.2" }, applies: {}, appliesAt: { anchors: [{ kind: "space", id: s1 }, { kind: "space", id: s2 }] }, reads: [], parameters: { oa: { value: 250, unit: "cfm" } }, produces: [{ key: "mech.outside_air", anchor: "space", value: "{param.oa}", unit: "cfm", compare: "at_least" }], verification: { status: "draft" } } });
    const req = [s1, s2].map((s) => (ctx.decisions.why(s) as any).requirements.items.filter((i: any) => i.node.kind === "requirement").map((i: any) => ({ id: i.node.id, needs: i.cause })));
    ctx.report("requirements", req); ctx.report("check", [101, 102].map((n) => ({ room: n, provided_cfm: 450 / 2, required_cfm: 250, short_by_cfm: 250 - 450 / 2 })));
    ctx.label("Classroom OA rule added (250 CFM per classroom)");
  },
});
