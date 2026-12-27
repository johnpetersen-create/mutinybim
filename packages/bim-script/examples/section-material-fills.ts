// SPDX-License-Identifier: Apache-2.0
/**
 * Tell a wall's, slab's and roof's layers apart in a wall section.
 *
 * `documents.setView(ctx, section, { cutFill: "material" })` fills each layer
 * of a cut wall, slab or roof by its own material: the shade of its
 * `planCutFill` (else of its surface colour) and a drafting hatch from its
 * `planCutHatch` (else from its `pattern`: concrete, wood, gypsum, insulation,
 * brick, metal, earth or stone); behind a hatch the shade prints lighter.
 * `"solid"`, the default, prints them all in one grey. An element with no
 * layers draws its own material.
 *
 * It draws where the joints between a wall's layers do: fine detail at 1:50
 * or larger. A wall needs `exteriorSide` to say which face its first layer is
 * on, and layers that don't add up to the element's thickness stay grey.
 *
 * Run it: `npm run example -- section-material-fills`.
 */
import { building, defineScript, documents, rendering, units } from "@permitzip/bim-script";

const { ft, in: inch, mm } = units;
/** Far from anything else in the model. */
const at = (x: number, y: number) => ({ x: ft(-400 + x), y: ft(-300 + y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  notes: { publicNote: "One wall section printed twice: one grey cut fill, and each layer filled by its material." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });

    const plaster = rendering.defineMaterial(ctx, { id: "project.sample_plaster", name: "Sample cement plaster", color: "#cfcac0", planCutFill: 0.72 });
    const plywood = rendering.defineMaterial(ctx, { id: "project.sample_plywood", name: "Sample plywood", color: "#c9a878", pattern: "wood" });
    const studs = rendering.defineMaterial(ctx, { id: "project.sample_studs", name: "Sample 2x6 studs with batts", category: "framing", color: "#ead9a8", pattern: "insulation", planCutFill: 0.96 });
    const board = rendering.defineMaterial(ctx, { id: "project.sample_board", name: "Sample gypsum board", color: "#ebe8e1", pattern: "gypsum" });
    const concrete = rendering.defineMaterial(ctx, { id: "project.sample_concrete", name: "Sample concrete", color: "#c5c3bc", pattern: "concrete" });
    const gravel = rendering.defineMaterial(ctx, { id: "project.sample_base", name: "Sample compacted base", color: "#b9a68c", pattern: "earth" });
    const foam = rendering.defineMaterial(ctx, { id: "project.sample_foam", name: "Sample rigid insulation", color: "#f0e6c0", pattern: "insulation", planCutFill: 0.96 });
    const membrane = rendering.defineMaterial(ctx, { id: "project.sample_membrane", name: "Sample roof membrane", color: "#333333" });

    // Exterior or top layer first. The layers add up to the wall's, slab's and roof's thickness.
    const wallSet = rendering.defineLayerSet(ctx, { id: "project.sample_stud_wall", name: "Sample 2x6 wall", layers: [
      { material: plaster, thickness: inch(0.875), function: "finish" },
      { material: plywood, thickness: inch(0.5), function: "substrate" },
      { material: studs, thickness: inch(5.5), function: "structure", studSpace: true },
      { material: board, thickness: inch(0.625), function: "finish" },
    ] });
    const slabSet = rendering.defineLayerSet(ctx, { id: "project.sample_slab", name: "Sample slab on grade", layers: [
      { material: concrete, thickness: inch(4), function: "structure" },
      { material: gravel, thickness: inch(4), function: "substrate" },
    ] });
    const roofSet = rendering.defineLayerSet(ctx, { id: "project.sample_roof", name: "Sample roof", layers: [
      { material: membrane, thickness: inch(0.25), function: "membrane" },
      { material: foam, thickness: inch(3), function: "insulation" },
      { material: plywood, thickness: inch(0.75), function: "structure" },
    ] });

    // The wall runs east, so its outside is north, on its left.
    const wall = building.wall(ctx, { level, from: at(0, 0), to: at(10, 0), height: ft(3), thickness: inch(7.5) });
    rendering.setFaceMaterials(ctx, wall, { exteriorSide: "left" });
    const slab = building.floor(ctx, { level, points: [at(0, -6), at(10, -6), at(10, -0.3125), at(0, -0.3125)], thickness: inch(8) });
    const roof = building.roof(ctx, { level, points: [at(0, -6), at(10, -6), at(10, 1), at(0, 1)], form: "shed", slopeRise: 2 / 12, slopeDirectionDeg: 270, baseOffset: ft(3), thickness: inch(4) });
    rendering.setLayerSet(ctx, wall, wallSet);
    rendering.setLayerSet(ctx, slab, slabSet);
    rendering.setLayerSet(ctx, roof, roofSet);

    // The same cut at 1 1/2" = 1'-0", in one grey and by material.
    const sheet = documents.sheet(ctx, { number: "A-953", name: "Section fills by material" });
    const section = (name: string, cutFill: "solid" | "material", scale: number, x: number, crop: { low: number; high: number }) => {
      const view = documents.sectionView(ctx, {
        name, from: at(5, -2.5), to: at(5, 1.5), direction: 1, depth: ft(1), scale,
        crop: { from: { x: ft(1.5), y: ft(crop.low) }, to: { x: ft(3.75), y: ft(crop.high) } },
      });
      documents.setView(ctx, view, { detailLevel: "fine", cutFill });
      documents.place(ctx, sheet, view, { x: mm(x), y: mm(330) });
      return view;
    };
    section("Wall section, solid", "solid", 8, 170, { low: -1, high: 4.25 });
    const filled = section("Wall section, by material", "material", 8, 370, { low: -1, high: 4.25 });
    section("Wall base, by material", "material", 4, 640, { low: -0.9, high: 1.1 });

    ctx.report("Cut fill", { cutFill: documents.viewSettings(ctx, filled).cutFill });
    ctx.label("One wall section in one grey and by material");
  },
});
