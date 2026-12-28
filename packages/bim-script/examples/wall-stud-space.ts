// SPDX-License-Identifier: Apache-2.0
/**
 * Posts and pipes inside a stud wall, and what the hard clash check says.
 *
 * A wall is checked as one solid until its layer set says which layer is
 * studs: `studSpace: true` on that layer. Then a post, a header, a pipe or a
 * device box that fits between the two faces of the studs is no clash. One
 * that doesn't fit is, and the finding says how far it stands into which layer.
 *
 * A drain arm or a supply stub may also come in square through the boards on
 * one face and turn or end in the studs. A pipe that goes on out of the other
 * face is a clash and needs a wall opening, which also clears a hose bibb.
 *
 * Here a 2x6 wall with 1/2 in. sheathing outside and 5/8 in. gypsum board
 * inside holds a post and a pipe that fit, a post too deep for the studs, and
 * a pipe too near the inside face. A drain arm comes in from the room. A smaller post and a pipe moved 1 in. clear both.
 *
 * Give the wall `exteriorSide` when its layers differ from face to face:
 * without it the check can't tell where the studs lie and the wall stays solid.
 * Only the space is checked, not the holes and notches in studs and plates.
 *
 * Run it: `npm run example -- wall-stud-space`.
 */
import { building, checks, defineScript, rendering, routes, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
/** Far from anything else in the model. The wall's centre line is at y = 0. */
const at = (xFt: number, yIn: number) => ({ x: ft(3000 + xFt), y: ft(1500 + yIn / 12) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "column", "beam", "run_segment", "run_fitting"] },
  parameters: {},
  notes: { publicNote: "Find a post and a pipe that don't fit in a stud wall, then fix both." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const board = rendering.defineMaterial(ctx, { id: "project.sample_gypsum", name: "5/8 in. gypsum board", category: "finish", color: "#e6e4df" });
    const studs = rendering.defineMaterial(ctx, { id: "project.sample_studs", name: "2x6 wood studs with batts", category: "insulation", color: "#e0c9a0" });
    const sheathing = rendering.defineMaterial(ctx, { id: "project.sample_sheathing", name: "1/2 in. sheathing", category: "sheathing", color: "#c9ab78" });
    const set = rendering.defineLayerSet(ctx, {
      id: "project.sample_stud_wall", name: "Sample 2x6 stud wall",
      layers: [
        { material: sheathing, thickness: inch(0.5), function: "substrate" },
        { material: studs, thickness: inch(5.5), function: "insulation", studSpace: true },
        { material: board, thickness: inch(0.625), function: "finish" },
      ],
    });
    const wall = building.wall(ctx, { level, from: at(0, 0), to: at(16, 0), thickness: inch(6.625), height: ft(10), values: { mark: "W-1" } });
    rendering.setLayerSet(ctx, wall, set);
    // The wall runs east, so its left face is the north one: sheathing north, gypsum board south.
    rendering.setFaceMaterials(ctx, wall, { exteriorSide: "left" });

    const post = (mark: string, xFt: number, size: number) =>
      building.column(ctx, { level, at: at(xFt, 0.0625), width: inch(size), depth: inch(size), height: ft(10), mark });
    const pipe = (name: string, xFt: number, yIn: number) => routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(inch(1), "copper"), height: ft(4),
      system: { id: `sample-stud-${name}`, kind: "domestic_cold_water", name: `DCW ${name}` }, points: [at(xFt, yIn), at(xFt + 3, yIn)],
    }).segment(1);
    const fits = [post("P-1", 2, 5.5), pipe("1", 3.5, 0)];
    // A trap arm from a fixture in the room, to the studs' centre and down.
    const arm = routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(inch(1.5), "pvc"), height: ft(1.5), system: { id: "sample-stud-arm", kind: "sanitary", name: "SAN 1" },
      points: [at(14.5, -20), at(14.5, 0), { ...at(14.5, 0), height: ft(0.25) }],
    });
    ctx.report("Drain arm into the studs", checks.clashReport(ctx, { ids: [arm.segment(1), arm.segment(2)], involving: true, types: ["hard"], detail: "full" }));
    const deep = post("P-2", 8, 7);
    const near = pipe("2", 10, -2.5);
    const check = (ids: string[]) => checks.clashReport(ctx, { ids, involving: true, types: ["hard"], detail: "full" });
    ctx.report("In the studs", check(fits));
    ctx.report("Not in the studs", check([deep, near]));

    ctx.edit({ type: "delete_elements", ids: [deep], policy: "refuse" });
    ctx.edit({ type: "move_elements", ids: [near], delta: { x: 0, y: units.in_(inch(1), "mm") } });
    ctx.report("Fixed", check([...fits, post("P-2", 8, 5.5), near]));
    ctx.label("Fit a post and a pipe between the studs of a layered wall");
  },
});
