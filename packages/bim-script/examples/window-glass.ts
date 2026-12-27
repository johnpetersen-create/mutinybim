// SPDX-License-Identifier: Apache-2.0
/**
 * Glass with a material of its own, beside the frame's. One window keeps the usual glass, one takes clear glass from its
 * type, one names a tinted glass saved in this model, and a glazed door names clear glass.
 *
 * Run it with `npm run example -- window-glass`.
 */
import { building, defineScript, rendering, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "element_type"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    // Clear of the Showcase's own glass study (A-1113), so a preview there adds a second one beside it.
    const at = (x: number) => ({ x: units.mm(280_000 + x), y: units.mm(300_000) });
    const wall = building.wall(ctx, { level, from: at(0), to: at(9000), height: units.mm(3000), thickness: units.mm(200) });
    const tinted = rendering.defineMaterial(ctx, { id: "project.bronze_glass", name: "Bronze tinted glass", category: "glazing", color: "#6b4a2f", roughness: 0.05, opacity: 0.55 });

    // A window takes its type's glass, so one edit to the type changes every window of it.
    const clearType = ctx.id("clear-glass-window");
    ctx.edit({ type: "create_element_type", typeId: clearType, name: "Window with clear glass", forKinds: ["opening"], size: { widthMm: 1500, heightMm: 1500 }, values: {} });
    rendering.setFaceMaterials(ctx, clearType, { glazing: "architecture.clear_glazing" });

    const size = { width: units.mm(1500), height: units.mm(1500), sill: units.mm(900) };
    const usual = building.window(ctx, { wall, along: units.mm(1300), ...size, mark: "W-1" });
    const clear = building.window(ctx, { wall, along: units.mm(3300), ...size, typeId: clearType, mark: "W-2" });
    const bronze = building.window(ctx, { wall, along: units.mm(5300), ...size, mark: "W-3", material: "architecture.wood_oak", glazingMaterial: tinted });
    const door = building.door(ctx, { wall, along: units.mm(7600), width: units.mm(1000), height: units.mm(2134), mark: "D-1", glazedLeaf: true, glazingMaterial: "architecture.clear_glazing" });

    ctx.report("Glass", { usual, clear, bronze, door });
    ctx.note({ publicNote: "Three windows and a glazed door, each with its own glass." });
    ctx.label("Windows and a door with their own glass");
  },
});
