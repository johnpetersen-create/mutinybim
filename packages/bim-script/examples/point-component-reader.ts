/** Mount a card reader on a point component. See RDR-2 on Showcase C-100. */
import { building, defineScript, equipment, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["component", "part", "part_type"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Move a native point component and its mounted reader in one edit." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    ctx.edit({ type: "create_element", kind: "component", elementId: "point-post", levelId: level, label: "Access pedestal",
      placement: { kind: "point", position: { x: -20000, y: 4000 } }, baseOffsetMm: 100, size: { widthMm: 150, depthMm: 150 } });
    const reader = parts.part("Sample reader", { type: "Post mount", category: "electrical_device" });
    reader.box({ length: units.mm(80), width: units.mm(40), height: units.mm(120) });
    ctx.edit({ type: "save_part_types", types: [
      { typeId: "point.reader", definition: reader.build() },
    ] });
    // Plan point in model coordinates, height relative to the post's base.
    equipment.place(ctx, { level, id: "point-reader", type: "point.reader", mark: "READER-2",
      onPointComponent: "point-post", at: { x: units.mm(-20000), y: units.mm(4095) }, height: units.mm(900) });
    ctx.edit({ type: "move_elements", ids: ["point-post"], delta: { x: 500, y: 0 } });
  },
});
