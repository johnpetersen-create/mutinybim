// SPDX-License-Identifier: Apache-2.0
/**
 * Ceilings and framing that come out of the building, found by the hard clash
 * check and fixed.
 *
 * One 24 x 16 ft room on Level 1 under a shed roof rising 6 in 12 to the
 * north, brick outside the south wall line, and three mistakes:
 *
 * - The ceiling is flat at 12 ft over the whole room. The roof's underside is
 *   only 10 ft high at the south side, so the ceiling comes out of the roof
 *   there (rule `ceiling-through-roof`).
 * - Truss T-1 is a part classed as structure (`equipment.setClass`). It runs
 *   1'-8" out past the brick (`clash-hard`).
 * - Tray CT-1 runs through the high end of a wall whose top follows the roof,
 *   2 ft under it (`clash-hard`).
 *
 * The fixes: end the ceiling where it meets the slope, 4 ft in, move the
 * truss 2 ft in, and slide the tray to the wall's low end, where it passes
 * over at the same height. The same check then reports nothing: a wall is
 * read at its own height where the part crosses it. Touching,
 * bearing on a wall and passing through a modeled wall opening are not clashes.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- shell-crossings`.
 */
import { building, checks, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
/** Far from anything else in the model, in feet. */
const X0 = 3000;
const Y0 = 1400;
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
const EAVE_FT = 10;
const CEILING_FT = 12;
/** Where a 6 in 12 slope from the eave reaches the ceiling's height. */
const MEETS_FT = (CEILING_FT - EAVE_FT) / 0.5;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "slab", "ceiling", "architecture.roof", "part", "part_type"] },
  parameters: {},
  notes: { publicNote: "Find a ceiling and a truss that come out of the building and a tray through a sloped wall, then fix all three." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });

    // 1. The shell: a floor, brick 4 in. thick outside its south edge, and a shed roof.
    const floor = building.floor(ctx, { level, points: rect(0, 0, 24, 16), thickness: inch(6), mark: "S-1" });
    const brick = building.wall(ctx, { level, from: at(0, -2 / 12), to: at(24, -2 / 12), thickness: inch(4), height: ft(EAVE_FT), values: { mark: "BRICK" } });
    const roof = building.roof(ctx, {
      level, points: rect(0, 0, 24, 16), thickness: inch(8), baseOffset: ft(EAVE_FT), form: "shed",
      values: { mark: "R-1", "architecture.slope_rise": 0.5, "architecture.slope_direction_deg": 90 },
    });

    // The east wall's top follows the roof 2 ft under it: 8 ft high at the south end, 16 ft at the north.
    const east = building.wall(ctx, { level, from: at(24 - 2 / 12, 0), to: at(24 - 2 / 12, 16), thickness: inch(4), height: ft(EAVE_FT), values: { mark: "EAST" } });
    building.setWallTop(ctx, [east], { to: "roof", offset: ft(-2) });

    // 2. The three mistakes: a flat ceiling over the whole room, a truss with its tail outside the brick, and a tray through the east wall.
    const ceiling = building.ceiling(ctx, { id: "shell-ceiling", level, outline: rect(0.5, 0.5, 23.5, 15.5), height: ft(CEILING_FT) });
    const chords = parts.part("Example truss", { type: "16 ft", category: "generic", hosting: "free" });
    chords.box({ length: inch(1.5), width: ft(16), height: inch(3.5) });
    chords.box({ length: inch(1.5), width: ft(16), height: inch(3.5) }, { base: inch(12) });
    ctx.edit({ type: "save_part_types", label: "Example truss", types: [{ typeId: "example.shell-truss", definition: chords.build() }] });
    const truss = equipment.place(ctx, { level, type: "example.shell-truss", at: at(12, 6), height: ft(8), mark: "T-1" });
    equipment.setClass(ctx, { parts: truss, classId: "struct.framing_part" });

    const section = parts.part("Example tray", { type: "12 x 4", category: "generic", hosting: "free" });
    section.box({ length: ft(4), width: inch(12), height: inch(4) });
    ctx.edit({ type: "save_part_types", label: "Example tray", types: [{ typeId: "example.shell-tray", definition: section.build() }] });
    const tray = equipment.place(ctx, { level, type: "example.shell-tray", at: at(24, 12), height: ft(10), mark: "CT-1" });

    const ids = [floor, brick, roof, east, ceiling, truss.id, tray.id];
    const check = () => checks.clashReport(ctx, { ids, involving: true, types: ["hard"], detail: "full" });
    ctx.report("As drawn", check());

    // 3. End the ceiling at the slope, move the truss north until its end meets the brick's inside face, and slide the tray 9 ft south.
    const planMm = (p: ReturnType<typeof at>) => ({ x: units.in_(p.x, "mm"), y: units.in_(p.y, "mm") });
    ctx.edit({ type: "edit_ceiling", ceilingId: ceiling, outline: rect(0.5, MEETS_FT, 23.5, 15.5).map(planMm) });
    ctx.edit({ type: "move_elements", ids: [truss.id], delta: { x: 0, y: units.in_(ft(2), "mm") } });
    ctx.edit({ type: "move_elements", ids: [tray.id], delta: { x: 0, y: units.in_(ft(-9), "mm") } });
    ctx.report("All three fixed", check());
    ctx.label("End a ceiling at the roof's slope and a truss inside its brick, and pass a tray over a wall's low end");
  },
});
