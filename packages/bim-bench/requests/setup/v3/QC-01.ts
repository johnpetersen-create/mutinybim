// Setup script: seeds the model before the request is given to the agent for QC-01. Run by the MutinyBench runner (tools/mutinybench).
import { defineScript, units, routes, building, equipment, documents, markups, drafting, electrical, plumbing, mechanical, checks, parts } from "@permitzip/bim-script";
const ft = units.ft; const inch = units.in; const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "part", "part_type", "mep_system", "vertical_run", "service_link", "service_catalog", "wall", "opening", "space", "room", "ceiling", "view", "sheet", "viewport", "drawing_item", "determination", "level", "phase", "phase_filter"] },
  parameters: {},
  run(ctx) {
    const all = (k: string) => ctx.model.ofKind(k) as any[]; const lvl = (n: string) => (ctx.model.levels() as any[]).find((l) => l.name === n).id; void all; void lvl; void electrical; void plumbing; void mechanical; void drafting; void markups; void documents; void equipment; void building; void routes; void inch; void checks; void parts;
    const t = all("part_type").find((x) => x.id === "example.rtu.10t"); const d = t.definition;
    const def = { ...d, typeParams: [...d.typeParams, { name: "voltage", label: "Voltage", kind: "number", unit: "v" }, { name: "phases", label: "Phases", kind: "choice", choices: ["1", "3"] }, { name: "mca", label: "Minimum circuit ampacity", kind: "number", unit: "a" }, { name: "mocp", label: "Maximum overcurrent protection", kind: "number", unit: "a" }, { name: "supply_cfm", label: "Supply airflow", kind: "number", unit: "cfm" }], typeValues: { ...d.typeValues, voltage: 208, phases: "3", mca: 24, mocp: 30, supply_cfm: 4000 }, connectors: [...d.connectors, { id: "power", label: "Power", domain: "electrical", systemKind: "power", position: [0, 0, 0], direction: [0, 0, 1], shape: "none", voltage: { param: "voltage" }, poles: 3, flow: 7000 }] };
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.rtu.10t", definition: def }] });
    const rtu = all("part").find((p) => p.mark === "RTU-1");
    const hp = equipment.place(ctx, { level: "Level 1", type: "builtin:panelboard-225@1", at: at(58, 2), mark: "HP-1" });
    ctx.edit({ type: "create_service_link", linkId: "ckt-rtu1", sourceId: hp.id, positions: [1, 3, 5], members: [{ elementId: rtu.id, connector: "power" }], description: "RTU-1", electrical: { ratingA: 30 } });
    
    const main = all("run_segment").find((s) => s.systemId === "sa-1" && Math.abs(s.start.z - s.end.z) < 1);
    // The north row sits 3 ft east of the south row: taps on opposite sides of the main at the same x are closer than the 600 mm the kernel allows, and SD-4..SD-6 were refused.
    const ds = ([[10, 8], [16, 8], [22, 8], [13, 22], [19, 22], [25, 22]] as const).map(([x, y], i) => equipment.place(ctx, { level: "Level 1", type: "builtin:supply-diffuser-24@1", at: at(x, y), height: ft(9), mark: "SD-" + (i + 1) }));
    mechanical.connectDiffusers(ctx, { from: ds.map((d) => ({ elementId: d.id, cfm: 500 })), into: main.id });
    ctx.label("Setup: six 500 cfm supply diffusers on sa-1; RTU-1 scheduled at 4,000 cfm supply");
  },
});
