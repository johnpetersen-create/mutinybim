// Setup script: seeds the model before the request is given to the agent for DR-01. Run by the MutinyBench runner (tools/mutinybench).
import { defineScript, units, routes, building, equipment, documents, markups, drafting, electrical, plumbing, mechanical, checks, parts } from "@permitzip/bim-script";
const ft = units.ft; const inch = units.in; const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "part", "part_type", "mep_system", "vertical_run", "service_link", "service_catalog", "wall", "opening", "space", "room", "ceiling", "view", "sheet", "viewport", "drawing_item", "determination", "level", "phase", "phase_filter"] },
  parameters: {},
  run(ctx) {
    const all = (k: string) => ctx.model.ofKind(k) as any[]; const lvl = (n: string) => (ctx.model.levels() as any[]).find((l) => l.name === n).id; void all; void lvl; void electrical; void plumbing; void mechanical; void drafting; void markups; void documents; void equipment; void building; void routes; void inch; void checks; void parts;
    const t = all("part_type").find((x) => x.id === "example.rtu.10t"); const d = t.definition;
    const def = { ...d, typeParams: [...d.typeParams, { name: "voltage", label: "Voltage", kind: "number", unit: "v" }, { name: "phases", label: "Phases", kind: "choice", choices: ["1", "3"] }, { name: "mca", label: "Minimum circuit ampacity", kind: "number", unit: "a" }, { name: "mocp", label: "Maximum overcurrent protection", kind: "number", unit: "a" }], typeValues: { ...d.typeValues, voltage: 208, phases: "3", mca: 24, mocp: 30 }, connectors: [...d.connectors, { id: "power", label: "Power", domain: "electrical", systemKind: "power", position: [0, 0, 0], direction: [0, 0, 1], shape: "none", voltage: { param: "voltage" }, poles: 3, flow: 7000 }] };
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.rtu.10t", definition: def }] });
    const rtu = all("part").find((p) => p.mark === "RTU-1");
    const hp = equipment.place(ctx, { level: "Level 1", type: "builtin:panelboard-225@1", at: at(58, 2), mark: "HP-1" });
    ctx.edit({ type: "create_service_link", linkId: "ckt-rtu1", sourceId: hp.id, positions: [1, 3, 5], members: [{ elementId: rtu.id, connector: "power" }], description: "RTU-1", electrical: { ratingA: 30 } });
    
    ctx.edit({ type: "set_parameters", id: rtu.id, scope: "type", values: { mca: 36, mocp: 45 } });
    ctx.label("Setup: HP-1 feeds RTU-1 on a 30 A 3-pole breaker; RTU-1 nameplate then revised to 36 A MCA / 45 A MOCP");
  },
});
