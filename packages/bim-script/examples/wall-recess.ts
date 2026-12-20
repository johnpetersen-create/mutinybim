/**
 * Flush device with a one-sided back box. Run with npm run example -- wall-recess.
 * Positive length type values centre the pocket on the wall station and
 * mounting height. Local -Y is into the wall. Only proud trim can overhang.
 * Coordination still checks the opposite face, other equipment and openings.
 * This records fit intent only. It cuts no wall and approves no construction.
 */
import { building, checks, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const { mm } = units;
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "part", "part_type"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Check a synthetic flush device and its one-sided wall recess." });
    const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const wall = building.wall(ctx, {
      level, from: { x: mm(820000), y: mm(0) }, to: { x: mm(824000), y: mm(0) },
      thickness: mm(120), height: mm(2800),
    });
    const p = parts.part("Flush outlet", { type: "Single", category: "electrical_device", hosting: "wall_face" });
    p.param("wall_recess_width", { label: "Recess width", value: mm(60) });
    p.param("wall_recess_height", { label: "Recess height", value: mm(100) });
    p.param("wall_recess_depth", { label: "Recess depth", value: mm(50) });
    p.box({ length: mm(60), width: mm(50), height: mm(100) }, { x: mm(0), y: mm(-25), base: mm(-50) });
    p.box({ length: mm(78), width: mm(4), height: mm(120) }, { x: mm(0), y: mm(2), base: mm(-60) });
    const type = "example.flush-outlet";
    ctx.edit({ type: "save_part_types", label: "Flush outlet", types: [{ typeId: type, definition: p.build() }] });
    const onWall = { wall, along: mm(1000), toward: { x: mm(821000), y: mm(500) } };
    const outlet = equipment.place(ctx, { type, level, onWall, height: mm(450), mark: "R1" });
    // Reducing the declared depth to 40 mm here leaves a hard clash with the wall.
    ctx.report("Hard clashes", checks.clashes(ctx, { ids: [outlet.id], involving: true, types: ["hard"] }));
    ctx.label("Check recessed outlet fit");
  },
});
