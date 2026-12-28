// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, documents, equipment, parts, units } from "@permitzip/bim-script";

/** Move one tag square to a cabinet face, without a guide line or a change to other tags. */
export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Place the sample cabinet tag square to its right face." });
    const mm = units.mm;
    const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
    const level = building.level(ctx, { name: "Tag example", elevation: mm(0) });
    const type = parts.part("Service cabinet", { type: "Sample", category: "mechanical_equipment" });
    type.box({ length: mm(1000), width: mm(700), height: mm(850) });
    type.planSymbol([{ kind: "rect", center: [0, 0], size: [1000, 700] }]);
    const typeId = ctx.id("cabinet");
    ctx.edit({ type: "save_part_types", label: "Sample cabinet", types: [{ typeId, definition: type.build() }] });
    const cabinet = equipment.place(ctx, { level, type: typeId, at: at(1500, 1000), height: mm(0), mark: "CAB-1" });
    const view = documents.planView(ctx, { level, name: "Cabinet plan", scale: 48 });
    const tag = documents.tag(ctx, { view, element: cabinet.id, template: "mark", at: at(3000, 1200), leader: true });
    // Keep the requested distance from the right face and remove the 6 mm vertical offset.
    documents.moveTag(ctx, tag, at(3000, 1006), { perpendicular: true });
    ctx.report("Cabinet tag", { tag, cabinet: cabinet.id, view });
  },
});
