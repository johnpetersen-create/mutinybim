// SPDX-License-Identifier: Apache-2.0
/**
 * The Yard on Showcase sheet G-452: two machines checked where they stand, and
 * its race played through.
 *
 * FORKLIFT-1 waits with its forks up, facing the short way round. Driven
 * straight ahead, its mast meets the low beam. DUMPER-1's skip meets a barrier.
 * Then somebody walks the race's three laps on foot, by the short way.
 *
 * It reads the Showcase and changes nothing. Lower FORKLIFT-1's forks, or move
 * LOWBEAM-1, then run it again. The Showcase also holds things a check can't
 * read yet, so a way with nothing found in it reads "not-proven", not "clear".
 *
 * afterMm is the first confirmed contact. A null firstContactMm means an unresolved obstacle could come earlier.
 * Run it: `npm run example -- yard-race`.
 */
import { checks, defineScript, games, units } from "@permitzip/bim-script";

const { mm } = units;

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Checked two machines and played the race on Showcase sheet G-452." },
  // A check that hasn't read everything can't say what is in the way.
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    const parts = ctx.model.ofKind("part");
    const race = games.list(ctx).find((game) => game.title === "The Yard: three laps");
    const [forklift, dumper] = ["FORKLIFT-1", "DUMPER-1"].map((mark) => parts.find((part) => part.mark === mark));
    if (!forklift || !dumper || !race) {
      ctx.report("Open Showcase", "Use the machines and the race on G-452 for this check.");
      return;
    }
    const named = (id: string | undefined) => parts.find((part) => part.id === id)?.mark ?? id ?? "Nothing found in the way.";

    for (const [part, travel] of [[forklift, 20_000], [dumper, 12_000]] as const) {
      const { state, contacts, firstContactMm, clearBeforeMm, unresolved } = await checks.move(ctx, { kind: "slide", partId: part.id, localAxis: [0, 1, 0], from: mm(0), to: mm(travel), restsOn: ["showcase-yard-floor"] });
      ctx.report(`${part.mark} drives ${travel.toLocaleString("en-US")} mm ahead`, {
        state, meets: named(contacts[0]?.obstacleId), afterMm: contacts[0]?.enterMm ?? null,
        clearToMm: clearBeforeMm, firstContactMm, unresolvedCount: unresolved.length,
      });
    }

    // One person, on foot. `alley` is under the beam. Put `outside` in its place to time the long way.
    const lap = { kind: "patrol", places: ["alley", "north", "west", "south"] } as const;
    const run = games.simulate(ctx, race.id, { people: { driver: [lap, lap, lap] } });
    ctx.report("The race on foot", { phase: run.phase, laps: run.each?.["driver~1"]?.laps ?? 0, seconds: Math.round(run.elapsedSeconds), walkedM: Math.round((run.roles[0]?.walkedMm ?? 0) / 1000) });
  },
});
