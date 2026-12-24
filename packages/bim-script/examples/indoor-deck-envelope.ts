// SPDX-License-Identifier: Apache-2.0
/**
 * Which slabs and doors need thermal data: a deck indoors, and the floor of an
 * attic.
 *
 * A 40 x 24 ft hall on Level 1 under a gable roof, 16 ft to the eave. Two low
 * rooms stand at its east end with a deck over them, and a door from the hall
 * into each. `envelope-missing-thermal-data` asks for thermal data on what
 * stands between a room and the outdoors:
 *
 * - The deck has no room drawn on it, but it is open to the hall and under the
 *   hall's roof. It is indoors, and so are both doors: nothing to report.
 * - A slab laid over the whole hall closes it off from the roof. No room is
 *   drawn in the void over it, so nobody has said if that void is conditioned.
 *   Energy codes count the floor of an unconditioned attic as envelope, so the
 *   check asks for the slab's data. A layer set answers it.
 *
 * The walls, roof and ground floor have their layer sets from the start.
 *
 * With `showcase` on, it places the rooms of Showcase sheet A-205 in the
 * preview instead and reads the check there: the deck and both indoor doors are
 * clear, and the attic floor, the roof deck under a canopy and the window
 * in the outside wall are reported. Decline that preview: the building's loads would count
 * the rooms.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- indoor-deck-envelope`.
 */
import { building, checks, defineScript, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const RULE = "envelope-missing-thermal-data";
/** Far from anything else in the model, in feet. */
const X0 = 3000;
const Y0 = 1600;
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
const EAVE_FT = 16;
const layers = (set: string) => ({ "material.layer_set": set });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    showcase: { type: "boolean", label: "Read the check on Showcase A-205 instead (preview it, then decline)", default: false },
  },
  notes: { publicNote: "Check which slabs and doors stand between a room and the outdoors." },
  run(ctx, { showcase }) {
    const check = (ids: readonly string[]) => checks.clashes(ctx, { onlyRules: [RULE], ids, involving: true }).map((f) => ({ ids: f.elementIds, message: f.message }));
    if (showcase) {
      const strip = (x: number, y: number) => ({ x: units.mm(700_000 + x * 304.8), y: units.mm(540_000 + y * 304.8) });
      for (const [i, [name, x, y]] of ([["HALL", 6, 6], ["OFFICE", 30, 6], ["STORE", 30, 18], ["SHOP", 48, 6], ["KIOSK", 74, 6]] as const).entries()) {
        building.spaceInWalls(ctx, { id: `a205-room-${i + 1}`, level: "L1", number: `X${i + 1}`, name, inside: strip(x, y) });
      }
      const ids = (["wall", "slab", "opening"] as const).flatMap((kind) => ctx.model.ofKind(kind).map((el) => el.id)).filter((id) => id.startsWith("a205-"));
      ctx.report("Showcase A-205", check(ids));
      ctx.label("Place the rooms of A-205 and read the envelope check (decline this)");
      return;
    }
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });

    // 1. The hall: floor, four walls to the eave and a gable roof, each with its layers.
    const floor = building.floor(ctx, { level, points: rect(0, 0, 40, 24), thickness: inch(6), mark: "S-1", values: layers("architecture.floor_terrazzo_on_concrete") });
    const corners = rect(0, 0, 40, 24);
    const shell = corners.map((from, i) => building.wall(ctx, { level, from, to: corners[(i + 1) % 4] ?? from, thickness: inch(6), height: ft(EAVE_FT), values: layers("architecture.ext_wall_stucco_r20") }));
    const roof = building.roof(ctx, {
      level, points: rect(-1, -1, 41, 25), thickness: inch(8), baseOffset: ft(EAVE_FT), form: "gable",
      values: { mark: "R-1", "architecture.slope_rise": 0.25, "architecture.slope_direction_deg": 90, ...layers("architecture.roof_standing_seam_r30") },
    });

    // 2. Two low rooms at the east end, their partition meeting the hall's wall at its middle, and a deck over both.
    const shared = building.wall(ctx, { level, from: at(28, 0), to: at(28, 24), thickness: inch(6), height: ft(8) });
    const partition = building.wall(ctx, { level, from: at(28, 12), to: at(40, 12), thickness: inch(6), height: ft(8) });
    const doors = [6, 18].map((y, i) => building.door(ctx, { wall: shared, along: ft(y), width: ft(3), height: ft(7), mark: `ID-${i + 1}` }));
    const deck = building.floor(ctx, { level, points: rect(28, 0, 40, 24), thickness: inch(6), baseOffset: ft(8.5), mark: "D-1" });
    const rooms = ([["HALL", 6, 6], ["OFFICE", 34, 6], ["STORE", 34, 18]] as const).map(([name, x, y], i) =>
      building.spaceInWalls(ctx, { id: `indoor-room-${i + 1}`, level, number: `E${i + 1}`, name, inside: at(x, y) }));

    const ids = [floor, ...shell, roof, shared, partition, ...doors, deck, ...rooms];
    ctx.report("Deck open to the hall", check(ids));

    // 3. A slab over the whole hall, 12 ft up: the void over it is an attic until someone draws a room there.
    const attic = building.floor(ctx, { level, points: rect(0, 0, 40, 24), thickness: inch(6), baseOffset: ft(12), mark: "AF-1" });
    ctx.report("Under an attic", check([...ids, attic]));

    // 4. Say what the attic floor is made of.
    ctx.edit({ type: "set_element_values", elementIds: [attic], values: layers("architecture.roof_standing_seam_r30") });
    ctx.report("Attic floor with its layers", check([...ids, attic]));
    ctx.label("Check which slabs and doors stand between a room and the outdoors");
  },
});
