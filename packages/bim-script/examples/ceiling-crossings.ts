// SPDX-License-Identifier: Apache-2.0
/**
 * A roof ladder through a lay-in ceiling and a VAV box that hangs below it, both
 * found by the hard clash check and fixed.
 *
 * One 24 x 12 ft room with a 9 ft lay-in ceiling, and a 14 ft ladder against
 * its north wall. The ladder goes straight through the tiles, so the check
 * reports it (rule `ceiling-no-opening`), with the ceiling, the place and the
 * smallest opening that fits it. A 4 in. post beside it is left alone: a cover
 * plate hides that joint.
 *
 * A VAV box beside it hangs 3 in. below the tiles. Its type says it goes above
 * the ceiling (`hosting: "ceiling_space"`), so the check reports it too and says
 * how far to raise it. Without that hosting, so shallow a dip reads as trim and
 * goes unreported.
 *
 * The fix: cut the opening with 2 in. to spare all round, and raise the box.
 * The same check then reports nothing.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- ceiling-crossings`.
 */
import { building, checks, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
/** Far from anything else in the model, in feet. */
const X0 = 3000;
const Y0 = 1500;
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
const HEIGHT_FT = 14;
/** The ladder's middle, 9 in. off the north wall, and its size over all at the ceiling. */
const LADDER = { x: 8, y: 11.25, widthIn: 20, depthIn: 2.5 };
const ROOM_IN = 2;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "slab", "ceiling", "part", "part_type"] },
  parameters: {},
  notes: { publicNote: "Find a roof ladder that goes through a ceiling and a VAV box that hangs below it, then fix both." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });

    // 1. The room: a floor, its north wall and a lay-in ceiling at 9 ft.
    const floor = building.floor(ctx, { level, points: rect(0, 0, 24, 12.5), thickness: inch(6), mark: "S-1" });
    const wall = building.wall(ctx, { level, from: at(0, 12.25), to: at(24, 12.25), thickness: inch(6), height: ft(HEIGHT_FT), values: { mark: "NORTH" } });
    const ceiling = building.ceiling(ctx, { id: "crossing-ceiling", level, outline: rect(0, 0, 24, 12), height: ft(9), grid: { preset: "2x4", origin: at(0, 0) } });

    // 2. A ladder of two rails and a rung every foot, a 4 in. post, and a VAV box 3 in. too low.
    const ladder = parts.part("Example roof ladder", { type: "20 in. x 14 ft", category: "generic", hosting: "free" });
    const railX = LADDER.widthIn / 2 - 0.1875;
    for (const x of [-railX, railX]) ladder.box({ length: inch(0.375), width: inch(LADDER.depthIn), height: ft(HEIGHT_FT) }, { x: inch(x) });
    for (let rung = 1; rung < HEIGHT_FT; rung += 1) ladder.box({ length: inch(LADDER.widthIn - 0.75), width: inch(0.75), height: inch(0.75) }, { base: ft(rung) });
    const post = parts.part("Example post", { type: "4 x 4", category: "generic", hosting: "free" });
    post.box({ length: inch(4), width: inch(4), height: ft(HEIGHT_FT) });
    const box = parts.part("Example VAV box", { type: "36 x 20 x 12", category: "mechanical_equipment", hosting: "ceiling_space" });
    box.box({ length: inch(36), width: inch(20), height: inch(12) });
    ctx.edit({ type: "save_part_types", label: "Example ladder, post and VAV box", types: [{ typeId: "example.above-ceiling-box", definition: box.build() }, { typeId: "example.roof-ladder", definition: ladder.build() }, { typeId: "example.ceiling-post", definition: post.build() }] });
    const placed = [
      equipment.place(ctx, { level, type: "example.roof-ladder", at: at(LADDER.x, LADDER.y), height: ft(0), mark: "L-1" }),
      equipment.place(ctx, { level, type: "example.ceiling-post", at: at(16, LADDER.y), height: ft(0), mark: "P-1" }),
      equipment.place(ctx, { level, type: "example.above-ceiling-box", at: at(20, 6), height: inch(9 * 12 - 3), mark: "VAV-1" }),
    ];

    const ids = [floor, wall, ceiling, ...placed.map((p) => p.id)];
    const check = () => checks.clashReport(ctx, { ids, involving: true, types: ["hard"], detail: "full" });
    ctx.report("As drawn", check());

    // 3. Cut the opening the finding asks for, with room for the trim, and raise the box over the tiles.
    const halfX = (LADDER.widthIn / 2 + ROOM_IN) / 12, halfY = (LADDER.depthIn / 2 + ROOM_IN) / 12;
    const hole = rect(LADDER.x - halfX, LADDER.y - halfY, LADDER.x + halfX, LADDER.y + halfY);
    ctx.edit({ type: "edit_ceiling", ceilingId: ceiling, holes: [hole.map((p) => ({ x: units.in_(p.x, "mm"), y: units.in_(p.y, "mm") }))] });
    ctx.edit({ type: "move_elements", ids: placed.slice(2).map((p) => p.id), delta: { x: 0, y: 0 }, dzMm: units.in_(inch(4), "mm") });
    ctx.report("Both fixed", check());
    ctx.label("Cut the ceiling opening a roof ladder needs, and raise a VAV box above the tiles");
  },
});
