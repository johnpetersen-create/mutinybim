/** Mount a card reader on a bollard, then move the post. See BOL-1 on Showcase C-100. */
import { building, defineScript, equipment, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Move a sample bollard and its mounted reader in one edit." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const post = parts.part("Sample bollard", { type: "Square post", category: "generic" });
    post.box({ length: units.mm(150), width: units.mm(150), height: units.mm(1050) });
    const reader = parts.part("Sample reader", { type: "Post mount", category: "electrical_device" });
    reader.box({ length: units.mm(80), width: units.mm(40), height: units.mm(120) });
    ctx.edit({ type: "save_part_types", types: [
      { typeId: "demo.post", definition: post.build() },
      { typeId: "demo.reader", definition: reader.build() },
    ] });
    const bollard = equipment.place(ctx, { level, id: "demo-post", type: "demo.post", discipline: "civil", mark: "POST-1",
      at: { x: units.mm(-20000), y: units.mm(2000) } });
    // Plan point in model coordinates, height relative to the post's base.
    equipment.place(ctx, { level, id: "demo-reader", type: "demo.reader", mark: "READER-1",
      onPart: bollard.id, at: { x: units.mm(-20000), y: units.mm(2095) }, height: units.mm(900) });
    ctx.edit({ type: "move_elements", ids: [bollard.id], delta: { x: 500, y: 0 } });
  },
});
