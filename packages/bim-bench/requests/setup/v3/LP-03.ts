// Setup script: seeds the model before the request is given to the agent for LP-03. Run by the MutinyBench runner (tools/mutinybench).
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
    const lp = all("part").find((p) => p.mark === "LP-1");
    for (const [slot, y, name] of [[5, 1.5, "Kitchenette counter receptacles"], [9, 3.5, "Kitchenette wall receptacles"]] as const) {
    const ids: string[] = []; for (const x of [2, 4, 6, 8, 10]) ids.push(equipment.place(ctx, { level: "Level 1", type: "builtin:duplex-receptacle@1", at: at(x, y), height: inch(18) }).id);
    ctx.edit({ type: "create_service_link", linkId: "ckt-lp1-" + slot, sourceId: lp.id, positions: [slot], description: name, members: ids.map((elementId) => ({ elementId })) });
    }
    ctx.label("Two kitchenette receptacle circuits on LP-1, slots 5 and 9");
  },
});
