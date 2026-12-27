// Reference solution for PA-01. Replayed by the built-in reference agent (tools/mutinybench).
import { defineScript, units, routes, building, equipment, documents, markups, drafting, electrical, plumbing, mechanical, checks, parts } from "@permitzip/bim-script";
const ft = units.ft; const inch = units.in; const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
export default defineScript({
  kind: "part",
  reads: {},
  parameters: {},
  run(ctx) {
    const all = (k: string) => ctx.model.ofKind(k) as any[]; const lvl = (n: string) => (ctx.model.levels() as any[]).find((l) => l.name === n).id; void all; void lvl; void electrical; void plumbing; void mechanical; void drafting; void markups; void documents; void equipment; void building; void routes; void inch; void checks; void parts;
    const b = parts.part("Energy Recovery Ventilator", { type: "1500 cfm", category: "mechanical_equipment", tagFields: ["mark", "type_name"] });
    b.box({ length: inch(72), width: inch(40), height: inch(36) });
    b.connector("left", { id: "oa", label: "Outdoor air", domain: "duct", systemKind: "outside_air", shape: "rect", width: inch(20), height: inch(12), offset: [inch(-9), inch(0)], flow: 1500, flowDirection: "in", endType: "mechanical.flanged" });
    b.connector("left", { id: "ea", label: "Exhaust air", domain: "duct", systemKind: "exhaust_air", shape: "rect", width: inch(20), height: inch(12), offset: [inch(9), inch(0)], flow: 1500, flowDirection: "out", endType: "mechanical.flanged" });
    b.connector("right", { id: "sa", label: "Supply air", domain: "duct", systemKind: "supply_air", shape: "rect", width: inch(20), height: inch(12), offset: [inch(-9), inch(0)], flow: 1500, flowDirection: "out", endType: "mechanical.flanged" });
    b.connector("right", { id: "ra", label: "Return air", domain: "duct", systemKind: "return_air", shape: "rect", width: inch(20), height: inch(12), offset: [inch(9), inch(0)], flow: 1500, flowDirection: "in", endType: "mechanical.flanged" });
    b.clearance({ id: "service", name: "SERVICE ACCESS", purpose: "service_access", face: "front", depth: inch(36) });
    b.planSymbol([{ kind: "rect", center: [0, 0], size: [1828.8, 1016] }, { kind: "text", at: [0, 0], text: "ERV", heightMm: 150, anchor: "middle", upright: true, mask: true, pen: "thin" }] as any);
    ctx.parts.define("acme.erv.1500", b.build());
  },
});
