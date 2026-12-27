// SPDX-License-Identifier: Apache-2.0
/**
 * Draw the layers of a cavity wall in an enlarged plan and a wall section.
 *
 * A wall that names a layer set draws a thin line at each joint between its
 * layers wherever it is cut, in a view that asks for it: fine detail at 1:50
 * or larger, including 1/4" = 1'-0" (1:48). The view's own `detailLevel` asks, or the walls
 * category's alone (`categoryOverrides: { walls: { detailLevel: "fine" } }`),
 * which leaves pipes and ducts as they were; `"medium"` there turns the
 * layers off in a fine view.
 *
 * The drawing never guesses which way the layers run. `exteriorSide` says
 * which face the first layer is on, seen from the wall's start to its end;
 * without it only a wall whose layers read the same both ways draws them.
 * Layers that don't add up to the wall's thickness aren't drawn
 * (`building.layers` says so with `fits: false`), and lines that would print
 * closer than 0.5 mm draw as one.
 *
 * Run it: `npm run example -- wall-layer-joints`.
 */
import { building, defineScript, documents, rendering, units } from "@permitzip/bim-script";

const { m, mm } = units;
/** Far from anything else in the model. */
const at = (x: number, y: number) => ({ x: m(-120 + x), y: m(-60 + y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  notes: { publicNote: "A cavity wall corner with a window, its layers drawn in an enlarged plan and a wall section." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: m(0) });

    // The assembly, exterior layer first: 300 mm in all.
    const brick = rendering.defineMaterial(ctx, { id: "project.sample_brick", name: "Sample facing brick", category: "masonry", color: "#a4553a" });
    const cavity = rendering.defineMaterial(ctx, { id: "project.sample_cavity", name: "Sample cavity", category: "insulation", color: "#d9d9d9" });
    const wool = rendering.defineMaterial(ctx, { id: "project.sample_wool", name: "Sample mineral wool", category: "insulation", color: "#e8d27a" });
    const block = rendering.defineMaterial(ctx, { id: "project.sample_block", name: "Sample concrete block", category: "masonry", color: "#8f9499" });
    const set = rendering.defineLayerSet(ctx, {
      id: "project.sample_cavity_wall", name: "Sample cavity wall 300",
      layers: [
        { material: brick, thickness: mm(90), function: "finish" },
        { material: cavity, thickness: mm(40), function: "air_gap" },
        { material: wool, thickness: mm(70), function: "insulation" },
        { material: block, thickness: mm(100), function: "structure" },
      ],
    });

    // Two walls drawn clockwise round the outside, so the outside is on their left. Their layers turn the corner on its miter.
    const corners = [at(0, 0), at(0, 4), at(6, 4)];
    const walls = [0, 1].map((i) => building.wall(ctx, { level, from: corners[i]!, to: corners[i + 1]!, height: m(3), thickness: mm(300) }));
    rendering.setLayerSet(ctx, walls, set);
    rendering.setFaceMaterials(ctx, walls, { exteriorSide: "left" });
    building.window(ctx, { wall: walls[1]!, along: m(3), width: m(1.2), height: m(1.2), sill: m(0.9) });

    const plan = documents.planView(ctx, { level, name: "Cavity wall corner", scale: 20, detailLevel: "fine", crop: { from: at(-0.5, 1.5), to: at(6.2, 4.5) } });
    // Across the north wall through the window, from inside to outside: the layers stop at its sill and head.
    const section = documents.sectionView(ctx, {
      name: "Cavity wall section", from: at(3, 3), to: at(3, 5), direction: 1, depth: m(0.5), scale: 20,
      crop: { from: { x: m(0), y: m(-0.3) }, to: { x: m(2), y: m(3.3) } },
    });
    documents.setView(ctx, section, { detailLevel: "fine" });
    const sheet = documents.sheet(ctx, { number: "A-951", name: "Cavity wall layers" });
    documents.place(ctx, sheet, plan, { x: mm(300), y: mm(300) });
    documents.place(ctx, sheet, section, { x: mm(600), y: mm(300) });

    const read = building.layers(ctx, walls[0]!);
    ctx.report("Wall layers", { layers: read?.layers.length ?? 0, exteriorSide: read?.exteriorSide ?? null, fits: read?.fits ?? false });
    ctx.label("Cavity wall layers drawn in an enlarged plan and a section");
  },
});
