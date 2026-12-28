// SPDX-License-Identifier: Apache-2.0
/** Place a synthetic wet-system outlet and its live minimum-demand schedule. */
import { building, defineScript, documents, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "mep_system", "run_segment", "view", "sheet"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Synthetic sprinkler rating for a single outlet. No system balancing or design approval." });
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const system = { id: "ex-fp-wet", name: "Wet sample", kind: "fire_protection_wet" } as const;
    const outlet = parts.part("Example sprinkler", { category: "pipe_accessory", type: "Declared outlet" });
    outlet.cylinder({ diameter: units.mm(40), height: units.mm(50) });
    outlet.connectorAt({
      id: "inlet", label: "Inlet", domain: "pipe", systemKind: system.kind, shape: "round", diameter: units.in(1),
      at: [units.mm(0), units.mm(0), units.mm(50)], facing: [-1, 0, 0], flowDirection: "in", role: "load",
    });
    const partType = parts.fpDeviceType(outlet.build(), "sprinkler",
      units.of("k_factor", 80, "L/min/bar^0.5"), units.of("pressure", 0.5, "bar"));
    ctx.edit({ type: "place_part", partId: "EX-FP-1", mark: "EX-FP-1", typeId: "ex-fp-type", partType,
      levelId, position: { x: 305000, y: 260000 }, offsetMm: 2450, discipline: "fire_protection" });
    ctx.edit({ type: "route_run", idPrefix: "ex-fp", levelId, domain: "pipe", system,
      size: { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" },
      elevationMm: 2500, points: [{ x: 301000, y: 260000 }, { x: 305000, y: 260000 }] });
    ctx.edit({ type: "connect_runs", a: { elementId: "ex-fp-s1", port: "end" }, b: { elementId: "EX-FP-1", port: "inlet" } });
    const view = documents.formSchedule(ctx, { kind: "fp_minimum_demand", element: system.id });
    const sheet = documents.sheet(ctx, { number: "FP-901", name: "Outlet minimum sample", discipline: "fire_protection" });
    documents.place(ctx, sheet, view, { x: units.mm(400), y: units.mm(290) });
  },
});
