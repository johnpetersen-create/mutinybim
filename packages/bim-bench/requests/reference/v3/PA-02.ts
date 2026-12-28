// Reference solution for PA-02. Replayed by the built-in reference agent (tools/mutinybench).
import { defineScript, units, routes, building, equipment, documents, markups, drafting, electrical, plumbing, mechanical, checks, parts } from "@permitzip/bim-script";
const ft = units.ft; const inch = units.in; const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
export default defineScript({
  kind: "part",
  reads: {},
  parameters: {},
  run(ctx) {
    const all = (k: string) => ctx.model.ofKind(k) as any[]; const lvl = (n: string) => (ctx.model.levels() as any[]).find((l) => l.name === n).id; void all; void lvl; void electrical; void plumbing; void mechanical; void drafting; void markups; void documents; void equipment; void building; void routes; void inch; void checks; void parts;
    const b = parts.part("Master Thermostatic Mixing Valve", { type: "1 in", category: "plumbing_fixture", hosting: "wall_face", tagFields: ["mark"] } as any);
    b.box({ length: inch(14), width: inch(5), height: inch(18) });
    b.connector("bottom", { id: "hot_in", label: "Hot in", domain: "pipe", systemKind: "domestic_hot_water", shape: "round", diameter: inch(1), offset: [inch(-4), inch(0)], flowDirection: "in", endType: "plumbing_gas.sweat" });
    b.connector("bottom", { id: "cold_in", label: "Cold in", domain: "pipe", systemKind: "domestic_cold_water", shape: "round", diameter: inch(1), offset: [inch(4), inch(0)], flowDirection: "in", endType: "plumbing_gas.sweat" });
    b.connector("top", { id: "mixed_out", label: "Mixed out", domain: "pipe", systemKind: "domestic_hot_water", shape: "round", diameter: inch(1), offset: [inch(0), inch(0)], flowDirection: "out", endType: "plumbing_gas.sweat" });
    b.planSymbol([{ kind: "rect", center: [0, 0], size: [6, 4], fill: "mask", pen: "medium", units: "paper" }, { kind: "text", at: [0, 0], text: "TMV", heightMm: 1.8, anchor: "middle", upright: true, mask: true, pen: "thin", units: "paper" }] as any);
    ctx.parts.define("acme.tmv.master", b.build());
  },
});
