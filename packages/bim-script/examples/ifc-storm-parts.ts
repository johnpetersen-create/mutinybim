// SPDX-License-Identifier: Apache-2.0
/**
 * Inspect existing structures on Showcase C-102, or start in a blank project. Build three round storm structures and export
 * the model as IFC, including the system needed to reconnect both pipes.
 * Preview the import in another blank project, then run this script there
 * to check the measured cylinders and named pipe connections. Detailed
 * multi-piece structures remain in the linked file.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type"] },
  parameters: {},
  run(ctx) {
    const placed = ctx.model.ofKind("part").filter(p =>
      ["civil.storm_inlet", "civil.manhole", "civil.outfall"].includes(p.classId ?? ""));
    if (placed.length) {
      for (const part of placed) {
        const source = ctx.model.ofKind("part_type").find(t => t.id === part.typeId)?.definition.source;
        ctx.report(part.mark ?? part.id, {
          measured: source?.kind === "ifc" && source.boundingBoxGeometry === false,
          connected: Object.keys(part.links ?? {}),
        });
      }
      return;
    }
    if (ctx.model.ofKind("part").length) {
      ctx.report("Storm sample", "Start in a blank project to build a standalone sample.");
      return;
    }
    ctx.note({ publicNote: "Add a synthetic round storm network for IFC exchange testing." });
    const mm = units.mm;
    const levelId = building.level(ctx, { name: "Storm example", elevation: mm(0) });
    const system = { id: "ex-storm", kind: "civil.storm", name: "Storm example" };
    for (const [partId, classId, x] of [
      ["EX-I", "civil.storm_inlet", 24000], ["EX-MH", "civil.manhole", 12000], ["EX-OF", "civil.outfall", 0],
    ] as const) {
      const connectors = (["in", "out"] as const).flatMap(flowDirection => {
        if ((partId === "EX-I" && flowDirection === "in") || (partId === "EX-OF" && flowDirection === "out")) return [];
        const sign = flowDirection === "in" ? 1 : -1;
        return [{
          id: flowDirection, label: flowDirection === "in" ? "Inlet" : "Outlet", domain: "pipe", systemKind: system.kind,
          position: [600 * sign, 0, 300] as [number, number, number],
          direction: [sign, 0, 0] as [number, number, number], shape: "round" as const, diameter: 381, flowDirection,
        }];
      });
      // One measured primitive, in the same millimetres as the Civil catalog.
      ctx.edit({ type: "place_part", partId, typeId: partId + "-type", partType: {
        familyName: partId, typeName: "Round", category: "pipe_accessory", typeParams: [], typeValues: {}, instanceParams: [],
        connectors, geometry: [{ kind: "cylinder", center: [0, 0, 0], radius: 600, height: 2400, axis: "z" }],
        symbol: [{ kind: "circle", center: [0, 0], radius: 600 }], tagFields: ["mark"], source: { kind: "script" },
      },
        levelId, discipline: "civil", position: { x, y: 0 }, mark: partId });
      ctx.edit({ type: "set_element_class", elementIds: [partId], classId });
    }
    for (const [from, to] of [["EX-I", "EX-MH"], ["EX-MH", "EX-OF"]] as const) {
      ctx.edit({ type: "route_run", idPrefix: from + "-run", levelId, domain: "pipe", system,
        size: { shape: "pipe", nominalMm: 381, material: "pe", materialId: "civil.rcp" }, points: [],
        from: { kind: "part", partId: from, connectorId: "out" }, to: { kind: "part", partId: to, connectorId: "in" } });
    }
    documents.exportModel(ctx, { format: "ifc", fileName: "storm-parts.ifc" });
  },
});
