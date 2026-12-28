// Setup script: seeds the model before the request is given to the agent for QC-02. Run by the MutinyBench runner (tools/mutinybench).
import { defineScript, units, routes, building, equipment, documents, markups, drafting, electrical, plumbing, mechanical, checks, parts } from "@permitzip/bim-script";
const ft = units.ft; const inch = units.in; const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "part", "part_type", "mep_system", "vertical_run", "service_link", "service_catalog", "wall", "opening", "space", "room", "ceiling", "view", "sheet", "viewport", "drawing_item", "determination", "level", "phase", "phase_filter"] },
  parameters: {},
  run(ctx) {
    const all = (k: string) => ctx.model.ofKind(k) as any[]; const lvl = (n: string) => (ctx.model.levels() as any[]).find((l) => l.name === n).id; void all; void lvl; void electrical; void plumbing; void mechanical; void drafting; void markups; void documents; void equipment; void building; void routes; void inch; void checks; void parts;
    const main = all("run_segment").find((s) => s.systemId === "sa-1" && Math.abs(s.start.z - s.end.z) < 1);
    // The north row sits 3 ft east of the south row: taps on opposite sides of the main at the same x are closer than the 600 mm the kernel allows, and SD-4..SD-6 were refused.
    const ds = ([[10, 8], [16, 8], [22, 8], [13, 22], [19, 22], [25, 22]] as const).map(([x, y], i) => equipment.place(ctx, { level: "Level 1", type: "builtin:supply-diffuser-24@1", at: at(x, y), height: ft(9), mark: "SD-" + (i + 1) }));
    mechanical.connectDiffusers(ctx, { from: ds.map((d) => ({ elementId: d.id, cfm: 500 })), into: main.id });
    documents.autoTag(ctx, { view: "Level 1 - Mechanical", categories: ["air_terminal"], only: ds.filter((_, i) => i % 2 === 0).map((d) => d.id) });
    ctx.label("Setup: six supply diffusers, three of them tagged on the Level 1 mechanical plan");
  },
});
