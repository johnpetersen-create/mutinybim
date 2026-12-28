// SPDX-License-Identifier: Apache-2.0
/**
 * A forklift with and without its load, on Showcase sheet G-456.
 *
 * FORKLIFT-3 drives in through LOWBEAM-2's gate, lifts CRATE-1 and backs out.
 * The truck is the same both times. With the crate on its forks, the crate is
 * one more piece of it, and that piece meets the gate.
 *
 * It reads the Showcase and changes nothing. Move CRATE-1 or LOWBEAM-2 and run
 * it again. checks.move reads every placed part where it stands, CRATE-1 too,
 * so each drive starts just clear of the place the crate was lifted from. The
 * Showcase also holds things a check can't read yet, so a way with nothing
 * found in it reads "not-proven", not "clear".
 *
 * confirmedAtMm is the truck's position at a known contact, measured from
 * its parked position. stopsMm stays null if an earlier obstacle is possible.
 * clearBeforeMm measures travel from the start of this reverse drive.
 *
 * Run it: `npm run example -- carry-a-load`.
 */
import { checks, defineScript, units } from "@permitzip/bim-script";

const { mm } = units;

/** The truck as boxes about the middle of the ground under it, facing its own x axis: how far ahead, how far left, how high. The body starts 20 up: touching the slab it rolls on would count as meeting it. */
const TRUCK = [
  { id: "body", x: [mm(-1200), mm(700)], y: [mm(-588), mm(588)], z: [mm(20), mm(1410)] },
  { id: "guard", x: [mm(-1090), mm(610)], y: [mm(-540), mm(540)], z: [mm(630), mm(2210)] },
  { id: "mast", x: [mm(735), mm(930)], y: [mm(-480), mm(480)], z: [mm(100), mm(2185)] },
  { id: "forks", x: [mm(930), mm(2000)], y: [mm(-310), mm(310)], z: [mm(200), mm(245)] },
] as const;
/** CRATE-1 against the carriage, 3,800 long, on forks raised 150. */
const CRATE = { id: "CRATE-1", x: [mm(930), mm(1930)], y: [mm(-1900), mm(1900)], z: [mm(245), mm(835)] } as const;

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Checked a forklift with and without its load on Showcase sheet G-456." },
  // A check that hasn't read everything can't say what is in the way.
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    const parts = ctx.model.ofKind("part");
    const [truck, crate] = ["FORKLIFT-3", "CRATE-1"].map((mark) => parts.find((part) => part.mark === mark));
    if (!truck || !crate) {
      ctx.report("Open Showcase", "Use the forklift and the crate on G-456 for this check.");
      return;
    }
    // Lifted where the carriage met it, 930 ahead of the truck. Then back by the forks' own length and 30 more.
    const from = crate.position.y - 500 - 930 - 1100 - truck.position.y;
    const drive = (pieces: readonly (typeof TRUCK[number] | typeof CRATE)[]) => ({
      kind: "vehicle", levelId: truck.levelId, vehicle: { wheelbase: mm(1300), maxSteerDeg: 40, pieces },
      start: { x: mm(truck.position.x), y: mm(truck.position.y + from), headingDeg: 90 },
      // Backward through the gate, short of FORKLIFT-3 where it stands.
      segments: [{ kind: "straight", length: mm(3500 - from) }],
    } as const);
    const [empty, loaded] = await checks.move(ctx, [drive(TRUCK), drive([...TRUCK, CRATE])]);
    for (const [label, answer] of [["Empty", empty], ["With CRATE-1 on its forks", loaded]] as const) {
      const { state, contacts, firstContact, clearBeforeMm, unresolved } = answer;
      const hit = contacts[0];
      const position = (travelMm: number) => Math.round((from + Math.sign(3500 - from) * travelMm) * 100) / 100;
      ctx.report(label, {
        state, hits: hit ? `${hit.piece} meets ${parts.find((part) => part.id === hit.obstacleId)?.mark ?? hit.obstacleId}` : "Nothing found in the way.",
        confirmedAtMm: hit ? position(hit.touchesByMm) : null,
        stopsMm: firstContact ? position(firstContact.touchesByMm) : null,
        clearBeforeMm, unresolvedCount: unresolved.length,
      });
    }
  },
});
